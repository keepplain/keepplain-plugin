/**
 * `keepplain search <words>`: the person's own sessions on this computer, found in the local index, in the terminal.
 *
 *   keepplain search <words> [--here] [--limit=N] [--cursor=N] [--json]
 *
 * It is the app's search, not one of its own: the method `keepplain serve` answers the app's Search screen with
 * (serve-index.mjs, search.query; the agents' search_my_work under it, memory.mjs), asked here through the same server
 * object. The words in any form (stems), Russian or English, an identifier's parts; the tasks best first, each with up
 * to three sessions, and in each where the words are: the turn and the text there. --here keeps to the project of the
 * folder it runs in (its repository's); without it, every project. --limit: tasks at a time (1 to 10, 10 by default);
 * --cursor: the next ones, as the last line says.
 *
 * Each session says how to open it: in a terminal, the agent's own resume line (lib/detect.mjs, the one place those
 * are known) from the session's folder; for an agent without one, its transcript file; and, when the KeepPlain app is
 * installed here, that its Search opens each at its turn (the app has no address for a session of its own).
 *
 * --json: one object, search.query's answer as the app gets it, each matched session with open: {folder, terminal (the
 * resume line's words, null where none is known), file}. Without an index, one sentence of how to build it (and with
 * --json, {"error", "code": "no_index"}).
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { detectAgents, findProgram } from '../lib/detect.mjs';
import { repositoryRoot } from '../lib/git.mjs';
import { commandText } from '../lib/handoff.mjs';
import { samePlace } from '../lib/paths.mjs';
import { launcher } from '../lib/blame-open.mjs';
import { localOn } from './cli.mjs';

/** How the person builds the index, said wherever there is none. */
export const NO_INDEX = 'There is no index of your sessions yet. Build it: keepplain index on (the agents keep it up to date from then on), then keepplain index (reads the sessions already here).';

/** The options and the words: {query, here, limit, cursor}. */
export function parseArgs(args) {
    const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
    const words = args.filter((a) => !a.startsWith('--'));
    const whole = (name, min, max) => {
        const v = option(name);
        if (v === undefined) return undefined;
        if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max) throw new Error(`--${name} is a whole number from ${min} to ${max}.`);
        return Number(v);
    };

    return { query: words.join(' ').trim(), here: args.includes('--here'), limit: whole('limit', 1, 10), cursor: whole('cursor', 0, 10000) };
}

/**
 * The line that resumes a session in a terminal, as the person types it: the agent's program by its bare name when
 * that is the one PATH finds, else by its full path; the program's usual name when it is not on this computer (said
 * by $missing). Null for an agent with no resume line known (Cursor, Antigravity, the readers' agents).
 */
const PROGRAMS = { 'claude-code': 'claude', codex: 'codex', pi: 'pi' };
export function resumeLine(agent, sessionId, agents, platform = process.platform) {
    const a = agents.find((x) => x.id === agent);
    if (Array.isArray(a?.resume)) {
        const [program, ...words] = a.resume.map((w) => (w === '{session}' ? sessionId : w));
        const bare = basename(program).replace(/\.(exe|cmd|bat)$/i, '');
        return { argv: [findProgram(bare) === program ? bare : program, ...words], missing: false };
    }
    // Not on this computer (false): the line it would be, said as such. Unknown (null, or an agent detect does not
    // know): none.
    if (a?.resume === false && PROGRAMS[agent]) {
        const line = { 'claude-code': ['claude', '--resume', sessionId], codex: ['codex', 'resume', sessionId], pi: ['pi', '--session', sessionId] }[agent];
        return { argv: line, missing: true };
    }

    return null;
}

/** Whether the KeepPlain app is installed here: something answers keepplain:// (Windows: the registry; Linux: xdg-mime). */
export function appInstalled(platform = process.platform) {
    if (platform === 'darwin') return ['/Applications', join(homedir(), 'Applications')].some((d) => existsSync(join(d, 'KeepPlain.app')));
    const { check } = launcher('keepplain://', platform);
    if (!check) return false;
    const asked = spawnSync(check[0], check[1], { encoding: 'utf8', timeout: 5000, windowsHide: true });

    return asked.status === 0 && Boolean(asked.stdout?.trim());
}

