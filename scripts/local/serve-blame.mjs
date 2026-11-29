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
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { lookUp, readBlame } from '../lib/blame.mjs';
import { projectOf } from '../lib/git.mjs';
import { required } from '../lib/programs.mjs';
import { keepCutoff } from './cli.mjs';
import { RpcError } from './rpc.mjs';
import { visible } from './safety.mjs';
import { agentName, catalog, index, runView } from './serve-index.mjs';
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

/** The sessions whose facts of the snapshots the person cleared (tree-store.mjs): a Set, empty without a store. */
async function clearedOf(home) {
    const { clearedSessions, openTree } = await import('./tree-store.mjs');
    const tree = await openTree(home, { readonly: true });
    try {
        return clearedSessions(tree);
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
function blameError(e, file) {
    const said = String(e?.message ?? e);
    const why = /does not exist/.test(said) ? 'not_found' : /is a folder/.test(said) ? 'folder' : /is not in a git repository/.test(said) ? 'not_git'
        : /is not in the repository at/.test(said) ? 'not_in_repository' : /has \d+ lines\. Blame a part/.test(said) ? 'too_long' : null;
    if (!why) return new RpcError(-32603, `KeepPlain could not blame ${file}: ${said}`);
    const lines = why === 'too_long' ? Number(/has (\d+) lines/.exec(said)[1]) : undefined;

    return new RpcError(-32006, said, { why, file, ...(lines ? { lines } : {}) });
}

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
            const file = typeof p.file === 'string' && p.file && p.file.length <= 4000 ? p.file : null;
            if (!file || !isAbsolute(file)) throw new RpcError(-32602, 'file is the absolute path of a file on this computer.');
            const from = lineNumber(p, 'from');
            const to = lineNumber(p, 'to');
            if ((from === null) !== (to === null) || (from !== null && to < from)) throw new RpcError(-32602, 'from and to go together: the first and the last line, to not before from.');
            let read;
            try {
                read = await readBlame({ file, cwd: process.cwd(), lines: from === null ? null : `${from},${to}`, projectKey: (root) => projectOf(root)?.key ?? null });
            } catch (e) {
                throw blameError(e, file);
            }
            const all = tickets(s);
            const ticket = randomUUID();
            all.set(ticket, { read, at: Date.now() });
            while (all.size > TICKETS) all.delete(all.keys().next().value);
            const { result } = read;

            return { ticket, file: result.file, root: result.root, rev: result.rev, lines: result.lines, commits: result.commits };
        },
    },

    'blame.edits': {
        run: async (s, p) => {
            const ticket = typeof p.ticket === 'string' ? p.ticket : null;
            const kept = ticket ? tickets(s).get(ticket) : null;
            if (!kept) throw new RpcError(-32002, 'That blame is no longer kept: ask blame.file again.', { id: ticket });
            tickets(s).delete(ticket);
            const db = await index(s);
            const { blameAnswer, blameEdits } = await load();
            // The person reads their own sessions here: the texts as kept (visible), not as an agent is given them.
            const r = await lookUp(kept.read, {
                ask: async (body) => blameAnswer(db, body, { show: visible }),
                edits: async (result, context) => blameEdits(db, result, context, { show: visible, keepFrom: keepCutoff(s.home), cleared: await clearedOf(s.home) }),
                // A trailer naming a session the index does not hold, whose file is on this computer: not read yet (an
                // index run going on, or one to come), not gone.
                local: (id) => {
                    const agent = agentOfSession(id);
                    return agent && sessionPath(agent, id) ? { agent, title: null, first_prompt: null } : null;
                },
            });
            // An index run going on: sessions not read yet are missing from the answer (indexing, its Run).
            const run = runView(s.home);
            const indexing = run && ['starting', 'listing', 'running'].includes(run.status) ? run : null;
            const commits = Object.fromEntries(Object.entries(r.commits).map(([sha, c]) => [sha, { committed_at: c.committed_at, agent_sessions: c.agent_sessions, sessions: c.sessions, closed: c.closed, none: c.none, local: c.local, shown: c.shown }]));

            return {
                ticket, status: r.status, indexing, project: kept.read.context.project, commits,
                lines: r.lines.map(({ n, edit, match, hunk, none, last, hand, snapshots }) => ({
                    n, edit, ...(edit ? { match, hunk } : { none, ...(hand ? { hand, match, hunk } : {}), ...(snapshots !== undefined ? { snapshots } : {}), ...(last ? { last } : {}) }),
                })),
                edits: r.edits ?? {}, kept_since: r.kept_since ?? null, summary: r.summary, sessions: r.sessions,
            };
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
            const files = db.query(`select s.project, c.value as path, max(c.turn_at) as at, count(*) as edits, sum(c.additions) as additions, sum(c.deletions) as deletions, sum(c.basis = 'snapshot') as commands
                from changes c join sessions s on s.id = c.session where c.kind = 'file' and s.project is not null${key ? ' and s.project = ?' : ''}
                group by s.project, c.value order by at desc, c.value limit ?`).all(...(key ? [key] : []), limit);
            const sessionsOf = db.query(`select c.session as id, s.agent, s.title, s.first_prompt, max(c.turn_at) as at from changes c join sessions s on s.id = c.session
                where c.kind = 'file' and c.value = ? and s.project = ? group by c.session order by at desc`);
            const status = new Map();
            const out = [];
            for (const f of files) {
                const project = cat.projects.get(f.project) ?? { key: f.project, name: null, root: null, here: false };
                if (project.here && !status.has(project.root)) status.set(project.root, await uncommittedIn(project.root));
                const changed = project.here ? status.get(project.root) : null;
                const absolute = project.here ? join(project.root, f.path) : null;
                const sessions = sessionsOf.all(f.path, f.project);
                out.push({
                    path: f.path, project, file: absolute && existsSync(absolute) ? absolute : null, at: iso(f.at), edits: f.edits, by_command: f.commands ?? 0, additions: f.additions ?? 0, deletions: f.deletions ?? 0,
                    sessions: sessions.slice(0, RECENT_SESSIONS).map((r) => ({ id: r.id, agent: r.agent, agent_name: agentName(r.agent), title: visible(r.title || String(r.first_prompt ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, 120) || '') || null, at: iso(r.at) })),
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
            for (const r of db.query("select value, op, cursor, agent, additions, deletions, turn_at, own, basis from changes where session = ? and kind = 'file' order by cursor, id").all(id)) {
                const f = byPath.get(r.value) ?? { path: r.value, ops: [], edits: 0, additions: 0, deletions: 0, first_cursor: r.cursor, subagents: [], own: false };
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
                byPath.set(r.value, f);
            }
            const files = [...byPath.values()].map((f) => {
                const absolute = session.cwd ? join(session.cwd, f.path) : null;
                return { ...f, by_session: Boolean(f.by_session), by_command: Boolean(f.by_command), file: absolute && existsSync(absolute) ? absolute : null };
            });

            return { session_id: id, files };
        },
    },
};

