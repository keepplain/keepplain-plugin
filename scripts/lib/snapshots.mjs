/**
 * Git snapshots of the working tree at each turn (KeepPlain plan, stage 11.3): what the agent changed, Bash and
 * subagents included, and what the person changed by hand between its answers.
 *
 * A snapshot is a tree written from a temporary index, never the person's own: their branch, index and files stay as
 * they are. Trees are chained as commits in the reflog of one ref per session, refs/keepplain/<session>, so `git gc`
 * keeps them; the ref itself points at HEAD, so `git log --all` (and an agent's `git log --all -S` looking for where
 * code came from) does not list them: each session's first snapshot holds the whole tree and matched every search.
 * A plain `git push` does not send such refs. Nothing leaves the machine here: /keepplain:build turns the snapshots
 * into "git-changes" lines of the session it sends, after the preview.
 *
 * ~/.keepplain/snapshots/<session>.json holds the list {kind: start|prompt|stop, at, tree, head}; <session>.index is
 * the temporary index. Best effort throughout: no git, no repository or a failing command means no snapshot.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { samePlace } from './paths.mjs';
import { privateDir, writePrivate } from './credentials.mjs';
import { gitRanOutOfTime, gitSkipped, gitTimeout, required } from './programs.mjs';
import { SESSION_ID } from './session.mjs';
import { gitFileChange } from './slim.mjs';

/**
 * A snapshot slower than this is a slow one; SLOW_IN_A_ROW of them turn snapshots off for the session. Each git command
 * of a snapshot has this long as well: one that runs out of it is stopped and ends the snapshot (outOfBudget).
 */
export const BUDGET_MS = 3000;
/**
 * The person should not wait on every prompt, but one slow snapshot is the machine busy for a moment (a test run, a
 * build), not the repository: off for good, the session's later work and commits would be nobody's.
 */
const SLOW_IN_A_ROW = 3;
/** New files bigger than this are data, not code: left out of the snapshot. */
export const MAX_NEW_FILE = 1_000_000;
const MAX_NEW_FILES = 2000;
const MAX_COMMITS = 50;
const KEEP_DAYS = 14;
const REF = 'refs/keepplain/';
const LEGACY_REF = 'refs/coders-talk/';

// commit-tree needs a name even where the person set none; the snapshot commits are never theirs.
const IDENTITY = { GIT_AUTHOR_NAME: 'keepplain', GIT_AUTHOR_EMAIL: 'snapshots@keepplain.com', GIT_COMMITTER_NAME: 'keepplain', GIT_COMMITTER_EMAIL: 'snapshots@keepplain.com' };

export function snapshotDir(env = process.env) {
    return join(env.KEEPPLAIN_HOME || join(homedir(), '.keepplain'), 'snapshots');
}

/** onTimeout is called when the command ran out of its timeout: by then it is stopped, on Windows with all it started. */
function git(cwd, args, { env = process.env, input = null, timeout = BUDGET_MS, maxBuffer = 16 * 1024 * 1024, onTimeout = null } = {}) {
    // Git that ran out of its time a moment ago in this process is not waited for again (programs.mjs, gitLate).
    if (gitSkipped()) {
        onTimeout?.();
        return null;
    }
    const began = Date.now();
    try {
        return execFileSync(required('git'), ['-C', cwd, '-c', 'core.quotePath=false', ...args], {
            encoding: 'utf8',
            env,
            input: input ?? undefined,
            stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'ignore'],
            timeout: gitTimeout(timeout),
            maxBuffer,
            windowsHide: true,
        }).replace(/\n$/, '');
    } catch (error) {
        if (gitRanOutOfTime(error, began)) onTimeout?.();

        return null;
    }
}

export function readSnapshots(sessionId, dir = snapshotDir()) {
    if (!SESSION_ID.test(sessionId ?? '')) return null;
    try {
        return JSON.parse(readFileSync(join(dir, `${sessionId}.json`), 'utf8'));
    } catch {
        return null;
    }
}

/** Written whole and renamed into place: auto mode may read it from another process while a hook writes. */
function writeSnapshots(state, dir) {
    const path = join(dir, `${state.session_id}.json`);
    writePrivate(`${path}.tmp`, JSON.stringify(state));
    renameSync(`${path}.tmp`, path);
}

/**
 * Takes one snapshot for a hook event ({session_id, cwd}). kind: start (SessionStart), prompt (UserPromptSubmit),
 * stop (Stop). Returns the entry written, or null.
 */
