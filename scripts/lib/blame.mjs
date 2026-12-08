/**
 * `keepplain blame <file>`: git blame of a file, each line put to the agent session behind its commit (the site's
 * docs/blame-view-plan.md). Git runs here and the code stays here: the site gets the file's path and its commits (sha,
 * path, title, Agent-Session trailer, dates) and answers with their sessions (POST /api/v1/blame), the same lookup an
 * agent's search_my_work makes for one commit. A trailer that names a session the site does not hold is looked for on
 * this computer. The terminal gets the code with a gutter of agent and session, --json the same for the desktop app.
 */
import { execFile } from 'node:child_process';
import { required } from './programs.mjs';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import { relativeTo } from './edits.mjs';
import { Failure } from './failure.mjs';
import { mergeTeam, needsTeam } from './blame-team.mjs';

const run = promisify(execFile);

/** The sha git blame gives the lines not committed yet. */
export const UNCOMMITTED = '0'.repeat(40);

/** Commits one request to the site carries (BlameSessions::MAX_COMMITS). */
export const PER_REQUEST = 100;

/** Commits of a file looked up, the newest first; older ones are "not looked up". */
export const MAX_COMMITS = 300;

/** A longer file needs -L: its blame would not fit a screen nor the desktop's view. */
export const MAX_LINES = 10_000;

/** Sessions on this computer a blame looks for by their trailer. */
const MAX_LOCAL = 20;

const SESSION_ID = /^[A-Za-z0-9_-]{8,100}$/;
const HEADER = /^([0-9a-f]{40}) (\d+) (\d+)(?: (\d+))?$/;

/** The agents' colours in a terminal of 256 colours, as the site's /blame page paints them. */
const COLORS = { 'claude-code': 208, codex: 33, cursor: 245, pi: 35, antigravity: 135 };
const DIM = 242;

/** Width of the gutter's text: the mark, the agent and the session's name. */
const GUTTER = 32;

/**
 * `git blame --porcelain`: each line's commit and text, and each commit's author, time, title and file name. The
 * porcelain gives a commit's details the first time it comes; a later group of its lines repeats the header only.
 *
 * @returns {{lines: {n: number, commit: string, text: string}[], commits: Record<string, {author: ?string, author_time: ?string, summary: string, filename: ?string, previous: ?string, boundary: boolean}>}}
 */
export function parsePorcelain(text) {
    const lines = [];
    const commits = {};
    let current = null;
    for (const line of String(text).split('\n')) {
        if (line.startsWith('\t')) {
            if (current) lines.push({ n: current.n, commit: current.sha, text: line.slice(1).replace(/\r$/, '') });
            continue;
        }
        const head = HEADER.exec(line);
        if (head) {
            current = { sha: head[1], n: Number(head[3]) };
            commits[head[1]] ??= { author: null, author_time: null, summary: '', filename: null, previous: null, boundary: false };
            continue;
        }
        if (!current || line === '') continue;
        const space = line.indexOf(' ');
        const [key, value] = space === -1 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
        const commit = commits[current.sha];
        if (key === 'author') commit.author = value;
        else if (key === 'author-time') commit.author_time = new Date(Number(value) * 1000).toISOString();
        else if (key === 'summary') commit.summary = value;
        else if (key === 'filename') commit.filename = value;
        else if (key === 'previous') commit.previous = value.split(' ')[0];
        else if (key === 'boundary') commit.boundary = true;
    }

    return { lines, commits };
}

/** One git command in $cwd; its output, or a Failure-like Error with git's own words. */
export async function git(cwd, args, timeoutMs = 60_000) {
    try {
        const { stdout } = await run(required('git'), ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, windowsHide: true });

        return stdout;
    } catch (e) {
        const said = String(e.stderr ?? '').trim().split('\n').filter(Boolean).pop();
        throw new Failure(said ? `git: ${said}` : `git ${args[0]} failed: ${e.message}`);
    }
}

/**
 * The repository a file is in and the file's path in it, as git names it. The file must be in the working tree, or
 * given with a commit (--rev) to blame it as it was there.
 */
