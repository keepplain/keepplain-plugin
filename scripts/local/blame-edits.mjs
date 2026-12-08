/**
 * Which edit of an agent wrote each line of a blamed file (lib/blame.mjs), from the local index: the session's turn
 * that made it, the person's request it answered, what the agent said before it, and the piece of its diff at that
 * place. The app's Blame screen draws a line's request beside it and the edit's "why" in its panel; `keepplain blame`
 * labels its gutter so.
 *
 * Which edits a line may come from (its scope):
 *   - a line of a commit the index put to sessions (blameAnswer: the session made the commit, its trailer names it, its
 *     git commit of that title; or edits_before, below): those sessions' edits of the file, under any name it had
 *     (git log --follow), up to the commit's time and a minute's slack for the clocks; for edits_before, only those
 *     after the file's commit before it; a line none of those wrote, also the project's other edits of the file in that
 *     time (after the commit before, within REWORK_DAYS, up to the commit): a commit its trailer puts to the session that
 *     made it, whose lines its side sessions wrote;
 *   - a line of a commit no session is known to have made (no trailer here, no agent's edit in that time): what the git
 *     snapshots saw change in that same time (snapshots_before), judged as below; none of it holding the line, it has
 *     no session still;
 *   - a line not committed yet: the edits of the file after its last commit by the sessions of this working tree (their
 *     folder in the repository's root), not of another worktree or copy of the project, whose changes are not here.
 * How a line is bound to one of them: each hunk of an edit's diff (its new side: the lines it kept around and the ones
 * it added) is laid over the file as runs of lines that match, grown from each added line; an added line belongs to
 * the place where its longest run holds it. A line goes to the latest edit of its scope that holds it at one place
 * (match text); else to the latest that holds it at several places equally (match repeated: the same text written
 * twice, a "return null;"); a blank line or a bracket between two lines one edit wrote, in the same commit, is that
 * edit's (match neighbors); a line past the kept part of the one edit of its scope that made the file (or wrote it
 * over whole), when its diff is cut, is that edit's, not checked (match past_cut; never a snapshot's change, whose
 * maker is judged by the lines it holds). Text alone, line by line, gave a
 * later edit's "}" written elsewhere (measured on this computer's index, 29.11.2026: one bound line in ten).
 * The edits of a scope are the agents' calls (changes) and what the plugin's git snapshots saw change between the
 * session's turns (tree_changes, schema 21), each ordered by when it began: an edit inside an interval is later than
 * what the snapshot at its start held. A snapshot sees the whole working tree, which sessions of any folder write into
 * (side by side in it, or a sync run from another repository): what one saw change may be another's work. So a call's
 * edit holding the line at that time wins over a snapshot's change; the change is this session's agent's only when a
 * command of its (or a subagent's) there writes the file by its text (changes.mjs, commandWrites), or no other session
 * of this computer was at work then; when one other session at work ran a command that writes the file, it is that
 * session's; else who did it is not known: between_turns (the person's interval), during_turns (the agent's), with the
 * sessions at work (others). by_hand only for the person's interval with no session at work at all.
 * A line no edit holds says why (none): not_in_edits, the agents' edits and snapshots in its scope wrote other lines
 * (snapshots says whether its sessions had any: true, it changed outside every session's turns or by a program; false,
 * by hand or by a command, nothing tells which); cut, an edit's diff is kept only in part (300 lines, 20 000 characters) and the line may be in the rest;
 * withheld, the file may hold secrets and its edits' content is not kept; and, from its commit: before_index (older
 * than the project's first session in the index, or than the keeping time), no_session (no session, no agent edit
 * before it), session_gone (its trailer names a session this computer does not have), not_asked (an old commit not
 * looked up), uncommitted (no agent edit of the file since its last commit), team_session (a commit no session here
 * surely made, whose session the site names: lib/blame-team.mjs). With
 * not_in_edits or cut, last: the edit of its scope that wrote at this place, and with not_in_edits what it wrote
 * there (wrote), when its runs say where.
 */
import { needsTeam } from '../lib/blame-team.mjs';
import { withinPlace } from '../lib/paths.mjs';
import { commandFolders, commandWrites, gitPath, isShellCall, QUIET_MS, requestBefore, shellCommand } from './changes.mjs';
import { REWORK_DAYS, subagentName, subagentOf, turnsOf } from './memory.mjs';
import { readable } from './safety.mjs';
import { unpackJson } from './store.mjs';
import { firstPromptLine } from './titles.mjs';
import { BUCKET } from './usage-hours.mjs';
import { isMessage, isPrompt } from './viewer.mjs';

/** The sha git blame gives the lines not committed yet (lib/blame.mjs, UNCOMMITTED). */
const UNCOMMITTED = '0'.repeat(40);

/** The clocks of the agent and of git may differ by this much (ChangeSearch::editsBefore). */
const SLACK_S = 60;

/** What the agent said before an edit, at most. */
const SAID_CHARS = 400;

/** A line too plain to tell one place from another: blank, brackets and the like. */
const plain = (text) => /^[\s{}()[\];,]*$/.test(text) || text.trim().length <= 2;

/**
 * A line whose text a script that holds it is likely to have written here (match script): three words of two letters
 * or more at least, not a "return false;", a "continue;", an "@endforeach", written in many places of many files.
 */
const telling = (text) => !plain(text) && (String(text).match(/[A-Za-z_Ѐ-ӿ][\wЀ-ӿ]+/g) ?? []).length >= 3;