export function takeSnapshot(event, kind, { dir = snapshotDir(), now = Date.now(), budgetMs = BUDGET_MS } = {}) {
    const id = event?.session_id;
    if (!SESSION_ID.test(id ?? '') || !event.cwd) return null;
    const state = readSnapshots(id, dir) ?? { session_id: id, root: null, commit: null, snapshots: [] };
    if (state.disabled) return null;

    const began = Date.now();
    // A git command that ran out of the budget ends the snapshot there: the commands after it are not started.
    let late = false;
    const run = (cwd, args, options = {}) => (late ? null : git(cwd, args, { ...options, timeout: budgetMs, onTimeout: () => (late = true) }));
    const root = run(event.cwd, ['rev-parse', '--show-toplevel']);
    const gitDir = root && run(event.cwd, ['rev-parse', '--absolute-git-dir']);
    // Not a repository, or the session moved into another one: its snapshots would not compare. The same one spelt
    // another way (a junction, a share, the letters' case: lib/paths.mjs) is the same.
    if (!root || !gitDir || (state.root && !samePlace(state.root, root))) return null;

    privateDir(dir);
    const index = join(dir, `${id}.index`);
    // Starting from the person's index, git add re-reads only the files that changed since. The copy keeps the index's
    // time: git reads again a file written in the same second as the index (racy git), by the index file's own time; a
    // copy timed now (as copying does on some systems) has git trust that file's size and time, and a change that kept
    // both (RETRIES = 3 to 5, written in that second) was not seen. Set to the millisecond: never later than the
    // index's own time, so git reads again rather than less.
    try {
        const person = join(gitDir, 'index');
        const { atime, mtime } = statSync(person);
        copyFileSync(person, index);
        utimesSync(index, atime, mtime);
    } catch {
        rmSync(index, { force: true });
    }
    const env = { ...process.env, ...IDENTITY, GIT_INDEX_FILE: index };

    run(root, ['add', '-u', '--', '.'], { env });
    const others = (run(root, ['ls-files', '--others', '--exclude-standard', '-z'], { env }) ?? '')
        .split('\0')
        .filter((f) => f && sizeOf(join(root, f)) <= MAX_NEW_FILE)
        .slice(0, MAX_NEW_FILES);
    if (others.length) run(root, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: others.join('\0') });
    const tree = run(root, ['write-tree'], { env });
    // git writes the index with the umask's mode; the folder is private anyway (0700).
    try {
        chmodSync(index, 0o600);
    } catch {
        // Windows, or no index written.
    }
    if (late) return outOfBudget(state, root, dir, budgetMs);
    if (!tree) return null;

    const head = run(root, ['rev-parse', '--verify', '-q', 'HEAD']);
    const last = state.snapshots[state.snapshots.length - 1];
    let commit = null;
    if (!last || last.tree !== tree) {
        commit = run(root, ['commit-tree', tree, '-m', `keepplain snapshot ${id}`, ...(state.commit ? ['-p', state.commit] : [])], { env });
        if (commit && !keepInReflog(root, `${REF}${id}`, commit, head, { env, run })) commit = null;
    }
    // The head may be the one that was not read: no entry without it either.
    if (late) return outOfBudget(state, root, dir, budgetMs);
    if (commit) state.commit = commit;

    const entry = { kind, at: new Date(now).toISOString(), tree, head };
    state.root = root;
    state.snapshots.push(entry);
    if (Date.now() - began > budgetMs) state.slow = (state.slow ?? 0) + 1;
    else delete state.slow;
    if (state.slow >= SLOW_IN_A_ROW) state.disabled = 'slow';
    writeSnapshots(state, dir);

    return entry;
}

/**
 * The ref goes to the snapshot and on to HEAD: the snapshot stays in the ref's reflog, whose entries `git gc` keeps
 * for 30 days at least (gc.reflogExpireUnreachable; snapshots go after 14), while `git log --all` walks only from HEAD, already in the person's history.
 * Without a HEAD yet (a repository with no commit) the ref stays on the snapshot.
 */
function keepInReflog(root, ref, commit, head, { run = git, ...options } = {}) {
    if (run(root, ['update-ref', '--create-reflog', '-m', 'keepplain snapshot', ref, commit], options) === null) return false;
    if (head) run(root, ['update-ref', '--create-reflog', '-m', 'keepplain snapshot', ref, head], options);

    return true;
}

