/**
 * Which session started which: the link the app's list draws a session under the one that started it by (store.mjs:
 * parent, parent_kind, parent_cursor, root). Not a continuation (resume, fork: continues, fork_of), which stays apart.
 *
 * What says so, on this computer (counted on the owner's machine, 28.11.2026, 45 days):
 *   - the Claude app's records of its conversations (claude-code-sessions/…/local_<id>.json): a conversation another one
 *     started has spawnedFrom {sessionId: that one's local_…, taskId, sideSession} (userFork: a fork the person made,
 *     not a start), and every record names its Claude Code sessions (cliSessionId, priorCliSessionIds). 144 started
 *     conversations, depth 2 at most, no cycle. A conversation is one or more Claude Code sessions (its continuations):
 *     each of them is a child of the one that started it;
 *   - which of the starting conversation's sessions started it: the one whose start_session (hand_off_to_session, the
 *     older spawn_task) result names the child's local_… (or the task_… it was proposed under, when the person started a
 *     proposal later), with that turn; the rest by time: the latest of them that began before it;
 *   - Codex: a subagent's thread (its "guardian" that reviews an action) names its parent thread in its session_meta
 *     (parent_thread_id): 105 of the index's 227 Codex sessions;
 *   - a Claude Code session another one ran as a program of its own: its file says which (a derived-from line, via
 *     "subprocess": ranBy; 18 of the 54 sessions a script ran on the owner's machine, 5.12.2026, 60 days);
 *   - a Claude Code session a program ran (entrypoint sdk-…) in another session's scratchpad (…/<that session's id>/
 *     scratchpad): that session ran it (8 of 15);
 *   - a session whose first message says another session started it ("Background (from the session that started this
 *     one):", lib/turns.mjs: origin session with no name), without saying which: started by one the index cannot name.
 * Claude Code's subagents (Agent tool: <session>/subagents/agent-*.jsonl) are counted on their session (subagents; their
 * tokens in its usage: lib/subagents.mjs), not made sessions: their calls and report are in its turns already.
 *
 * Each session keeps what its own file says (index.mjs, indexSession); the Claude app's records are kept apart
 * (app_sessions); the link is made of both over the whole index after every run that read something (linkSessions), so
 * it does not depend on the order the sessions were read in, nor on whether a run read one session or all.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appSessionsDir } from '../lib/continuation.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TASK = /^task_[0-9a-z]{4,40}$/i;
/** The Claude app's ids a start's result names: its conversations' and its proposals'. */
const REFS = /\b(?:local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|task_[0-9a-z]{4,40})\b/gi;
/**
 * The Claude app's tools that start a session (its own, mcp__ccd_session__…); spawn_task is the one its versions before
 * October 2026 proposed a task with. A result may also list other proposals still waiting: a start is at the first
 * turn that names it (startCursors).
 */