/** A script's text that writes a file: open for writing, a write call, PowerShell's Set-Content. */
const WRITES_OUT = /\bopen\([^)\n]*,\s*['"][wax]|\.write(?:_text|_bytes)?\(|\b(?:writeFileSync|writeFile|appendFileSync|file_put_contents|WriteAllText)\(|\bSet-Content\b|\bOut-File\b/;

/** A shell command that runs a script file: an interpreter and what it is given. */
const INTERPRETED = /(?:^|[\s;&|(])(?:\S*[\\/])?(?:python3?|py|node|bun|deno|ruby|php|perl)(?:\.exe)?\s/i;

// A line as compared: without the CR of a CRLF file. Measured on this computer's index (29.11.2026): blanks at the
// end bound no line more; an indent left out bound mostly brackets at other places and lines indented again after the
// agent, which it did not write so. A tab of the indent as two spaces: Claude Code's structuredPatch, the diff its
// edits are kept by, writes each so (every one of 2 387 edits of tab-indented files on this computer, 30.11.2026; a
// tab inside a line it keeps), and no line of a tab-indented file was bound to the edit that wrote it (N1: 289 lines
// of one file told "the edits wrote other lines").
const norm = (text) => String(text).replace(/\r$/, '').replace(/^\t+/, (tabs) => '  '.repeat(tabs.length));
const seconds = (iso) => {
    const ms = Date.parse(iso ?? '');
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};
// The letters' case kept: the path is looked up on the disk (lib/paths.mjs), and where its case counts (Linux) a path
// in lower case is another one, or none.
const slash = (path) => String(path ?? '').replace(/\\/g, '/').replace(/\/+$/, '');

/**
 * What another session's shell command says of a file of this working tree ($path from its $root), as commandWrites:
 * by the file's path, whole (slashes, backslashes, Git Bash's /f/…) or from the folder the command runs in (that
 * session's, moved by a cd in it). Its name alone may be another file of that name (a memory folder's notes beside the
 * docs, another clone): not this one.
 */
function otherWrites(typed, path, root, cwd) {
    return commandWrites(String(typed ?? ''), { file: `${root}/${slash(path)}`, cwd: cwd ?? null });
}

/**
 * The hunks of a diff, each with its new side in order ([{text, added}]) and its lines as kept, and its numbers as its
 * header has them (old_count and new_count 1 where the header leaves them out, as git's). A patch without @@ (a new
 * file) is one hunk; its numbers null.
 */
export function hunksOf(diff) {
    const hunks = [];
    let hunk = null;
    for (const raw of String(diff).split('\n')) {
        if (raw.startsWith('@@')) {
            const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
            hunk = m
                ? { header: raw, old_start: Number(m[1]), old_count: m[2] === undefined ? 1 : Number(m[2]), new_start: Number(m[3]), new_count: m[4] === undefined ? 1 : Number(m[4]), side: [], lines: [] }
                : { header: raw, old_start: null, new_start: null, side: [], lines: [] };
            hunks.push(hunk);
            continue;
        }
        if (raw.startsWith('\\ No newline')) continue;
        if (!hunk) hunks.push((hunk = { header: null, old_start: null, new_start: null, side: [], lines: [] }));
        hunk.lines.push(raw.replace(/\r$/, ''));
        // Each line of the new side with where it is among the hunk's lines (line), for the places of its lines.
        const line = hunk.lines.length - 1;
        if (raw.startsWith('+')) hunk.side.push({ text: norm(raw.slice(1)), added: true, line });
        else if (raw.startsWith(' ')) hunk.side.push({ text: norm(raw.slice(1)), added: false, line });
        else if (raw === '') hunk.side.push({ text: '', added: false, line });
    }

    return hunks.filter((h) => h.side.some((e) => e.added));
}

/**
 * Where an edit's hunks lie in the file ($text: its lines; $at: each text's places). {claims: Map(place → {hunk,
 * several}), wrote: Map(place → text)}: the places of its added lines (several: the longest run holds the line at more
 * than one place), and beside its runs, the places where it wrote what the file no longer has.
 */
export function placesOf(hunks, text, at) {
    const claims = new Map();
    const wrote = new Map();
    const alts = new Map();
    const besides = [];
    hunks.forEach((h, k) => {
        const runs = new Map();
        h.side.forEach((e, j) => {
            if (!e.added) return;
            for (const p of at.get(e.text) ?? []) {
                let [j0, p0] = [j, p];
                while (j0 > 0 && p0 > 0 && h.side[j0 - 1].text === text[p0 - 1]) [j0, p0] = [j0 - 1, p0 - 1];
                const key = `${j0},${p0}`;
                if (runs.has(key)) continue;
                let [j1, p1] = [j, p];
                while (j1 + 1 < h.side.length && p1 + 1 < text.length && h.side[j1 + 1].text === text[p1 + 1]) [j1, p1] = [j1 + 1, p1 + 1];
                runs.set(key, { j0, p0, j1, len: j1 - j0 + 1 });
            }
        });
        const all = [...runs.values()];
        const held = new Set(all.flatMap((r) => Array.from({ length: r.len }, (_, k) => r.j0 + k)));
        for (const r of all) {
            if (r.len < 2) continue;
            // Two lines past a run's ends: what it wrote there, when the file has something else now. Not a line another
            // run of the hunk holds: then a line came in between, and the place is not where the edit wrote it.
            for (const j of [r.j0 - 2, r.j0 - 1, r.j1 + 1, r.j1 + 2]) {
                const p = r.p0 + (j - r.j0);
                if (j >= 0 && j < h.side.length && h.side[j].added && !held.has(j) && p >= 0 && p < text.length && text[p] !== h.side[j].text) besides.push({ k, r, p, text: h.side[j].text });
            }
        }
        h.side.forEach((e, j) => {
            if (!e.added) return;
            const covering = all.filter((r) => r.j0 <= j && j <= r.j1);
            if (!covering.length) return;
            const best = Math.max(...covering.map((r) => r.len));
            const places = [...new Set(covering.filter((r) => r.len === best).map((r) => r.p0 + (j - r.j0)))];
            // Its other places, by a run of two lines or more that is not the longest: where it wrote the line when its
            // longest run lies on a block like it that a later edit wrote (blameEdits, N2).
            for (const r of covering) {
                const p = r.p0 + (j - r.j0);
                if (r.len >= 2 && r.len < best && !places.includes(p)) alts.set(p, [...(alts.get(p) ?? []), { hunk: k, j, len: r.len, best: places }]);
            }
            for (const p of places) {
                const before = claims.get(p);
                const claim = { hunk: k, j, len: best, several: places.length > 1 };
                if (!before || (before.several && !claim.several) || before.len < claim.len) claims.set(p, claim);
            }
        });
    });

    // Only beside a run that is where the edit wrote it: one holding a line of the file at one place. A run that matches
    // by a repeat alone (ten "event.preventDefault();" in a file) says nothing of its neighbours (changed 30.11.2026: it
    // told "the agent wrote X here" of a line 150 lines from the edit).
    const sure = anchored(claims, hunks);
    for (const b of besides) {
        const at = (d) => sure.get(b.r.p0 + d);
        if (Array.from({ length: b.r.len }, (_, d) => at(d)).some((c, d) => c && c.hunk === b.k && !c.several && c.j === b.r.j0 + d)) wrote.set(b.p, b.text);
    }

    return { claims: sure, wrote, alts };
}

/**
 * The places a hunk holds at several places alike, kept only near where it lies for sure: within its own length of
 * the lines of that hunk that are at one place only. A "return null;" the edit wrote is not the one far away in the
 * file, where none of its hunks lies; a blank line or a bracket is never bound so (neighbors may give it the edit
 * around it). A line left at one place that way is at one place.
 */
function anchored(claims, hunks) {
    const span = new Map();
    for (const [p, c] of claims) {
        if (c.several) continue;
        const s = span.get(c.hunk) ?? { lo: p, hi: p };
        span.set(c.hunk, { lo: Math.min(s.lo, p), hi: Math.max(s.hi, p) });
    }
    const kept = new Map();
    const left = new Map();
    for (const [p, c] of claims) {
        if (!c.several) {
            kept.set(p, c);
            continue;
        }
        const s = span.get(c.hunk);
        const reach = hunks[c.hunk].side.length;
        if (!s || plain(hunks[c.hunk].side[c.j].text) || p < s.lo - reach || p > s.hi + reach) continue;
        kept.set(p, c);
        const key = `${c.hunk},${c.j}`;
        left.set(key, [...(left.get(key) ?? []), p]);
    }
    for (const places of left.values()) if (places.length === 1) kept.set(places[0], { ...kept.get(places[0]), several: false });

    return kept;
}

/** The diff of an edit (a row of changes) and its change: the session's turn, or a subagent's k-th change of the file. */
/**
 * Whether a turn's change is of the file $value names: its path is from the session's folder (or a root's), the index's
 * from the root of the file's repository (lib/places.mjs): the same file, the turn's one in a repository inside the
 * folder ("shop/app/pay.ts" for "app/pay.ts"), or in a session run inside its repository ("y.ts" for "app/y.ts").
 */
const ofFile = (change, value) => {
    const path = gitPath(change.path);
    return path === value || path.endsWith(`/${value}`) || value.endsWith(`/${path}`);
};

function diffOf(db, row, rows) {
    // What the git snapshots saw: its diff kept with it (tree_changes).
    if (row.tree) return { text: row.data ? String(unpackJson(row.data)) : '', change: { additions: row.additions, deletions: row.deletions, ...(row.truncated ? { truncated: true } : {}), ...(row.withheld ? { withheld: row.withheld } : {}) } };
    if (row.agent) {
        const sub = subagentOf(db, row.session, row.agent);
        const own = (sub?.turns ?? []).map((t, cursor) => ({ t, cursor })).filter(({ t }) => t.change && ofFile(t.change, row.value));
        // The rows of one subagent's changes of a file keep their order (changes.mjs, subagentChanges).
        const k = rows.filter((r) => r.session === row.session && r.agent === row.agent && r.value === row.value && r.id < row.id).length;
        const found = own[k];

        return found ? { text: String(found.t.text ?? ''), change: found.t.change, subCursor: found.cursor, subTurns: sub.turns, head: sub.head } : { text: '', change: null, subTurns: sub?.turns ?? [], head: sub?.head ?? null };
    }
    const t = turnsOf(db, row.session)[row.cursor];

    return t?.change && ofFile(t.change, row.value) ? { text: String(t.text ?? ''), change: t.change } : { text: '', change: null };
}

/** The last thing the agent said in $turns after $from and before $to, cut short; null when it said nothing there. */
function saidBefore(turns, from, to, show) {
    for (let i = to - 1; i > from && i >= 0; i--) {
        const t = turns[i];
        if (t?.role === 'user') return null;
        if (t?.role === 'assistant' && !t.call && String(t.text ?? '').trim()) {
            const text = show(String(t.text).trim().replace(/\s+/g, ' '));
            if (text.length <= SAID_CHARS) return text;
            const cut = text.slice(0, SAID_CHARS);

            return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), SAID_CHARS - 40)).trimEnd()}…`;
        }
    }

    return null;
}

/** A session's name as the lists give it (a row with title, first_prompt): its agent's, else what its first prompt is about. */
const sessionNamed = (s) => (s ? s.title || firstPromptLine(s.first_prompt) : '');

/** A session's parent ({id, title, first_prompt}) as requestOf takes it: {id, title}, or null. */
const namedParent = (p) => (p ? { id: p.id, title: sessionNamed(p) } : null);

/**
 * The request an edit answered: {cursor, text, at, from: person|session, prompt (its number among the person's) or
 * message}. A message of another session's says whose: by (its name), by_id (its address, local_…), by_session (its
 * id in the index): from the message's own tag, else, for the first message of a session another one started (which
 * names no one), from that session ($parent: sessions.parent with its title). A sender the tag names by its id alone:
 * its title in the index ($titleOf, changed 30.11.2026). by null only where none of these knows it.
 */
function requestOf(row, turns, show, parent = null, titleOf = () => null) {
    if (row.request_cursor === null || row.request_cursor === undefined) return null;
    // The person's change of a long quiet (an evening and a night between two turns): when in it they made it is not
    // known, and the prompt that ended it tells nothing of why (index.mjs, QUIET_MS; changed 30.11.2026, read so from
    // an index that kept the request).
    if (row.tree && row.by === 'human' && (row.at ?? 0) - (row.from_at ?? 0) > QUIET_MS / 1000) return null;
    const asked = turns[row.request_cursor];
    let [n, m] = [0, 0];
    for (let i = 0; i <= row.request_cursor && i < turns.length; i++) {
        if (isPrompt(turns[i])) n++;
        else if (isMessage(turns[i])) m++;
    }
    const o = asked?.origin ?? {};
    const first = m === 1 && !o.name && !o.id && !o.session;
    const line = (text) => String(text ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, 120) ?? '';
    const session = o.session ?? (first ? parent?.id ?? null : null);
    const sender = {
        by: show(o.name ?? (first && parent?.title ? line(parent.title) : session ? line(titleOf(session)) : '')) || null, by_id: o.id ?? null,
        by_session: session,
    };

    return {
        cursor: row.request_cursor, text: show(row.request ?? ''), at: typeof asked?.at === 'number' ? new Date(asked.at).toISOString() : null,
        ...(isPrompt(asked) ? { from: 'person', prompt: n } : isMessage(asked) ? { from: 'session', message: m, ...sender } : { from: null }),
    };
}

/**
 * The person's last prompt between the request and the edit, when there is one: a short one the request skips ("go
 * on", "start phase 1": changes.mjs takes a request of 20 characters and more). {cursor, prompt, text}, or null.
 */
function thenOf(row, turns, show) {
    const from = row.request_cursor ?? -1;
    let n = 0;
    let found = null;
    for (let i = 0; i < row.cursor && i < turns.length; i++) {
        if (!isPrompt(turns[i])) continue;
        n++;
        if (i > from) found = { cursor: i, prompt: n, text: show(String(turns[i].text ?? '').replace(/\[image\]\s*/g, '').trim().slice(0, 400)), at: typeof turns[i].at === 'number' ? new Date(turns[i].at).toISOString() : null };
    }

    return found;
}

/**
 * The edits behind the lines of a blame (lib/blame.mjs, lookUp's $edits): {edits: {key: Edit}, lines: [{edit, match} |
 * {edit: null, none, last?}]}, the lines in the blame's order. $result has the commits' sessions already (blameAnswer);
 * $context the file's names, its commits' times before them and its last commit (readBlame). $show: what the texts go
 * through (readable for an agent, visible for the person).
 */
export function blameEdits(db, result, context, { show = readable, keepFrom = null, cleared = new Map(), steps = false } = {}) {
    const { commits } = result;
    // Since when the index holds the project's sessions: its first one here, or the keeping time's start ($keepFrom,
    // cli.mjs keepCutoff), the later. A commit older than that was written before KeepPlain kept anything of it.
    // Its sessions are those of its folder and those that edited a file of it from another folder (changes.project).
    const firstSession = context.project ? db.query('select min(coalesce(started_at, source_mtime)) as at from sessions where project = ?1 or id in (select session from changes where project = ?1)').get(context.project)?.at ?? null : null;
    const keptSince = firstSession === null && keepFrom === null ? null : Math.max(firstSession ?? 0, keepFrom ?? 0);
    const text = result.lines.map((l) => norm(l.text));
    const at = new Map();
    text.forEach((t, i) => (at.get(t) ?? at.set(t, []).get(t)).push(i));
    const paths = [...new Set([context.path, ...(context.names ?? []), ...Object.values(commits).map((c) => c.path)].filter(Boolean))];
    const ids = new Set(Object.values(commits).flatMap((c) => c.sessions.map((s) => s.id)));
    const project = context.project ?? null;
    // Every edit of the file a line may come from: by the commits' sessions, and by the project's (edits_before, the
    // lines not committed); the latest first.
    const binds = [...paths, ...(project ? [project] : []), ...ids];
    // An edit is the project's by the repository its file is in (changes.project: lib/places.mjs, a repository inside
    // the session's folder or a worktree included); what the snapshots saw, by the session's own.
    const which = (owner) => `in (${paths.map(() => '?').join(',')}) and (${project ? `${owner} = ? or ` : ''}SESSION in (${[...ids].map(() => '?').join(',') || "''"}))`;
    // The changes the git snapshots saw are read from tree_changes, with their diffs (those of changes with basis
    // snapshot are the same, once more). Ordered by when they began: an edit of the agent's inside an interval is later
    // than what the snapshot at its start held, and wins the lines it wrote.
    const editRows = db.query(`select c.*, c.turn_at as order_at, s.agent as session_agent, s.cwd, s.title, s.first_prompt, s.snapshots from changes c join sessions s on s.id = c.session
        where c.kind = 'file' and (c.basis is null or c.basis != 'snapshot') and c.value ${which('coalesce(c.project, s.project)').replace('SESSION', 'c.session')}`).all(...binds);
    const seen = db.query(`select t.*, s.agent as session_agent, s.cwd, s.title, s.first_prompt, s.snapshots from tree_changes t join sessions s on s.id = t.session
        where t.path ${which('s.project').replace('SESSION', 't.session')}`).all(...binds)
        .map((t) => ({ ...t, id: `t${t.id}`, value: t.path, own: t.by === 'agent' ? 1 : 0, turn_at: t.at, order_at: t.from_at, agent: null, basis: 'snapshot', before: null, unconfirmed: 0, tree: true }));
    const rows = [...editRows, ...seen].sort((a, b) => (b.order_at ?? 0) - (a.order_at ?? 0) || (b.cursor ?? 0) - (a.cursor ?? 0) || String(b.id).localeCompare(String(a.id)));
    const root = slash(result.root);
    // Of this working tree: the folder an edit's file was in (changes.dir), else its session's, is this repository's
    // root or inside it, as the same place on the disk (lib/paths.mjs: a junction, a share, the case of the letters).
    const here = (row) => Boolean(row.dir ?? row.cwd) && withinPlace(row.dir ?? row.cwd, result.root);
    const lastCommit = seconds(context.last_commit_at) ?? 0;
    // Whether a session of this working tree after its last commit had snapshots: lines not committed that none saw.
    // Who else worked in a session's folder, and when: the person's change between a session's turns is theirs only when
    // no other session of that working tree was going on then.
    // Who else was at work while a snapshot saw a file change: the sessions of this computer, of any folder (a sync run
    // from another repository writes into this one), whose agent (or a subagent of theirs) had a turn in the interval.
    // Each with whether its turns there name the file or the working tree's folder, and its command there that writes
    // the file by its text (otherWrites: by the file's whole path, a name alone being maybe another file).
    const folder = slash(result.root).split('/').pop();
    const whoElse = new Map();
    // What a session's turns give every interval asked of it, read once a call (changed 30.11.2026: read again for each
    // interval, with 34 sessions at work beside 13 intervals a file's answer took half a second more): its turns of the
    // agent with their times, its subagents' heads, the folder each shell call starts in (when one is asked).
    const perSession = new Map();
    const sessionOf = (id, cwd) => {
        if (!perSession.has(id)) {
            const turns = turnsOf(db, id);
            let folders = null;
            const low = new Map();
            perSession.set(id, {
                turns, acts: turns.map((t, cursor) => ({ t, cursor })).filter(({ t }) => t.role !== 'user' && typeof t.at === 'number'),
                // A turn's text as its paths are compared: slashes, lower case (megabytes of tool output, once).
                text: (cursor) => low.get(cursor) ?? low.set(cursor, String(turns[cursor]?.text ?? '').replace(/\\+/g, '/').toLowerCase()).get(cursor),
                heads: db.query("select head from subagents where session = ? and kind = 'subagent'").all(id).map((r) => JSON.parse(r.head)),
                folders: () => (folders ??= commandFolders(turns, cwd)),
            });
        }
        return perSession.get(id);
    };
    const othersOf = (row) => {
        if (whoElse.has(row.id)) return whoElse.get(row.id);
        const [from, to] = [(row.from_at ?? 0) * 1000, (row.at ?? 0) * 1000];
        const found = [];
        // A session whose agent spent tokens in other hours only did nothing then: its turns are not opened (a long
        // interval spans the start and end of dozens of sessions; 87 opened for one file's answer). One with no hours
        // of usage at all (an agent whose tokens are not counted) is looked at by its turns.
        const hour = Math.floor(from / BUCKET) * BUCKET;
        for (const s of db.query(`select id, agent, title, first_prompt, cwd from sessions s where id != ? and coalesce(started_at, source_mtime) <= ? and coalesce(ended_at, started_at, source_mtime) >= ?
            and (exists (select 1 from usage u where u.session = s.id and u.hour >= ? and u.hour <= ?) or not exists (select 1 from usage u where u.session = s.id))`).all(row.session, to, from, hour, to)) {
            const kept = sessionOf(s.id, s.cwd);
            const active = kept.acts.filter(({ t }) => t.at >= from && t.at <= to);
            const subActive = kept.heads.some((head) => during(head, from, to));
            if (!active.length && !subActive) continue;
            // A path in a call's text, as typed or escaped in its JSON: one or two backslashes, or slashes. The file by its
            // folder and name ("server/hill.js", whole: not "throne-hill.js", not "./hill.js" of src/), its name alone
            // only at the repository's root (changed 30.11.2026: a name alone named another file of that name).
            const tail = String(row.value).split('/').slice(-2).join('/').toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const byPath = new RegExp(`(^|[^a-z0-9_.\\-])${tail}($|[^a-z0-9_\\-])`);
            const names = active.some(({ cursor }) => byPath.test(kept.text(cursor))) ? 'path'
                : active.some(({ cursor }) => kept.text(cursor).includes(folder.toLowerCase())) ? 'folder' : null;
            // Each call from the folder it starts in (a cd of an earlier call carries).
            const wrote = active.filter(({ t, cursor }) => isShellCall(t) && otherWrites(shellCommand(t), row.value, root, kept.folders().get(cursor) ?? s.cwd) === 'writes').at(-1) ?? null;
            found.push({ id: s.id, agent: s.agent, title: sessionNamed(s) || null, names, writes: Boolean(wrote), command: wrote ? wrote.cursor : null, cwd: s.cwd ?? null });
        }
        // Those whose turns name the file first, then the working tree's folder.
        const rank = { path: 0, folder: 1 };
        found.sort((x, y) => (rank[x.names] ?? 2) - (rank[y.names] ?? 2));
        whoElse.set(row.id, found);
        return found;
    };
    // Whether the sessions of this working tree after its last commit had snapshots: true, false, or cleared (they had,
    // and what they saw the person cleared: not known whether it holds a line).
    const hereWatched = project ? db.query('select id, cwd, snapshots, coalesce(ended_at, started_at, source_mtime) as at from sessions where project = ? and snapshots > 0').all(project).filter((r) => here(r) && r.at > lastCommit * 1000) : [];
    // $cleared: Map(session → when the person cleared what its snapshots saw: tree-store.mjs, clearedTimes). What they saw
    // up to then is gone; what they saw after (the session went on) is kept as any (changed 30.11.2026).
    const clearedAfter = (id, t) => cleared.has(id) && cleared.get(id) > t;
    const hereSnapshots = hereWatched.some((r) => clearedAfter(r.id, lastCommit * 1000)) ? 'cleared' : hereWatched.length > 0;
    // Of a commit's lines: whether what the snapshots saw of a session that may have written them was cleared, the
    // commit's own sessions, its scope's, or the project's at work in its window.
    const clearedOfProject = cleared.size && project ? db.query('select id, coalesce(started_at, source_mtime) as began, coalesce(ended_at, started_at, source_mtime) as ended from sessions where project = ? and snapshots > 0').all(project).filter((r) => cleared.has(r.id)) : [];
    // Its part of the commit's window cleared: a session cleared after the window began (what it saw there before the
    // clear is gone).
    const clearedIn = (scope, commit) => cleared.size > 0 && ([...scope.all.map((r) => r.session), ...(commit?.sessions ?? []).map((x) => x.id)].some((id) => clearedAfter(id, (scope.window?.from ?? 0) * 1000))
        || (scope.window !== null && clearedOfProject.some((r) => r.began <= scope.window.to * 1000 && Math.min(r.ended, cleared.get(r.id)) >= scope.window.from * 1000)));

    // The scope of each commit's lines, and of the lines not committed: {first, then}. A line is looked for in the
    // edits of its commit's sessions first; one none of them wrote, in the other edits of the file in the commit's time
    // (edits_before): a commit its trailer puts to the session that made it, whose code its side sessions wrote.
    // The change a snapshot of one session saw, as the work of another session at work then whose command writes the
    // file: that session's, at that command's turn, with its request; seen_in, the session whose snapshots saw it.
    const asOther = (e, writer) => {
        const turns = turnsOf(db, writer.id);
        const [requestCursor, request] = requestBefore(turns, writer.command);
        return {
            ...e, row: {
                // Its folder, the writer's: its command's paths are from there (commandOf; changed 30.11.2026: without it a
                // command that writes the file by its path from the folder was told "unknown").
                ...e.row, id: `${e.row.id}@${writer.id}`, session: writer.id, session_agent: writer.agent, title: writer.title, first_prompt: null, cwd: writer.cwd ?? null,
                cursor: writer.command, request_cursor: requestCursor, request, by: 'agent', command: writer.command, command_agent: null, writes: 'writes', seen_in: e.row.session,
            },
        };
    };
    const scopes = new Map();
    const scopeOf = (sha) => {
        if (scopes.has(sha)) return scopes.get(sha);
        let [first, then] = [[], []];
        let snapshotsOnly = false;
        let window = null;
        const commit = commits[sha];
        if (sha === UNCOMMITTED) {
            if (!context.rev) first = rows.filter((r) => r.turn_at !== null && r.turn_at > lastCommit && here(r));
        } else if (commit) {
            const until = seconds(commit.committed_at ?? commit.author_time);
            const by = new Map(commit.sessions.map((s) => [s.id, s.found_by]));
            const from = Math.max(seconds(context.after?.[sha]) ?? 0, until === null ? 0 : until - REWORK_DAYS * 86400);
            first = rows.filter((r) => by.has(r.session) && (until === null || r.turn_at === null || r.turn_at <= until + SLACK_S)
                && (by.get(r.session) !== 'edits_before' || (r.turn_at !== null && r.turn_at > from)));
            const inWindow = (r) => r.turn_at !== null && r.turn_at > from && r.turn_at <= until + SLACK_S;
            if (until !== null) window = { from, to: until + SLACK_S };
            if (until !== null && (commit.sessions.length || commit.none === 'not_sent')) then = rows.filter((r) => !by.has(r.session) && (r.own || r.by === 'human') && inWindow(r));
            // A commit no session here is known to have made, and no agent's edit in its window (edits_before found
            // none): the intervals of the git snapshots in that same window that saw the file change (snapshots_before),
            // judged as any other (who changed it, by hand only when nobody was at work). The site has no such facts for
            // such a commit: here alone.
            else if (until !== null && !commit.sessions.length && !commit.local && ['unknown', 'not_found'].includes(commit.none)) {
                then = rows.filter((r) => r.tree && (r.own || r.by === 'human') && inWindow(r));
                snapshotsOnly = true;
            }
        }
        const scope = { first, then, all: [...first, ...then], snapshotsOnly, window };
        scopes.set(sha, scope);
        return scope;
    };

    // The shell commands of a scope's sessions in its time that write the file by their text, with the text they hold:
    // the command's own (a heredoc, an inline script), or that of a script it runs which the session wrote before (a
    // Write of patch.py, then "python patch.py"), read as a heredoc from the folder the command runs in.
    // Each as an edit of no diff (basis command), the shell call its turn.
    const scripted = new Map();
    // A script's text that names the file (by its name, as a word) and writes some file.
    const name = String(context.path ?? '').split('/').pop();
    const namedHere = name ? new RegExp(`(^|[^A-Za-z0-9_.\\-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_\\-])`, 'i') : null;
    const namesWrites = (body) => Boolean(namedHere?.test(body)) && WRITES_OUT.test(body);
    const scriptsOf = (sha) => {
        if (scripted.has(sha)) return scripted.get(sha);
        const scope = scopeOf(sha);
        const [from, to] = sha === UNCOMMITTED ? [lastCommit, Infinity] : scope.window ? [scope.window.from, scope.window.to] : [null, null];
        const sessions = new Map(scope.all.filter((r) => !r.tree).map((r) => [r.session, r]));
        const found = from === null ? [] : [...sessions].flatMap(([id, r]) => commandsOf(id, r).filter((c) => c.row.turn_at > from && c.row.turn_at <= to));
        // The earliest first: a later script that holds the line's text holds it mostly to find it (the text it
        // replaces, rep('''…''', '''…''')), which only one that ran before could have put there (measured 30.11.2026 on a
        // sample of 24: the latest named the anchor's script in 5 of them).
        found.sort((a, b) => a.row.turn_at - b.row.turn_at || a.row.cursor - b.row.cursor);
        scripted.set(sha, found);
        return found;
    };
    // A session's commands that write the file by their text, read once a call whatever commit asks (changed
    // 30.11.2026: read again for each commit's time, a third of a second for a file of many commits), and only those
    // that hold the text of a line that may be theirs (wanted: set before the lines are looked at).
    let wanted = [];
    const holds = (body) => wanted.some((w) => body.includes(w));
    const commanded = new Map();
    const commandsOf = (id, r) => {
        if (commanded.has(id)) return commanded.get(id);
        const found = [];
        {
            const kept = sessionOf(id, r.cwd);
            const { turns } = kept;
            // The files it wrote, by name: a script's text read only when a command runs a file of that name (changed
            // 30.11.2026: read for every edit of the session, a third of a second for a file of many sessions' edits).
            const written = new Map();
            turns.forEach((t, cursor) => {
                if (t.change?.path && !t.change.withheld) written.set(String(t.change.path).split('/').pop().toLowerCase(), { t, cursor });
            });
            // Its text as that Write or edit left it, when it wrote it whole (no line taken out), and whether it names the
            // file and writes: worked out once.
            const scriptOf = (w) => {
                if (w.text === undefined) {
                    const lines = String(w.t.text ?? '').split('\n');
                    const whole = w.t.change.op === 'add' || !lines.some((l) => l.startsWith('-'));
                    w.text = whole ? lines.filter((l) => l.startsWith('+')).map((l) => l.slice(1)).join('\n') : null;
                    w.writes = w.text !== null && namesWrites(w.text);
                }
                return w.writes ? w : null;
            };
            turns.forEach((t, cursor) => {
                const s = typeof t.at === 'number' ? Math.floor(t.at / 1000) : null;
                if (s === null || !isShellCall(t)) return;
                const typed = shellCommand(t);
                // The script it runs, which the session wrote before (its own text may write another file: a heredoc
                // that changes the script, then the script run).
                const lower = typed.toLowerCase();
                const ran = INTERPRETED.test(typed) ? [...written].find(([name, w]) => w.cursor < cursor && lower.includes(name) && scriptOf(w) && holds(w.text))?.[1] ?? null : null;
                // Only a command that names the file and holds the text of a line that may be its is read further:
                // most do not (a "bash e2e/run.sh" run fifty times names it and writes nothing of it).
                const mentions = Boolean(namedHere?.test(typed)) && holds(typed);
                if (!mentions && !ran) return;
                const folder = kept.folders().get(cursor) ?? r.cwd;
                // By its text: one that writes the file by its path (commandWrites), or one that names it and writes
                // something (a function given the file's path from a folder of its own: open(ROOT + path, 'w')): with
                // the line's text in it, likely the file.
                const said = mentions ? otherWrites(typed, context.path, root, folder) : null;
                const own = said === 'writes' || (said && namesWrites(typed)) ? typed : null;
                if (!own && !ran) return;
                const writes = said === 'writes' || (ran && otherWrites(`python - <<'EOF'\n${ran.text}\nEOF`, context.path, root, folder) === 'writes') ? 'writes' : 'unknown';
                const [requestCursor, request] = requestBefore(turns, cursor);
                const row = {
                    id: `s${id}#${cursor}`, session: id, session_agent: r.session_agent, title: r.title, first_prompt: r.first_prompt, cwd: r.cwd, cursor, value: context.path, op: 'update',
                    turn_at: s, order_at: s, own: 1, request_cursor: requestCursor, request, by: 'agent', basis: 'command', agent: null, script: ran ? ran.cursor : null, typed, writes,
                };
                found.push({ e: { row, hunks: [], claims: new Map(), wrote: new Map(), change: {} }, row, text: `${typed}\n${ran?.text ?? ''}` });
            });
        }
        commanded.set(id, found);
        return found;
    };

    // Each edit's diff and places, read once, for the edits some line's scope holds.
    const read = new Map();
    const placed = (row) => {
        if (!read.has(row.id)) {
            const d = diffOf(db, row, rows);
            const hunks = d.change && !d.change.withheld ? hunksOf(d.text) : [];
            read.set(row.id, { row, ...d, hunks, ...placesOf(hunks, text, at) });
        }
        return read.get(row.id);
    };

    const out = result.lines.map((line, i) => {
        const commit = commits[line.commit];
        const scopes = scopeOf(line.commit);
        const scope = scopes.all.map(placed);
        // The latest edit of the first scope that holds the line at one place, else of the other; else at several.
        const pick = (list) => list.find((e) => e.claims.get(i) && !e.claims.get(i).several);
        const [first, then] = [scopes.first.map(placed), scopes.then.map(placed)];
        const clear = pick(first) ?? pick(then);
        const several = clear ? null : first.find((e) => e.claims.get(i)) ?? then.find((e) => e.claims.get(i));
        let chosen = clear ?? several;
        // How the edit's session was found: by the commit (blameAnswer's found_by), in the commit's time by an agent's
        // edit (edits_before) or by what the git snapshots saw then (snapshots_before: an interval, not an edit), or as
        // an edit after the last commit; null: as its commit's session was found (describe, foundBy).
        const byOf = (e) => (line.commit === UNCOMMITTED ? 'after_last_commit' : e && then.includes(e) ? (e.row.tree ? 'snapshots_before' : 'edits_before') : null);
        // A snapshot sees the whole working tree, and sessions run side by side in one: what one saw change in its
        // interval may be another's work. An edit of an agent's, or another session's interval of its agent, that holds
        // the line at that time is who wrote it; the person only when no agent did.
        if (chosen?.row.tree) {
            const [from, to] = [(chosen.row.from_at ?? 0) - SLACK_S, (chosen.row.at ?? 0) + SLACK_S];
            const during = (e) => e !== chosen && e.claims.get(i) && !e.claims.get(i).several && (e.row.at ?? e.row.turn_at ?? 0) >= from && (e.row.order_at ?? 0) <= to;
            // Another session's interval counts when its agent ran a command there that writes the file by its text.
            const ran = (e) => e.row.tree && e.row.by === 'agent' && e.row.writes === 'writes';
            const rival = scope.find((e) => during(e) && !e.row.tree)
                ?? (chosen.row.by === 'human' || !ran(chosen) ? scope.find((e) => during(e) && e.row.session !== chosen.row.session && ran(e)) : null);
            if (rival) chosen = rival;
            else if (!ran(chosen)) {
                // No command of this session's writes the file. Another session at work then, of any folder, whose command
                // there writes it: its work, as this session's snapshots saw it. Others at work and none writes it: who did is
                // not known (between_turns for the person's interval, during_turns for the agent's). Nobody else: this
                // session's agent, or the person.
                const others = othersOf(chosen.row);
                const writers = others.filter((o) => o.writes);
                if (writers.length === 1) chosen = asOther(chosen, writers[0]);
                else if (others.length) return { edit: chosen, by: byOf(chosen), verdict: chosen.row.by === 'human' ? 'between_turns' : 'during_turns', others, match: chosen.claims.get(i).several ? 'repeated' : 'text', hunk: chosen.claims.get(i).hunk };
            }
        }
        // Another session's command, whose session the commit does not name: found by what a snapshot saw.
        const seen = line.commit === UNCOMMITTED ? 'after_last_commit' : 'snapshots_before';
        if (chosen) return { edit: chosen, by: chosen.row.seen_in ? seen : byOf(chosen), match: chosen.claims.get(i).several ? 'repeated' : 'text', hunk: chosen.claims.get(i).hunk };
        // A line of a commit no session is known to have made, which no interval of the snapshots in its window holds: as
        // it was without them (no_session, before_index), not an edit that is not there (not_in_edits); but cut when an
        // interval's diff is kept only in part (the file changed then, the line may be past what is kept), naming it as
        // any cut names its edit, the line put to nobody.
        const cutInterval = scopes.snapshotsOnly ? scope.find((e) => e.change?.truncated && !e.change?.withheld) : null;
        if (cutInterval && !scope.some((e) => e.wrote.has(i))) return { edit: null, none: 'cut', last: cutInterval, by: byOf(cutInterval) };
        if (!scope.length || scopes.snapshotsOnly) {
            const none = line.commit === UNCOMMITTED ? 'uncommitted' : commit.sessions.length ? 'not_in_edits' : commit.local ? 'not_indexed_yet' : commit.none === 'not_sent' ? 'session_gone'
                : commit.none === 'not_asked' ? 'not_asked' : keptSince !== null && (seconds(commit.committed_at ?? commit.author_time) ?? Infinity) * 1000 < keptSince ? 'before_index' : 'no_session';
            const gone = (none === 'not_in_edits' || none === 'no_session') && clearedIn(scopes, commit);
            return { edit: null, none, ...(none === 'uncommitted' ? { snapshots: hereSnapshots } : none === 'not_in_edits' ? { snapshots: gone ? 'cleared' : false } : gone ? { snapshots: 'cleared' } : {}) };
        }
        if (scope.some((e) => e.change?.withheld)) return { edit: null, none: 'withheld' };
        // What an edit wrote beside its runs where the file has another line now: told only of an edit whose diff is kept
        // whole (one cut short may have written this very line past what is kept, its kept part matching here by a
        // repeat: changed 30.11.2026), and never of a blank line or a bracket ("the agent wrote X, the file has }").
        const wrote = plain(text[i]) ? null : scope.find((e) => e.wrote.has(i) && !e.change?.truncated);
        const cut = scope.find((e) => e.change?.truncated);
        // Past the kept part of the one edit of its scope that wrote the whole file (made it, or wrote over it): that
        // edit's, not checked (match past_cut). With two such edits, which of them is not known.
        // Not a snapshot's change: who made it is judged by the lines it holds (above: by hand only when nobody else was
        // at work, the agent's only by a command that writes the file), never past them.
        const whole = scope.filter((e) => (e.row.op === 'add' || e.row.before === 'unknown') && !e.row.tree);
        if (whole.length === 1 && whole[0].change?.truncated && !wrote && i > Math.max(-1, ...whole[0].claims.keys())) {
            return { edit: whole[0], by: byOf(whole[0]), match: 'past_cut', hunk: Math.max(0, whole[0].hunks.length - 1) };
        }
        if (cut && !wrote) return { edit: null, none: 'cut', last: cut, by: byOf(cut) };

        // Whether the git snapshots watched its scope's sessions: no line of theirs either, or nothing to tell.
        const watched = scope.filter((e) => (e.row.snapshots ?? 0) > 0);
        const snapshots = clearedIn(scopes, commit) ? 'cleared' : watched.length > 0;

        return { edit: null, none: 'not_in_edits', snapshots, by: byOf(wrote), ...(wrote ? { last: wrote, wrote: wrote.wrote.get(i) } : {}) };
    });
    // A line no edit holds, which an edit of its scope wrote here by a shorter run of its, the longest lying on a block
    // like it that later edits wrote over (they hold those places): that edit's, at several places (match repeated).
    // Without it the one place went to the copy, and the line the edit did write had nobody (N2, changed 30.11.2026).
    out.forEach((o, i) => {
        if (o.edit || o.none !== 'not_in_edits' || plain(text[i])) return;
        const scope = scopeOf(result.lines[i].commit);
        // Not a snapshot's change: who made it is judged by the lines it holds.
        for (const e of scope.all.map(placed).filter((x) => !x.row.tree)) {
            const alt = (e.alts?.get(i) ?? []).find((a) => a.best.every((p) => out[p]?.edit && out[p].edit !== e && (out[p].edit.row.order_at ?? 0) >= (e.row.order_at ?? 0)));
            if (!alt) continue;
            const by = result.lines[i].commit === UNCOMMITTED ? 'after_last_commit' : scope.then.includes(e.row) ? 'edits_before' : null;
            out[i] = { edit: e, by, match: 'repeated', hunk: alt.hunk };
            return;
        }
    });
    // A line no edit wrote, whose text a shell command of its scope's sessions holds word for word, a command that
    // writes the file by its text (a Python heredoc that replaces a block, a script the session wrote and then ran):
    // the first such command's in its scope's time, not checked (match script; N1, changed 30.11.2026: told "the edits
    // wrote other lines"). Not a text written in many places (fewer than three words: a "return false;", a
    // "continue;"), nor one an edit is told to have written something else over after it.
    wanted = [...new Set(out.map((o, i) => (!o.edit && o.none === 'not_in_edits' && telling(text[i]) ? text[i].trim() : null)).filter(Boolean))];
    out.forEach((o, i) => {
        if (o.edit || o.none !== 'not_in_edits' || !telling(text[i])) return;
        const found = scriptsOf(result.lines[i].commit).find((s) => s.text.includes(text[i].trim()) && (!o.last || (o.last.row.turn_at ?? 0) <= s.row.turn_at));
        if (found) out[i] = { edit: found.e, by: result.lines[i].commit === UNCOMMITTED ? 'after_last_commit' : null, match: 'script' };
    });
    // A blank line or a bracket between two lines of one edit, in one commit: that edit's.
    out.forEach((o, i) => {
        if (o.match === 'text' || !plain(text[i])) return;
        const side = (step) => {
            for (let j = i + step; j >= 0 && j < out.length; j += step) {
                if (result.lines[j].commit !== result.lines[i].commit) return null;
                if (!plain(text[j])) return out[j].match === 'text' ? out[j] : null;
            }
            return null;
        };
        const [up, down] = [side(-1), side(1)];
        if (up && down && up.edit === down.edit && up.verdict === down.verdict) out[i] = { ...up, match: 'neighbors' };
    });

    // A line no agent's edit here wrote, of a commit no session here surely made and whose session the site names
    // (lib/blame-team.mjs: a teammate's, or the person's own sent from another computer): that session's, at its
    // commit (team_session). Also over a snapshot's change of unknown maker: a pull brings a teammate's commit into the
    // working tree as one.
    out.forEach((o, i) => {
        const commit = commits[result.lines[i].commit];
        if (!commit || result.lines[i].commit === UNCOMMITTED || !(commit.team?.length || commit.closed?.length) || !needsTeam(commit)) return;
        if (!o.edit || (o.verdict && o.edit.row?.tree)) out[i] = { edit: null, none: 'team_session' };
    });

    // The edits the lines name, described once; their keys are stable for one reading of the index.
    const edits = {};
    const keyOf = (e, by) => {
        const key = `${e.row.session}#${e.row.cursor}${e.row.agent ? `/${e.row.agent}#${e.subCursor ?? '?'}` : ''}${e.row.tree ? `/tree#${e.row.seq}` : ''}`;
        if (!edits[key]) edits[key] = describe(db, e, key, by ?? foundBy(e.row, commits), show);
        return key;
    };
    const lines = out.map((o) => {
        if (o.edit) {
            const key = keyOf(o.edit, o.by);
            edits[key].lines++;
            // The git snapshots saw it change, and who did is not known: others were at work then.
            if (o.verdict) {
                edits[key].others = o.others.map(({ id, agent, title, names }) => ({ id, agent, title: title ? show(title) : null, names }));
                return { edit: null, none: o.verdict, hand: key, match: o.match, hunk: o.hunk };
            }
            // The person changed it, between the agent's stop and their next prompt, and no session was at work then.
            if (o.edit.row.by === 'human') return { edit: null, none: 'by_hand', hand: key, match: o.match, hunk: o.hunk };
            return { edit: key, match: o.match, hunk: o.hunk };
        }
        return { edit: null, none: o.none, ...(o.snapshots !== undefined ? { snapshots: o.snapshots } : {}), ...(o.last ? { last: { edit: keyOf(o.last, o.by), ...(o.wrote !== undefined ? { wrote: show(o.wrote) } : {}) } } : {}) };
    });

    return { edits, lines, kept_since: keptSince === null ? null : new Date(keptSince).toISOString(), ...(steps ? { steps: stepsOf(result, out, scopeOf, placed, keyOf, show, text) } : {}) };
}