/**
 * A git command of the snapshot ran out of the budget. Nothing is written for this turn: a tree without the files git
 * had no time to list would show them all as added at the next snapshot that has them.
 *
 * It is a slow snapshot like any other, and SLOW_IN_A_ROW of them turn snapshots off, with one exception that goes at
 * once: the person's home folder is in the repository (its root is the home folder, or above it). That is a home
 * folder that is a repository (dotfiles, or a `git init` by mistake) around a session in some folder of it: listing its
 * new files is reading the whole disk of the person, at every hook of every session, and what such a snapshot would
 * hold is not the session's project. Any other repository, a big one whose package the session runs in among them, is
 * slow for a moment (a cold disk, a busy machine) and keeps its three tries.
 */
function outOfBudget(state, root, dir, budgetMs) {
    // Stopped on Windows, git has no moment to take its lock away, and the session's next snapshots would all fail on
    // it. The index is this session's own and the git that held the lock is gone.
    try {
        rmSync(join(dir, `${state.session_id}.index.lock`), { force: true });
    } catch {
        // Still held: the next snapshot fails on it and is not written.
    }
    state.slow = (state.slow ?? 0) + 1;
    // The home folder's repository, in git's own words, against the root git gave: no comparing of two spellings of a path.
    const home = process.env.KEEPPLAIN_USER_HOME || homedir();
    if (git(home, ['rev-parse', '--show-toplevel'], { timeout: budgetMs }) === root) state.disabled = 'outside';
    else if (state.slow >= SLOW_IN_A_ROW) state.disabled = 'slow';
    writeSnapshots(state, dir);

    return null;
}

function sizeOf(path) {
    try {
        return statSync(path).size;
    } catch {
        return Infinity;
    }
}

/**
 * The files changed between two trees, in the format of the session's own changes (slim.mjs), paths from the root.
 * A diff too big to read keeps only the counts.
 */
export function diffTrees(root, from, to) {
    const text = git(root, ['diff', '--no-color', '--no-ext-diff', '-M', from, to], { timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });
    if (text === null) return countsOnly(root, from, to);

    return parseDiff(text);
}

