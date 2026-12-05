/**
 * Observations on a session's turns, and the verdict a ranking draws from them (docs/memory-plan.md on the site,
 * section 4; stage M1). What is stored is an observation; a verdict (rejected, superseded) is worked out here at serve
 * time and kept nowhere: a commit unreachable from HEAD may be alive after a rebase, so the fact is kept, the conclusion
 * is not (plan, principle 5).
 *
 * The unit is an agent's response: the run of its turns between one of the person's messages and the next. responsesOf
 * cuts the session's turns into responses; each carries what it changed and committed, and three observations read from
 * the person's behaviour around it:
 *   - interrupted: the person's next message is "[Request interrupted by user]". The flag sits on that marker in the
 *     turns (lib/turns.mjs, which is generated and not edited); here it is moved to the response it interrupted;
 *   - undone: the response changed files and, right after, the work was undone — a git checkout/restore/revert/reset, or
 *     the person's next message beginning with a word of undoing;
 *   - redone: the next response edited the same files again.
 * agent_marked comes from the memory's turn_marks (memory-records.mjs, mark_turn); git and disk observations come from
 * the repository and the working tree (gitObservations, diskObservations), worked out lazily and cached by HEAD.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentHead, repositoryRoot } from '../lib/git.mjs';
import { gitPath } from './changes.mjs';
import { personWords } from './viewer.mjs';

/** SHELL_TOOLS of changes.mjs, kept in step: the tools that run a shell command. */
const SHELL_TOOLS = new Set(['bash', 'shell', 'sh', 'zsh', 'powershell', 'pwsh', 'cmd', 'exec', 'exec_command', 'local_shell', 'shell_command', 'container.exec', 'run_terminal_cmd', 'run_shell_command', 'terminal', 'execute_command', 'run_command']);