/**
 * The edits that changed one place one after another within one commit (an edit, then one over it, committed
 * together), the newest first: git sees the commit's last state only. From the edits that hold the lines a commit
 * added (result.lines with added), back through an earlier edit of the same scope whose added lines are what a later
 * one's hunk there removed, and so on. The earlier ones are calls: a snapshot's change is judged by the lines it holds
 * (who changed it, by hand only when nobody else was at work), and an earlier one holds none of them any more.
 * [{edit: key, hunks: [{header, old_start, old_count, new_start, new_count, lines, focus}] (its hunks at this place; []
 * when its content is withheld), truncated?}]. focus (focusOf), the part of a hunk at the block ($text: the commit's
 * lines of it): the lines of the block it holds and those of the block its hunk shows beside them in their order; of
 * an edit written over, the lines it added that the later one removed.
 */
function stepsOf(result, out, scopeOf, placed, keyOf, show, text) {
    const added = result.lines.map((l, i) => (l.added ? i : -1)).filter((i) => i >= 0);
    if (!added.length) return [];
    const scope = scopeOf(result.lines[added[0]].commit);
    const all = scope.all.map(placed);
    const byOf = (e) => (scope.then.includes(e.row) ? (e.row.tree ? 'snapshots_before' : 'edits_before') : null);
    const found = new Map();
    // Where the place is in each hunk found: the indices of its lines (into lines) that are at it. By the lines it holds
    // (held); for a hunk holding none, by what a later step removed of it (over), found by text, so not where it holds.
    const [held, over] = [new Map(), new Map()];
    const keyAt = (e, k) => `${String(e.row.id)}:${k}`;
    const mark = (e, k, line, into = held) => {
        if (!into.has(keyAt(e, k))) into.set(keyAt(e, k), new Set());
        if (Number.isInteger(line)) into.get(keyAt(e, k)).add(line);
    };
    // The edits holding the commit's lines, and the hunks of theirs that hold them: the place, the lines they hold. Not
    // a blank line or a bracket alone: one is anywhere, and a chain from it went through other places (changed
    // 30.11.2026: a line "}" had eight steps of an edit's other code).
    for (const i of added) {
        if (plain(text[i])) continue;
        const e = out[i]?.edit;
        const hunk = out[i]?.hunk;
        if (!e || !Number.isInteger(hunk)) continue;
        if (!found.has(e)) found.set(e, new Set());
        found.get(e).add(hunk);
        const claim = e.claims?.get(i);
        const side = claim && claim.hunk === hunk ? e.hunks[hunk]?.side : null;
        mark(e, hunk, side?.[claim.j]?.line);
        // And the block's other lines its hunk shows beside it, kept or added, in their order.
        if (side) {
            for (let [j, p] = [claim.j - 1, i - 1]; j >= 0 && p >= 0 && side[j].text === text[p]; j--, p--) mark(e, hunk, side[j].line);
            for (let [j, p] = [claim.j + 1, i + 1]; j < side.length && p < text.length && side[j].text === text[p]; j++, p++) mark(e, hunk, side[j].line);
        }
    }
    const queue = [...found.keys()];
    while (queue.length) {
        const later = queue.shift();
        // What it removed at this place: the removed lines of the change its part of the hunk is in (focusOf, and the
        // lines added and removed on end with it: a block written over whole has its removed lines all before the
        // added), not of the whole hunk, whose other changes, between lines kept, are other places (changed 30.11.2026).
        const removed = new Set([...found.get(later)].flatMap((k) => {
            const lines = later.hunks[k]?.lines ?? [];
            const marks = held.get(keyAt(later, k))?.size ? held.get(keyAt(later, k)) : over.get(keyAt(later, k));
            const part = focusOf(lines, marks);
            if (!part) return [];
            let [lo, hi] = [part.from, part.to];
            while (lo > 0 && /^[+-]/.test(lines[lo - 1])) lo--;
            while (hi + 1 < lines.length && /^[+-]/.test(lines[hi + 1])) hi++;
            return lines.slice(lo, hi + 1);
        }).filter((l) => l.startsWith('-')).map((l) => norm(l.slice(1))).filter((t) => !plain(t)));
        if (!removed.size) continue;
        // Older than it in the scope (the scope is the latest first), a call, writing what it removed.
        // A line put to another session's command (asOther) is its snapshot's change, where it stands in the scope.
        const at = all.findIndex((x) => String(x.row.id) === String(later.row.id).split('@')[0]);
        for (const e of all.slice(at + 1)) {
            // In this commit's time (after the file's commit before it): an older edit is an older commit's version.
            if (e.row.tree || !scope.window || e.row.turn_at === null || e.row.turn_at <= scope.window.from || e.row.turn_at > scope.window.to) continue;
            const hunks = e.hunks.map((h, k) => (h.side.some((s) => s.added && removed.has(s.text)) ? k : -1)).filter((k) => k >= 0);
            if (!hunks.length) continue;
            if (!found.has(e)) {
                found.set(e, new Set());
                queue.push(e);
            }
            // Its place: the lines it added there that the later one removed.
            for (const k of hunks) {
                found.get(e).add(k);
                for (const s of e.hunks[k].side) if (s.added && removed.has(s.text)) mark(e, k, s.line, over);
            }
        }
    }

    const order = (e) => all.findIndex((x) => String(x.row.id) === String(e.row.id).split('@')[0]);
    return [...found.keys()].sort((a, b) => order(a) - order(b)).map((e) => ({
        // The time the steps go by: a call's, or the start of the interval a snapshot's change was seen in (its edit's at
        // is the interval's end, which may be after a later call's: changed 30.11.2026).
        edit: keyOf(e, byOf(e)), began_at: iso(e.row.order_at),
        hunks: e.change?.withheld ? [] : [...found.get(e)].sort((a, b) => a - b).map((k) => ({ ...hunkNumbers(e.hunks[k]), lines: e.hunks[k].lines.map((l) => show(l)), focus: focusOf(e.hunks[k].lines, held.get(keyAt(e, k))?.size ? held.get(keyAt(e, k)) : over.get(keyAt(e, k))) })),
        ...(e.change?.truncated ? { truncated: true } : {}),
    }));
}