export async function locate(file, cwd, rev = null) {
    const absolute = isAbsolute(file) ? file : resolve(cwd, file);
    let folder = existsSync(absolute) && statSync(absolute).isDirectory() ? absolute : dirname(absolute);
    while (!existsSync(folder) && dirname(folder) !== folder) folder = dirname(folder);
    if (existsSync(absolute) && statSync(absolute).isDirectory()) throw new Failure(`${file} is a folder: blame takes a file.`);
    // Not there is said first, wherever it would have been (changed 30.11.2026: outside git it was "not in a git
    // repository"); a binary file, before git reads it (git's own test: a zero byte in its first 8000).
    if (!rev && !existsSync(absolute)) throw new Failure(`${file} does not exist. To blame it as it was in a commit, give --rev=<commit>.`);
    if (!rev && binary(absolute)) throw new Failure(`${file} is a binary file: blame reads text files.`);
    const root = (await git(folder, ['rev-parse', '--show-toplevel']).catch(() => '')).trim();
    if (!root) throw new Failure(`${file} is not in a git repository.`);
    // Not relative(): git names the root by its long, real path, the file may come by a short name (C:\Users\RUNNER~1).
    const path = relativeTo(root, absolute);
    if (!path) throw new Failure(`${file} is not in the repository at ${root}.`);

    return { root, path };
}

