/**
 * The methods of `keepplain serve` for the Blame screen: a file's blame in two steps (what git says at once, then the
 * sessions and the edit behind each line), the files agents changed lately, and the files one session changed. Their
 * description for the app is the header of serve.mjs; this file is how they are answered.
 *
 * The blame is the one `keepplain blame --json` gives (lib/blame.mjs, collectBlame), in two calls: blame.file reads git
 * (readBlame) and keeps what it read under a ticket; blame.edits looks the ticket's commits up in the index (blameAnswer)
 * and binds each line to its edit (blame-edits.mjs). The code shows while the second step goes on, and a file the
 * person left before it ends is not asked about. A ticket is kept for TICKET_MS, the last TICKETS of them.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { MAX_LINES, UNCOMMITTED, details, fileHistory, lineCount, lookUp, readAt, readBlame } from '../lib/blame.mjs';
import { localPath } from '../lib/paths.mjs';
import { siteUrl } from '../lib/config.mjs';
import { savedToken } from '../lib/credentials.mjs';
import { teamAsker } from '../lib/blame-team.mjs';
import { fileRepository, projectOf } from '../lib/git.mjs';
import { required } from '../lib/programs.mjs';
import { keepCutoff } from './cli.mjs';
import { RpcError } from './rpc.mjs';
import { visible } from './safety.mjs';
import { firstPromptLine } from './titles.mjs';
import { agentName, catalog, changeTurns, index, indexState, outsideChange, runView } from './serve-index.mjs';
import { agentOfSession, sessionPath } from '../lib/sessions.mjs';

const run = promisify(execFile);

const TICKETS = 8;
const TICKET_MS = 10 * 60_000;
const RECENT_LIMIT = 30;
const RECENT_MAX = 200;
/** The sessions a file of changes.recent names, the newest first; more says how many it has beyond. */
const RECENT_SESSIONS = 5;

/** The engine, loaded on the first call: the index's code needs Bun (serve.mjs is loaded under Node too, to refuse there). */
let engine = null;
async function load() {
    if (!engine) {
        const [{ blameAnswer, subagentName }, { blameEdits }] = await Promise.all([import('./memory.mjs'), import('./blame-edits.mjs')]);
        engine = { blameAnswer, blameEdits, subagentName };
    }

    return engine;
}

const iso = (s) => (s === null || s === undefined ? null : new Date(s * 1000).toISOString());

const HISTORY_LIMIT = 10;
const HISTORY_MAX = 50;

/** A line of an answer as blame.edits gives it (LineEdit). */
const lineOf = ({ n, edit, match, hunk, none, last, hand, snapshots }) => ({
    n, edit, ...(edit ? { match, hunk } : { none, ...(hand ? { hand, match, hunk } : {}), ...(snapshots !== undefined ? { snapshots } : {}), ...(last ? { last } : {}) }),
});

/** A commit of an answer as blame.edits gives it. */
const commitOf = (c) => ({ committed_at: c.committed_at, agent_sessions: c.agent_sessions, sessions: c.sessions, team: c.team ?? [], closed: c.closed, none: c.none, local: c.local, shown: c.shown });
const commitsOf = (commits) => Object.fromEntries(Object.entries(commits).map(([sha, c]) => [sha, commitOf(c)]));

/**
 * What a line can say while the index has not read the sessions through: an edit found is one, but what rests on none
 * being found (no session, before the index, not in the edits, not committed with no edit, by hand with nobody else at
 * work, the session gone) cannot be told yet: not_read_yet, the change a snapshot saw kept (hand). A commit whose
 * sessions were not found, the same.
 */
const ABSENT = new Set(['no_session', 'before_index', 'not_in_edits', 'uncommitted', 'by_hand', 'session_gone']);
function readYet(line, state) {
    if (state.complete || line.edit || !ABSENT.has(line.none)) return line;
    const { snapshots, last, ...rest } = line;

    return { ...rest, none: 'not_read_yet' };
}
function commitsYet(commits, state) {
    if (state.complete) return commits;

    return Object.fromEntries(Object.entries(commits).map(([sha, c]) => [sha, !c.sessions?.length && ['unknown', 'not_found', 'not_sent'].includes(c.none) ? { ...c, none: 'not_read_yet' } : c]));
}

