/**
 * The methods of `keepplain serve` over the local index (store.mjs): search, sessions, tasks and the index itself. Their
 * description for the app is the header of serve.mjs (the one place it is written); this file is how they are answered.
 *
 * The index is held open as the memory is (Server.memory): one connection while the server runs, opened again when the
 * file was replaced. Another connection writes beside it (the indexer, an agent's attach, this server's own regrouping),
 * and what this one caches is kept only while `pragma data_version` says nobody did.
 *
 * Nothing slow runs in this process: answers are one at a time, in order (serve.mjs), and the app asks while the person
 * types. Indexing, the count of what waits (it lists every agent's folders: seconds), and making the agents' servers follow
 * the on/off switch (it runs the agents' own programs) are processes of their own, as the agents' hooks start them; this
 * server watches them and tells the app by notifications.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { AGENTS } from '../lib/agent.mjs';
import { selfCommand } from '../lib/runtime.mjs';
import { startDetached } from '../lib/detached.mjs';
import { keepDays, localOn, setLocal } from './cli.mjs';
import { RpcError, WAY } from './rpc.mjs';
import { visible } from './safety.mjs';
import { dbPath, indexStateOf, NewerStore, openStore, ranOf, speedIndexes, stillOurs, unpackJson, upgradeOf } from './store.mjs';
import { pairCalls } from '../lib/turns.mjs';
import { codexHome, configDir, findRollout, findTranscript, rolloutMeta } from '../lib/session.mjs';
import { appSessionsDir } from '../lib/continuation.mjs';
import { findPiSession } from '../lib/pi.mjs';
import { samePlace } from '../lib/paths.mjs';
import { isShellCall, outsideChange, shellCommand } from './changes.mjs';
import { chooseTask, groupTasks, taskChoices, withdrawChoice } from './tasks.mjs';
import { isMessage, isPrompt, sameBlock, transcriptStats } from './viewer.mjs';
import { firstPromptLine, promptLine } from './titles.mjs';
import { priceTable, usageCost } from './pricing.mjs';
import { sentSession } from '../lib/build-state.mjs';
import { sentStateOf } from './serve-builds.mjs';

/**
 * The engine, loaded on the first call: the indexer and the search need Bun (its zstd), and serve.mjs is loaded under Node
 * too, to refuse there in a sentence (serve.mjs, main).
 */
let engine = null;
async function load() {
    if (!engine) {
        const [{ alive, indexState, newerStore, upgradeGoing, upgradeStarted }, { search, subagentOf, turnsOf }, { commitFacts }] = await Promise.all([import('./index.mjs'), import('./memory.mjs'), import('./mcp.mjs')]);
        engine = { alive, indexState, newerStore, upgradeGoing, upgradeStarted, search, subagentOf, turnsOf, commitFacts };
    }

    return engine;
}

const iso = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());
export const agentName = (id) => AGENTS[id]?.name ?? id;

/** Turns given in one answer of sessions.turns at most, by default, and a run of tool turns let past that. */
const TURNS_LIMIT = 100;
const TURNS_MAX = 500;
const TOOL_RUN_EXTRA = 400;
/** An answer stops growing once its turns' text passes this many characters: a turn can be a long diff or a log. */
const TURNS_CHARS = 2_000_000;
const LIST_LIMIT = 100;
const LIST_MAX = 500;
/** The turns sessions.find gives at a time, by default; around each the excerpt's characters before and after its match. */
const FIND_LIMIT = 50;
const EXCERPT_BEFORE = 60;
const EXCERPT_AFTER = 140;
/** The characters of a call's result sessions.calls gives (output_head). */
const OUTPUT_HEAD = 300;
/** How often a running index run's state is read for the app's progress. */
const WATCH_MS = 500;

/* ── Parameters ── */

function integer(p, name, { min = 0, max = Number.MAX_SAFE_INTEGER, fallback } = {}) {
    const v = p[name];
    if (v === undefined || v === null) return fallback;
    if (!Number.isInteger(v) || v < min || v > max) throw new RpcError(-32602, `${name} is a whole number from ${min}${max < Number.MAX_SAFE_INTEGER ? ` to ${max}` : ''}.`);
    return v;
}
function string(p, name, { max = 200, required = false } = {}) {
    const v = p[name];
    if (v === undefined || v === null) {
        if (required) throw new RpcError(-32602, `${name} is required.`);
        return null;
    }
    if (typeof v !== 'string' || !v || v.length > max) throw new RpcError(-32602, `${name} is a text of 1 to ${max} characters.`);
    return v;
}
/** A time: an ISO date or milliseconds since the epoch. */
function time(p, name) {
    const v = p[name];
    if (v === undefined || v === null) return null;
    const ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
    if (!Number.isFinite(ms)) throw new RpcError(-32602, `${name} is a time: an ISO date ("2026-11-01" or "2026-11-01T09:00:00Z") or milliseconds since 1970.`);
    return ms;
}
const page = (p) => ({ limit: integer(p, 'limit', { min: 1, max: LIST_MAX, fallback: LIST_LIMIT }), offset: integer(p, 'offset', { fallback: 0 }) });

/* ── The index held open ── */

/** The index as the server holds it, or null when it is not built yet. */
export async function heldIndex(s) {
    await load();
    const file = dbPath(s.home);
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat) {
        closeIndex(s);
        return null;
    }
    if (s.index && s.index.ino === stat.ino) {
        // An update of KeepPlain may have taken it meanwhile (a newer version's schema): not read as this one's.
        try {
            stillOurs(s.index.db);
        } catch (e) {
            closeIndex(s);
            throw e;
        }
        // The indexes for speed, made when the base is free: while a run held it, they were not waited for.
        if (!s.index.speed) s.index.speed = speedIndexes(s.index.db);
        return s.index.db;
    }
    closeIndex(s);
    const { db } = await openStore(file);
    s.index = { db, ino: stat.ino, catalog: null, speed: speedIndexes(db) };
    // An index an update of the program emptied (this opening, or another process's): read again at once, in a run of
    // its own (Run.upgrade), whatever the app asked.
    await readAgainAfterUpdate(s, db);

    return db;
}

/**
 * Starts the run that reads the index again after an update (store.mjs, upgradeOf), as index.run starts one, unless a
 * run of everything goes or was started for it a moment ago (by an agent's hook: index.mjs, startUpgrade). Whether a
 * note of the update is there.
 */
async function readAgainAfterUpdate(s, db) {
    const note = await upgradeOf(db);
    if (!note) return null;
    const now = starting(s) ?? runView(s.home);
    if (going(now) || now?.status === 'starting') watchRuns(s);
    else if (engine.upgradeGoing(s.home)) watchRuns(s);
    else {
        // Not started (lib/detached.mjs says why): tried again at the next opening, nothing noted as started.
        const child = startRun(s, { upgrade: note });
        if (child.pid) engine.upgradeStarted(s.home, child.pid);
    }

    return note;
}

/** An index run in a process of its own (index.run), watched: its child process. */
export function startRun(s, { rebuild = false, upgrade = null } = {}) {
    // It waits a minute for a hook's run of one session to end, rather than give up on the person's run.
    const child = program(s, ['index', '--json', '--wait=60', ...(rebuild ? ['--rebuild'] : [])], { detached: true });
    child.startedAt = Date.now();
    child.rebuild = rebuild;
    child.upgrade = upgrade ? { from: upgrade.from, to: upgrade.to } : null;
    // One that never began has nothing to watch: whoever started it says why (child.error).
    if (child.pid) watchRuns(s, child);

    return child;
}

/**
 * Whether the index holds this computer's sessions through, as the app gets it (IndexState in serve.mjs): store.mjs,
 * indexStateOf. $db, the index (heldIndex); null without one.
 */
export async function indexState(s, db) {
    if (!db) return null;
    await load();

    return indexStateOf(db, engine.alive);
}

/** The index as heldIndex holds it, or null when a newer version of KeepPlain wrote it (what reads around it goes on). */
export async function ourIndex(s) {
    try {
        return await heldIndex(s);
    } catch (e) {
        if (e?.code === 'newer_store') return null;
        throw e;
    }
}

export function closeIndex(s) {
    s.index?.db.close();
    s.index = null;
}

/** The index, or -32005 when there is none yet: the app then offers the first run (index.run). */
export async function index(s) {
    const db = await heldIndex(s);
    if (!db) throw new RpcError(-32005, 'The index of this computer\'s sessions is not built yet.', { built: false });

    return db;
}

/**
 * What the lists name: the index's projects ({key, name, root, here}) and its tasks' titles, read again only when another
 * connection changed the index. A project's name is the one the memory knows its key by (its repository's folder), else
 * the folder most of its sessions ran in.
 */