/**
 * A hunk's numbers as git's hunks have them, from its header: {header, old_start, old_count, new_start, new_count} (a
 * file written whole: -0,0 +1,n). A hunk without @@ (an edit that gave no line numbers): null, not made up.
 */
function hunkNumbers(h) {
    if (h.old_start !== null) return { header: h.header, old_start: h.old_start, old_count: h.old_count, new_start: h.new_start, new_count: h.new_count };

    return { header: null, old_start: null, old_count: null, new_start: null, new_count: null };
}

/**
 * The part of a hunk at the place asked about: {from, to}, indices into its lines, with the lines removed right beside
 * it (what it replaced there); null when none of its lines kept is at the place (past a cut).
 */
export function focusOf(lines, marked) {
    const held = [...(marked ?? [])].filter((j) => j >= 0 && j < lines.length);
    if (!held.length) return null;
    let [from, to] = [Math.min(...held), Math.max(...held)];
    while (from > 0 && lines[from - 1].startsWith('-')) from--;
    while (to + 1 < lines.length && lines[to + 1].startsWith('-')) to++;

    return { from, to };
}

/** An edit as the answer gives it (Edit in serve.mjs's header). */
function describe(db, e, key, foundBy, show) {
    const { row } = e;
    const turns = turnsOf(db, row.session);
    const c = e.change ?? {};
    // What the agent said before it: the subagent's own words before its edit, else the session's before the turn.
    const said = row.by === 'human' ? null : row.agent && e.subCursor !== undefined ? saidBefore(e.subTurns, -1, e.subCursor, show) ?? saidBefore(turns, row.request_cursor ?? -1, row.cursor, show) : saidBefore(turns, row.request_cursor ?? -1, row.cursor, show);

    return {
        key, session: row.session, agent: row.session_agent, title: show(sessionNamed(row)) || null,
        cursor: row.cursor, ...(row.agent ? { subagent: { id: row.agent, name: show(subagentName(e.head ?? {})), cursor: e.subCursor ?? null } } : {}),
        path: row.value, op: row.op, at: row.turn_at === null ? null : new Date(row.turn_at * 1000).toISOString(), own: Boolean(row.own),
        found_by: foundBy,
        request: requestOf(row, turns, show, namedParent(db.query('select p.id, p.title, p.first_prompt from sessions s join sessions p on p.id = s.parent where s.id = ?').get(row.session)),
            (id) => sessionNamed(db.query('select title, first_prompt from sessions where id = ?').get(id)) || null), then: row.by === 'human' ? null : thenOf(row, turns, show), prompts: turns.filter(isPrompt).length, said,
        // What the git snapshots saw (tree_changes): who changed it, in which interval, and the command of the agent's
        // there that names the file, when one does.
        ...(row.tree ? { by: row.by === 'human' ? 'person' : 'agent', between: { from: iso(row.from_at), to: iso(row.at) }, ...(row.by === 'agent' ? { command: commandOf(db, turns, row, show) } : {}), subagents: subagentsDuring(db, row, show), ...(row.seen_in ? { seen_in: row.seen_in } : {}) } : {}),
        // A shell command whose text writes the file (basis command): it, and the turn that wrote the script it runs.
        ...(row.basis === 'command' ? { command: { cursor: row.cursor, text: show(String(turns[row.cursor]?.text ?? '').slice(0, 300)), command: show(row.typed.slice(0, 2000)), writes: row.writes, script: row.script } } : {}),
        // The hunks at the file's lines now with their lines; one none of the file holds, its header alone (a long edit
        // elsewhere in the file would make the answer heavy): sessions.turns has the whole diff.
        hunks: e.hunks.map((h, k) => {
            // Where each of its added lines is in the file now, at one place only (1-based; null: not in the file, or at
            // several places alike); at, the first of them in the hunk's order.
            const places = placesInHunk(e.claims, k, h);
            const place = places.find((x) => x !== null) ?? null;
            return { header: h.header, old_start: h.old_start, new_start: h.new_start, at: place, lines: place === null ? null : h.lines.map((l) => show(l)), places: place === null ? null : places };
        }),
        ...(c.truncated ? { truncated: true } : {}), ...(c.withheld ? { withheld: c.withheld } : {}), ...(row.before ? { before: row.before } : {}),
        ...(row.unconfirmed ? { unconfirmed: true } : {}), ...(row.basis ? { basis: row.basis } : {}),
        additions: c.additions ?? null, deletions: c.deletions ?? null, lines: 0,
    };
}