const pad = (n) => String(n).padStart(2, '0');
/** A time as the person reads it: local, to the minute. */
export function shortTime(iso) {
    if (!iso) return '?';
    const d = new Date(iso);

    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** One line of at most $max characters. */
const line = (text, max) => {
    const one = String(text ?? '').replace(/\s+/g, ' ').trim();
    return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** Whether two titles are one: the same words, one perhaps cut short of the other (a task's title is its first session's, cut). */
function sameTitle(a, b) {
    const [x, y] = [a, b].map((t) => String(t ?? '').replace(/\s+/g, ' ').replace(/…$/, '').trim());

    return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x));
}

/** Whose the turn of an excerpt is, in a word. */
function whoseTurn(excerpt) {
    if (excerpt.subagent) return `subagent "${line(excerpt.subagent.description, 40)}", turn ${excerpt.subagent.cursor + 1}`;
    const who = excerpt.role === 'user' ? (excerpt.from ? excerpt.from.name ?? excerpt.from.kind : 'you') : excerpt.role === 'assistant' ? 'agent' : excerpt.role === 'tool' ? 'tool output' : excerpt.role;

    return `turn ${excerpt.cursor + 1}, ${who}`;
}

/** What a matched session's hit is, one line: the words in a turn, in its title, or a change it made. */
function hitLine(s) {
    if (s.excerpt) return `${whoseTurn(s.excerpt)}: ${line(s.excerpt.text, 220)}`;
    if (s.change) return `changed ${s.change.path ?? s.change.commit} at turn ${s.change.cursor + 1}`;

    return 'the words are in its title';
}

/** The answer printed for a person. */
export function render(answer, { query, app, platform = process.platform, more = null, partial = false }) {
    const out = [];
    if (!answer.tasks.length) {
        // An index that has not read everything cannot say no session has them: only none of those it read.
        if (partial) out.push(`None of the sessions read so far has "${query}".`);
        else out.push(answer.status === 'not_found_in_project' ? `Nothing in this project has "${query}". Without --here: every project.` : `No session on this computer has "${query}". Try fewer words, or another word for the same thing.`);
        return out.join('\n');
    }
    const partly = answer.words_matched === 'all_but_one' ? ' (none has every word: these miss one)' : '';
    out.push(`Found in ${answer.tasks.length}${answer.next_cursor !== null ? '+' : ''} task${answer.tasks.length === 1 ? '' : 's'}, best first${partly}:`);
    answer.tasks.forEach((t, i) => {
        out.push('');
        out.push(`${i + 1}. ${line(t.title || 'Untitled', 90)}${t.project?.name ? `  [${t.project.name}]` : ''}`);
        for (const s of t.matched_sessions) {
            const marks = [s.rejected ? 'later found wrong' : null, s.superseded ? 'superseded' : null].filter(Boolean);
            // The session's title where it says more than the task's (a task of one session has its title).
            const title = s.title && !sameTitle(s.title, t.title) ? ` · ${line(s.title, 70)}` : '';
            out.push(`   ${s.agent_name ?? s.agent} · ${shortTime(s.at)}${title}${marks.length ? `  (${marks.join(', ')})` : ''}`);
            if (s.started_by) out.push(`     in a session started by "${line(s.started_by.title ?? '', 60)}"`);
            out.push(`     ${hitLine(s)}`);
            const open = s.open;
            if (open?.terminal) out.push(`     open: ${open.folder ? `in ${open.folder}, ` : ''}${commandText(open.terminal, platform)}${open.missing ? `  (${s.agent_name} is not found on this computer)` : ''}`);
            else if (open?.file) out.push(`     file: ${open.file}`);
        }
    });
    out.push('');
    if (app) out.push(`In the KeepPlain app: Search, the same words, opens each session at its turn.`);
    if (more) out.push(`More: ${more}`);

    return out.join('\n').trimEnd();
}

/**
 * Runs the search: $home is KeepPlain's folder. {answer} with each matched session's open, or throws: a Failure with
 * the sentence to say (kind no_index without an index).
 */