export async function catalog(s, db) {
    const version = db.query('pragma data_version').get().data_version;
    if (s.index.catalog?.version === version) {
        // What became of the sessions sent changes apart from the index: read again (when its files changed) each time.
        s.index.catalog.sent = sentStateOf(s);
        return s.index.catalog;
    }
    const memory = await s.memory();
    const named = new Map();
    try {
        for (const r of memory.query('select key, name, root from project_keys order by seen_at').all()) named.set(r.key, r);
    } catch {
        // an empty memory
    }
    const projects = new Map();
    for (const r of db.query('select project, cwd, count(*) as n from sessions where project is not null group by project, cwd order by n').all()) {
        const root = r.cwd ? String(r.cwd).replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '') : null;
        projects.set(r.project, { key: r.project, name: named.get(r.project)?.name ?? (root ? basename(root) : null), root: root ?? null });
    }
    // A repository no session ran in, whose files sessions edited from another folder (changes.project: one inside the
    // session's folder, or outside it), at the folder they edited it in most.
    for (const r of db.query("select project, dir, count(*) as n from changes where kind = 'file' and project is not null and dir is not null group by project, dir order by n").all()) {
        if (projects.has(r.project) && !projects.get(r.project).fromChanges) continue;
        const root = String(r.dir).replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '');
        projects.set(r.project, { key: r.project, name: named.get(r.project)?.name ?? basename(root), root, fromChanges: true });
    }
    for (const p of projects.values()) delete p.fromChanges;
    for (const p of projects.values()) p.here = Boolean(p.root && existsSync(p.root));
    const tasks = new Map(db.query('select id, title from tasks').all().map((t) => [t.id, t.title]));
    s.index.catalog = { version, projects, tasks, sent: sentStateOf(s) };

    return s.index.catalog;
}

// Who started a session and how many it started (children.mjs): read with every session a list gives, from "sessions"
// itself (never aliased where SESSION is selected).
const SESSION = `id, agent, cwd, project, title, first_prompt, first_from, prompt_title, files_outside, started_at, ended_at, source_mtime, turns, prompts, messages, task, task_link, maybe_task, task_score,
    parent, parent_kind, parent_cursor, subagents, (select count(*) from sessions c where c.parent = sessions.id) as children,
    (select coalesce(p.title, '') || char(10) || coalesce(p.first_prompt, '') from sessions p where p.id = sessions.parent) as parent_named`;
const AT = 'coalesce(ended_at, started_at, source_mtime)';

/** What sessions.list orders by (sort): the latest activity (the default), the start, the person's prompts. */
const SORTS = { active: AT, started: 'coalesce(started_at, source_mtime)', prompts: 'prompts' };

/**
 * Whether a session (a row with title, first_prompt, first_from, task, project) holds $query, any case: in its title as
 * the lists show it, its task's title, its project's name or folder.
 */
function holds(row, cat, query) {
    const project = row.project ? cat.projects.get(row.project) : null;
    const shown = sessionNames(row);
    const said = [shown.title, shown.first_prompt_title, row.task ? cat.tasks.get(row.task) : null, project?.name, project?.root];

    return said.some((text) => text && String(text).toLocaleLowerCase().includes(query));
}

/**
 * The counts a page of sessions carries, read for its sessions only (files_changed, tokens): {id: {files, tokens}}. The
 * different files their changes name in their folders (subagents' with them, the git snapshots' too: as sessions.files
 * lists them; one path in two folders is two files), the tokens their usage counted (sessions.get's tokens.total).
 */
function pageCounts(db, ids) {
    const out = new Map(ids.map((id) => [id, { files: 0, tokens: 0 }]));
    for (let i = 0; i < ids.length; i += 500) {
        const part = ids.slice(i, i + 500);
        const marks = part.map(() => '?').join(',');
        for (const r of db.query(`select session, count(*) as n from (select distinct session, dir, value from changes where kind = 'file' and session in (${marks})) group by session`).all(...part)) out.get(r.session).files = r.n;
        for (const r of db.query(`select session, sum(input + output + cache_read + cache_write) as t from usage where session in (${marks}) group by session`).all(...part)) out.get(r.session).tokens = r.t ?? 0;
    }

    return out;
}

/** The items of a page with their counts (pageCounts), nested ones too. */
function withCounts(db, items) {
    const all = [];
    const walk = (list) => {
        for (const item of list) {
            all.push(item);
            walk(item.nested ?? []);
        }
    };
    walk(items);
    const counts = pageCounts(db, all.map((i) => i.id));
    for (const item of all) Object.assign(item, { files_changed: counts.get(item.id).files, tokens: counts.get(item.id).tokens });

    return items;
}

/**
 * Whether a session was begun by someone else than the person (children.mjs: started by another session, a subagent's
 * run, a program): its first "prompt" is that one's words (a brief, a Codex guardian's review, a copy of the starting
 * session's history), so no name is taken from it. Known only once the sessions are linked, after their reading.
 */
const startedByOther = (row) => ['session', 'subagent', 'program'].includes(row.parent_kind);

/**
 * A session's names as the lists show them (a row with title, first_prompt, first_from, prompt_title, parent_kind):
 * {title, title_from, first_prompt_title}. A first prompt not the person's names nothing (changed 2.12.2026, the
 * program's re-check, finding 10): the title falls back on none, and the name from the person's words is none.
 */
function sessionNames(row) {
    const fromPrompt = Boolean(row.first_prompt) && !(startedByOther(row) && (row.first_from ?? 'prompt') === 'prompt');
    return {
        title: visible(row.title || (fromPrompt ? firstPromptLine(row.first_prompt) : '')) || null,
        title_from: row.title ? 'agent' : fromPrompt ? row.first_from ?? 'prompt' : null,
        // The name from the person's words, kept at the index's reading (titles.mjs).
        first_prompt_title: startedByOther(row) ? null : row.prompt_title ?? null,
    };
}

/** Whether $path is a file now (not a folder in its place, not gone). */
function isFileNow(path) {
    try {
        return typeof path === 'string' && statSync(path).isFile();
    } catch {
        return false;
    }
}

/**
 * Whether the session's own file is where its agent keeps it at this moment, for "continue it in its agent"
 * (sessions.get's session.source_present): true, false, or null where the program cannot tell. Asked at the answer,
 * not kept in the index: an agent removes its files on its own (Claude Code those older than cleanupPeriodDays, 30
 * days unless set), and the index keeps sessions longer.
 *   claude-code, pi: the file the index read; gone, the same session's file elsewhere where the agent keeps it (a
 *     Claude Code session in two project folders, the index reading the larger: lib/session.mjs, findTranscript).
 *   codex: the rollout the index read, or the thread's file found as lib/session.mjs finds it (compressed .zst too:
 *     Codex unpacks it to go on with it). Only in archived_sessions: null, the file is there and whether Codex takes
 *     a thread up from there is not known here.
 *   cursor, antigravity: null. The index reads a transcript the agent writes beside the conversation; the agent goes
 *     on from its own store (Cursor's database, Antigravity's conversations), which the program does not read.
 *   agents read through a reader (lib/readers): null. The index's file is the program's own copy, and the agent's own
 *     is known only by asking the reader again (some of them through the agent's command).
 */
function sourcePresent(row, env) {
    const there = (path) => (isFileNow(path) ? path : null);
    try {
        if (row.agent === 'claude-code') return Boolean(there(row.path) ?? there(findTranscript(row.id, configDir(env))));
        if (row.agent === 'pi') return Boolean(there(row.path) ?? there(findPiSession(row.id, env)));
        if (row.agent === 'codex') {
            const found = codexRollout(row, env);
            if (!found) return false;

            return samePlace(dirname(found), join(codexHome(env), 'archived_sessions')) ? null : true;
        }
    } catch {
        // a folder that cannot be looked at: not known
    }

    return null;
}

/** A Codex session's rollout now: the one the index read, or the thread's file found as lib/session.mjs finds it; null. */
function codexRollout(row, env) {
    return [row.path, findRollout(row.id, codexHome(env))].find(isFileNow) ?? null;
}

/**
 * Where a Codex thread was begun (sessions.get's session.started_in), by the originator its rollout's first line names
 * (session_meta; lib/unsaid.mjs reads it so too): app (Codex's desktop app: "Codex Desktop", "codex_work_desktop"),
 * ide (its editor extension: codex_vscode), cli (its terminal: codex_cli_rs), exec (`codex exec`, run by a program).
 * null for another originator, a rollout without one, one no longer there, and every other agent.
 */
function startedIn(row, env) {
    if (row.agent !== 'codex') return null;
    const origin = (() => {
        try {
            const path = codexRollout(row, env);
            return path ? rolloutMeta(path)?.originator : null;
        } catch {
            return null;
        }
    })();
    // By the originator's words (codex_cli_rs: codex, cli, rs), not its letters: a client is no cli.
    const words = new Set(typeof origin === 'string' ? origin.toLowerCase().split(/[^a-z0-9]+/) : []);
    if (words.has('desktop')) return 'app';
    if (['vscode', 'jetbrains', 'ide'].some((w) => words.has(w))) return 'ide';
    if (words.has('exec')) return 'exec';
    if (words.has('cli') || words.has('tui')) return 'cli';

    return null;
}