const iso = (s) => (s === null || s === undefined ? null : new Date(s * 1000).toISOString());

/** The agent's last shell call in a snapshot's interval that names the file (tree_changes.command): {cursor, text} (cut short), or null. */
function commandOf(db, turns, row, show) {
    // A subagent's command has the session's turn that started the subagent, null when no call of the session is known
    // to have (the subagent then found by its own turns).
    if ((row.command === null || row.command === undefined) && !row.command_agent) return null;
    // The file by its path from the folder the call starts in (commandFolders); by its name where the session's folder
    // is not known.
    const file = row.dir ?? row.cwd ? `${slash(row.dir ?? row.cwd)}/${row.value}` : null;
    const of = (folders, cursor) => (file ? { file, cwd: folders.get(cursor) ?? row.cwd } : String(row.value).split('/').pop());
    const folders = commandFolders(turns, row.cwd);
    let t = turns[row.command];
    let name = of(folders, row.command);
    let sub = null;
    // A subagent's command: found again in its own turns in the interval, one that writes the file first.
    if (row.command_agent) {
        const [from, to] = [(row.from_at ?? 0) * 1000 - 2000, (row.at ?? 0) * 1000 + 2000];
        const subTurns = subagentOf(db, row.session, row.command_agent)?.turns ?? [];
        const subFolders = commandFolders(subTurns, row.cwd);
        const own = subTurns.map((x, cursor) => ({ x, cursor }))
            .filter(({ x, cursor }) => typeof x.at === 'number' && x.at >= from && x.at <= to && isShellCall(x) && commandWrites(shellCommand(x), of(subFolders, cursor)));
        const found = own.filter(({ x, cursor }) => commandWrites(shellCommand(x), of(subFolders, cursor)) === 'writes').at(-1) ?? own.at(-1) ?? null;
        if (!found) return null;
        t = found.x;
        name = of(subFolders, found.cursor);
        sub = { id: row.command_agent, cursor: found.cursor };
    }
    if (!t) return null;
    const typed = shellCommand(t);

    return { cursor: row.command ?? null, ...(sub ? { subagent: sub } : {}), text: show(String(t.text ?? '').slice(0, 300)), command: show(typed.slice(0, 2000)), writes: commandWrites(typed, name) ?? 'unknown' };
}