/** A file's time and size, to tell it changed since a ticket was given (null: it is gone). */
function stampOf(file) {
    const st = statSync(file, { throwIfNoEntry: false });
    return st ? `${st.mtimeMs}:${st.size}` : null;
}

/** Whether the ticket's file changed on the disk since blame.file read it. */
const changedSince = (kept) => Boolean(kept.file) && stampOf(kept.file) !== kept.stamp;

/** The lookUp of a blame's ticket, once: blame.edits and blame.history read it again. */
async function editsOf(s, kept) {
    kept.answer ??= (async () => {
        const db = await index(s);
        const { blameAnswer, blameEdits } = await load();
        const cleared = await clearedOf(s.home);
        // The person reads their own sessions here: the texts as kept (visible), not as an agent is given them.
        // The site's part (lib/blame-team.mjs): the sign-in as every command reads it, the repository's address.
        const site = (s.site ?? siteUrl(null, false, s.env)).replace(/\/+$/, '');
        const token = s.env.KEEPPLAIN_TOKEN || s.env.CLAUDE_PLUGIN_OPTION_TOKEN || savedToken(site, s.home) || '';
        return lookUp(kept.read, {
            ask: async (body) => blameAnswer(db, body, { show: visible }),
            team: (root) => teamAsker({ site, token, remote: projectOf(root)?.remote ?? null, dir: s.home, env: s.env }),
            isLocal: (id) => Boolean(db.query('select 1 from sessions where id = ?').get(id)),
            edits: async (result, context) => blameEdits(db, result, context, { show: visible, keepFrom: keepCutoff(s.home), cleared }),
            local: localSession,
        });
    })();
    try {
        return await kept.answer;
    } catch (e) {
        kept.answer = null;
        throw e;
    }
}

/**
 * A trailer naming a session the index does not hold, whose file is on this computer: not read yet (an index run
 * going on, or one to come), not gone.
 */
function localSession(id) {
    const agent = agentOfSession(id);
    return agent && sessionPath(agent, id) ? { agent, title: null, first_prompt: null } : null;
}

/** The edits an answer's lines name (edit, hand, last), out of its edits. */
function editsNamed(lines, edits, more = []) {
    const keys = new Set([...lines.flatMap((l) => [l.edit, l.hand, l.last?.edit]), ...more].filter(Boolean));
    return Object.fromEntries([...keys].filter((k) => edits[k]).map((k) => [k, edits[k]]));
}

/** A hunk git gave of the block alone (git log -L, or the change not committed, cut to the block): all of it is the place. */
const whole = (lines) => (lines.length ? { from: 0, to: lines.length - 1 } : null);

/** The block's change not committed yet: its lines added as blame.edits put them. */
async function uncommittedVersion(s, kept, hunk, from, to) {
    const r = await editsOf(s, kept);
    const lines = r.lines.filter((l) => l.n >= from && l.n <= to && l.commit === UNCOMMITTED).map((l) => ({ ...lineOf(l), text: l.text }));

    return { key: 'uncommitted', kind: 'uncommitted', commit: null, diff: { hunks: [{ header: null, ...hunk, focus: whole(hunk.lines) }] }, lines, edits: editsNamed(lines, r.edits ?? {}) };
}

/**
 * A commit's versions of the block: one, its hunk as git has it, the lines it added put to their edits as a blame of
 * that commit would put them (readAt, then lookUp and blameEdits: the same rules); or, where several edits of its
 * scope changed the place one after another (steps), one a step, the newest first, each with its own hunk there.
 */