/** A conversation of the Claude app's: local_ and a UUID. */
const APP_CONVERSATION = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The Claude app's conversation a Claude Code session is seen in (sessions.get's session.app_conversation): its id,
 * local_…, for claude://claude.ai/epitaxy/<id>; null for a session begun in a terminal and for every other agent.
 * From the copy of the app's records the index keeps (app_sessions, children.mjs: a conversation and its Claude Code
 * sessions, the earlier ones a rewind or a resume left in the app too), checked at the answer against the record
 * itself: the record still there and still naming the session (the index keeps a record the app removed, for the
 * sessions' link). Named by two conversations that both still name it (not seen on the owner's computer: a fork the
 * person made gets a session of its own): null, which of them shows it is not known here. Named by none: the
 * conversation of the session that continues it (continues, from the lines it copied: they are seen there), through
 * such sessions up to the first a conversation names, when that is one conversation (39 of the owner's 139 sessions of
 * the app no record names; the other 100 went on nowhere, their conversations removed). Else null, no guess: begun in a
 * terminal, its record not read yet, removed, no longer naming it.
 */
function appConversation(db, row, env) {
    if (row.agent !== 'claude-code') return null;
    const dir = appSessionsDir(env);
    // The app keeps its records a folder or two down (an account's, an organization's): its folders are few.
    const folders = [];
    const walk = (folder, depth) => {
        folders.push(folder);
        if (depth === 0) return;
        let entries = [];
        try {
            entries = readdirSync(folder, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries) if (e.isDirectory()) walk(join(folder, e.name), depth - 1);
    };
    if (dir) walk(dir, 3);
    // The conversations that name session $session now.
    const conversationsOf = (session) => db.query('select id from app_sessions where sessions like ?').all(`%"${session}"%`).map((r) => r.id)
        .filter((id) => APP_CONVERSATION.test(id) && folders.some((folder) => {
            const path = join(folder, `${id}.json`);
            if (!isFileNow(path)) return false;
            try {
                const meta = JSON.parse(readFileSync(path, 'utf8'));
                return meta?.sessionId === id && (meta.cliSessionId === session || (Array.isArray(meta.priorCliSessionIds) && meta.priorCliSessionIds.includes(session)));
            } catch {
                return false;
            }
        }));
    if (!folders.length) return null;
    const own = conversationsOf(row.id);
    if (own.length) return own.length === 1 ? own[0] : null;
    // No conversation names it (its own the app removed, or one that went on in another did not list it): the session
    // that continues it (continues: it copied this one's lines, so they are seen there), or the one after that, up to
    // the first the app names; one conversation reached, else null. Not a fork: it copied a part only.
    const reached = new Set();
    const seen = new Set([row.id]);
    let level = [row.id];
    while (level.length && !reached.size && seen.size < 200) {
        const after = level.flatMap((id) => db.query('select id from sessions where continues = ? and agent = ?').all(id, 'claude-code').map((r) => r.id)).filter((id) => !seen.has(id) && seen.add(id));
        for (const id of after) for (const c of conversationsOf(id)) reached.add(c);
        level = after;
    }

    return reached.size === 1 ? [...reached][0] : null;
}

/** A session as the lists give it (SessionItem in serve.mjs). */
function sessionItem(row, cat) {
    return {
        id: row.id, agent: row.agent, agent_name: agentName(row.agent),
        ...sessionNames(row),
        // Beside files_changed (in its folders: withCounts), the files it changed outside them, counted at its reading.
        files_outside: row.files_outside ?? 0,
        project: row.project ? cat.projects.get(row.project) ?? { key: row.project, name: null, root: null, here: false } : null, cwd: row.cwd ?? null,
        started_at: iso(row.started_at), ended_at: iso(row.ended_at), at: iso(row.ended_at ?? row.started_at ?? row.source_mtime), turns: row.turns,
        prompts: row.prompts ?? 0, messages: row.messages ?? 0,
        task: row.task ? { id: row.task, title: visible(cat.tasks.get(row.task) ?? null) } : null, task_link: row.task_link ?? null,
        doubt: row.maybe_task ? { task: row.maybe_task, title: visible(cat.tasks.get(row.maybe_task) ?? null), score: row.task_score } : null,
        started_by: startedBy(row), children: row.children ?? 0, subagents: row.subagents ?? 0,
        // Sent to the site from this computer: when, the draft's link, and its Build as the site last said (serve-builds.mjs).
        sent: cat.sent ? sentSession(cat.sent, row.id) : null,
    };
}

/** StartedBy in serve.mjs: who started the session, from a row with parent, parent_kind, parent_cursor, parent_named. */
function startedBy(row) {
    if (!row.parent_kind) return null;
    // The parent's title, a line break, its first prompt (the same title its own SessionItem has).
    const named = String(row.parent_named ?? '');
    const cut = named.indexOf('\n');
    const title = cut < 0 ? named : named.slice(0, cut);
    const prompt = cut < 0 ? '' : named.slice(cut + 1);

    return { kind: row.parent_kind, id: row.parent ?? null, title: row.parent ? visible(title || firstPromptLine(prompt)) || null : null, cursor: row.parent ? row.parent_cursor ?? null : null };
}

const TASK = `select t.id, t.project, t.title, t.created_at, t.updated_at, count(s.id) as sessions, group_concat(distinct s.agent) as agents,
    sum(s.maybe_task is not null) as doubts from tasks t join sessions s on s.task = t.id`;

/** A task as the lists give it (TaskItem in serve.mjs). */
function taskItem(row, cat) {
    return {
        id: row.id, title: visible(row.title) || 'Untitled task', project: row.project ? cat.projects.get(row.project) ?? null : null,
        created_at: iso(row.created_at), updated_at: iso(row.updated_at), sessions: row.sessions, agents: String(row.agents ?? '').split(',').filter(Boolean), doubts: row.doubts ?? 0,
    };
}

const taskRow = (db, id) => db.query(`${TASK} where t.id = ? group by t.id`).get(id);
const recent = (db, task, cat, n = 3) => db.query(`select ${SESSION} from sessions where task = ? order by ${AT} desc, id limit ?`).all(task, n).map((r) => sessionItem(r, cat));

/** A project key the app passed: one the index has, or -32602. */
function projectKey(p, cat) {
    const key = string(p, 'project', { max: 200 });
    if (key !== null && !cat.projects.has(key)) throw new RpcError(-32602, `The index has no project "${key}": take its key from sessions.projects.`);
    return key;
}

/** The doubtful grouping of a session, for the Tasks screen (Doubt in serve.mjs). */
function doubtOf(db, row, cat) {
    const here = taskRow(db, row.task);
    const there = taskRow(db, row.maybe_task);

    return {
        session: sessionItem(row, cat), task: here ? taskItem(here, cat) : null,
        candidate: there ? { ...taskItem(there, cat), recent: recent(db, there.id, cat) } : null, score: row.task_score,
    };
}

/**
 * The grouping made again with the person's answers as they now are (tasks.decide, tasks.withdraw), at once, on a
 * connection of its own: the held one ($db) then sees the change (data_version). {session, task, regrouped} for $session.
 */
async function regroup(s, db, memory, session) {
    let regrouped = true;
    const { db: writer } = await openStore(dbPath(s.home));
    try {
        groupTasks(writer, undefined, { choices: taskChoices(memory) });
    } catch (e) {
        // The index is busy (a run writes it): the answers are kept, and that run's grouping applies them.
        if (!/busy|locked/i.test(String(e?.message ?? e))) throw e;
        regrouped = false;
    } finally {
        writer.close();
    }
    const cat = await catalog(s, db);
    const now = db.query(`select ${SESSION} from sessions where id = ?`).get(session);
    const where = now?.task ? taskRow(db, now.task) : null;

    return { session: now ? sessionItem(now, cat) : null, task: where ? taskItem(where, cat) : null, regrouped };
}

/* ── Index runs: processes of their own, watched ── */

/** The run the index state file describes, as the app gets it (Run in serve.mjs). */
export function runView(home) {
    const st = engine.indexState(home);

    return st ? viewOf(st) : null;
}

/** A run's state (the state file's, or its end as the index noted it: store.mjs, ranOf) as the app gets it. */
function viewOf(st) {
    const going = st.status === 'running' || st.status === 'listing';

    return {
        status: going && !(st.pid && engine.alive(st.pid)) ? 'stopped' : st.status, pid: st.pid ?? null, scope: st.scope ?? (st.total === 1 ? 'sessions' : 'all'), rebuild: Boolean(st.rebuild),
        started_at: iso(st.started_at), finished_at: iso(st.finished_at), total: st.total ?? 0, done: st.done ?? 0, indexed: st.indexed ?? 0, failed: st.failed ?? 0,
        recounted: st.recounted ?? 0, removed: st.removed ?? 0, error: st.error ?? st.last_error ?? null, upgrade: st.upgrade ?? null,
        failures: { disk_full: 0, locked: 0, other: 0, ...st.failures }, error_kind: st.error_kind ?? null, state_unwritten: st.state_unwritten ?? null,
    };
}
const going = (run) => run && (run.status === 'running' || run.status === 'listing');

/**
 * Whether a run of this server's is on its way: started and not yet writing its state (starting), or reading. Such a run
 * applies a keeping time set meanwhile itself (index.mjs, indexAll: at its start when it reads the setting after it was
 * set, else at its end), so storage.keep leaves it to it rather than race it for the index.
 */
export function runUnderway(s) {
    const child = s.watch?.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return false;

    return Boolean(starting(s)) || going(runView(s.home));
}

/** The run this server started, while its process has not written its state yet (it waits for the lock, or loads). */
function starting(s) {
    const child = s.watch?.child;
    if (!child || s.watch.own || child.exitCode !== null || child.signalCode !== null || engine.indexState(s.home)?.pid === child.pid) return null;

    return { status: 'starting', pid: child.pid ?? null, scope: 'all', rebuild: child.rebuild, started_at: iso(child.startedAt), finished_at: null, total: 0, done: 0, indexed: 0, failed: 0, recounted: 0, error: null, upgrade: child.upgrade ?? null, failures: { disk_full: 0, locked: 0, other: 0 }, error_kind: null, state_unwritten: null };
}

/**
 * `keepplain <args>` as a process of its own, as the agents' hooks start one: it outlives this server ($detached), and
 * then gets none of its handles (lib/detached.mjs: on Windows it held the app window's socket after the window closed).
 */
export function program(s, args, { detached }) {
    const [command, argv] = selfCommand(args);
    if (detached) return startDetached(command, argv, s.env);

    return spawn(command, argv, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: s.env });
}