/** The session's subagents at work in an interval of its snapshots: [{id, name}]. */
function subagentsDuring(db, row, show) {
    const [from, to] = [(row.from_at ?? 0) * 1000, (row.at ?? 0) * 1000];

    return db.query("select id, head from subagents where session = ? and kind = 'subagent'").all(row.session)
        .map((r) => ({ id: r.id, head: JSON.parse(r.head) }))
        .filter(({ head }) => during(head, from, to))
        .map(({ id, head }) => ({ id, name: show(subagentName(head)) }));
}

/** Whether a subagent (its head: started, ended, in ms) was at work between $from and $to (ms). */
function during(head, from, to) {
    const ms = (v) => (typeof v === 'number' ? v : Date.parse(v ?? ''));
    const [started, ended] = [ms(head.started), ms(head.ended ?? head.started)];

    return started <= to && ended >= from;
}

/** How the session of an edit of a commit's lines was found: as blameAnswer found it for the commit. */
const foundBy = (row, commits) => Object.values(commits).flatMap((c) => c.sessions).find((s) => s.id === row.session)?.found_by ?? null;

/** Per line of hunk $k (as hunk.lines), the file's line (1-based) its added line is at, at one place only, or null. */
function placesInHunk(claims, k, h) {
    const places = h.lines.map(() => null);
    for (const [p, c] of claims) if (c.hunk === k && !c.several && h.side[c.j]) places[h.side[c.j].line] = p + 1;

    return places;
}