/** The files a `git diff` text changes, in the format of the session's own changes (slim.mjs), paths from the root. */
function parseDiff(text) {
    const changes = [];
    for (const block of text.split(/^diff --git /m).slice(1)) {
        const lines = block.split('\n');
        const header = lines[0].match(/^"?a\/(.+?)"? "?b\/(.+?)"?$/);
        let path = header?.[2] ?? null;
        let from = null;
        let op = 'update';
        const hunks = [];
        let inHunks = false;
        for (const line of lines.slice(1)) {
            if (!inHunks) {
                if (line.startsWith('new file mode')) op = 'add';
                else if (line.startsWith('deleted file mode')) op = 'delete';
                else if (line.startsWith('rename from ')) from = line.slice(12);
                else if (line.startsWith('rename to ')) {
                    path = line.slice(10);
                    op = 'move';
                } else if (line.startsWith('+++ ') && line !== '+++ /dev/null') path = unquote(line.slice(4)).replace(/^b\//, '');
                else if (line.startsWith('--- ') && op === 'delete') path = unquote(line.slice(4)).replace(/^a\//, '');
                else if (line.startsWith('@@')) inHunks = true;
            }
            if (inHunks && !line.startsWith('\\ No newline')) hunks.push(line);
        }
        while (hunks.length && hunks[hunks.length - 1] === '') hunks.pop();
        if (path) changes.push(gitFileChange(path, op, hunks, from ?? undefined));
    }

    return changes;
}

function unquote(path) {
    return path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
}

function countsOnly(root, from, to) {
    const text = git(root, ['diff', '--numstat', '-M', from, to], { timeout: 10_000 }) ?? '';

    return text.split('\n').filter(Boolean).map((line) => {
        const [add, del, path] = line.split('\t');
        const change = gitFileChange(path, 'update', []);

        return { ...change, additions: Number(add) || 0, deletions: Number(del) || 0, ...(change.withheld ? {} : { withheld: 'limit' }) };
    });
}

function commitsBetween(root, from, to) {
    const text = git(root, ['log', '--format=%H%x09%s', `--max-count=${MAX_COMMITS}`, `${from}..${to}`]) ?? '';

    return text.split('\n').filter(Boolean).reverse().map((line) => {
        const [sha, ...subject] = line.split('\t');

        return { sha, subject: subject.join('\t').slice(0, 200) };
    });
}

/**
 * The "git-changes" lines for a session: one per pair of neighbouring snapshots that differ. Up to a stop it is the
 * agent's work; up to a prompt, the person's edits between answers, unless the agent was still writing in between
 * (an interrupted answer calls no Stop, so its work shows up at the next prompt). Up to a start, the same: a session
 * resumed with --resume or -c starts again with SessionStart, so an edit made while it was closed lands there.
 *
 * @param agentTimes  timestamps (ms) of the agent's lines in the session
 */
export function gitChangeLines(sessionId, agentTimes = [], dir = snapshotDir()) {
    const state = readSnapshots(sessionId, dir);
    if (!state?.root || state.snapshots.length < 2) return [];

    const lines = [];
    for (let i = 1; i < state.snapshots.length; i++) {
        const a = state.snapshots[i - 1];
        const b = state.snapshots[i];
        if (a.tree === b.tree && a.head === b.head) continue;

        const start = Date.parse(a.at);
        const end = Date.parse(b.at);
        const agentWrote = agentTimes.some((t) => t > start && t <= end);
        const by = (b.kind === 'prompt' || b.kind === 'start') && !agentWrote ? 'human' : 'agent';
        const changes = a.tree === b.tree ? [] : diffTrees(state.root, a.tree, b.tree);
        const commits = a.head && b.head && a.head !== b.head ? commitsBetween(state.root, a.head, b.head) : [];
        if (changes.length || commits.length) lines.push({ type: 'git-changes', timestamp: b.at, by, changes, commits });
    }

    return lines;
}

/**
 * The snapshots of a session as the local index keeps them (scripts/local/index.mjs, readTree) and the send reads them
 * from there (local/tree-lines.mjs): {root, snapshots, intervals: [{from, to, kind, by, changes, commits}]}, one
 * interval per pair of neighbouring snapshots whose trees differ or whose HEAD moved (commits: the commits made between
 * them, as gitChangeLines has them; a pair with a commit alone has changes []), by
 * as gitChangeLines tells it (agent up to a stop, or when the agent wrote in between; human up to a prompt or a start
 * otherwise); null when the session has none. The diffs come from one `git log -p` of the session's chain of snapshot
 * commits (each the snapshot before it as its parent): a git command a pair would cost a quarter of a second on Windows,
 * and a session has hundreds. A pair the chain does not hold (a commit that was not kept) is diffed on its own, up to
 * MAX_LOOSE of them; the rest have no changes read.
 *
 * @param agentTimes  timestamps (ms) of the agent's turns in the session
 */
export function snapshotIntervals(sessionId, agentTimes = [], dir = snapshotDir()) {
    const state = readSnapshots(sessionId, dir);
    if (!state?.root || !Array.isArray(state.snapshots) || !state.snapshots.length) return null;
    // readable: whether what the snapshots saw could be read (false: the repository is not there now, or git failed).
    const out = { root: state.root, snapshots: state.snapshots.length, disabled: state.disabled ?? null, readable: true, intervals: [] };
    // One tree and one HEAD all along (most sessions that changed nothing): no git to ask.
    if (new Set(state.snapshots.map((s) => s.tree)).size < 2 && new Set(state.snapshots.map((s) => s.head ?? null)).size < 2) return out;
    if (!existsSync(state.root)) return { ...out, readable: false };
    // The chain, oldest first: each commit's diff against its parent, keyed by the two trees.
    const byPair = new Map();
    // Only commits between them, the trees the same: no diffs to read.
    if (state.commit && new Set(state.snapshots.map((s) => s.tree)).size > 1) {
        const text = git(state.root, ['log', '--reverse', '--first-parent', '-p', '-M', '--no-color', '--no-ext-diff', '--format=%x00%H %T %P', state.commit], { timeout: 120_000, maxBuffer: 512 * 1024 * 1024 });
        if (text === null) return { ...out, readable: false };
        const treeOf = new Map();
        for (const part of text.split('\0').slice(1)) {
            const cut = part.indexOf('\n');
            const [sha, tree, parent] = (cut < 0 ? part : part.slice(0, cut)).trim().split(' ');
            treeOf.set(sha, tree);
            if (parent && treeOf.has(parent)) byPair.set(`${treeOf.get(parent)}>${tree}`, cut < 0 ? '' : part.slice(cut + 1));
        }
    }
    let loose = 0;
    const commitsOf = new Map();
    for (let i = 1; i < state.snapshots.length; i++) {
        const [a, b] = [state.snapshots[i - 1], state.snapshots[i]];
        if (a.tree === b.tree && a.head === b.head) continue;
        const key = `${a.tree}>${b.tree}`;
        let changes = [];
        if (a.tree !== b.tree) {
            if (byPair.has(key)) changes = parseDiff(byPair.get(key));
            else if (loose++ < MAX_LOOSE) changes = diffTrees(state.root, a.tree, b.tree);
            else changes = null;
        }
        // The commits made between them, as gitChangeLines sends them (a pair with only a commit is an interval too).
        const heads = a.head && b.head && a.head !== b.head ? `${a.head}..${b.head}` : null;
        if (heads && !commitsOf.has(heads)) commitsOf.set(heads, commitsBetween(state.root, a.head, b.head));
        const commits = heads ? commitsOf.get(heads) : [];
        if (!changes?.length && !commits.length) continue;
        const [start, end] = [Date.parse(a.at), Date.parse(b.at)];
        const agentWrote = agentTimes.some((t) => t > start && t <= end);
        const by = (b.kind === 'prompt' || b.kind === 'start') && !agentWrote ? 'human' : 'agent';
        out.intervals.push({ from: a.at, to: b.at, from_kind: a.kind, kind: b.kind, by, changes: changes ?? [], commits });
    }

    return out;
}

/** The pairs of snapshots a reading diffs one by one, when the chain of commits does not hold them. */
const MAX_LOOSE = 20;

/**
 * The slimmed session lines with the git lines put in place: the agent's work after the last line written before the
 * snapshot, the person's edits right before the prompt they led to.
 */
export function withGitLines(lines, gitLines) {
    if (!gitLines.length) return lines;
    const parsed = lines.map((l) => {
        try {
            return JSON.parse(l);
        } catch {
            return null;
        }
    });
    const time = (d) => (d?.timestamp ? Date.parse(d.timestamp) : NaN);
    const isPrompt = (d) => d?.type === 'user' && !d.isMeta && (typeof d.message?.content === 'string' || (Array.isArray(d.message?.content) && d.message.content.some((b) => b?.type === 'text')));

    // Where each git line goes: before the index of the line it precedes.
    const before = new Map();
    for (const g of gitLines) {
        const at = Date.parse(g.timestamp);
        let slot = parsed.length;
        if (g.by === 'human') {
            // The first prompt written at or after the snapshot (the hook runs as the prompt is submitted).
            const i = parsed.findIndex((d) => isPrompt(d) && time(d) >= at - 2000);
            if (i >= 0) slot = i;
        } else {
            const i = parsed.findIndex((d) => time(d) > at);
            if (i >= 0) slot = i;
        }
        before.set(slot, [...(before.get(slot) ?? []), JSON.stringify(g)]);
    }

    const out = [];
    lines.forEach((line, i) => out.push(...(before.get(i) ?? []), line));
    out.push(...(before.get(lines.length) ?? []));

    return out;
}

/** Agent line times of the slimmed session, for gitChangeLines. */
export function agentTimes(lines) {
    const times = [];
    for (const line of lines) {
        if (!line.includes('"assistant"')) continue;
        try {
            const d = JSON.parse(line);
            if (d.type === 'assistant' && d.timestamp) times.push(Date.parse(d.timestamp));
        } catch {
            // not a session line
        }
    }

    return times;
}

/**
 * Old snapshots go: the files after KEEP_DAYS, and in this repository the refs of sessions whose files are gone.
 * Not right after a send: a session that grows is sent again, and needs the same chain.
 */
export function pruneSnapshots(cwd, { dir = snapshotDir(), now = Date.now() } = {}) {
    if (existsSync(dir)) {
        for (const name of readdirSync(dir)) {
            const path = join(dir, name);
            if (now - mtimeOf(path) > KEEP_DAYS * 86_400_000) rmSync(path, { force: true });
        }
    }
    const refs = cwd ? git(cwd, ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(subject)', REF]) : null;
    let head;
    for (const line of (refs ?? '').split('\n').filter(Boolean)) {
        const [ref, tip, subject] = line.split('\t');
        if (!existsSync(join(dir, `${ref.slice(REF.length)}.json`))) git(cwd, ['update-ref', '-d', ref]);
        // A ref left on its snapshot, by an earlier version or before the repository's first commit: into the reflog.
        else if (subject?.startsWith('keepplain snapshot ') && (head ??= git(cwd, ['rev-parse', '--verify', '-q', 'HEAD']))) keepInReflog(cwd, ref, tip, head);
    }
    // The plugin's refs from before its rename: nothing reads them, and their snapshots filled `git log --all`.
    const legacy = cwd ? git(cwd, ['for-each-ref', '--format=%(refname)', LEGACY_REF]) : null;
    for (const ref of (legacy ?? '').split('\n').filter(Boolean)) git(cwd, ['update-ref', '-d', ref]);
}

function mtimeOf(path) {
    try {
        return statSync(path).mtimeMs;
    } catch {
        return 0;
    }
}