/**
 * Watches the index's state file while a run goes on, and tells the app: index.progress when what it did changed (at
 * most every WATCH_MS), index.finished once it ended. $started: the process this server started, whose end is also
 * noticed when it never got to write the state (another run held the index for longer than it waited).
 */
export function watchRuns(s, started = null) {
    const w = (s.watch ??= { timer: null, last: null, child: null, own: null });
    if (started) Object.assign(w, { child: started, own: null });
    if (w.timer) return;
    const progress = (run) => {
        const key = `${run.pid}:${run.status}:${run.done}:${run.indexed}:${run.failed}:${run.total}`;
        if (key === w.last) return;
        w.last = key;
        s.notify('index.progress', { run });
    };
    const finish = (run, pid = run?.pid) => {
        // What was counted as waiting before the run is not what waits after it: counted again on request.
        s.lastCount = null;
        clearInterval(w.timer);
        s.watch = null;
        const later = s.prunedLater;
        s.prunedLater = false;
        // With what the index holds now, from the index itself (sessions a run could not write, and why): told even when
        // the run's state file was not (a full disk). So is the run's end, when the state file has not its last word
        // (its end not written there: the run noted it in the index too).
        heldIndex(s)
            .then(async (db) => {
                const said = run?.pid === pid && (run?.status === 'done' || run?.status === 'failed');
                const ran = !said && pid && db ? ranOf(db, pid) : null;
                return [ran ? viewOf(ran) : run, await indexState(s, db), db];
            })
            .catch(() => [run, null, null])
            .then(async ([run, index, db]) => {
                s.notify('index.finished', { run, index });
                // The index an update emptied while another run went (an older version's, which stopped at it: it is a
                // newer version's now): read again now, not at the next opening (changed 30.11.2026: it stayed empty).
                if (db) await readAgainAfterUpdate(s, db).catch(() => null);
                // A keeping time set while it went (storage.keep left it to the run, or answered busy): a run that got to
                // its end applied it there. One that did not (it waited in vain, or failed) did not: the time is applied
                // now, on its own.
                if (!later) return;
                if (run?.status === 'done') s.notify('storage.pruned', { removed: run?.removed ?? 0, keep_days: keepDays(s.home), by_run: true });
                else s.pruneNow?.();
            });
    };
    const tick = () => {
        const run = runView(s.home);
        if (w.child) {
            if (run?.pid === w.child.pid) w.own = run;
            const ended = w.child.exitCode !== null || w.child.signalCode !== null;
            if (!ended) {
                // Ours, as it goes; until it writes its state (another run's lock it waits for) nothing is said.
                if (going(w.own) && run?.pid === w.child.pid) progress(run);
                return;
            }
            const ok = w.child.exitCode === 0;
            // Its own last word; or, when a later run wrote over it meanwhile, what it was last seen doing. Ended without
            // a word: it waited for another run in vain (busy), or failed before it began. On Windows, started through the
            // shell (lib/detached.mjs), its exit code is not known: ended without a word is told busy.
            if (w.own) return finish(run?.pid === w.child.pid ? run : { ...w.own, status: ok ? 'done' : 'failed' }, w.child.pid);
            return finish({ ...(run ?? {}), status: ok ? 'busy' : 'failed', pid: w.child.pid }, w.child.pid);
        }
        // A run this server did not start (the app's earlier server, the terminal): followed while it goes.
        if (going(run)) return progress(run);
        if (w.last !== null) return finish(run);
        clearInterval(w.timer);
        s.watch = null;
    };
    w.timer = setInterval(tick, WATCH_MS);
    w.timer.unref?.();
}

export function stopWatching(s) {
    if (s.watch?.timer) clearInterval(s.watch.timer);
    s.watch = null;
}

/** The count of what waits, in a process of its own: index.counted when it is done. */
function count(s) {
    if (s.counting) return false;
    const child = program(s, ['index', 'pending', '--json'], { detached: false });
    s.counting = child;
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.on('close', (code) => {
        s.counting = null;
        const line = out.trim().split('\n').pop();
        let counted = null;
        try {
            counted = code === 0 ? JSON.parse(line) : null;
        } catch {
            // said nothing readable
        }
        if (counted) s.lastCount = { found: counted.found, indexed: counted.indexed, waiting: counted.waiting, new: counted.new, changed: counted.changed, agents: counted.agents, ms: counted.ms, at: iso(Date.now()) };
        s.notify('index.counted', counted ? { count: s.lastCount } : { count: null, error: `keepplain index pending stopped (${code}).` });
    });
    child.on('error', () => { s.counting = null; });

    return true;
}

/** The agents' servers made to follow the switch, one process at a time; the last switch wins. index.refreshed after. */
function refreshAgents(s) {
    if (s.refreshing) {
        s.refreshAgain = true;
        return;
    }
    const child = program(s, ['index', 'refresh', '--json'], { detached: false });
    s.refreshing = child;
    child.stdout.resume();
    const done = (code) => {
        if (s.refreshing !== child) return;
        s.refreshing = null;
        if (s.refreshAgain) {
            s.refreshAgain = false;
            refreshAgents(s);
            return;
        }
        s.notify('index.refreshed', { enabled: localOn(s.home), ok: code === 0 });
    };
    child.on('close', done);
    child.on('error', () => done(-1));
}

/* ── The methods ── */

