/**
 * Measuring the observations on the real index (docs/memory-plan.md, section 4, "Как мерить"; stage M1). Reads only: it
 * opens an index already built and never writes. It walks every session's turns, works out the behavioural observations
 * (memory-marks.mjs), and tells, for each combination that could enter the rejected verdict:
 *   - how many agent responses it would mark, and the share of all responses that is (the rejection rate);
 *   - a deterministic random sample of those responses, with the context a person needs to label each one by hand:
 *     the request before it, what the agent did, and the person's next message.
 * The precision gate (≥90% on a random sample of at least 100) is judged on that hand labelling; a combination that does
 * not pass is left out of the rejected verdict and does not block the stage.
 */
import { addedLinesOf, behaviouralMarks, responsesOf } from './memory-marks.mjs';
import { unpackTurns } from './store.mjs';
import { isRequest } from './viewer.mjs';

/** The combinations whose precision decides whether they enter the rejected verdict. */
export const COMBINATIONS = {
    'interrupted+undone': (m) => m.interrupted && m.undone,
    'interrupted+redone': (m) => m.interrupted && m.redone,
    interrupted: (m) => m.interrupted,
    undone: (m) => m.undone,
    redone: (m) => m.redone,
};

/** A small, seeded PRNG (mulberry32): the sample is the same every run, so a person can check it. */
function rng(seed) {
    let a = seed >>> 0;

    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const text = (turns, i, max = 400) => String(turns[i]?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Walk the index once, tallying every combination. {responses, changed, combos: {name: {count, rate}}}. */
export function measure(db) {
    const sessions = db.query('select id from sessions where turns > 0').all();
    let total = 0;
    let changed = 0;
    const counts = Object.fromEntries(Object.keys(COMBINATIONS).map((k) => [k, 0]));
    for (const s of sessions) {
        const row = db.query('select data from turns where session = ?').get(s.id);
        if (!row) continue;
        const rs = responsesOf(unpackTurns(row.data));
        const marks = behaviouralMarks(rs);
        total += rs.length;
        for (let i = 0; i < rs.length; i++) {
            if (rs[i].changed) changed++;
            for (const [name, test] of Object.entries(COMBINATIONS)) if (test(marks[i])) counts[name]++;
        }
    }
    const combos = Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, { count: n, rate: total ? Number((n / total).toFixed(4)) : 0 }]));

    return { responses: total, changed, combos };
}

/**
 * How much of the written work the line-survival check can see on the real index (plan, stage M3, "покрытие проверки
 * строк"). Honest coverage: a file an agent changed is only line-checkable when the index kept the diff text of that
 * edit. Per changed file in every response, this tallies whether the diff is usable or, if not, why not:
 *   - covered         the change turn has a diff with real added lines → the survival check can run;
 *   - git_snapshot    the plugin's git snapshot saw the file, so the edit's own diff was dropped (preferGitChanges);
 *   - withheld        a secret, generated or over-limit file: no diff kept;
 *   - outside         a file outside the repository (another folder): not this working tree's;
 *   - note_no_diff    a change turn with a note and no diff, or a diff with only deletions / trivial added lines.
 * A shell edit leaves no change turn at all, so it is invisible here and counted nowhere — stated, not hidden.
 * Returns {responses_changed, files, covered, by_reason}.
 */
export function lineCoverage(db) {
    const sessions = db.query('select id from sessions where turns > 0').all();
    const stat = { responses_changed: 0, files: 0, covered: 0, by_reason: { git_snapshot: 0, withheld: 0, outside: 0, note_no_diff: 0 } };
    for (const s of sessions) {
        const row = db.query('select data from turns where session = ?').get(s.id);
        if (!row) continue;
        const turns = unpackTurns(row.data);
        for (const r of responsesOf(turns)) {
            let changed = false;
            const covered = addedLinesOf(turns, r);
            for (let i = r.start; i <= r.end; i++) {
                const ch = turns[i]?.change;
                if (!ch || typeof ch.path !== 'string') continue;
                changed = true;
                stat.files++;
                if (ch.source === 'git') stat.by_reason.git_snapshot++;
                else if (ch.outside || ch.root) stat.by_reason.outside++;
                else if (ch.withheld) stat.by_reason.withheld++;
                else if (covered.has(String(ch.path).trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, ''))) stat.covered++;
                else stat.by_reason.note_no_diff++;
            }
            if (changed) stat.responses_changed++;
        }
    }

    return stat;
}

/**
 * A seeded random sample of $n responses a combination would mark, for hand labelling. $combo is a name of COMBINATIONS.
 * Returns the responses with their context; the caller writes them out and labels each "real rejection" or not.
 */
export function sample(db, combo, { n = 100, seed = 1 } = {}) {
    const test = COMBINATIONS[combo];
    const all = [];
    const sessions = db.query('select id, cwd from sessions where turns > 0').all();
    for (const s of sessions) {
        const row = db.query('select data from turns where session = ?').get(s.id);
        if (!row) continue;
        const turns = unpackTurns(row.data);
        const rs = responsesOf(turns);
        const marks = behaviouralMarks(rs);
        rs.forEach((r, i) => {
            if (!test(marks[i])) return;
            const said = [];
            for (let j = r.start; j <= r.end; j++) if (turns[j]?.role === 'assistant') said.push(text(turns, j, 300));
            let request = null;
            for (let j = r.start - 1; j >= 0; j--) if (isRequest(turns[j])) { request = text(turns, j, 300); break; }
            all.push({ session: s.id, start: r.start, end: r.end, files: [...r.files].slice(0, 8), request, did: said.join(' / ').slice(0, 500), next: r.nextUserText ? text([{ text: r.nextUserText }], 0, 300) : (r.interrupted ? '[Request interrupted by user]' : null) });
        });
    }
    // Shuffle deterministically, then take n.
    const random = rng(seed);
    for (let i = all.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [all[i], all[j]] = [all[j], all[i]];
    }

    return { combo, population: all.length, taken: Math.min(n, all.length), sample: all.slice(0, n) };
}
