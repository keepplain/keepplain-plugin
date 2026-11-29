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
 *   - a line not committed yet: the edits of the file after its last commit by the sessions of this working tree (their
 *     folder in the repository's root), not of another worktree or copy of the project, whose changes are not here.
 * How a line is bound to one of them: each hunk of an edit's diff (its new side: the lines it kept around and the ones
 * it added) is laid over the file as runs of lines that match, grown from each added line; an added line belongs to
 * the place where its longest run holds it. A line goes to the latest edit of its scope that holds it at one place
 * (match text); else to the latest that holds it at several places equally (match repeated: the same text written
 * twice, a "return null;"); a blank line or a bracket between two lines one edit wrote, in the same commit, is that
 * edit's (match neighbors); a line past the kept part of the one edit of its scope that made the file (or wrote it
 * over whole), when its diff is cut, is that edit's, not checked (match past_cut). Text alone, line by line, gave a
 * later edit's "}" written elsewhere (measured on this computer's index, 29.11.2026: one bound line in ten).
 * The edits of a scope are the agents' calls (changes) and what the plugin's git snapshots saw change between the
 * session's turns (tree_changes, schema 21), each ordered by when it began: an edit inside an interval is later than
 * what the snapshot at its start held. A snapshot sees the whole working tree, where sessions run side by side: what
 * one saw change may be another's work. So a call's edit holding the line at that time wins over a snapshot's change,
 * and another session's interval wins over this one's (or over the person's) when a command of that session's agent
 * there names the file. A change the snapshots put to the person (between the agent's stop and their next prompt)
 * that no agent wrote at that time makes the line by_hand.
 * A line no edit holds says why (none): not_in_edits, the agents' edits and snapshots in its scope wrote other lines
 * (snapshots says whether its sessions had any: true, it changed outside every session's turns or by a program; false,
 * by hand or by a command, nothing tells which); cut, an edit's diff is kept only in part (300 lines, 20 000 characters) and the line may be in the rest;
 * withheld, the file may hold secrets and its edits' content is not kept; and, from its commit: before_index (older
 * than the project's first session in the index, or than the keeping time), no_session (no session, no agent edit
 * before it), session_gone (its trailer names a session this computer does not have), not_asked (an old commit not
 * looked up), uncommitted (no agent edit of the file since its last commit). With
 * not_in_edits or cut, last: the edit of its scope that wrote at this place, and with not_in_edits what it wrote
 * there (wrote), when its runs say where.
 */
import { gitPath } from './changes.mjs';
import { REWORK_DAYS, subagentName, subagentOf, turnsOf } from './memory.mjs';
import { readable } from './safety.mjs';
import { unpackJson } from './store.mjs';
import { isMessage, isPrompt } from './viewer.mjs';

/** The sha git blame gives the lines not committed yet (lib/blame.mjs, UNCOMMITTED). */
const UNCOMMITTED = '0'.repeat(40);

/** The clocks of the agent and of git may differ by this much (ChangeSearch::editsBefore). */
const SLACK_S = 60;

/** What the agent said before an edit, at most. */
const SAID_CHARS = 400;

/** A line too plain to tell one place from another: blank, brackets and the like. */
const plain = (text) => /^[\s{}()[\];,]*$/.test(text) || text.trim().length <= 2;

// A line as compared: without the CR of a CRLF file. Measured on this computer's index (29.11.2026): blanks at the
// end, tabs against spaces in the indent bound no line more; an indent left out bound mostly brackets at other places
// and lines indented again after the agent, which it did not write so.
const norm = (text) => String(text).replace(/\r$/, '');
const seconds = (iso) => {
    const ms = Date.parse(iso ?? '');
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};
const slash = (path) => String(path ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** The hunks of a diff, each with its new side in order ([{text, added}]) and its lines as kept. A patch without @@ (a new file) is one hunk. */
export function hunksOf(diff) {
    const hunks = [];
    let hunk = null;
    for (const raw of String(diff).split('\n')) {
        if (raw.startsWith('@@')) {
            const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
            hunk = { header: raw, old_start: m ? Number(m[1]) : null, new_start: m ? Number(m[2]) : null, side: [], lines: [] };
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
                if (j >= 0 && j < h.side.length && h.side[j].added && !held.has(j) && p >= 0 && p < text.length && text[p] !== h.side[j].text) wrote.set(p, h.side[j].text);
            }
        }
        h.side.forEach((e, j) => {
            if (!e.added) return;
            const covering = all.filter((r) => r.j0 <= j && j <= r.j1);
            if (!covering.length) return;
            const best = Math.max(...covering.map((r) => r.len));
            const places = [...new Set(covering.filter((r) => r.len === best).map((r) => r.p0 + (j - r.j0)))];
            for (const p of places) {
                const before = claims.get(p);
                const claim = { hunk: k, j, len: best, several: places.length > 1 };
                if (!before || (before.several && !claim.several) || before.len < claim.len) claims.set(p, claim);
            }
        });
    });

    return { claims: anchored(claims, hunks), wrote };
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
function diffOf(db, row, rows) {
    // What the git snapshots saw: its diff kept with it (tree_changes).
    if (row.tree) return { text: row.data ? String(unpackJson(row.data)) : '', change: { additions: row.additions, deletions: row.deletions, ...(row.truncated ? { truncated: true } : {}), ...(row.withheld ? { withheld: row.withheld } : {}) } };
    if (row.agent) {
        const sub = subagentOf(db, row.session, row.agent);
        const own = (sub?.turns ?? []).map((t, cursor) => ({ t, cursor })).filter(({ t }) => t.change && gitPath(t.change.path) === row.value);
        // The rows of one subagent's changes of a file keep their order (changes.mjs, subagentChanges).
        const k = rows.filter((r) => r.session === row.session && r.agent === row.agent && r.value === row.value && r.id < row.id).length;
        const found = own[k];

        return found ? { text: String(found.t.text ?? ''), change: found.t.change, subCursor: found.cursor, subTurns: sub.turns, head: sub.head } : { text: '', change: null, subTurns: sub?.turns ?? [], head: sub?.head ?? null };
    }
    const t = turnsOf(db, row.session)[row.cursor];

    return t?.change && gitPath(t.change.path) === row.value ? { text: String(t.text ?? ''), change: t.change } : { text: '', change: null };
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

/**
 * The request an edit answered: {cursor, text, at, from: person|session, prompt (its number among the person's) or
 * message}. A message of another session's says whose: by (its name), by_id (its address, local_…), by_session (its
 * id in the index): from the message's own tag, else, for the first message of a session another one started (which
 * names no one), from that session ($parent: sessions.parent with its title).
 */
function requestOf(row, turns, show, parent = null) {
    if (row.request_cursor === null || row.request_cursor === undefined) return null;
    const asked = turns[row.request_cursor];
    let [n, m] = [0, 0];
    for (let i = 0; i <= row.request_cursor && i < turns.length; i++) {
        if (isPrompt(turns[i])) n++;
        else if (isMessage(turns[i])) m++;
    }
    const o = asked?.origin ?? {};
    const first = m === 1 && !o.name && !o.id && !o.session;
    const sender = {
        by: show(o.name ?? (first ? String(parent?.title ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, 120) ?? '' : '')) || null, by_id: o.id ?? null,
        by_session: o.session ?? (first ? parent?.id ?? null : null),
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
export function blameEdits(db, result, context, { show = readable, keepFrom = null } = {}) {
    const { commits } = result;
    // Since when the index holds the project's sessions: its first one here, or the keeping time's start ($keepFrom,
    // cli.mjs keepCutoff), the later. A commit older than that was written before KeepPlain kept anything of it.
    const firstSession = context.project ? db.query('select min(coalesce(started_at, source_mtime)) as at from sessions where project = ?').get(context.project)?.at ?? null : null;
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
    const which = `in (${paths.map(() => '?').join(',')}) and (${project ? 's.project = ? or ' : ''}SESSION in (${[...ids].map(() => '?').join(',') || "''"}))`;
    // The changes the git snapshots saw are read from tree_changes, with their diffs (those of changes with basis
    // snapshot are the same, once more). Ordered by when they began: an edit of the agent's inside an interval is later
    // than what the snapshot at its start held, and wins the lines it wrote.
    const editRows = db.query(`select c.*, c.turn_at as order_at, s.agent as session_agent, s.cwd, s.title, s.first_prompt, s.snapshots from changes c join sessions s on s.id = c.session
        where c.kind = 'file' and (c.basis is null or c.basis != 'snapshot') and c.value ${which.replace('SESSION', 'c.session')}`).all(...binds);
    const seen = db.query(`select t.*, s.agent as session_agent, s.cwd, s.title, s.first_prompt, s.snapshots from tree_changes t join sessions s on s.id = t.session
        where t.path ${which.replace('SESSION', 't.session')}`).all(...binds)
        .map((t) => ({ ...t, id: `t${t.id}`, value: t.path, own: t.by === 'agent' ? 1 : 0, turn_at: t.at, order_at: t.from_at, agent: null, basis: 'snapshot', before: null, unconfirmed: 0, tree: true }));
    const rows = [...editRows, ...seen].sort((a, b) => (b.order_at ?? 0) - (a.order_at ?? 0) || (b.cursor ?? 0) - (a.cursor ?? 0) || String(b.id).localeCompare(String(a.id)));
    const root = slash(result.root);
    const here = (row) => row.cwd && (slash(row.cwd) === root || slash(row.cwd).startsWith(`${root}/`));
    const lastCommit = seconds(context.last_commit_at) ?? 0;
    // Whether a session of this working tree after its last commit had snapshots: lines not committed that none saw.
    // Who else worked in a session's folder, and when: the person's change between a session's turns is theirs only when
    // no other session of that working tree was going on then.
    const working = project ? db.query('select id, cwd, coalesce(started_at, source_mtime) as s, coalesce(ended_at, started_at, source_mtime) as t from sessions where project = ?').all(project) : [];
    const alone = (row) => !working.some((w) => w.id !== row.session && w.cwd && slash(w.cwd) === slash(row.cwd) && w.s <= (row.at ?? 0) * 1000 && w.t >= (row.from_at ?? 0) * 1000);
    const hereSnapshots = project ? db.query('select cwd, snapshots, coalesce(ended_at, started_at, source_mtime) as at from sessions where project = ? and snapshots > 0').all(project).some((r) => here(r) && r.at > lastCommit * 1000) : false;

    // The scope of each commit's lines, and of the lines not committed: {first, then}. A line is looked for in the
    // edits of its commit's sessions first; one none of them wrote, in the other edits of the file in the commit's time
    // (edits_before): a commit its trailer puts to the session that made it, whose code its side sessions wrote.
    const scopes = new Map();
    const scopeOf = (sha) => {
        if (scopes.has(sha)) return scopes.get(sha);
        let [first, then] = [[], []];
        const commit = commits[sha];
        if (sha === UNCOMMITTED) {
            if (!context.rev) first = rows.filter((r) => r.turn_at !== null && r.turn_at > lastCommit && here(r));
        } else if (commit) {
            const until = seconds(commit.committed_at ?? commit.author_time);
            const by = new Map(commit.sessions.map((s) => [s.id, s.found_by]));
            const from = Math.max(seconds(context.after?.[sha]) ?? 0, until === null ? 0 : until - REWORK_DAYS * 86400);
            first = rows.filter((r) => by.has(r.session) && (until === null || r.turn_at === null || r.turn_at <= until + SLACK_S)
                && (by.get(r.session) !== 'edits_before' || (r.turn_at !== null && r.turn_at > from)));
            if (until !== null && (commit.sessions.length || commit.none === 'not_sent')) then = rows.filter((r) => !by.has(r.session) && (r.own || r.by === 'human') && r.turn_at !== null && r.turn_at > from && r.turn_at <= until + SLACK_S);
        }
        const scope = { first, then, all: [...first, ...then] };
        scopes.set(sha, scope);
        return scope;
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
        // A snapshot sees the whole working tree, and sessions run side by side in one: what one saw change in its
        // interval may be another's work. An edit of an agent's, or another session's interval of its agent, that holds
        // the line at that time is who wrote it; the person only when no agent did.
        if (chosen?.row.tree) {
            const [from, to] = [(chosen.row.from_at ?? 0) - SLACK_S, (chosen.row.at ?? 0) + SLACK_S];
            const during = (e) => e !== chosen && e.claims.get(i) && !e.claims.get(i).several && (e.row.at ?? e.row.turn_at ?? 0) >= from && (e.row.order_at ?? 0) <= to;
            // Another session's interval counts when its agent ran a command there that names the file.
            const ran = (e) => e.row.tree && e.row.by === 'agent' && e.row.command !== null && e.row.command !== undefined;
            const rival = scope.find((e) => during(e) && !e.row.tree)
                ?? (chosen.row.by === 'human' || !ran(chosen) ? scope.find((e) => during(e) && e.row.session !== chosen.row.session && ran(e)) : null);
            if (rival) chosen = rival;
        }
        // How the edit's session was found: by the commit (blameAnswer's found_by), in the commit's time, or as an edit
        // after the last commit.
        const byOf = (e) => (line.commit === UNCOMMITTED ? 'after_last_commit' : e && then.includes(e) ? 'edits_before' : null);
        if (chosen) return { edit: chosen, by: byOf(chosen), match: chosen.claims.get(i).several ? 'repeated' : 'text', hunk: chosen.claims.get(i).hunk };
        if (!scope.length) {
            const none = line.commit === UNCOMMITTED ? 'uncommitted' : commit.sessions.length ? 'not_in_edits' : commit.local ? 'not_indexed_yet' : commit.none === 'not_sent' ? 'session_gone'
                : commit.none === 'not_asked' ? 'not_asked' : keptSince !== null && (seconds(commit.committed_at ?? commit.author_time) ?? Infinity) * 1000 < keptSince ? 'before_index' : 'no_session';
            return { edit: null, none, ...(none === 'uncommitted' ? { snapshots: hereSnapshots } : none === 'not_in_edits' ? { snapshots: false } : {}) };
        }
        if (scope.some((e) => e.change?.withheld)) return { edit: null, none: 'withheld' };
        const wrote = scope.find((e) => e.wrote.has(i));
        const cut = scope.find((e) => e.change?.truncated);
        // Past the kept part of the one edit of its scope that wrote the whole file (made it, or wrote over it): that
        // edit's, not checked (match past_cut). With two such edits, which of them is not known.
        // A snapshot's change an edit of the same interval shows (edited) is that edit, not one more.
        const whole = scope.filter((e) => (e.row.op === 'add' || e.row.before === 'unknown') && !(e.row.tree && e.row.edited));
        if (whole.length === 1 && whole[0].change?.truncated && !wrote && i > Math.max(-1, ...whole[0].claims.keys())) {
            return { edit: whole[0], by: byOf(whole[0]), match: 'past_cut', hunk: Math.max(0, whole[0].hunks.length - 1) };
        }
        if (cut && !wrote) return { edit: null, none: 'cut', last: cut, by: byOf(cut) };

        // Whether the git snapshots watched its scope's sessions: no line of theirs either, or nothing to tell.
        const snapshots = scope.some((e) => (e.row.snapshots ?? 0) > 0);

        return { edit: null, none: 'not_in_edits', snapshots, by: byOf(wrote), ...(wrote ? { last: wrote, wrote: wrote.wrote.get(i) } : {}) };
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
        if (up && down && up.edit === down.edit) out[i] = { edit: up.edit, by: up.by, match: 'neighbors', hunk: up.hunk };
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
            // The person changed it, between the agent's stop and their next prompt (the git snapshots saw it).
            if (o.edit.row.by === 'human') return { edit: null, none: alone(o.edit.row) ? 'by_hand' : 'between_turns', hand: key, match: o.match, hunk: o.hunk };
            return { edit: key, match: o.match, hunk: o.hunk };
        }
        return { edit: null, none: o.none, ...(o.snapshots !== undefined ? { snapshots: o.snapshots } : {}), ...(o.last ? { last: { edit: keyOf(o.last, o.by), ...(o.wrote !== undefined ? { wrote: show(o.wrote) } : {}) } } : {}) };
    });

    return { edits, lines, kept_since: keptSince === null ? null : new Date(keptSince).toISOString() };
}

/** An edit as the answer gives it (Edit in serve.mjs's header). */
function describe(db, e, key, foundBy, show) {
    const { row } = e;
    const turns = turnsOf(db, row.session);
    const c = e.change ?? {};
    // What the agent said before it: the subagent's own words before its edit, else the session's before the turn.
    const said = row.by === 'human' ? null : row.agent && e.subCursor !== undefined ? saidBefore(e.subTurns, -1, e.subCursor, show) ?? saidBefore(turns, row.request_cursor ?? -1, row.cursor, show) : saidBefore(turns, row.request_cursor ?? -1, row.cursor, show);

    return {
        key, session: row.session, agent: row.session_agent, title: show(row.title || String(row.first_prompt ?? '').split('\n').find((l) => l.trim())?.trim().slice(0, 120) || '') || null,
        cursor: row.cursor, ...(row.agent ? { subagent: { id: row.agent, name: show(subagentName(e.head ?? {})), cursor: e.subCursor ?? null } } : {}),
        path: row.value, op: row.op, at: row.turn_at === null ? null : new Date(row.turn_at * 1000).toISOString(), own: Boolean(row.own),
        found_by: foundBy,
        request: requestOf(row, turns, show, db.query("select p.id, coalesce(p.title, p.first_prompt) as title from sessions s join sessions p on p.id = s.parent where s.id = ?").get(row.session)), then: row.by === 'human' ? null : thenOf(row, turns, show), prompts: turns.filter(isPrompt).length, said,
        // What the git snapshots saw (tree_changes): who changed it, in which interval, and the command of the agent's
        // there that names the file, when one does.
        ...(row.tree ? { by: row.by === 'human' ? 'person' : 'agent', between: { from: iso(row.from_at), to: iso(row.at) }, ...(row.by === 'agent' ? { command: commandOf(turns, row, show) } : {}) } : {}),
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
function commandOf(turns, row, show) {
    const t = row.command === null || row.command === undefined ? null : turns[row.command];

    return t ? { cursor: row.command, text: show(String(t.text ?? '').slice(0, 300)) } : null;
}

/** How the session of an edit of a commit's lines was found: as blameAnswer found it for the commit. */
const foundBy = (row, commits) => Object.values(commits).flatMap((c) => c.sessions).find((s) => s.id === row.session)?.found_by ?? null;

/** Per line of hunk $k (as hunk.lines), the file's line (1-based) its added line is at, at one place only, or null. */
function placesInHunk(claims, k, h) {
    const places = h.lines.map(() => null);
    for (const [p, c] of claims) if (c.hunk === k && !c.several && h.side[c.j]) places[h.side[c.j].line] = p + 1;

    return places;
}