export async function searchHere(home, { query, here = false, limit, cursor, cwd = process.cwd(), env = process.env, platform = process.platform }, { Failure = Error } = {}) {
    const [{ Server }, { INDEX_METHODS, catalog, heldIndex, indexState }] = await Promise.all([import('./serve.mjs'), import('./serve-index.mjs')]);
    const server = new Server({ home, env });
    try {
        const db = await heldIndex(server);
        if (!db) throw Object.assign(new Failure(NO_INDEX), { kind: 'no_index' });
        // Whether the index holds the sessions through, asked before the search and not after it: opening it may have just
        // emptied it for an update and started the run that reads it again (heldIndex), which can end in the moments the
        // search takes. The answer is then made of what was read when it was asked, and says so (the state after the run is
        // "complete": true, and the answer would claim that no session has the words).
        const before = await indexState(server, db);
        const params = { query, ...(limit ? { limit } : {}), ...(cursor ? { cursor } : {}) };
        if (here) {
            // A project of the index is a git repository (its sessions and its worktrees'): a folder outside one has none.
            const root = repositoryRoot(cwd);
            if (!root) throw new Failure(`--here keeps to this folder's git repository, and ${cwd} is in none. Without --here: every project.`);
            const project = [...(await catalog(server, db)).projects.values()].find((p) => p.root && samePlace(p.root, root));
            if (!project) throw new Failure(`The index has no sessions of ${root}. Without --here: every project.`);
            Object.assign(params, { project: project.key, scope: 'project' });
        }
        let answer;
        try {
            answer = await INDEX_METHODS['search.query'].run(server, params);
        } catch (e) {
            if (e?.code === -32005) throw Object.assign(new Failure(NO_INDEX), { kind: 'no_index' });
            if (e?.code === -32602) throw new Failure(e.message);
            throw e;
        }
        // Where each session ran and its file: what opens it.
        const where = db.query('select cwd, path from sessions where id = ?');
        const agents = detectAgents(env);
        for (const t of answer.tasks) {
            for (const s of t.matched_sessions) {
                const row = where.get(s.session_id);
                const resume = resumeLine(s.agent, s.session_id, agents, platform);
                s.open = { folder: row?.cwd ?? null, terminal: resume?.argv ?? null, ...(resume?.missing ? { missing: true } : {}), file: row?.path ?? null };
            }
        }

        return { answer, indexOn: localOn(home), state: before && !before.complete ? before : await indexState(server, db) };
    } finally {
        server.close();
    }
}

/** What an index that has not read every session yet says under the results ($state: IndexState, not complete). */
export function unread(state) {
    const read = `${state.sessions} session${state.sessions === 1 ? '' : 's'}`;
    if (state.why === 'upgrade') return `The index is being read again after an update of KeepPlain (${read} so far): what it has not read yet is not found. keepplain index status says how far it is.`;

    return `The index has not read every session yet (${read} so far): keepplain index reads the rest.`;
}

/** `keepplain search`, from scripts/keepplain.mjs. */
export async function main(args, { home, json = false, Failure = Error, emit = (o) => console.log(JSON.stringify(o)), print = console.log } = {}) {
    const { available } = await import('./store.mjs');
    const ready = await available();
    if (!ready.ok) throw new Failure(ready.why.replace('The local index needs', 'keepplain search needs'));
    let given;
    try {
        given = parseArgs(args);
    } catch (e) {
        throw new Failure(e.message);
    }
    if (!given.query) throw new Failure('What to look for? keepplain search <words> [--here] [--limit=N]: the words of a prompt, an error, a file or a class.');
    const { answer, indexOn, state } = await searchHere(home, given, { Failure });
    if (json) return emit({ query: given.query, ...answer, index_on: indexOn, index: state });
    const more = answer.next_cursor === null ? null : ['keepplain search', ...args.filter((a) => !a.startsWith('--cursor=') && a !== '--json'), `--cursor=${answer.next_cursor}`].join(' ');
    const partial = Boolean(state && !state.complete && state.why !== 'failed');
    print(render(answer, { query: given.query, app: appInstalled(), more, partial }));
    // What the index has not read is not found: said, with how far it is (IndexState, serve.mjs).
    if (partial) print(unread(state));
    // An index the agents do not keep up to date: what it has is what was read when it was last built.
    if (!indexOn) print('The index is off: it has the sessions read when it was last built. keepplain index on keeps it up to date.');
}