/** Whether the file is binary, as git tells it: a zero byte in its first 8000 bytes. */
export function binary(file) {
    let fd;
    try {
        fd = openSync(file, 'r');
        const head = Buffer.alloc(8000);
        return head.subarray(0, readSync(fd, head, 0, head.length, 0)).includes(0);
    } catch {
        return false;
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}

/** How many lines the file has, as git blame counts them (a last line without its end counts). */
export function lineCount(file) {
    const text = readFileSync(file, 'utf8');
    if (!text) return 0;
    const n = text.split('\n').length;

    return text.endsWith('\n') ? n - 1 : n;
}

/** An `Agent-Session: <value>` line: the key as git matches a trailer's (any case), one value, nothing after it. */
const NAMED = /^[ \t]*agent-session[ \t]*:[ \t]*(\S+)[ \t]*$/i;

/**
 * The sessions a commit's message names: the value of every `Agent-Session:` line standing on a line of its own,
 * anywhere in the message, indented or not, in the order they come, each once. Not only the trailer block: a squash
 * merge keeps the squashed commits' messages one under another (GitHub's), or indented under "Squashed commit of the
 * following:" (git merge --squash), and only the last one's trailer is still a trailer there (changed 06.12.2026: the
 * others' sessions were lost once the work was older than edits_before reaches). A mention inside a sentence is not
 * such a line. The values as written, a session id or agentsview's `<agent>:<id>`.
 */
export function namedSessions(message) {
    const ids = [];
    for (const line of String(message ?? '').split('\n')) {
        const value = NAMED.exec(line.replace(/\r$/, ''))?.[1];
        if (value && !ids.includes(value)) ids.push(value);
    }

    return ids;
}

/** When each commit was made and the sessions its message names (namedSessions), a few hundred commits a call. */
export async function details(root, shas) {
    const found = {};
    for (let i = 0; i < shas.length; i += 200) {
        // -z: the commits apart by a NUL, a message being several lines.
        const text = await git(root, ['log', '-z', '--no-walk=unsorted', '--format=%H%x09%cI%x09%B', ...shas.slice(i, i + 200)]);
        for (const entry of text.split('\0')) {
            const [sha, at, ...message] = entry.replace(/^\n/, '').split('\t');
            if (/^[0-9a-f]{40}$/.test(sha ?? '')) found[sha] = { committed_at: at || null, agent_sessions: namedSessions(message.join('\t')).slice(0, 20) };
        }
    }

    return found;
}

/**
 * The file's commits, through renames: for each, when the file was committed before it (after: the site puts a commit
 * by hand to the edits made since then, ChangeSearch edits_before, not to older ones another commit took); the names
 * the file had (names: its edits in the sessions are kept under the name it had then); when it was last committed
 * (last: an edit after it is not committed yet).
 */
export async function fileHistory(root, path, rev) {
    const text = await git(root, ['log', '--follow', '--format=%H%x09%cI', '--name-only', ...(rev ? [rev] : []), '--', path]).catch(() => '');
    const history = [];
    const names = new Set([path]);
    for (const line of text.split('\n').map((l) => l.replace(/\r$/, ''))) {
        const [sha, at] = line.split('\t');
        if (/^[0-9a-f]{40}$/.test(sha ?? '') && at) history.push([sha, at]);
        else if (line.trim() && history.length) names.add(line.trim());
    }
    const after = {};
    history.forEach(([sha], i) => {
        if (history[i + 1]) after[sha] = history[i + 1][1];
    });

    return { after, names: [...names].slice(0, 20), last: history[0]?.[1] ?? null };
}

/**
 * The blame of $file with the session behind each commit, and with $edits the agent's edit behind each line. One call
 * of the two steps below (readBlame, then lookUp): the terminal's and --json's answer.
 */
export async function collectBlame(options) {
    return lookUp(await readBlame(options), options);
}

/**
 * The first step: what git says, at once. {result: {file, root, rev, lines, commits}, context}: each commit without
 * its sessions yet (sessions [], none 'unknown', and 'uncommitted' for the lines not committed), and without when it
 * was committed and its trailers (committed_at null, agent_sessions []: lookUp fills them in); context is what the
 * second step needs, not part of the answer. Each git command takes a quarter of a second to start on Windows: this
 * step waits for git blame alone (the repository's root is asked beside it), and the rest (the commits' times and
 * trailers, the file's history, the project's key) starts now and is waited for by the second. The file must have at
 * most MAX_LINES lines, or be given $lines (git blame's -L).
 */
export async function readBlame({ file, cwd = process.cwd(), rev = null, lines = null, ignoreWhitespace = false, projectKey = () => null }) {
    if (!file) throw new Failure('Which file? keepplain blame <file>');
    if (lines !== null && !/^\d+(,[+-]?\d+)?$/.test(lines)) throw new Failure(`-L takes <from>,<to> line numbers, as git blame does: ${lines}`);
    if (rev !== null && (!/^[\w./~^@{}-]{1,200}$/.test(rev) || rev.startsWith('-'))) throw new Failure(`That is not a commit: ${rev}`);
    const blameArgs = (path) => ['blame', '--porcelain', ...(ignoreWhitespace ? ['-w'] : []), ...(lines ? ['-L', lines] : []), ...(rev ? [rev] : []), '--', path];
    // A file of the working tree is blamed from its own folder while its repository is looked for.
    const absolute = isAbsolute(file) ? file : resolve(cwd, file);
    const here = rev === null && existsSync(absolute) && statSync(absolute).isFile();
    const [{ root, path }, early] = await Promise.all([locate(file, cwd, rev), here ? git(dirname(absolute), blameArgs(basename(absolute))).catch((e) => e) : null]);
    // A file git does not track (new and not added yet, one it ignores, or a repository with no commit): each line not
    // committed, put to the edits after the last commit as any such line is.
    const untracked = here && early instanceof Error && NOT_IN_HEAD.test(early.message);
    if (early instanceof Error && !untracked) throw early;
    const history = fileHistory(root, path, rev);
    const blamed = untracked ? untrackedLines(absolute, lines) : parsePorcelain(early ?? (await git(root, blameArgs(path))));
    const ignored = untracked ? await git(root, ['check-ignore', '-q', '--', path]).then(() => true, () => false) : false;
    if (blamed.lines.length > MAX_LINES && lines === null) {
        history.catch(() => {});
        throw new Failure(`${path} has ${blamed.lines.length} lines. Blame a part of it: -L <from>,<to>.`);
    }

    const shas = Object.keys(blamed.commits).filter((sha) => sha !== UNCOMMITTED);
    const pending = Promise.all([details(root, shas), history]);
    // Waited for by lookUp; a failure is its to tell.
    pending.catch(() => {});
    const commits = {};
    for (const [sha, c] of Object.entries(blamed.commits)) {
        commits[sha] = {
            short: sha.slice(0, 7), subject: sha === UNCOMMITTED ? null : c.summary, author: c.author, author_time: c.author_time,
            committed_at: null, path: c.filename ?? path, agent_sessions: [],
            sessions: [], team: [], closed: [], none: sha === UNCOMMITTED ? 'uncommitted' : 'unknown', local: null,
        };
    }

    return {
        // tracked false: git does not track the file (ignored: because it ignores it), so it has no commit and no past.
        result: { file: path, root, rev: rev ?? 'HEAD', lines: blamed.lines, commits, ...(untracked ? { tracked: false, ignored } : {}) },
        context: { project: null, projectKey, path, rev, pending },
    };
}

/** What git says of a file it has no HEAD version of: a new file not added yet, an ignored one, a repository with no commit. */
const NOT_IN_HEAD = /no such path '.*' in HEAD|no such ref: HEAD|bad revision 'HEAD'/;

/**
 * A file git does not track, as git blame gives a file whose lines are none of them committed: its lines (CR before
 * the line's end dropped, as git blame drops it), all UNCOMMITTED; $lines ("from,to", -L's) the part asked for.
 */
function untrackedLines(absolute, lines) {
    const all = readFileSync(absolute, 'utf8').split('\n');
    if (all.at(-1) === '') all.pop();
    let [from, to] = [1, all.length];
    if (lines) {
        const [a, b] = lines.split(',');
        from = Number(a);
        to = b === undefined ? from : /^[+-]/.test(b) ? from + Number(b) - (Number(b) > 0 ? 1 : 0) : Number(b);
        if (from > all.length) throw new Failure(`git: fatal: file ${absolute} has only ${all.length} lines`);
        to = Math.min(to, all.length);
    }
    const out = [];
    for (let n = from; n <= to; n++) out.push({ n, commit: UNCOMMITTED, text: all[n - 1].replace(/\r$/, '') });

    return { lines: out, commits: { [UNCOMMITTED]: { author: 'Not Committed Yet', author_time: null, summary: 'Version of new file', filename: null, previous: null, boundary: false } } };
}

/**
 * A first step's answer, as readBlame gives one, for the block of lines a commit $rev left in $path (Blame's Earlier
 * versions: lib/blame-history.mjs, serve-blame.mjs): each line that commit's, added marking the ones it added; its
 * time and trailers asked as readBlame asks them ($dated: details' promise for several commits at once, one git run);
 * the file's history ($history: fileHistory's promise, one for all the
 * versions of a block). The second step (lookUp) then puts the commit to its sessions and each line to its edit by the
 * very rules of a blame.
 */
export function readAt({ root, path, rev, subject = null, author = null, author_time = null, lines, history, dated = null, projectKey = () => null }) {
    const commits = { [rev]: { short: rev.slice(0, 7), subject, author, author_time, committed_at: null, path, agent_sessions: [], sessions: [], team: [], closed: [], none: 'unknown', local: null } };
    const pending = Promise.all([dated ?? details(root, [rev]), history]);
    pending.catch(() => {});

    return {
        result: { file: path, root, rev, lines: lines.map((l) => ({ n: l.n, commit: rev, text: l.text, ...(l.added ? { added: true } : {}) })), commits },
        context: { project: null, projectKey, path, rev, pending },
    };
}

/**
 * The second step, over the first's answer: the sessions behind its commits and, with $edits, the edit behind each
 * line. $ask posts one request's body to the site (or answers it from the local index) and returns its answer, or is
 * null when this computer is not signed in; $local describes a session of this computer by its id, or returns null;
 * $edits (local/blame-edits.mjs) takes the result and the context and gives {edits, lines: [{n, edit, ...}]}, the lines
 * in the result's order. status: ok, signed_out, or unreachable with the site's or the network's message. The first
 * step's result is changed in place and returned, with its summary and sessions.
 */
export async function lookUp({ result, context }, { ask = null, local = null, edits = null, team = null, isLocal = () => false } = {}) {
    const { commits } = result;
    // What the first step started: each commit's time and trailers, the file's history, the project's key.
    const [dated, history] = await context.pending;
    for (const [sha, commit] of Object.entries(commits)) {
        commit.committed_at = dated[sha]?.committed_at ?? null;
        commit.agent_sessions = dated[sha]?.agent_sessions ?? [];
    }
    Object.assign(context, { after: history.after, names: history.names, last_commit_at: history.last });
    context.project = context.projectKey ? context.projectKey(result.root) : null;
    const { project, path, after } = context;
    const shas = Object.keys(commits).filter((sha) => sha !== UNCOMMITTED);
    // The newest commits first: those are the ones agents made. Older than the limit, not looked up.
    const time = (sha) => Date.parse(commits[sha].committed_at ?? commits[sha].author_time ?? '') || 0;
    const asked = [...shas].sort((a, b) => time(b) - time(a));
    let status = ask ? 'ok' : 'signed_out';
    let message = null;
    if (ask && project) {
        for (const sha of asked.slice(MAX_COMMITS)) commits[sha].none = 'not_asked';
        const wanted = asked.slice(0, MAX_COMMITS);
        try {
            for (let i = 0; i < wanted.length; i += PER_REQUEST) {
                const answer = await ask({
                    project_key: project, path,
                    commits: wanted.slice(i, i + PER_REQUEST).map((sha) => ({
                        sha, path: commits[sha].path, subject: commits[sha].subject?.slice(0, 200) || null, agent_sessions: commits[sha].agent_sessions,
                        committed_at: commits[sha].committed_at, after: after[sha] ?? null,
                    })),
                });
                for (const [sha, found] of Object.entries(answer?.commits ?? {})) {
                    if (!commits[sha]) continue;
                    commits[sha].sessions = Array.isArray(found.sessions) ? found.sessions : [];
                    commits[sha].closed = Array.isArray(found.closed) ? found.closed : [];
                    commits[sha].none = found.none ?? null;
                }
            }
        } catch (e) {
            status = e.status === 401 ? 'signed_out' : 'unreachable';
            message = e.message;
            for (const sha of wanted) {
                if (commits[sha].none === 'not_found' || commits[sha].none === 'not_sent' || commits[sha].sessions.length || commits[sha].closed.length) continue;
                commits[sha].none = 'unknown';
            }
        }
    } else if (ask && !project) {
        status = 'unreachable';
        message = 'This repository has no project key here.';
    }

    // Team blame (lib/blame-team.mjs): with the sessions read from this computer, the site is asked about the commits
    // none of them surely made, in a team's repository only; $team says whether it may be and how ({status, ask}).
    // What it says goes beside this computer's sessions (team, closed), never into them: those are the index's.
    let teamState = null;
    if (team) {
        teamState = { status: 'ok', asked: 0 };
        const wanted = project ? asked.slice(0, MAX_COMMITS).filter((sha) => needsTeam(commits[sha])) : [];
        const way = project ? await Promise.resolve(team(result.root)).catch(() => ({ status: 'unreachable' })) : { status: 'no_project' };
        teamState.status = way.status;
        if (way.site) teamState.site = way.site;
        if (way.ask && wanted.length) {
            try {
                const answer = await way.ask({
                    project_key: project, path,
                    commits: wanted.map((sha) => ({
                        sha, path: commits[sha].path, subject: commits[sha].subject?.slice(0, 200) || null, agent_sessions: commits[sha].agent_sessions,
                        committed_at: commits[sha].committed_at, after: after[sha] ?? null,
                    })),
                });
                teamState.asked = wanted.length;
                for (const [sha, found] of Object.entries(answer)) if (commits[sha]) mergeTeam(commits[sha], found, isLocal);
            } catch (e) {
                teamState.status = e.status === 401 ? 'signed_out' : e.status === 429 ? 'rate_limited' : 'unreachable';
            }
        }
    }

    // A trailer naming a session the site does not hold (or that was not asked): it may be on this computer, not sent.
    if (local) {
        const looked = new Map();
        for (const sha of asked) {
            const commit = commits[sha];
            if (commit.sessions.length || commit.team?.length || commit.closed.length || !['not_sent', 'unknown'].includes(commit.none)) continue;
            for (const id of commit.agent_sessions.filter((id) => SESSION_ID.test(id))) {
                if (!looked.has(id) && looked.size >= MAX_LOCAL) break;
                if (!looked.has(id)) looked.set(id, await Promise.resolve(local(id)).catch(() => null));
                if (looked.get(id)) {
                    // sent: false when the site said it holds no such session, null when it was not asked.
                    commit.local = { id, ...looked.get(id), sent: commit.none === 'not_sent' ? false : null };
                    break;
                }
            }
        }
    }

    // The edit behind each line, from the local index: its lines take {edit, match, ...} beside {n, commit, text}.
    const found = edits ? await edits(result, context) : null;
    if (found) found.lines.forEach((l, i) => Object.assign(result.lines[i], l));
    const { file, root, rev, lines } = result;

    return withShown({ file, root, rev, status, ...(message ? { message } : {}), ...(teamState ? { team: teamState } : {}), lines, commits, ...(found ? { edits: found.edits, kept_since: found.kept_since ?? null } : {}) });
}

/** What the gutter says of a commit: its agent (for the colour), the mark, the words and how many more sessions. */
function shownOf(commit, names, { team: teamAsked = false } = {}) {
    const name = (agent) => names[agent] ?? agent ?? 'Agent';
    const team = commit.team ?? [];
    // A session of this computer found only by the edits before the commit yields to the one the site names (a
    // teammate's commit pulled here, which this person's earlier edit of the file did not make).
    const [first] = commit.sessions.length && !needsTeam(commit) ? commit.sessions : team.length ? [] : commit.sessions;
    const more = commit.sessions.length + team.length + commit.closed.length - 1;
    if (!first && team[0]) {
        const t = team[0];
        return { agent: t.agent ?? null, mark: t.own ? '●' : '○', text: `${name(t.agent)} · ${t.mine ? '' : `${t.author ?? 'a teammate'} · `}${t.title || 'untitled session'}`, more: Math.max(0, more) };
    }
    if (first) return { agent: first.agent ?? null, mark: first.own ? '●' : '○', text: `${name(first.agent)} · ${first.title || 'untitled session'}`, more: Math.max(0, more) };
    if (commit.closed[0]) return { agent: commit.closed[0].agent ?? null, mark: '●', text: `${name(commit.closed[0].agent)} · ${commit.closed[0].author ?? 'a teammate'} · no access`, more: Math.max(0, more) };
    if (commit.local) {
        const about = String(commit.local.title || commit.local.first_prompt || 'a session on this computer').replace(/\s+/g, ' ').trim();

        return { agent: commit.local.agent, mark: '○', text: `${name(commit.local.agent)} · ${about}`, more: 0 };
    }
    const words = {
        uncommitted: 'not committed yet', not_sent: 'session not sent', not_found: 'no session found', not_asked: 'not looked up',
        // A team's repository: the site holds the session, and the team's settings may not show it to this person.
        ...(teamAsked ? { not_sent: 'no session you can see' } : {}),
    };

    return { agent: null, mark: ' ', text: words[commit.none] ?? `${commit.short} ${commit.subject ?? ''}`.trim(), more: 0 };
}

/** The gutter of each commit, the lines by agent, and the sessions of the file with how many lines each wrote. */
function withShown(result, names = {}) {
    const counts = new Map();
    const sessions = new Map();
    for (const commit of Object.values(result.commits)) commit.shown = shownOf(commit, { ...AGENT_NAMES, ...names }, { team: result.team?.status === 'ok' });
    for (const line of result.lines) {
        const commit = result.commits[line.commit];
        // With the edit behind each line (the local index), the lines are counted by who wrote them: the edit's agent and
        // session; a line no agent edit wrote is no agent's, whatever its commit's sessions.
        if (result.edits) {
            const edit = line.edit ? result.edits[line.edit] : null;
            // A line no edit here wrote, of a commit a teammate's session made (team_session): that session's.
            const other = !edit && line.none === 'team_session' ? teamSession(commit) : null;
            if (other) {
                counts.set(other.agent ?? 'other', (counts.get(other.agent ?? 'other') ?? 0) + 1);
                sessions.set(other.key, { ...other, lines: (sessions.get(other.key)?.lines ?? 0) + 1 });
                continue;
            }
            const kind = edit ? edit.agent ?? 'other' : line.none === 'by_hand' ? 'by_hand' : line.commit === UNCOMMITTED ? 'uncommitted' : 'none';
            counts.set(kind, (counts.get(kind) ?? 0) + 1);
            if (edit) {
                const s = commit.sessions.find((x) => x.id === edit.session) ?? { id: edit.session, agent: edit.agent, agents: [edit.agent], title: edit.title, url: null, own: edit.own, found_by: edit.found_by };
                sessions.set(edit.session, { key: edit.session, ...s, closed: false, local: false, lines: (sessions.get(edit.session)?.lines ?? 0) + 1 });
            }
            continue;
        }
        const kind = commit.sessions[0] || commit.team?.[0] || commit.closed[0] || commit.local ? (commit.shown.agent ?? 'other') : commit.none === 'uncommitted' ? 'uncommitted' : 'none';
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
        const session = commit.sessions[0] && (!needsTeam(commit) || !commit.team?.length) ? { key: commit.sessions[0].id, ...commit.sessions[0], closed: false, local: false }
            : commit.team?.[0] || commit.closed[0] ? teamSession(commit)
            : commit.closed[0] ? { key: commit.closed[0].url, ...commit.closed[0], closed: true, local: false }
                : commit.local ? { key: `local:${commit.local.id}`, ...commit.local, closed: false, local: true } : null;
        if (session) sessions.set(session.key, { ...session, lines: (sessions.get(session.key)?.lines ?? 0) + 1 });
    }

    return {
        ...result,
        summary: [...counts].map(([kind, lines]) => ({ kind, lines })).sort((a, b) => b.lines - a.lines),
        sessions: [...sessions.values()].sort((a, b) => b.lines - a.lines),
    };
}

/** What the terminal says of the site's part (result.team); nothing where it was not asked and need not be. */
const TEAM_WORDS = {
    ok: (t) => (t.asked ? `Teammates' sessions: asked the site about ${t.asked} commit${t.asked === 1 ? '' : 's'} (no code sent). Off: keepplain blame team off` : null),
    signed_out: () => "Teammates' sessions were not looked up: the saved sign-in was not accepted. Run keepplain login.",
    rate_limited: () => "Teammates' sessions were not looked up: the site asks to wait a minute.",
    unreachable: () => "Teammates' sessions were not looked up: the site did not answer.",
    unsafe_site: () => "Teammates' sessions were not looked up: the site's address is not https.",
};

/** The site's session behind $commit as the file's list of sessions keeps it: one the person reads, else one closed. */
function teamSession(commit) {
    const [t] = commit.team ?? [];
    if (t) return { key: t.id, ...t, closed: false, local: false, remote: true };
    const [c] = commit.closed;

    return c ? { key: c.url, ...c, closed: true, local: false, remote: true } : null;
}

const AGENT_NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', cursor: 'Cursor', pi: 'Pi', antigravity: 'Antigravity', copilot: 'Copilot', 'gemini-cli': 'Gemini CLI', windsurf: 'Windsurf', aider: 'Aider' };

/** What a line says when the local index found no agent edit that wrote it, in a commit it found sessions for. */
const UNBOUND = { not_in_edits: 'no agent edit wrote it', cut: "the agent's edit, cut short", withheld: 'edited, content not kept', by_hand: 'by hand, between turns', between_turns: 'changed between turns', during_turns: 'changed, by whom not known' };

/**
 * The gutter of one line. With the edits of the local index: an edit's line says its agent and the person's request
 * it answered (the session's title without one); a line no edit wrote, in a commit of sessions, says so rather than
 * lend it the session; the others as their commit. Without them, its commit's (shownOf).
 */
function gutterOf(result, line) {
    const commit = result.commits[line.commit];
    if (!result.edits || line.edit === undefined) return commit.shown;
    const edit = line.edit ? result.edits[line.edit] : null;
    if (edit) {
        const about = String(edit.request?.text || edit.title || 'untitled session').replace(/\s+/g, ' ').trim();

        return { agent: edit.agent, mark: edit.own ? '●' : '○', text: `${AGENT_NAMES[edit.agent] ?? edit.agent ?? 'Agent'} · “${about}”`, more: 0 };
    }
    if (UNBOUND[line.none]) return { agent: null, mark: ' ', text: UNBOUND[line.none], more: 0 };

    return commit.shown;
}

/** The blame for a terminal: the gutter on the first line of each run of a session's lines, a bar of its colour on all. */
export function renderBlame(result, { color = false } = {}) {
    const paint = (code, text) => (color ? `\x1b[38;5;${code}m${text}\x1b[0m` : text);
    const colorOf = (agent) => COLORS[agent] ?? (agent ? 250 : DIM);
    const cut = (text, width) => (text.length > width ? `${text.slice(0, width - 1)}…` : text.padEnd(width));
    // With the edits, a line of no agent may still be in a commit of a session: none says no agent edit wrote it.
    const label = (kind) => ({ none: result.edits ? 'no agent edit' : 'no session', uncommitted: 'not committed', by_hand: 'by hand' })[kind] ?? AGENT_NAMES[kind] ?? kind;
    const width = String(result.lines.at(-1)?.n ?? 1).length;
    const out = [`${result.file}${result.rev !== 'HEAD' ? ` at ${result.rev}` : ''}`, ''];
    let previous = null;
    for (const line of result.lines) {
        const shown = gutterOf(result, line);
        // Lines of one edit (or, without edits, commits of one session) read as one block: its words once.
        const said = `${shown.mark} ${shown.text}${shown.more ? ` +${shown.more}` : ''}`;
        const tint = colorOf(shown.agent);
        out.push(`${paint(tint, color ? '▌' : '')}${paint(shown.agent ? tint : DIM, cut(said === previous ? '' : said, GUTTER))} ${paint(DIM, String(line.n).padStart(width))} │ ${line.text}`);
        previous = said;
    }
    if (!result.lines.length) out.push('(an empty file)');
    out.push('', `Lines: ${result.summary.map((s) => `${label(s.kind)} ${s.lines}`).join(' · ')}`);
    if (result.sessions.length) {
        out.push('', 'Sessions:');
        for (const s of result.sessions) {
            const name = AGENT_NAMES[s.agent] ?? s.agent ?? 'Agent';
            const what = s.closed ? `${s.author ?? 'a teammate'}, no access${s.team ? ` (team ${s.team})` : ''}`
                : s.local ? `${String(s.title || s.first_prompt || s.id).replace(/\s+/g, ' ').slice(0, 80)} (${s.sent === false ? 'not sent' : 'on this computer'})`
                    : s.remote && !s.mine ? `${s.author ?? 'a teammate'} · ${s.title || 'untitled session'}` : s.title;
            out.push(`  ${paint(colorOf(s.agent), `${s.own === false || s.local ? '○' : '●'} ${name}`)}  ${what}  ${s.lines} line${s.lines === 1 ? '' : 's'}${s.url ? `  ${s.url}` : ''}`);
        }
    }
    if (result.status === 'signed_out') out.push('', 'Sign in to see the sessions behind these lines: keepplain login');
    else if (result.status === 'unreachable') out.push('', `The sessions were not looked up: ${result.message}`);
    const team = result.team ? TEAM_WORDS[result.team.status]?.(result.team) : null;
    if (team) out.push('', team);

    return out.join('\n');
}