async function commitVersions(s, db, { blameAnswer, blameEdits, cleared }, kept, c, dated) {
    const { result } = kept.read;
    const lines = [];
    let n = c.hunk.new_start;
    for (const l of c.hunk.lines) {
        if (l.startsWith('-')) continue;
        lines.push({ n, text: l.slice(1), ...(l.startsWith('+') ? { added: true } : {}) });
        n++;
    }
    const read = readAt({ root: result.root, path: c.path, rev: c.sha, subject: c.subject, author: c.author, author_time: c.author_time, lines, history: kept.fileHistory, dated, projectKey: () => kept.read.context.project });
    let steps = [];
    const r = await lookUp(read, {
        ask: async (body) => blameAnswer(db, body, { show: visible }),
        edits: async (res, context) => {
            const got = blameEdits(db, res, context, { show: visible, keepFrom: keepCutoff(s.home), cleared, steps: true });
            steps = got.steps ?? [];
            return got;
        },
        local: localSession,
    });
    const own = r.lines.filter((l) => l.added).map((l) => ({ ...lineOf(l), text: l.text }));
    const commit = { sha: c.sha, short: c.sha.slice(0, 7), subject: c.subject, author: c.author, author_time: c.author_time, path: c.path, ...(c.from_path ? { from_path: c.from_path } : {}), ...commitOf(r.commits[c.sha]) };
    const gitDiff = { hunks: [{ header: null, old_start: c.hunk.old_start, old_count: c.hunk.old_count, new_start: c.hunk.new_start, new_count: c.hunk.new_count, lines: c.hunk.lines.map((l) => visible(l)), focus: whole(c.hunk.lines) }] };
    if (steps.length < 2) return [{ key: c.sha, kind: 'commit', commit, diff: gitDiff, lines: own, edits: editsNamed(own, r.edits ?? {}) }];

    // Several edits at this place before the commit: one version each, the newest (the commit's state) first, each
    // with the lines of the commit it holds; the lines no step holds with the newest.
    const stepKeys = new Set(steps.map((x) => x.edit));
    return steps.map((step, k) => {
        const mine = own.filter((l) => (l.edit ?? l.hand) === step.edit || (k === 0 && !stepKeys.has(l.edit ?? l.hand)));
        return {
            key: k ? `${c.sha}~${k}` : c.sha, kind: 'step', commit: { ...commit, diff: gitDiff }, step: { n: steps.length - k, of: steps.length, began_at: step.began_at ?? null },
            diff: step.hunks.length ? { hunks: step.hunks, ...(step.truncated ? { truncated: true } : {}) } : null, ...(step.hunks.length ? {} : { why: 'withheld' }),
            lines: mine, edit: step.edit, edits: editsNamed(mine, r.edits ?? {}, [step.edit]),
        };
    });
}

/** When the person cleared what each session's snapshots saw (tree-store.mjs, clearedTimes): a Map, empty without a store. */
async function clearedOf(home) {
    const { clearedTimes, openTree } = await import('./tree-store.mjs');
    const tree = await openTree(home, { readonly: true });
    try {
        return clearedTimes(tree);
    } finally {
        tree?.close();
    }
}

function lineNumber(p, name) {
    const v = p[name];
    if (v === undefined || v === null) return null;
    if (!Number.isInteger(v) || v < 1) throw new RpcError(-32602, `${name} is a line number, from 1.`);

    return v;
}

/**
 * Why a file cannot be blamed, from readBlame's sentence: -32006 with data {why, file}: not_found, folder, not_git,
 * not_in_repository, too_long (with lines: how many it has; give from and to).
 */
function blameError(e, file, from = null) {
    const said = String(e?.message ?? e);
    const why = /does not exist/.test(said) ? 'not_found' : /is a folder/.test(said) ? 'folder' : /is a binary file/.test(said) ? 'binary' : /is not in a git repository/.test(said) ? 'not_git'
        : /is not in the repository at/.test(said) ? 'not_in_repository' : /has \d+ lines\. Blame a part/.test(said) ? 'too_long' : null;
    // A part asked past the file's end (git: "file … has only N lines"): the request's, not KeepPlain's; its first line
    // there, or only its last.
    const only = /has only (\d+) lines?/.exec(said);
    if (only) return pastEnd(Number(only[1]), from);
    if (!why) return new RpcError(-32603, `KeepPlain could not blame ${file}: ${said}`);
    const lines = why === 'too_long' ? Number(/has (\d+) lines/.exec(said)[1]) : undefined;

    return new RpcError(-32006, said, { why, file, ...(lines ? { lines } : {}) });
}