export const INDEX_METHODS = {
    'search.query': {
        run: async (s, p) => {
            const t0 = performance.now();
            const db = await index(s);
            const cat = await catalog(s, db);
            const query = typeof p.query === 'string' ? p.query.slice(0, 500) : p.query === undefined || p.query === null ? '' : null;
            if (query === null) throw new RpcError(-32602, 'query is the text the person typed.');
            const project = projectKey(p, cat);
            const scope = p.scope ?? (project ? 'project' : 'all');
            if (!['project', 'all'].includes(scope)) throw new RpcError(-32602, 'scope is "project" (the project given) or "all".');
            if (scope === 'project' && !project) throw new RpcError(-32602, 'scope "project" needs project: the key of one of sessions.projects.');
            const paths = p.paths === undefined || p.paths === null ? [] : p.paths;
            if (!Array.isArray(paths) || paths.length > 20 || paths.some((x) => typeof x !== 'string' || !x || x.length > 500)) throw new RpcError(-32602, 'paths is a list of up to 20 file paths: from the repository, its last parts or a file name.');
            const commit = string(p, 'commit', { max: 40 });
            if (commit !== null && !/^[0-9a-f]{7,40}$/i.test(commit)) throw new RpcError(-32602, 'commit is a commit sha: 7 to 40 hex characters.');
            const task = string(p, 'task', { max: 200 });
            const limit = integer(p, 'limit', { min: 1, max: 10, fallback: 10 });
            const cursor = integer(p, 'cursor', { min: 0, max: 10000, fallback: 0 });
            if (!query.trim() && !paths.length && !commit && !project && !task) throw new RpcError(-32602, 'Give a query, paths or a commit; or a project or a task to list its tasks.');
            // A commit without its trailers: its repository says which sessions made it, when it is on this computer.
            let facts = {};
            if (commit) {
                const root = project ? cat.projects.get(project)?.root : null;
                if (root && existsSync(root)) facts = engine.commitFacts(commit, root);
            }
            const args = {
                query, project_key: project ?? undefined, scope, task_id: task ?? undefined, paths, commit: commit ?? undefined, limit, cursor: String(cursor),
                ...(facts.agent_sessions?.length ? { agent_sessions: facts.agent_sessions } : {}), ...(facts.subject ? { subject: facts.subject } : {}),
            };
            const found = engine.search(db, args, { memory: await s.memory(), cwd: null, show: visible });
            const at = db.query(`select agent, ${AT} as at, parent, parent_kind, parent_cursor, (select coalesce(p.title, '') || char(10) || coalesce(p.first_prompt, '') from sessions p where p.id = sessions.parent) as parent_named from sessions where id = ?`);
            // A session as the answer names it, on a card and beside a file it changed: one rule for both.
            const named = (id, title) => {
                const row = at.get(id);
                return { session_id: id, title, agent: row?.agent ?? null, agent_name: row ? agentName(row.agent) : null, at: iso(row?.at), started_by: row ? startedBy(row) : null };
            };
            const filesFound = found.paths?.map((q) => ({ ...q, files: q.files.map((f) => ({ ...f, sessions: f.sessions.map(({ session_id: id, title, agent: _agent, ...rest }) => ({ ...named(id, title), ...rest })) })) }));
            const tasks = found.tasks.map((t) => ({
                id: t.id, title: t.title, project: t.project_id ? cat.projects.get(t.project_id) ?? null : null, updated_at: t.updated_at, agent: t.agent, agent_name: t.agent ? agentName(t.agent) : null,
                matched_sessions: (t.matched_sessions ?? []).map(({ session_id: id, title, in: where, excerpt, change, rejected, superseded, note }) => {
                    return {
                        ...named(id, title), in: where,
                        ...(excerpt ? { excerpt } : {}), ...(change ? { change } : {}), ...(rejected ? { rejected } : {}), ...(superseded ? { superseded } : {}), ...(note ? { note } : {}),
                    };
                }),
            }));

            return {
                status: found.status, tasks, ...(found.words_matched ? { words_matched: found.words_matched } : {}), ...(filesFound ? { paths: filesFound } : {}),
                next_cursor: found.next_cursor === null ? null : Number(found.next_cursor), scope: found.scope, ms: Math.round(performance.now() - t0),
            };
        },
    },

    'sessions.projects': {
        run: async (s) => {
            const db = await index(s);
            const cat = await catalog(s, db);
            const rows = db.query(`select project, count(*) as sessions, count(distinct task) as tasks, max(${AT}) as at from sessions where project is not null group by project order by at desc`).all();

            return { projects: rows.map((r) => ({ ...cat.projects.get(r.project), sessions: r.sessions, tasks: r.tasks, last_at: iso(r.at) })) };
        },
    },

    'sessions.list': {
        run: async (s, p) => {
            const db = await index(s);
            const cat = await catalog(s, db);
            const where = [];
            const binds = [];
            const project = projectKey(p, cat);
            if (project) {
                where.push('project = ?');
                binds.push(project);
            }
            if (p.agent !== undefined) {
                const agents = [p.agent].flat();
                if (!agents.length || agents.some((a) => typeof a !== 'string' || !a)) throw new RpcError(-32602, 'agent is an agent\'s id (claude-code, codex, cursor, pi, ...) or a list of them.');
                where.push(`agent in (${agents.map(() => '?').join(',')})`);
                binds.push(...agents);
            }
            const since = time(p, 'since');
            const until = time(p, 'until');
            if (since !== null) {
                where.push(`${AT} >= ?`);
                binds.push(since);
            }
            if (until !== null) {
                where.push(`${AT} < ?`);
                binds.push(until);
            }
            const task = string(p, 'task');
            if (task) {
                where.push('task = ?');
                binds.push(task);
            }
            const { limit, offset } = page(p);
            if (p.tree !== undefined && typeof p.tree !== 'boolean') throw new RpcError(-32602, 'tree is true (each session under the one that started it) or false.');
            const sort = p.sort ?? 'active';
            if (!Object.hasOwn(SORTS, sort)) throw new RpcError(-32602, `sort is ${Object.keys(SORTS).join(', ')}.`);
            // As long as sessions.find takes (string: 200); an empty one or spaces is none.
            if (p.query !== undefined && p.query !== null && (typeof p.query !== 'string' || p.query.length > 200)) throw new RpcError(-32602, 'query is a text to look for, of at most 200 characters.');
            const query = typeof p.query === 'string' && p.query.trim() ? p.query.trim().toLocaleLowerCase() : null;
            const sql = where.length ? `where ${where.join(' and ')}` : '';
            // The query compared in JavaScript, any case of any letters (SQLite's lower() knows only Latin's).
            const match = query ? (row) => holds(row, cat, query) : null;
            if (p.tree) {
                const trees = sessionTrees(db, cat, sql, binds, { limit, offset, key: SORTS[sort], match });
                return { ...trees, sessions: withCounts(db, trees.sessions) };
            }
            const total = db.query(`select count(*) as n from sessions ${sql}`).get(...binds).n;
            const order = `order by ${SORTS[sort]} desc, ${AT} desc, id`;
            let rows;
            let found = total;
            if (match) {
                const took = db.query(`select id, title, first_prompt, first_from, prompt_title, parent_kind, task, project from sessions ${sql} ${order}`).all(...binds).filter(match);
                found = took.length;
                const ids = took.slice(offset, offset + limit).map((r) => r.id);
                const byId = new Map(ids.length ? db.query(`select ${SESSION} from sessions where id in (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => [r.id, r]) : []);
                rows = ids.map((id) => byId.get(id));
            } else {
                rows = db.query(`select ${SESSION} from sessions ${sql} ${order} limit ? offset ?`).all(...binds, limit, offset);
            }

            return { sessions: withCounts(db, rows.map((r) => sessionItem(r, cat))), total, found };
        },
    },

    'sessions.get': {
        run: async (s, p) => {
            const id = string(p, 'id', { required: true });
            const db = await index(s);
            const cat = await catalog(s, db);
            const row = db.query(`select ${SESSION}, path, continues, fork_of, redacted, home_paths, sub_stats from sessions where id = ?`).get(id);
            if (!row) throw new RpcError(-32002, `There is no session ${id} in the index.`, { id });
            const turns = engine.turnsOf(db, id);
            // The viewer's head and list of prompts, over the whole session (viewer.mjs: the site's transcriptHtml.ts): the
            // person's prompts numbered, and where they came the messages other sessions sent, numbered apart, by whose.
            // With subagents, its calls and files are the whole session's (sub_stats, counted when it was read). A prompt is
            // shown by what it is about (titles.mjs, promptLine: the person's words, not a reply's comment and quote nor
            // Codex's frame; changed 1.12.2026, its first line was shown); a message by its first line, the sender's words.
            const counted = { ...transcriptStats(turns), ...(row.sub_stats ? JSON.parse(row.sub_stats) : {}) };
            const stats = { ...counted, started_at: iso(counted.started_at), ended_at: iso(counted.ended_at) };
            const prompts = [];
            let [n, m] = [0, 0];
            turns.forEach((t, cursor) => {
                if (isPrompt(t)) prompts.push({ kind: 'prompt', cursor, n: ++n, text: gist(promptLine(t.text), 90) });
                else if (isMessage(t)) prompts.push({ kind: 'message', cursor, m: ++m, from: visible(t.origin.name ?? '') || null, text: gist(t.text, 90) });
            });

            // Who started it and whom it started (children.mjs): the parent as the lists give it, the children in the order
            // they were started, each with its turn here that did (cursor, null when no turn says).
            const parent = row.parent ? db.query(`select ${SESSION} from sessions where id = ?`).get(row.parent) : null;
            const children = db.query(`select ${SESSION} from sessions where parent = ? order by coalesce(started_at, source_mtime), id`).all(id)
                .map((r) => ({ ...sessionItem(r, cat), cursor: r.parent_cursor ?? null }));
            // The sessions that go on from this one: those that continue it (resume) and those forked from it.
            const continuedBy = db.query(`select ${SESSION}, continues, fork_of from sessions where continues = ? or fork_of = ? order by coalesce(started_at, source_mtime), id`).all(id, id)
                .map((r) => ({ ...sessionItem(r, cat), how: r.continues === id ? 'continues' : 'fork' }));

            return {
                // Whether its agent still has its file, to go on with it there (sourcePresent), and the conversation of the agent's
                // app it is seen in or where it was begun (appConversation, startedIn): asked now, ids only, no path.
                session: { ...sessionItem(row, cat), continues: row.continues ?? null, fork_of: row.fork_of ?? null, source_present: sourcePresent(row, s.env),
                    app_conversation: appConversation(db, row, s.env), started_in: startedIn(row, s.env) },
                stats, redacted: { values: row.redacted ?? 0, home_paths: row.home_paths ?? 0 }, prompts, total: turns.length,
                parent: parent ? sessionItem(parent, cat) : null, children, continued_by: continuedBy,
                // Its tokens as stats.usage counts them, and the part its subagents spent (no price: stats.usage has it).
                tokens: db.query('select coalesce(sum(input + output + cache_read + cache_write), 0) as t, coalesce(sum(case when subagent = 1 then input + output + cache_read + cache_write else 0 end), 0) as sub from usage where session = ?').all(id).map((r) => ({ total: r.t, subagents: r.sub }))[0],
                // Its subagents and workflow runs, heads only (their turns: sessions.subagent), for the viewer's Subagents.
                ...subagentHeads(s, db, id),
            };
        },
    },

    'sessions.subagent': {
        run: async (s, p) => {
            const id = string(p, 'id', { required: true });
            const agent = string(p, 'agent', { required: true, max: 64 });
            const db = await index(s);
            if (!db.query('select 1 from sessions where id = ?').get(id)) throw new RpcError(-32002, `There is no session ${id} in the index.`, { id });
            const sub = engine.subagentOf(db, id, agent);
            if (!sub || sub.kind !== 'subagent') throw new RpcError(-32002, `Session ${id} has no subagent ${agent} in the index.`, { id, agent });
            const part = pageTurns(sub.turns, p, { numbered: false });

            // Its whole task and report: the head in sessions.get has their first lines only (subagentHeads).
            return { session_id: id, agent, cursor: sub.cursor, task: sub.head.task ?? null, report: sub.head.report ?? null, ...part };
        },
    },

    'sessions.turns': {
        run: async (s, p) => {
            const id = string(p, 'id', { required: true });
            const db = await index(s);
            if (!db.query('select 1 from sessions where id = ?').get(id)) throw new RpcError(-32002, `There is no session ${id} in the index.`, { id });
            if (p.kind !== undefined && p.kind !== null && p.kind !== 'prompt') throw new RpcError(-32602, 'kind is prompt (the person\'s prompts alone, whole), or none for every turn.');
            const turns = engine.turnsOf(db, id);

            return { session_id: id, ...(p.kind === 'prompt' ? pagePrompts(turns, p) : pageTurns(turns, p, { numbered: true })) };
        },
    },

    'sessions.find': {
        run: async (s, p) => {
            const id = string(p, 'id', { required: true });
            const query = string(p, 'query', { required: true });
            const limit = integer(p, 'limit', { min: 1, max: LIST_MAX, fallback: FIND_LIMIT });
            const from = integer(p, 'cursor', { fallback: 0 });
            const db = await sessionIndex(s, id);
            // Any case of any letters (SQLite's lower knows Latin only): a pattern of the text as it is, without case.
            const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
            const items = [];
            let [total, next] = [0, null];
            engine.turnsOf(db, id).forEach((t, cursor) => {
                const text = String(t.text ?? '');
                const m = pattern.exec(text);
                if (!m) return;
                total++;
                if (cursor < from) return;
                if (items.length >= limit) {
                    next ??= cursor;
                    return;
                }
                items.push({ cursor, in: placeOf(t), offset: m.index, ...excerpt(text, m.index, m[0].length), ...(t.rewound ? { rewound: true } : {}) });
            });

            return { session_id: id, total, items, next_cursor: next };
        },
    },

    'sessions.calls': {
        run: async (s, p) => {
            const id = string(p, 'id', { required: true });
            const limit = integer(p, 'limit', { min: 1, max: LIST_MAX, fallback: LIST_LIMIT });
            const from = integer(p, 'cursor', { fallback: 0 });
            if (p.failed !== undefined && p.failed !== null && typeof p.failed !== 'boolean') throw new RpcError(-32602, 'failed is true (the failed calls alone) or false.');
            const db = await sessionIndex(s, id);
            const items = [];
            let [calls, failed, next] = [0, 0, null];
            for (const { cursor, t, result } of callsOf(engine.turnsOf(db, id))) {
                const bad = Boolean(result?.t.flags?.includes('tool_error'));
                calls++;
                if (bad) failed++;
                if ((p.failed === true && !bad) || cursor < from) continue;
                if (items.length >= limit) {
                    next ??= cursor;
                    continue;
                }
                items.push({
                    cursor, tool: visible(String(t.call)), summary: callSummary(t), failed: bad, at: iso(t.at),
                    result_cursor: result?.cursor ?? null, output_head: result ? head(result.t.text, OUTPUT_HEAD) : null,
                    ...(t.flags?.includes('no_output') ? { no_output: true } : {}), ...(t.rewound ? { rewound: true } : {}),
                });
            }

            return { session_id: id, calls, failed, items, next_cursor: next };
        },
    },

    'sessions.changes': {
        run: async (s, p) => {
            const id = string(p, 'id', { required: true });
            const { limit, offset } = page(p);
            const db = await sessionIndex(s, id);
            const all = fileChanges(db, id);
            const items = [];
            let chars = 0;
            for (let k = offset; k < all.length && items.length < limit && (items.length === 0 || chars < TURNS_CHARS); k++) {
                // A diff as the index keeps it: lib/slim.mjs cuts one at 300 lines and 20,000 characters (truncated).
                const item = all[k];
                chars += item.diff?.length ?? 0;
                items.push(item);
            }
            const end = offset + items.length;

            return { session_id: id, total: all.length, changes: items, next_offset: end < all.length ? end : null };
        },
    },

    'tasks.list': {
        run: async (s, p) => {
            const db = await index(s);
            const cat = await catalog(s, db);
            const project = projectKey(p, cat);
            const { limit, offset } = page(p);
            const sql = project ? 'where t.project = ?' : '';
            const binds = project ? [project] : [];
            const total = db.query(`select count(*) as n from tasks t ${sql}`).get(...binds).n;
            const rows = db.query(`${TASK} ${sql} group by t.id order by t.updated_at desc, t.id limit ? offset ?`).all(...binds, limit, offset);

            return { tasks: rows.map((r) => ({ ...taskItem(r, cat), recent: recent(db, r.id, cat) })), total };
        },
    },

    'tasks.get': {
        run: async (s, p) => {
            const id = string(p, 'id', { required: true });
            const db = await index(s);
            const cat = await catalog(s, db);
            const row = taskRow(db, id);
            if (!row) throw new RpcError(-32002, `There is no task ${id} in the index.`, { id });
            const sessions = db.query(`select ${SESSION} from sessions where task = ? order by ${AT} desc, id`).all(id);
            const asked = db.query(`select ${SESSION} from sessions where maybe_task is not null and (task = ? or maybe_task = ?) order by ${AT} desc, id`).all(id, id);

            return { task: taskItem(row, cat), sessions: sessions.map((r) => sessionItem(r, cat)), doubts: asked.map((r) => doubtOf(db, r, cat)) };
        },
    },

    'tasks.doubts': {
        run: async (s, p) => {
            const db = await index(s);
            const cat = await catalog(s, db);
            const project = projectKey(p, cat);
            const { limit, offset } = page(p);
            const sql = `where maybe_task is not null${project ? ' and project = ?' : ''}`;
            const binds = project ? [project] : [];
            const total = db.query(`select count(*) as n from sessions ${sql}`).get(...binds).n;
            const rows = db.query(`select ${SESSION} from sessions ${sql} order by ${AT} desc, id limit ? offset ?`).all(...binds, limit, offset);

            return { doubts: rows.map((r) => doubtOf(db, r, cat)), total };
        },
    },

    'tasks.decide': {
        decision: true,
        run: async (s, p) => {
            const session = string(p, 'session', { required: true });
            const task = string(p, 'task', { required: true });
            if (typeof p.same !== 'boolean') throw new RpcError(-32602, 'same is true (the session is part of the task) or false (it is not).');
            const db = await index(s);
            const row = db.query(`select ${SESSION} from sessions where id = ?`).get(session);
            if (!row) throw new RpcError(-32002, `There is no session ${session} in the index.`, { id: session });
            const memory = await s.memory({ write: true });
            const before = taskChoices(memory).get(session);
            // What the person can answer: the task the grouping asked about, or one they answered about already (to undo).
            if (row.maybe_task !== task && before?.task !== task) {
                throw new RpcError(-32004, `Session ${session} is not asked about task ${task}.`, { why: 'not_asked', session: sessionItem(row, await catalog(s, db)) });
            }
            chooseTask(memory, { session, task, same: p.same, way: WAY });

            return regroup(s, db, memory, session);
        },
    },

    'tasks.withdraw': {
        decision: true,
        run: async (s, p) => {
            const session = string(p, 'session', { required: true });
            const task = string(p, 'task', { required: true });
            const db = await index(s);
            const row = db.query(`select ${SESSION} from sessions where id = ?`).get(session);
            if (!row) throw new RpcError(-32002, `There is no session ${session} in the index.`, { id: session });
            const memory = await s.memory({ write: true });
            if (!withdrawChoice(memory, { session, task })) {
                const other = taskChoices(memory).get(session);
                throw new RpcError(-32004, other
                    ? `Session ${session} was answered about task ${other.task}, not ${task}: nothing was taken back.`
                    : `Session ${session} has no answer about task ${task} to take back.`, { why: 'not_answered', session: sessionItem(row, await catalog(s, db)) });
            }

            return regroup(s, db, memory, session);
        },
    },

    'index.status': {
        run: async (s) => {
            const file = dbPath(s.home);
            // A store a newer version of KeepPlain wrote: told (newer), the index not read as this one's.
            await load();
            const newer = await engine.newerStore(s.home);
            const db = newer?.store === 'local.db' ? null : await heldIndex(s);
            const counts = db
                ? db.query('select (select count(*) from sessions) as sessions, (select count(*) from tasks) as tasks, (select count(*) from sessions where maybe_task is not null) as doubts').get()
                : { sessions: 0, tasks: 0, doubts: 0 };
            const agents = db ? db.query('select agent, count(*) as n from sessions group by agent order by n desc').all().map((r) => ({ agent: r.agent, agent_name: agentName(r.agent), sessions: r.n })) : [];
            const bytes = ['', '-wal', '-shm'].reduce((n, suffix) => n + (statSync(`${file}${suffix}`, { throwIfNoEntry: false })?.size ?? 0), 0);
            // After an update emptied the index: the run that reads it again, started now if none goes (a run stopped half
            // way is started again: it goes on where it stopped).
            const upgrade = db ? await readAgainAfterUpdate(s, db) : null;
            const run = starting(s) ?? runView(s.home);
            if (going(run)) watchRuns(s);

            return { enabled: localOn(s.home), built: Boolean(db), ...counts, agents, bytes, run, index: await indexState(s, db), waiting: s.lastCount ?? null, counting: Boolean(s.counting), upgrade, newer };
        },
    },

    'index.enable': {
        decision: true,
        run: async (s, p) => {
            if (typeof p.on !== 'boolean') throw new RpcError(-32602, 'on is true (the agents keep the index up to date) or false.');
            // The setting now; the agents' servers follow in a process of its own (index.refreshed).
            const enabled = await setLocal(p.on, { home: s.home });
            refreshAgents(s);

            return { enabled };
        },
    },

    'index.run': {
        run: async (s, p) => {
            if (p.rebuild !== undefined && typeof p.rebuild !== 'boolean') throw new RpcError(-32602, 'rebuild is true (read every session again) or false.');
            await load();
            // Not over a newer version's stores (-32008): the run would stop at once, and a rebuild must not start.
            const newer = await engine.newerStore(s.home);
            if (newer) throw new NewerStore(newer.store, newer.schema, newer.reads);
            const now = starting(s) ?? runView(s.home);
            if (going(now) || now?.status === 'starting') {
                watchRuns(s);
                return { started: false, run: now };
            }
            const child = startRun(s, { rebuild: Boolean(p.rebuild) });
            // A run that never began is no run started: why, not started true with no run (the app's check, finding 9).
            if (!child.pid) throw new RpcError(-32603, `The index run could not be started: ${child.error ?? 'the program gave no process.'}`, { why: 'not_started' });

            return { started: true, run: starting(s) };
        },
    },

    'index.count': {
        run: async (s) => ({ started: count(s) }),
    },
};

/**
 * sessions.list {tree: true}: the sessions the filters take ($sql, $binds), each under the one that started it (Tree in
 * serve.mjs). A page is of trees, never cutting one: those the filters take in a tree come with it, and the sessions
 * above them up to its top (matched false), whatever the filters say of those. The trees by their latest session the
 * filters take, newest first; within a tree, the children in the order they were started.
 */
function sessionTrees(db, cat, sql, binds, { limit, offset, key = AT, match = null }) {
    const trees = new Map();
    for (const m of db.query(`select id, coalesce(root, id) as root, title, first_prompt, first_from, prompt_title, parent_kind, task, project from sessions ${sql}`).all(...binds)) {
        if (match && !match(m)) continue;
        const t = trees.get(m.root) ?? { root: m.root, ids: new Set() };
        t.ids.add(m.id);
        trees.set(m.root, t);
    }
    // Each tree by its root's own key (changed 1.12.2026: by its newest session's activity, whatever the order asked).
    const heads = [...trees.keys()];
    const keys = new Map();
    for (let i = 0; i < heads.length; i += 500) {
        const part = heads.slice(i, i + 500);
        for (const r of db.query(`select id, ${key} as k, ${AT} as at from sessions where id in (${part.map(() => '?').join(',')})`).all(...part)) keys.set(r.id, [r.k ?? 0, r.at ?? 0]);
    }
    const [k, at] = [(t) => keys.get(t.root)?.[0] ?? 0, (t) => keys.get(t.root)?.[1] ?? 0];
    const order = [...trees.values()].sort((a, b) => k(b) - k(a) || at(b) - at(a) || (a.root < b.root ? -1 : 1));
    const part = order.slice(offset, offset + limit);
    const found = [...trees.values()].reduce((n, t) => n + t.ids.size, 0);
    if (!part.length) return { sessions: [], total: order.length, found };
    const roots = part.map((t) => t.root);
    const marks = roots.map(() => '?').join(',');
    const rows = db.query(`select ${SESSION} from sessions where root in (${marks}) or (root is null and id in (${marks})) order by coalesce(started_at, source_mtime), id`).all(...roots, ...roots);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const shown = new Map();
    for (const t of part) {
        for (const id of t.ids) {
            for (let at = id, n = 0; at && byId.has(at) && !shown.has(at) && n < 1000; at = byId.get(at).parent, n++) shown.set(at, t);
        }
    }
    const items = new Map();
    for (const r of rows) if (shown.has(r.id)) items.set(r.id, { ...sessionItem(r, cat), matched: shown.get(r.id).ids.has(r.id), nested: [] });
    const tops = new Map();
    for (const r of rows) {
        const item = items.get(r.id);
        if (!item) continue;
        const above = r.parent && shown.get(r.parent) === shown.get(r.id) ? items.get(r.parent) : null;
        if (above) above.nested.push(item);
        else tops.set(shown.get(r.id).root, item);
    }

    return { sessions: part.map((t) => tops.get(t.root)).filter(Boolean), total: order.length, found };
}

/**
 * A part of a session's turns: each as the index keeps it (TranscriptTurn, origin and pasted with it), with its place,
 * its prompt's number and its number among the messages other sessions sent.
 */
function answerTurns(turns, start, end, total, numbered) {
    let [n, m] = [0, 0];
    for (let i = 0; numbered && i < start; i++) {
        if (isPrompt(turns[i])) n++;
        else if (isMessage(turns[i])) m++;
    }
    const part = turns.slice(start, end).map((t, k) => ({ cursor: start + k, ...t, ...(!numbered ? {} : isPrompt(t) ? { prompt: ++n } : isMessage(t) ? { message: ++m } : {}) }));

    return { from: start, to: end, total, turns: part, next_cursor: end < total ? end : null, before: start > 0 ? start : null };
}

/**
 * A part of $turns as sessions.turns gives it ($p: cursor, before, limit): about limit turns, a run of tool turns never
 * cut (an answer never starts inside one), at most TURNS_CHARS of text. $numbered: the session's own, its prompts and
 * messages numbered; a subagent's turns are not (its task and its lead's messages are no prompts of the person's), and
 * they are cut at the limit inside a run too (but never between a call and its result): a subagent's conversation is
 * mostly one run of calls, and the app draws it whole from all its parts put together.
 */
function pageTurns(turns, p, { numbered }) {
    const limit = integer(p, 'limit', { min: 1, max: TURNS_MAX, fallback: TURNS_LIMIT });
    const total = turns.length;
    if (p.cursor !== undefined && p.before !== undefined) throw new RpcError(-32602, 'Give cursor (turns from it on) or before (turns before it), not both.');
    // The session's parts never cut a run of tool turns (the viewer draws it as one block); a subagent's, drawn whole from
    // all its parts put together, are cut at the limit, but never between a call and its result.
    const joined = numbered ? (i) => sameBlock(turns[i - 1], turns[i]) : (i) => turns[i]?.reply === true && turns[i - 1]?.role === 'tool';
    const back = (i) => {
        let at = i;
        for (let n = 0; at > 0 && joined(at) && n < TOOL_RUN_EXTRA; n++) at--;
        return at;
    };
    if (p.before !== undefined) {
        const end = Math.min(integer(p, 'before', { fallback: total }), total);
        return answerTurns(turns, back(Math.max(0, end - limit)), end, total, numbered);
    }
    const start = back(Math.min(integer(p, 'cursor', { fallback: 0 }), total));
    let end = start;
    let chars = 0;
    while (end < total) {
        const boundary = end === start || !joined(end);
        if (boundary && end - start >= limit) break;
        if (end - start >= limit + TOOL_RUN_EXTRA) break;
        if (chars >= TURNS_CHARS) break;
        chars += String(turns[end].text ?? '').length;
        end++;
    }

    return answerTurns(turns, start, end, total, numbered);
}

/**
 * The person's prompts of $turns as sessions.turns gives them with kind prompt ($p: cursor, limit): each whole, at its
 * place, numbered as the session's turns number them; those from cursor on, about limit of them, at most TURNS_CHARS of
 * text (one at least). next_cursor: the place of the next prompt, null after the last.
 */
function pagePrompts(turns, p) {
    if (p.before !== undefined) throw new RpcError(-32602, 'The prompts go by cursor: before is for every turn.');
    const limit = integer(p, 'limit', { min: 1, max: TURNS_MAX, fallback: TURNS_LIMIT });
    const from = integer(p, 'cursor', { fallback: 0 });
    const all = [];
    turns.forEach((t, cursor) => {
        if (isPrompt(t)) all.push({ cursor, ...t, prompt: all.length + 1 });
    });
    let k = all.findIndex((x) => x.cursor >= from);
    if (k < 0) k = all.length;
    const part = [];
    for (let chars = 0; k < all.length && part.length < limit && (part.length === 0 || chars < TURNS_CHARS); k++) {
        part.push(all[k]);
        chars += String(all[k].text ?? '').length;
    }

    return { total: all.length, turns: part, next_cursor: k < all.length ? all[k].cursor : null };
}

/** The index with session $id in it; else the error that there is none. */
async function sessionIndex(s, id) {
    const db = await index(s);
    if (!db.query('select 1 from sessions where id = ?').get(id)) throw new RpcError(-32002, `There is no session ${id} in the index.`, { id });

    return db;
}

/**
 * Where in the session a turn of sessions.find is, by who wrote it: the person (prompt: a stop and a version an edit
 * went back on too, that one marked rewound beside), another speaker (message: another session, a subagent's report,
 * the app, a scheduled task: lib/turns.mjs, origin), the agent's reply, its call, or what a tool gave back. Not by
 * isPrompt, which counts prompts and leaves those out.
 */
const placeOf = (t) => (t.role === 'user' ? (t.origin ? 'message' : 'prompt') : t.role === 'assistant' ? 'reply' : t.call ? 'call' : 'output');

/** Text $text, its runs of spaces and line ends one space, without what does not show. */
const flat = (text) => visible(text.replace(/\s+/g, ' '));

/**
 * The part of $text around a match at $at of $length characters, on one line: {excerpt, mark}, mark the match's start
 * and end in the excerpt; an ellipsis where the text goes on.
 */
function excerpt(text, at, length) {
    const start = Math.max(0, at - EXCERPT_BEFORE);
    const end = Math.min(text.length, at + length + EXCERPT_AFTER);
    const before = `${start > 0 ? '…' : ''}${flat(text.slice(start, at)).trimStart()}`;
    const match = flat(text.slice(at, at + length));

    return { excerpt: `${before}${match}${flat(text.slice(at + length, end)).trimEnd()}${end < text.length ? '…' : ''}`, mark: [before.length, before.length + match.length] };
}

/** The first $max characters of $text, an ellipsis where it goes on. */
const head = (text, max) => {
    const all = visible(String(text ?? ''));

    return all.length > max ? `${all.slice(0, max).trimEnd()}…` : all;
};

/**
 * The calls of $turns, each with its result as every view pairs them (lib/turns.mjs, pairCalls: a result by the id of
 * its call where the file has one, else the first call waiting in its run of tool turns; changed 1.12.2026: by order
 * only, so a quick Read made second got the Bash's output). A call whose result had nothing to read (no_output) has none.
 */
function callsOf(turns) {
    const resultOf = new Map([...pairCalls(turns)].map(([result, call]) => [call, result]));

    return turns.flatMap((t, cursor) => (t.call ? [{ cursor, t, result: resultOf.has(cursor) ? { cursor: resultOf.get(cursor), t: turns[resultOf.get(cursor)] } : null }] : []));
}

/** The input's field that says what a call was about, of the tools that have one, in this order. */
const ABOUT = ['file_path', 'path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'prompt', 'command', 'cmd'];

/**
 * What a call did, on one line (sessions.calls, summary): a shell call's command as typed (changes.mjs, shellCommand),
 * another's file, pattern, address or task from its input, else the input as it is.
 */
function callSummary(t) {
    const text = String(t.text ?? '');
    let about = null;
    if (isShellCall(t)) about = shellCommand(t);
    else {
        const brace = text.indexOf('{');
        try {
            const input = brace >= 0 ? JSON.parse(text.slice(brace)) : null;
            about = ABOUT.map((k) => input?.[k]).find((v) => typeof v === 'string' && v.trim()) ?? null;
        } catch {
            // its input cut short: the text as it is
        }
    }
    const line = flat(about ?? text.replace(/^\S+\s*/, '')).trim();

    return line.length > 200 ? `${line.slice(0, 200).trimEnd()}…` : line;
}

/**
 * A session's turns that changed a file (sessions.files, sessions.changes): its own, but for those a continued session
 * copied (rewound: they are the earlier session's), and its subagents', each with the turn of the session that started
 * the subagent (cursor), the subagent and its own turn (sub_cursor).
 */
export function changeTurns(db, id) {
    const found = [];
    engine.turnsOf(db, id).forEach((t, cursor) => {
        if (t.change && !t.rewound) found.push({ cursor, t });
    });
    for (const r of db.query("select id, cursor from subagents where session = ? and kind = 'subagent' order by position").all(id)) {
        (engine.subagentOf(db, id, r.id)?.turns ?? []).forEach((t, k) => {
            if (t.change) found.push({ cursor: r.cursor ?? null, agent: r.id, sub_cursor: k, t });
        });
    }

    return found;
}

export { outsideChange };

/**
 * A session's changes of files in its order (sessions.changes): those of its turns and its subagents' (changeTurns), and
 * what the git snapshots saw a command of the agent's write (index.mjs: the rows of changes with basis snapshot, their
 * diffs in tree_changes), each with its diff as the index keeps it: null where the change kept none (withheld says
 * why: a secret, a generated file, a session that changed too much), truncated where it kept a part.
 */
function fileChanges(db, id) {
    const all = changeTurns(db, id).map(({ cursor, agent, sub_cursor: sub, t }) => {
        const c = t.change;
        const text = String(t.text ?? '');
        // A change with no diff kept has a note for its text (lib/turns.mjs, changeNote): "path: op".
        const note = `${c.root ? `${c.root}/` : ''}${c.path}: ${c.op === 'delete' ? 'deleted' : c.op}`;

        return {
            cursor, path: visible(c.path), ...(c.root ? { root: visible(c.root) } : {}), op: c.op, additions: c.additions ?? null, deletions: c.deletions ?? null,
            diff: c.withheld || text === note ? null : text, ...(c.truncated ? { truncated: true } : {}), ...(c.withheld ? { withheld: c.withheld } : {}),
            ...(outsideChange(c) ? { outside: true } : {}), ...(agent ? { subagent: agent, sub_cursor: sub } : {}), at: iso(t.at),
        };
    });
    const seen = db.query("select path, dir, op, cursor, command, command_agent, additions, deletions, truncated, withheld, data, at from tree_changes where session = ? and by = 'agent' and edited = 0 and writes = 'writes' order by seq").all(id);
    for (const r of seen) {
        const cursor = r.command ?? (r.command_agent ? r.cursor : null) ?? null;
        if (cursor === null) continue;
        all.push({
            cursor, path: visible(r.path), dir: visible(r.dir), op: r.op, additions: r.additions, deletions: r.deletions,
            diff: r.data && !r.withheld ? String(unpackJson(r.data)) : null, ...(r.truncated ? { truncated: true } : {}), ...(r.withheld ? { withheld: r.withheld } : {}),
            by_command: true, ...(r.command_agent ? { subagent: r.command_agent } : {}), at: r.at === null ? null : new Date(r.at * 1000).toISOString(),
        });
    }

    // In the session's order; at one turn, the session's own first, then its subagents' in theirs, then the commands'.
    return all.map((c, k) => ({ c, k })).sort((a, b) => (a.c.cursor ?? Infinity) - (b.c.cursor ?? Infinity) || a.k - b.k).map(({ c }) => c);
}

/**
 * A session's subagents and workflow runs as sessions.get gives them ({subagents, workflows}, empty without): the
 * heads sessionSubagents reads (lib/turns.mjs, SubagentView without its turns, WorkflowView), each with cursor (the
 * session's turn that started it: store.mjs, subagents), turns (how many: sessions.subagent gives them) and usd (its
 * tokens priced by the table stats.usage prices with; null: a model it has no price for).
 */
/**
 * What a folded subagent block shows of its task and report (transcriptHtml.ts: gist, the first line that is not
 * empty, cut at 220): that line, up to 300 characters; null for none.
 */
function headLine(value) {
    if (typeof value !== 'string') return null;
    const line = value.split('\n').map((l) => l.trim()).find(Boolean) ?? null;

    return line === null ? null : line.slice(0, 300);
}

function subagentHeads(s, db, id) {
    const rows = db.query('select id, kind, cursor, head, turns from subagents where session = ? order by position').all(id);
    if (!rows.length) return { subagents: { subagents: [], workflows: [] } };
    const table = priceTable(s.home, { site: s.site }).models;
    const price = (usage) => {
        if (!usage) return null;
        const cost = usageCost(usage, table);
        return cost.unpriced.length ? null : cost.usd ?? 0;
    };
    const subagents = [];
    const workflows = [];
    for (const r of rows) {
        const head = JSON.parse(r.head);
        if (r.kind === 'workflow') workflows.push({ ...head, cursor: r.cursor });
        else subagents.push({ ...head, task: headLine(head.task), report: headLine(head.report), cut: { task: headLine(head.task) !== (head.task ?? null), report: headLine(head.report) !== (head.report ?? null) }, cursor: r.cursor, turns: r.turns, usd: price(head.usage) });
    }

    return { subagents: { subagents, workflows } };
}

/** A turn's first line, as the viewer's list of prompts has it (transcriptHtml.ts, gist), cut at $max with "…". */
function gist(value, max) {
    const line = (String(value ?? '').split('\n').find((l) => l.trim() !== '') ?? '').trim().replace(/`/g, '').replace(/\s+/g, ' ');

    return visible(line.length > max ? `${line.slice(0, max).trimEnd()}…` : line);
}