const STARTS = /(?:^|__)(?:start_session|hand_off_to_session|spawn_task)$/;
/** A folder Claude Code gives a session for its scratch files: …/<session id>/scratchpad. */
const SCRATCHPAD = /[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[\\/]scratchpad(?:[\\/]|$)/i;

/* ── What a session's own file says (read by index.mjs, readSession) ── */

/**
 * The start calls of a Claude Code session, line by line: the ids each result names, with its line's uuid (to leave out
 * what a continuation copied). found: [{ref, uuid}].
 */
export class StartCalls {
    constructor() {
        this.calls = new Set();
        this.found = [];
    }

    line(d) {
        const content = d?.message?.content;
        if (!Array.isArray(content)) return;
        for (const b of content) {
            if (d.type === 'assistant' && b?.type === 'tool_use' && typeof b.id === 'string' && STARTS.test(String(b.name ?? ''))) this.calls.add(b.id);
            else if (d.type === 'user' && b?.type === 'tool_result' && this.calls.has(b.tool_use_id)) {
                for (const ref of new Set(resultText(b.content).match(REFS) ?? [])) this.found.push({ ref, uuid: typeof d.uuid === 'string' ? d.uuid : null });
            }
        }
    }
}

const resultText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n') : '');

/** The Claude Code session a program ran in whose scratchpad ($cwd), other than $id; null otherwise. */
export function scratchpadOwner(cwd, id) {
    const m = String(cwd ?? '').match(SCRATCHPAD);

    return m && m[1].toLowerCase() !== String(id).toLowerCase() ? m[1].toLowerCase() : null;
}

/**
 * The Claude Code session that ran this one ($id) as a program of its own (claude -p from its shell), as a line of this
 * one's file says: {type: "derived-from", sessionId: this one, sessions: [{id: that one, via: "subprocess"}]}. The other
 * ways such a line names (resume, fork, compact, clear, launch) are continuations and the app's starts, read elsewhere.
 * Null for any other line.
 */
export function ranBy(d, id) {
    if (d?.type !== 'derived-from' || d.sessionId !== id || !Array.isArray(d.sessions)) return null;
    const by = d.sessions.find((s) => s?.via === 'subprocess' && typeof s.id === 'string' && UUID.test(s.id) && s.id.toLowerCase() !== String(id).toLowerCase());

    return by ? by.id.toLowerCase() : null;
}

/** A Codex subagent's parent thread, from its session_meta payload ($p, of thread $id); null for any other thread. */
export function codexParent(p, id) {
    const parent = p?.parent_thread_id ?? p?.source?.subagent?.thread_spawn?.parent_thread_id ?? null;

    return typeof parent === 'string' && parent && parent !== id ? parent : null;
}

/** Whether a session's first message is one another session started it with, without naming it (lib/turns.mjs). */
export function startedByUnnamed(turns) {
    const first = turns.find((t) => !t.rewound && t.role === 'user');

    return Boolean(first?.origin?.kind === 'session' && !first.origin.name && !first.origin.id);
}

/** The turn each start's result is in: the first reply that names it, else any turn that does. [{ref, cursor}]. */
export function startCursors(refs, turns) {
    return [...new Set(refs)].map((ref) => {
        let cursor = turns.findIndex((t) => !t.rewound && t.reply && String(t.text ?? '').includes(ref));
        if (cursor < 0) cursor = turns.findIndex((t) => !t.rewound && String(t.text ?? '').includes(ref));
        return { ref, cursor: cursor < 0 ? null : cursor };
    });
}

/* ── The Claude app's records ── */

/**
 * Brings app_sessions up to date with the Claude app's records. Touching a file there costs about 1.5 ms on the owner's
 * machine (1147 records: 2.5 s to read them all, 0.8 s only to look at their times), too much for an agent's hook: a
 * run of everything ($all) reads every record; a run of some sessions ($sessions, ids) reads the records it has not
 * seen, those that name these sessions, the conversations it was told these sessions run in ($conversations: the Claude
 * app names its conversation to the Claude Code it runs, CLAUDE_CODE_HOST_SESSION_ID; hostConversation), and those
 * that named no session when they were read (the app writes a conversation's record before its session, and between
 * one session and the next). Without the last two a record read while it named no session, or before the app went on
 * in a new session (a compaction, a restart), stayed so until a run of everything: its sessions had no conversation
 * (sessions.get's app_conversation; finding of 2.12.2026, the session of a conversation going on for two days). A
 * record the app removed stays (its sessions keep their link). How many records changed.
 */
export function readAppSessions(db, { env = process.env, all = true, sessions = [], conversations = [], now = Date.now() } = {}) {
    const dir = appSessionsDir(env);
    if (!dir || !existsSync(dir)) return 0;
    const files = new Map();
    const walk = (folder, depth) => {
        let entries;
        try {
            entries = readdirSync(folder, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries) {
            if (e.isDirectory() && depth > 0) walk(join(folder, e.name), depth - 1);
            else if (e.isFile() && /^local_[\w-]+\.json$/.test(e.name)) files.set(e.name.slice(0, -5), join(folder, e.name));
        }
    };
    walk(dir, 3);
    const known = new Map(db.query('select id, sessions, parent, task, created_at from app_sessions').all().map((r) => [r.id, r]));
    let want;
    if (all) want = [...files.keys()];
    else {
        const mine = new Set(sessions);
        const told = new Set(conversations);
        want = [...files.keys()].filter((id) => {
            const named = known.has(id) ? parseList(known.get(id).sessions) : null;
            return !named || !named.length || told.has(id) || named.some((s) => mine.has(s));
        });
    }
    const upsert = db.query('insert into app_sessions (id, sessions, parent, task, created_at, read_at) values (?, ?, ?, ?, ?, ?) on conflict (id) do update set sessions = excluded.sessions, parent = excluded.parent, task = excluded.task, created_at = excluded.created_at, read_at = excluded.read_at');
    const changed = [];
    for (const id of want) {
        let meta;
        try {
            meta = JSON.parse(readFileSync(files.get(id), 'utf8'));
        } catch {
            continue; // being written, or not the format this was written for
        }
        const r = appRecord(meta);
        if (!r) continue;
        const was = known.get(id);
        if (was && was.sessions === r.sessions && was.parent === r.parent && was.task === r.task && was.created_at === r.created_at) continue;
        changed.push([id, r.sessions, r.parent, r.task, r.created_at, now]);
    }
    if (changed.length) db.transaction(() => {
        for (const row of changed) upsert.run(...row);
    })();

    return changed.length;
}

/**
 * The Claude app's conversation the Claude Code of this environment runs in, local_…, or null: the app names it to the
 * Claude Code it starts, and so to its hooks (CLAUDE_CODE_HOST_SESSION_ID). Which record to read, no more: what the
 * record says is read from it.
 */
export function hostConversation(env = process.env) {
    const id = env.CLAUDE_CODE_HOST_SESSION_ID;

    return typeof id === 'string' && LOCAL.test(id) ? id : null;
}

/** What app_sessions keeps of a record: {sessions: JSON [uuid], parent, task, created_at}, or null. */
function appRecord(meta) {
    if (!meta || typeof meta !== 'object' || !LOCAL.test(String(meta.sessionId ?? ''))) return null;
    const cli = [...new Set([...(Array.isArray(meta.priorCliSessionIds) ? meta.priorCliSessionIds : []), meta.cliSessionId].filter((x) => typeof x === 'string' && UUID.test(x)))];
    const from = meta.spawnedFrom && typeof meta.spawnedFrom === 'object' ? meta.spawnedFrom : null;
    // A fork the person made in the app (userFork) continues that conversation: not a start.
    const started = from && !from.userFork && LOCAL.test(String(from.sessionId ?? '')) && from.sessionId !== meta.sessionId;

    return {
        sessions: JSON.stringify(cli), parent: started ? from.sessionId : null, task: started && TASK.test(String(from.taskId ?? '')) ? from.taskId : null,
        created_at: Number.isFinite(meta.createdAt) ? meta.createdAt : null,
    };
}

const parseList = (text) => {
    try {
        const v = JSON.parse(text ?? '[]');
        return Array.isArray(v) ? v : [];
    } catch {
        return [];
    }
};

/* ── The link ── */

/**
 * Makes every session's link from what the index holds (above): parent, parent_kind, parent_cursor, root. Only rows
 * that change are written. {linked: sessions with a parent in the index, elsewhere: started by one it does not have,
 * cut: links left out to break a cycle}.
 */
export function linkSessions(db) {
    const rows = db.query('select id, agent, started_at, source_mtime, continues, fork_of, launcher, launcher_kind, spawned, parent, parent_kind, parent_cursor, root from sessions').all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    const app = new Map(db.query('select id, sessions, parent, task, created_at from app_sessions').all().map((r) => [r.id, { ...r, cli: parseList(r.sessions) }]));
    const appOf = new Map();
    for (const a of app.values()) for (const c of a.cli) if (!appOf.has(c)) appOf.set(c, a.id);
    const starts = new Map();
    for (const s of db.query('select session, ref, cursor from session_starts').all()) {
        if (!starts.has(s.ref)) starts.set(s.ref, []);
        starts.get(s.ref).push(s);
    }
    const began = (r) => r.started_at ?? r.source_mtime ?? 0;
    const link = new Map();
    for (const r of rows) {
        const mine = appOf.get(r.id);
        const a = mine ? app.get(mine) : null;
        if (a?.parent) {
            // The start's result names this conversation (or the proposal it was started from) in one of the index's
            // sessions; not one of this conversation's own.
            const named = [...(starts.get(a.id) ?? []), ...(a.task ? starts.get(a.task) ?? [] : [])]
                .filter((s) => byId.has(s.session) && appOf.get(s.session) !== a.id)
                .sort((x, y) => began(byId.get(x.session)) - began(byId.get(y.session)) || (x.session < y.session ? -1 : 1));
            if (named.length) {
                link.set(r.id, { parent: named[0].session, kind: 'session', cursor: named[0].cursor ?? null });
                continue;
            }
            // Else by time: of the starting conversation's sessions in the index, the latest that began before it.
            const at = a.created_at ?? began(r);
            const theirs = (app.get(a.parent)?.cli ?? []).filter((id) => byId.has(id)).map((id) => byId.get(id)).sort((x, y) => began(x) - began(y) || (x.id < y.id ? -1 : 1));
            const pick = theirs.filter((x) => began(x) <= at).at(-1) ?? theirs[0] ?? null;
            link.set(r.id, { parent: pick?.id ?? null, kind: 'session', cursor: null });
        } else if (r.launcher) {
            link.set(r.id, { parent: byId.has(r.launcher) ? r.launcher : null, kind: r.launcher_kind ?? 'session', cursor: null });
        } else if (r.spawned) {
            link.set(r.id, { parent: null, kind: 'session', cursor: null });
        }
    }
    // A session the app's records do not name yet (a later Claude Code session of a conversation, read by a hook before a
    // run of everything read the record) takes the link of the session it continues, when that one was started.
    const inherit = (r, seen = new Set()) => {
        if (link.has(r.id) || seen.has(r.id)) return link.get(r.id) ?? null;
        seen.add(r.id);
        const before = r.continues ? byId.get(r.continues) : null;
        const got = before && !appOf.has(r.id) ? inherit(before, seen) : null;
        if (got?.kind === 'session') link.set(r.id, { ...got });
        return link.get(r.id) ?? null;
    };
    for (const r of rows) inherit(r);
    // No session its own ancestor: a cycle loses the link of its latest session.
    let cut = 0;
    for (const r of rows) {
        const path = [];
        const on = new Set();
        for (let at = r.id; at && link.get(at)?.parent; at = link.get(at).parent) {
            if (on.has(at)) {
                const loop = path.slice(path.indexOf(at));
                const latest = loop.sort((x, y) => began(byId.get(y)) - began(byId.get(x)) || (x < y ? 1 : -1))[0];
                link.set(latest, { ...link.get(latest), parent: null });
                cut++;
                break;
            }
            on.add(at);
            path.push(at);
        }
    }
    const rootOf = (id) => {
        let at = id;
        for (let n = 0; link.get(at)?.parent && n < 1000; n++) at = link.get(at).parent;
        return at;
    };
    const update = db.query('update sessions set parent = ?, parent_kind = ?, parent_cursor = ?, root = ? where id = ?');
    let [linked, elsewhere] = [0, 0];
    const writes = [];
    for (const r of rows) {
        const l = link.get(r.id) ?? null;
        const next = [l?.parent ?? null, l?.kind ?? null, l?.parent ? l.cursor ?? null : null, rootOf(r.id)];
        if (l?.parent) linked++;
        else if (l) elsewhere++;
        if (next[0] !== r.parent || next[1] !== r.parent_kind || next[2] !== r.parent_cursor || next[3] !== r.root) writes.push([...next, r.id]);
    }
    if (writes.length) db.transaction(() => {
        for (const w of writes) update.run(...w);
    })();

    return { linked, elsewhere, cut, written: writes.length };
}