/** git that throws away changes a session made: checkout of a path, restore, revert, reset. Not a dry run of them. */
const UNDO = /(?:^|[;&|(\n]|\$\()\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:\S*[/\\])?git(?:\.exe)?\s+(?:-[cC]\s+\S+\s+|--\S+(?:=\S+)?\s+)*(?:checkout\s+(?:--\s|\S*\s+--\s|\.(?:\s|$)|HEAD\b|-f\b)|restore\b|revert\b(?![^;&|\n]*--dry-run)|reset\s+(?:--hard|--mixed|HEAD\b|\S+\b))/;

/** The person asking, in their first words, to undo the last work. A narrow list: a word-list is noisy (plan, section 4). */
const UNDO_WORDS = /^\s*(?:no[,.!\s]|нет[,.!\s]|отмени|откати|отка[тч]|верни(?:\s+как\s+было)?|revert\b|undo\b|roll\s*back\b|rollback\b|discard\b|убери\s+(?:эти|это|всё|все)\b)/iu;

/** The shell command a tool turn ran, or ''. Same shape as changes.mjs gitCommitOf reads. */
function commandOf(turn) {
    if (!turn.call) return '';
    const tool = String(turn.call).toLowerCase().split(/__|[/:]/).pop();
    if (!SHELL_TOOLS.has(tool)) return '';
    const text = String(turn.text ?? '');
    const brace = text.indexOf('{');
    if (brace >= 0) {
        try {
            const input = JSON.parse(text.slice(brace));
            const value = input?.command ?? input?.cmd ?? input?.CommandLine ?? '';
            return Array.isArray(value) ? value.filter((v) => typeof v === 'string').join(' ') : String(value);
        } catch {
            // input cut short: fall through to the raw text
        }
    }

    return text;
}

/**
 * The session's turns cut into agent responses, newest last: {start, end, from, at, asked, changed, files, shas, undoCmd,
 * interrupted, nextUserText}. start and end are turn cursors (inclusive). files are the paths it changed; shas, the
 * commits it made; undoCmd, whether it ran a git command that throws work away; from and at, when its first and its
 * last turn were; asked, whether it answers the person's own words (viewer.mjs, personWords) and not only a message
 * of another session, a subagent's report or the app's, which cut a response in two as well.
 */
export function responsesOf(turns) {
    const responses = [];
    let cur = null;
    // Whether the person spoke since the response before: the first response answers them too.
    let asked = true;
    const close = () => {
        if (cur) responses.push(cur);
        cur = null;
    };
    turns.forEach((turn, i) => {
        // A version an edit went back on is the earlier session's responses, observed there.
        if (turn.rewound) return;
        if (turn.role === 'user') {
            close();
            // What the person said next, in their own words (viewer.mjs, personWords): a message another session sent, a
            // subagent's report or the app's event is no correction of theirs, nor are the lines they pasted.
            const said = personWords(turn);
            if (said !== null) asked = true;
            const last = responses[responses.length - 1];
            if (last && said !== null) {
                if ((turn.flags ?? []).includes('interrupted')) last.interrupted = true;
                else last.nextUserText = said;
            }
            return;
        }
        if (!cur) {
            cur = { start: i, end: i, from: null, at: null, asked, changed: false, files: new Set(), shas: [], undoCmd: false, interrupted: false, nextUserText: null };
            asked = false;
        }
        cur.end = i;
        if (typeof turn.at === 'number') {
            cur.from ??= turn.at;
            cur.at = turn.at;
        }
        const path = typeof turn.change?.path === 'string' ? turn.change.path : null;
        if (path && !turn.change.outside && !turn.change.root) {
            cur.changed = true;
            cur.files.add(gitPath(path));
        }
        const sha = turn.commit?.sha;
        if (typeof sha === 'string' && /^[0-9a-f]{7,40}$/i.test(sha)) cur.shas.push(sha.toLowerCase());
        if (UNDO.test(commandOf(turn))) cur.undoCmd = true;
    });
    close();

    return responses;
}

/**
 * The behavioural observations of each response: interrupted, undone, redone. undone and redone look one response
 * ahead, so they need the whole list. A response that changed nothing is neither undone nor redone.
 */
export function behaviouralMarks(responses) {
    return responses.map((r, i) => {
        const next = responses[i + 1];
        const undone = r.changed && Boolean(next?.undoCmd || (r.nextUserText && UNDO_WORDS.test(r.nextUserText)));
        const redone = r.changed && Boolean(next && [...r.files].some((f) => next.files.has(f)));

        return { start: r.start, end: r.end, interrupted: Boolean(r.interrupted), undone, redone };
    });
}

/**
 * The agent's own marks on this session (memory.db turn_marks), each bound to the turn the person rejected. The agent
 * marks while handling the correction, so the mark lands in the response that answered it: the last one that had begun
 * by the time of the mark (by its first turn: its last one is written after the mark, and going by it bound every mark
 * one response too early). That response may be a later piece of the answer, cut off by a subagent's report or a
 * message that is not the person's: the answer starts at the piece that follows the person's words, and the rejected
 * turn is the response just before that. When the mark is in the first response (nothing before it, as a test that
 * marks straight after the turn), that response is the target. In a session without times the mark is taken as made in its last response.
 */
export function agentMarks(db, session, responses) {
    const rows = db.query('select at, text, memory from turn_marks where session = ? order by at').all(session);
    if (!rows.length || !responses.length) return [];

    return rows.map((row) => {
        let at = -1;
        for (let i = 0; i < responses.length; i++) if (responses[i].from != null && responses[i].from <= row.at + 2000) at = i;
        if (at < 0) at = responses.length - 1;
        while (at > 0 && !responses[at].asked) at--;
        // The rejected turn is the response before the answer; if there is none, the answer itself.
        const target = responses[at > 0 ? at - 1 : at];

        return { start: target.start, end: target.end, note: row.text, memory: row.memory ?? null };
    });
}

const git = (cwd, args) => {
    try {
        return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    } catch {
        return null;
    }
};
const isAncestor = (cwd, sha) => {
    try {
        execFileSync('git', ['-C', cwd, 'merge-base', '--is-ancestor', sha, 'HEAD'], { timeout: 5000, stdio: 'ignore', windowsHide: true });

        return true;
    } catch {
        return false;
    }
};

/** Cached per repository and HEAD: git answers do not change until HEAD moves (plan, section 4). */
const repoCache = new Map();
function repoFacts(cwd) {
    const root = repositoryRoot(cwd);
    if (!root) return null;
    const head = currentHead(cwd) ?? '';
    const key = `${root}\0${head}`;
    let facts = repoCache.get(key);
    if (!facts) {
        if (repoCache.size > 64) repoCache.clear();
        // Paths git saw renamed away from, over the reachable history: a file gone from such a path moved, it was not deleted.
        const renamed = new Set();
        const out = git(root, ['log', '-M', '--diff-filter=R', '--name-status', '--format=', '-n', '400', 'HEAD']) ?? '';
        for (const l of out.split('\n')) {
            const m = /^R\d*\t(.+?)\t(.+)$/.exec(l.trim());
            if (m) renamed.add(gitPath(m[1]));
        }
        facts = { root, head, renamed, revert: new Map(), ancestor: new Map() };
        repoCache.set(key, facts);
    }

    return facts;
}

/**
 * Git observations for a session's own commits ($shas), against the current HEAD of $cwd:
 *   - commit_reverted: a commit reachable from HEAD says "This reverts commit <sha>" for one of them;
 *   - commit_unreachable: a commit of this session is not an ancestor of HEAD, though it still exists (a rebase or squash
 *     changes the sha, so this alone is only a note, never a demotion).
 * {reverted: [sha], unreachable: [sha]}. Nothing when there is no repository or no commit.
 */
export function gitObservations(shas, cwd) {
    if (!shas?.length) return { reverted: [], unreachable: [] };
    const facts = repoFacts(cwd);
    if (!facts) return { reverted: [], unreachable: [] };
    const reverted = [];
    const unreachable = [];
    for (const sha of new Set(shas)) {
        if (!facts.revert.has(sha)) {
            const hit = git(facts.root, ['log', '--format=%H', '--grep', `This reverts commit ${sha}`, '--fixed-strings', '-n', '1', 'HEAD']);
            facts.revert.set(sha, Boolean(hit));
        }
        if (facts.revert.get(sha)) reverted.push(sha);
        if (!facts.ancestor.has(sha)) {
            const exists = git(facts.root, ['cat-file', '-e', `${sha}^{commit}`]) !== null;
            facts.ancestor.set(sha, exists ? isAncestor(facts.root, sha) : null);
        }
        if (facts.ancestor.get(sha) === false) unreachable.push(sha);
    }

    return { reverted, unreachable };
}

/**
 * Disk observations: a file the session changed that is gone from the working tree of $cwd and that git did not see
 * renamed away is file_deleted (the work it belonged to was taken out). A renamed path is not: the work lives under the
 * new name. {deleted: [path]}.
 */
export function diskObservations(files, cwd) {
    if (!files?.length) return { deleted: [] };
    const facts = repoFacts(cwd);
    if (!facts) return { deleted: [] };
    const deleted = [];
    for (const path of new Set(files.map(gitPath))) {
        if (existsSync(join(facts.root, path))) continue;
        if (facts.renamed.has(path)) continue;
        deleted.push(path);
    }

    return { deleted };
}

/** The shortest added line worth tracking: blanks, a lone brace or a bare keyword survive by chance and prove nothing. */
const LINE_MIN = 8;

/**
 * The lines a response added, by file (plan, section 4, "с M3 — строки переписаны"): the '+' lines of its change turns'
 * diffs. Only edits the index kept the diff text of — a change a git snapshot saw instead is sourced 'git' and carries a
 * note, not a diff (turns.mjs, preferGitChanges); a withheld, generated or over-limit file has no diff; a change outside
 * the repository is not this tree's; a shell edit is no change turn at all. Those files are not covered, by design.
 * Returns Map(path → [line]); a path with no usable added line is left out, so it is not judged.
 */
export function addedLinesOf(turns, response) {
    const byFile = new Map();
    for (let i = response.start; i <= response.end; i++) {
        const change = turns[i]?.change;
        if (!change || change.source === 'git' || change.withheld || change.outside || change.root) continue;
        const text = String(turns[i].text ?? '');
        if (!text.includes('@@') && !/^[+-]/m.test(text)) continue; // a note, not a diff
        const path = gitPath(change.path);
        const lines = byFile.get(path) ?? [];
        for (const raw of text.split('\n')) {
            if (raw.startsWith('+') && !raw.startsWith('+++')) {
                const content = raw.slice(1).trim();
                if (content.length >= LINE_MIN) lines.push(content);
            }
        }
        if (lines.length) byFile.set(path, lines);
    }

    return byFile;
}

/**
 * Whether a response's work was rewritten out of the working tree: a file it added lines to that is still on disk but
 * holds none of those lines (plan: did the written lines live to the working tree, closing uncommitted work too). A file
 * gone from disk is file_deleted's, not this. True when at least one still-present file has lost all its added lines.
 */
export function linesGone(root, byFile) {
    if (!root) return false;
    for (const [path, lines] of byFile) {
        if (!lines.length) continue;
        const full = join(root, path);
        if (!existsSync(full)) continue; // a deletion is file_deleted
        let current;
        try {
            current = readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
        } catch {
            continue;
        }
        if (!lines.some((l) => current.includes(l))) return true;
    }

    return false;
}

/** Which behavioural combinations have passed the precision gate and so enter the rejected verdict (plan, section 4). */
export const GATED = new Set([]);

/**
 * The verdict for one response, from the observations on it. Kept nowhere; worked out at ranking (plan, principle 5).
 *   rejected  agent_marked or commit_reverted, always; a gated behavioural combination that passed the precision gate.
 *   superseded  file_deleted.
 *   note  commit_unreachable alone — a rebase or squash, the work may be alive; it does not demote.
 * $marks: {agent_marked, agent_note, commit_reverted, interrupted, undone, redone, file_deleted, commit_unreachable}.
 */
export function verdict(marks, { gated = GATED } = {}) {
    const out = {};
    const behavioural = [marks.interrupted && marks.undone && 'interrupted+undone', marks.interrupted && marks.redone && 'interrupted+redone'].filter(Boolean);
    if (marks.agent_marked || marks.commit_reverted || behavioural.some((c) => gated.has(c))) {
        out.rejected = {
            by: marks.agent_marked ? 'agent' : marks.commit_reverted ? 'commit reverted' : behavioural.find((c) => gated.has(c)),
            ...(marks.agent_note ? { note: marks.agent_note } : {}),
        };
    }
    if (marks.file_deleted) out.superseded = { reason: 'file deleted' };
    else if (marks.lines_gone) out.superseded = { reason: 'lines rewritten' };
    if (!out.rejected && !out.superseded && marks.commit_unreachable) out.note = 'a commit of this session is not reachable from HEAD; a rebase or squash may have moved it';

    return out;
}

/**
 * All the observations of a session, by response: {responses, marks: [{start, end, ...observations}]}. $cwd is the
 * repository to read git and the working tree against (the session's folder); without it, only transcript and agent
 * observations. $db is the memory store for the agent's marks; without it, none.
 */
export function observe(turns, { db = null, session = null, cwd = null } = {}) {
    const responses = responsesOf(turns);
    const behaviour = behaviouralMarks(responses);
    const agent = db && session ? agentMarks(db, session, responses) : [];
    const shas = [...new Set(responses.flatMap((r) => r.shas))];
    const files = [...new Set(responses.flatMap((r) => [...r.files]))];
    const git = cwd ? gitObservations(shas, cwd) : { reverted: [], unreachable: [] };
    const disk = cwd ? diskObservations(files, cwd) : { deleted: [] };
    const reverted = new Set(git.reverted);
    const unreachable = new Set(git.unreachable);
    const deleted = new Set(disk.deleted);
    // The written-line survival check reads the files in the working tree at the repository's root (plan, section 4).
    const root = cwd ? repoFacts(cwd)?.root ?? null : null;
    const linesGoneAt = new Set();
    if (root) for (const r of responses) if (linesGone(root, addedLinesOf(turns, r))) linesGoneAt.add(r.start);

    const marks = responses.map((r, i) => {
        const a = agent.find((m) => m.start === r.start);

        return {
            start: r.start,
            end: r.end,
            agent_marked: Boolean(a),
            agent_note: a?.note ?? null,
            agent_memory: a?.memory ?? null,
            interrupted: behaviour[i].interrupted,
            undone: behaviour[i].undone,
            redone: behaviour[i].redone,
            commit_reverted: r.shas.some((s) => reverted.has(s)),
            commit_unreachable: r.shas.some((s) => unreachable.has(s)),
            file_deleted: [...r.files].some((f) => deleted.has(f)),
            lines_gone: linesGoneAt.has(r.start),
        };
    });

    return { responses, marks };
}

/** The mark covering turn $cursor, or null: the response it falls in. */
export const markAt = (marks, cursor) => marks.find((m) => cursor >= m.start && cursor <= m.end) ?? null;