/** A part of a file of $lines lines asked from line $from: past its end. */
const pastEnd = (lines, from) => new RpcError(-32602, `${from !== null && from <= lines ? 'to' : 'from'} is past the file's end: it has ${lines} lines.`, { lines });

/** The tickets of this server, the oldest first, the stale ones gone. */
function tickets(s) {
    s.blames ??= new Map();
    for (const [id, t] of s.blames) if (Date.now() - t.at > TICKET_MS) s.blames.delete(id);

    return s.blames;
}

/** Files under $root git has changes of, not committed: a Set of their paths from the root, or null when git did not say. */
async function uncommittedIn(root) {
    try {
        const { stdout } = await run(required('git'), ['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=no'], { cwd: root, encoding: 'utf8', timeout: 15_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
        const paths = new Set();
        const parts = stdout.split('\0');
        for (let i = 0; i < parts.length; i++) {
            const entry = parts[i];
            if (entry.length < 4) continue;
            paths.add(entry.slice(3));
            // A rename names where it came from next: not a file of its own.
            if (entry[0] === 'R' || entry[0] === 'C') i++;
        }

        return paths;
    } catch {
        return null;
    }
}

export const BLAME_METHODS = {
    'blame.file': {
        run: async (s, p) => {
            // A Git Bash path (/f/…, /tmp/…) and this computer's own share (\\localhost\F$\…) as its Windows path
            // (lib/paths.mjs); another path from a drive's root without its drive (/usr/…) names no file this can tell.
            const file = typeof p.file === 'string' && p.file && p.file.length <= 4000 ? localPath(p.file) : null;
            if (!file || !isAbsolute(file) || (process.platform === 'win32' && /^[\\/](?![\\/])/.test(file))) throw new RpcError(-32602, 'file is the absolute path of a file on this computer.');
            const from = lineNumber(p, 'from');
            const to = lineNumber(p, 'to');
            if ((from === null) !== (to === null) || (from !== null && to < from)) throw new RpcError(-32602, 'from and to go together: the first and the last line, to not before from.');
            // A part as a whole file: at most MAX_LINES lines at a time (changed 30.11.2026: a part was not held to it).
            // A part past the end of a shorter file says so first: from 1 to 999999 of 449 lines is not "too many".
            if (from !== null && to - from + 1 > MAX_LINES) {
                let lines = null;
                try {
                    lines = lineCount(file);
                } catch {
                    // not a file that can be read: said as any such file
                }
                if (lines !== null && to > lines) throw pastEnd(lines, from);
                throw new RpcError(-32602, `from and to take at most ${MAX_LINES} lines at a time.`);
            }
            let read;
            try {
                read = await readBlame({ file, cwd: process.cwd(), lines: from === null ? null : `${from},${to}`, projectKey: (root) => projectOf(root)?.key ?? null });
            } catch (e) {
                throw blameError(e, file, from);
            }
            const all = tickets(s);
            const ticket = randomUUID();
            // The file as it was read (its time and size): a later answer on this ticket knows when it changed since.
            all.set(ticket, { read, at: Date.now(), file, stamp: stampOf(file) });
            while (all.size > TICKETS) all.delete(all.keys().next().value);
            const { result } = read;

            return { ticket, file: result.file, root: result.root, rev: result.rev, lines: result.lines, commits: result.commits, ...(result.tracked === false ? { tracked: false, ignored: result.ignored } : {}) };
        },
    },

    'blame.edits': {
        run: async (s, p) => {
            const ticket = typeof p.ticket === 'string' ? p.ticket : null;
            const kept = ticket ? tickets(s).get(ticket) : null;
            if (!kept) throw new RpcError(-32002, 'That blame is no longer kept: ask blame.file again.', { id: ticket });
            const r = await editsOf(s, kept);
            // An index run going on: sessions not read yet are missing from the answer (indexing, its Run).
            const run = runView(s.home);
            const indexing = run && ['starting', 'listing', 'running'].includes(run.status) ? run : null;
            const state = await indexState(s, await index(s));

            return {
                // changed: the file is no longer what this answer's lines are (the ticket's text): ask blame.file again.
                ticket, status: r.status, team: r.team ?? null, indexing, index: state, changed: changedSince(kept), project: kept.read.context.project, commits: commitsYet(commitsOf(r.commits), state),
                lines: r.lines.map((l) => readYet(lineOf(l), state)), edits: r.edits ?? {}, kept_since: r.kept_since ?? null, summary: r.summary, sessions: r.sessions,
            };
        },
    },

    'blame.history': {
        run: async (s, p) => {
            const ticket = typeof p.ticket === 'string' ? p.ticket : null;
            const kept = ticket ? tickets(s).get(ticket) : null;
            if (!kept) throw new RpcError(-32002, 'That blame is no longer kept: ask blame.file again.', { id: ticket });
            const { result } = kept.read;
            // The past is read from the file as it is now (git diff HEAD): of another text than the ticket's lines, it
            // would mix the two (changed 30.11.2026).
            if (changedSince(kept)) throw new RpcError(-32007, 'The file changed since blame.file read it: ask blame.file again.', { why: 'changed', file: kept.file });
            const from = lineNumber(p, 'from');
            const to = lineNumber(p, 'to');
            const text = new Map(result.lines.map((l) => [l.n, l.text]));
            if (from === null || to === null || to < from || !text.has(from) || !text.has(to)) throw new RpcError(-32602, 'from and to are the first and the last line of the block, lines of that blame.');
            const limit = p.limit === undefined || p.limit === null ? HISTORY_LIMIT : p.limit;
            if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_MAX) throw new RpcError(-32602, `limit is a whole number from 1 to ${HISTORY_MAX}.`);
            const before = p.before === undefined || p.before === null ? null : p.before;
            if (before !== null && typeof before !== 'string') throw new RpcError(-32602, 'before is a version\'s key, as next gave it.');
            const { blameAnswer, blameEdits } = await load();
            const { rangeHistory } = await import('../lib/blame-history.mjs');
            // The blame's own second step first (once a ticket): the project's key, which every version's lookUp asks
            // its sessions by, and the lines not committed.
            await editsOf(s, kept);
            // The file's history (its names, each commit's commit before) beside what git knows of the block, once a ticket
            // and block: one git log -L for its whole past.
            kept.fileHistory ??= fileHistory(result.root, result.file, null);
            kept.fileHistory.catch(() => {});
            kept.past ??= new Map();
            const block = `${from},${to}`;
            if (!kept.past.has(block)) {
                const pending = rangeHistory({ root: result.root, path: result.file, from, to, text: (n) => text.get(n), tracked: result.tracked !== false });
                pending.catch(() => {});
                kept.past.set(block, pending);
            }
            let past;
            try {
                past = await kept.past.get(block);
            } catch (e) {
                kept.past.delete(block);
                throw new RpcError(-32603, `KeepPlain could not read the past of ${result.file}: ${e.message}`);
            }
            // The page: after the commit whose version before names; whole commits (the versions of one are never split).
            const keys = past.commits.map((c) => c.sha);
            const after = before === null ? -1 : before === 'uncommitted' ? -1 : keys.indexOf(before.split('~')[0]);
            if (before !== null && before !== 'uncommitted' && after < 0) throw new RpcError(-32602, `before is a version's key of this block, as next gave it: ${before}`);
            const versions = [];
            if (before === null && past.uncommitted) versions.push(await uncommittedVersion(s, kept, past.uncommitted, from, to));
            let i = after + 1;
            const page = [];
            for (let n = versions.length; i < past.commits.length && n < limit; i++, n++) page.push(past.commits[i]);
            if (page.length) {
                const db = await index(s);
                const cleared = await clearedOf(s.home);
                // Their times and trailers in one git run.
                const dated = details(result.root, page.map((c) => c.sha));
                dated.catch(() => {});
                for (const c of page) versions.push(...(await commitVersions(s, db, { blameAnswer, blameEdits, cleared }, kept, c, dated)));
            }
            const run = runView(s.home);
            const indexing = run && ['starting', 'listing', 'running'].includes(run.status) ? run : null;
            const state = await indexState(s, await index(s));
            const told = state.complete ? versions : versions.map((v) => ({ ...v, lines: v.lines.map((l) => readYet(l, state)), ...(v.commit ? { commit: commitsYet({ x: v.commit }, state).x } : {}) }));

            return { ticket, file: result.file, from, to, head: past.head, indexing, index: state, versions: told, next: i < past.commits.length ? (page.length ? page.at(-1).sha : 'uncommitted') : null };
        },
    },

    'changes.recent': {
        run: async (s, p) => {
            const db = await index(s);
            const cat = await catalog(s, db);
            const key = typeof p.project === 'string' && p.project ? p.project : p.project === undefined || p.project === null ? null : '';
            if (key === '' || (key !== null && !cat.projects.has(key))) throw new RpcError(-32602, `The index has no project "${p.project}": take its key from sessions.projects.`);
            const limit = p.limit === undefined || p.limit === null ? RECENT_LIMIT : p.limit;
            if (!Number.isInteger(limit) || limit < 1 || limit > RECENT_MAX) throw new RpcError(-32602, `limit is a whole number from 1 to ${RECENT_MAX}.`);
            // Each file by the repository it is in (changes.project, lib/places.mjs: a repository inside the session's folder
            // or a worktree its own), at the folders on the disk its edits were made in (changes.dir), the latest first.
            const owner = 'coalesce(c.project, s.project)';
            const files = db.query(`select ${owner} as project, c.value as path, max(c.turn_at) as at, count(*) as edits, sum(c.additions) as additions, sum(c.deletions) as deletions, sum(c.basis = 'snapshot') as commands
                from changes c join sessions s on s.id = c.session where c.kind = 'file' and ${owner} is not null${key ? ` and ${owner} = ?` : ''}
                group by ${owner}, c.value order by at desc, c.value limit ?`).all(...(key ? [key] : []), limit * 3);
            const sessionsOf = db.query(`select c.session as id, s.agent, s.title, s.first_prompt, max(c.turn_at) as at from changes c join sessions s on s.id = c.session
                where c.kind = 'file' and c.value = ? and ${owner} = ? group by c.session order by at desc`);
            const dirsOf = db.query(`select coalesce(c.dir, s.cwd) as dir, max(c.turn_at) as at from changes c join sessions s on s.id = c.session
                where c.kind = 'file' and c.value = ? and ${owner} = ? group by coalesce(c.dir, s.cwd) order by at desc`);
            const status = new Map();
            const out = [];
            for (const f of files) {
                if (out.length >= limit) break;
                const project = cat.projects.get(f.project) ?? { key: f.project, name: null, root: null, here: false };
                // The file where its latest edit was made that has it on this disk (a worktree's own place, not its
                // repository's main folder), else in the project's folder.
                const dirs = [...dirsOf.all(f.path, f.project).map((r) => r.dir).filter(Boolean), ...(project.here ? [project.root] : [])];
                const dir = dirs.find((d) => existsSync(join(d, f.path))) ?? null;
                // A file on this disk in no git repository (an agent's notes in a folder of their own) is not listed:
                // Blame has nothing to say of it (changed 30.11.2026; sessions.files lists it, repository false).
                if (dir && !fileRepository(join(dir, f.path))) continue;
                if (dir && !status.has(dir)) status.set(dir, await uncommittedIn(dir));
                const changed = dir ? status.get(dir) : null;
                const sessions = sessionsOf.all(f.path, f.project);
                out.push({
                    path: f.path, project, file: dir ? join(dir, f.path) : null, at: iso(f.at), edits: f.edits, by_command: f.commands ?? 0, additions: f.additions ?? 0, deletions: f.deletions ?? 0,
                    sessions: sessions.slice(0, RECENT_SESSIONS).map((r) => ({ id: r.id, agent: r.agent, agent_name: agentName(r.agent), title: visible(r.title || firstPromptLine(r.first_prompt)) || null, at: iso(r.at) })),
                    more: Math.max(0, sessions.length - RECENT_SESSIONS), agents: [...new Set(sessions.map((r) => r.agent))],
                    uncommitted: changed ? changed.has(f.path) : null,
                });
            }

            return { files: out };
        },
    },

    'sessions.files': {
        run: async (s, p) => {
            const id = typeof p.id === 'string' && p.id ? p.id : null;
            if (!id) throw new RpcError(-32602, 'id is required.');
            const db = await index(s);
            const session = db.query('select id, cwd from sessions where id = ?').get(id);
            if (!session) throw new RpcError(-32002, `There is no session ${id} in the index.`, { id });
            const { subagentName } = await load();
            const head = db.query("select head from subagents where session = ? and id = ? and kind = 'subagent'");
            const byPath = new Map();
            for (const r of db.query("select value, dir, op, cursor, agent, additions, deletions, turn_at, own, basis from changes where session = ? and kind = 'file' order by cursor, id").all(id)) {
                // A file by the folder it was edited in and its path from there (changes.dir, lib/places.mjs).
                const where = `${r.dir ?? ''}\0${r.value}`;
                const f = byPath.get(where) ?? { path: r.value, dir: r.dir ?? null, ops: [], edits: 0, additions: 0, deletions: 0, first_cursor: r.cursor, subagents: [], own: false };
                f.op = r.op;
                if (r.op && !f.ops.includes(r.op)) f.ops.push(r.op);
                f.edits++;
                f.additions += r.additions ?? 0;
                f.deletions += r.deletions ?? 0;
                f.cursor = r.cursor;
                f.at = iso(r.turn_at);
                f.own ||= Boolean(r.own);
                // A subagent's edit is at the session's turn that started it; its own turn: sessions.subagent.
                if (r.agent && !f.subagents.some((a) => a.id === r.agent)) f.subagents.push({ id: r.agent, name: visible(subagentName(JSON.parse(head.get(id, r.agent)?.head ?? '{}'))) });
                f.by_session ||= !r.agent;
                // Seen by the git snapshots only: the agent changed it by a command it ran.
                f.by_command ||= r.basis === 'snapshot';
                byPath.set(where, f);
            }
            const files = [...byPath.values()].map(({ dir, ...f }) => {
                const base = dir ?? session.cwd;
                const absolute = base ? join(base, f.path) : null;
                const there = absolute && existsSync(absolute) ? absolute : null;
                // Whether the file is in a git repository (Blame can tell of it); null where it is not on this disk.
                return { ...f, by_session: Boolean(f.by_session), by_command: Boolean(f.by_command), file: there, repository: there ? Boolean(fileRepository(there)) : null };
            });
            // The files it changed outside its folders, their paths hidden ("…/x"): no row of changes has them, its turns
            // do (the session's own and its subagents'); a file both changed, once, as the session's.
            const outside = new Map();
            for (const { agent, t } of changeTurns(db, id)) {
                if (!outsideChange(t.change)) continue;
                const key = `${t.change.root ?? ''}/${t.change.path}`;
                if (!outside.has(key) || (!agent && outside.get(key).subagent)) outside.set(key, { path: visible(t.change.root ? `${t.change.root}/${t.change.path}` : t.change.path), ...(agent ? { subagent: agent } : {}) });
            }

            return { session_id: id, files, outside: [...outside.values()] };
        },
    },
};

