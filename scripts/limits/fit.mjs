/**
 * What one percent of a plan's window is made of (docs/limits-research-plan.md on the site). Pure: samples and token
 * rows in, numbers out.
 *
 * Within one window (the same reset time) the percent only rises. Its changes, merged until each step is at least
 * `step` percent, cut time into intervals; each interval rose by so much and holds the responses written in it. A fit
 * without an intercept says how the rise follows the responses' list-price dollars:
 *   m0  rise = k x dollars                       one number: dollars per percent
 *   m1  rise = sum of w_kind x dollars of kind   input, cache writes, cache reads, output
 *   m2  rise = sum of w_family x dollars         fable, opus, sonnet, haiku
 * Weights are given against m0's k: 1 means the plan counts that part as the API prices it.
 */
import { dollars, FAMILIES, family as familyOf, KINDS } from './prices.mjs';

export const STEP = 1;
/** Reset times this close are one window (the server may round them). */
const RESET_SLACK_S = 120;
/** Below this, an interval's local spend cannot explain a step: someone used the account elsewhere. */
const OUTSIDE_DOLLARS = 0.005;
/** A part with less than this share of the spend gets a weight, marked as thin. */
const THIN = 0.03;
/** The weights of kinds and models are fitted from this many steps (three for each of four weights): fewer fit noise. */
export const WEIGHT_STEPS = 12;
const BOOTSTRAP = 200;
/** The two ways a response may count: by the sample after it (0), or only by the one after that (headers come before the answer). */
export const LAGS = [0, 5000];

/**
 * One window's samples split into runs with one reset time and a percent that never falls. A lower percent under the
 * same known reset time is stale, not a fall: another session's answer that started earlier (two Codex sessions, two
 * terminals, subagents) brings the percent its request saw, after a newer one. It is left out (`stale`). Without a
 * reset time a fall is the only sign of a reset: it starts a new run (`falls`).
 */
export function runs(samples, which) {
    const out = [];
    let cur = null;
    let falls = 0;
    let moves = 0;
    let stale = 0;
    for (const s of samples) {
        const w = s[which];
        if (!w) continue;
        const [pct, resets] = w;
        const known = cur && resets !== null && cur.resets !== null;
        if (known && Math.abs(resets - cur.resets) > RESET_SLACK_S) {
            if (cur.points.at(-1).pct > 0.2 && resets < cur.resets + 3600) moves++;
            cur = null;
        }
        const prev = cur?.points.at(-1);
        if (prev && pct < prev.pct - 0.05) {
            if (known) {
                stale++;
                continue;
            }
            falls++;
            cur = null;
        }
        if (!cur) out.push((cur = { resets, points: [] }));
        cur.points.push({ at: s.at, pct });
    }

    return { runs: out, falls, moves, stale };
}

/** The intervals of one window: from the first sample of a percent to the first of a percent `step` higher. */
export function cut(samples, which, step = STEP) {
    const { runs: list, falls, moves, stale } = runs(samples, which);
    const intervals = [];
    for (const run of list) {
        let start = run.points[0];
        let last = start.pct;
        for (const p of run.points) {
            if (p.pct === last) continue;
            last = p.pct;
            if (p.pct - start.pct >= step - 1e-9) {
                intervals.push({ from: start.at, to: p.at, rise: Math.round((p.pct - start.pct) * 10) / 10 });
                start = p;
            }
        }
    }

    return { intervals, falls, moves, stale, runs: list.length };
}

const blank = () => ({ dollars: 0, tokens: 0, responses: 0, unpriced: 0, kinds: Object.fromEntries(KINDS.map((k) => [k, 0])), families: Object.fromEntries(FAMILIES.map((f) => [f, 0])), tokenKinds: { input: 0, write: 0, read: 0, output: 0 } });

/** Each interval with the responses inside it (a response at `at` counts at `at + lag`). Rows and intervals sorted by time. */
export function fill(intervals, rows, lag = 0) {
    const out = intervals.map((i) => ({ ...i, ...blank() }));
    let j = 0;
    let unpriced = 0;
    for (const r of rows) {
        const t = r.at + lag;
        while (j < out.length && out[j].to < t) j++;
        if (j >= out.length) break;
        const i = out[j];
        if (t <= i.from) continue;
        const d = dollars(r);
        if (!d) {
            unpriced++;
            i.unpriced++;
            continue;
        }
        const f = (r.family ?? null) || familyOf(r.model);
        const total = d.input + d.write + d.read + d.output;
        i.dollars += total;
        i.responses++;
        for (const k of KINDS) i.kinds[k] += d[k];
        if (f) i.families[f] += total;
        i.tokenKinds.input += r.input;
        i.tokenKinds.write += r.w5 + r.w1;
        i.tokenKinds.read += r.read;
        i.tokenKinds.output += r.output;
        i.tokens += r.input + r.w5 + r.w1 + r.read + r.output;
    }

    return { intervals: out, unpriced };
}


/** Least squares on the columns in `cols`, by the normal equations; null when they are singular. */
function ols(X, y, cols) {
    const p = cols.length;
    const A = Array.from({ length: p }, () => Array(p + 1).fill(0));
    for (let n = 0; n < X.length; n++) {
        for (let a = 0; a < p; a++) {
            const xa = X[n][cols[a]];
            for (let b = 0; b < p; b++) A[a][b] += xa * X[n][cols[b]];
            A[a][p] += xa * y[n];
        }
    }
    for (let c = 0; c < p; c++) {
        let pivot = c;
        for (let r = c + 1; r < p; r++) if (Math.abs(A[r][c]) > Math.abs(A[pivot][c])) pivot = r;
        const scale = Math.max(...A.map((row) => Math.abs(row[c])), 1e-300);
        if (Math.abs(A[pivot][c]) < scale * 1e-10) return null;
        [A[c], A[pivot]] = [A[pivot], A[c]];
        for (let r = 0; r < p; r++) {
            if (r === c) continue;
            const f = A[r][c] / A[c][c];
            for (let k = c; k <= p; k++) A[r][k] -= f * A[c][k];
        }
    }

    return A.map((row, c) => row[p] / row[c]);
}

/** Non-negative least squares, exact for a few columns: every subset solved, the best one with no negative weight. */
export function nnls(X, y) {
    const p = X[0]?.length ?? 0;
    let best = { b: Array(p).fill(0), sse: y.reduce((s, v) => s + v * v, 0) };
    for (let mask = 1; mask < 1 << p; mask++) {
        const cols = [...Array(p).keys()].filter((c) => mask & (1 << c));
        const b = ols(X, y, cols);
        if (!b || b.some((v) => v < 0)) continue;
        const full = Array(p).fill(0);
        cols.forEach((c, i) => (full[c] = b[i]));
        const sse = X.reduce((s, row, n) => s + (y[n] - row.reduce((t, v, c) => t + v * full[c], 0)) ** 2, 0);
        if (sse < best.sse - 1e-15) best = { b: full, sse };
    }

    return best;
}

const median = (a) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const predict = (row, b) => row.reduce((t, v, c) => t + v * b[c], 0);

/** The value v that makes Σ w_i |v_i − v| least: the weighted median (the lower one where two do). */
export function weightedMedian(values, weights) {
    const order = values.map((v, i) => [v, weights[i]]).filter(([, w]) => w > 0).sort((a, b) => a[0] - b[0]);
    const half = order.reduce((s, [, w]) => s + w, 0) / 2;
    let sum = 0;
    for (const [v, w] of order) if ((sum += w) >= half) return v;

    return 0;
}

/**
 * The percent a dollar raises, k, by least absolute deviations over the steps $n of ($d, $y): the weighted median of
 * y/d. By dollars (weights d) it is the k that makes Σ |y_n − k·d_n| least, the L1 fit of rise = k × dollars itself;
 * by steps (weights 1), the k that makes Σ |y_n/d_n − k| least, every step one say.
 */
const l1 = (d, y, n, by) => weightedMedian(n.map((i) => y[i] / d[i]), n.map((i) => (by === 'dollars' ? d[i] : 1)));

/**
 * One reading of the steps (d: each step's dollars, y: how much it rose): the steps it keeps and k fitted on them, by
 * least absolute deviations weighed $by dollars or by steps. A step is far off when it is more than three robust
 * deviations (1.4826 × the weighted median of |y − k·d|, weighed alike; at least a quarter of a step: the percent is
 * shown whole) from the line, fitted again without the far ones until none more drops.
 *
 * Why the dollars weigh (changed 1.12.2026, the program's check, finding 1). Steps are all one percent; the dollars of
 * this computer's work in one are what says what a percent costs. A step whose percent rose by use elsewhere (claude.ai,
 * another computer) with a few cents of work here says almost nothing of it, and must say that little: its say is its
 * dollars. Least squares gave a step its dollars squared (one step of $853 among steps of $25 pulled 1% to $171, a miss
 * of 87%, 30.11.2026); the median of rise per dollar gave every step the same say, and where most steps were use
 * elsewhere it was theirs: 1% ≈ $0.02 where the truth was $12.89. By dollars, both are right. What no reading can tell
 * apart: most steps used elsewhere, and most dollars counted little by the plan (an answer the plan hardly counts, in
 * many steps), make the same picture at another scale. So the steps are read twice, by dollars and by steps
 * (ambiguity in analyze): where the two keep different steps and their prices differ beyond their own spread, there
 * is no one answer.
 */
export function reading(d, y, by = 'dollars') {
    const all = d.map((_, n) => n);
    let keep = all;
    let k = l1(d, y, keep, by);
    for (let round = 0; round < 10; round++) {
        const res = all.map((n) => y[n] - k * d[n]);
        const scale = 1.4826 * weightedMedian(keep.map((n) => Math.abs(res[n])), keep.map((n) => (by === 'dollars' ? d[n] : 1)));
        const limit = Math.max(3 * scale, 0.25);
        const next = all.filter((n) => Math.abs(res[n]) <= limit);
        if (next.length < 3 || (next.length === keep.length && next.every((n, i) => n === keep[i]))) break;
        keep = next;
        k = l1(d, y, keep, by);
    }
    return { k, keep };
}

/**
 * What the steps ($d dollars, $rise) say a percent costs: read by dollars, and again by steps (reading). Where the two
 * keep other steps and their prices, both fitted by dollars on what each kept, are apart beyond the spread of either
 * (their 90% bands over the kept steps resampled do not meet), the steps hold two answers: {readings: {dollars, steps}},
 * each {dollarsPerPercent, low, high, steps, dollars}. Else the one by dollars: {k, keep, band}. The bands decide, not a
 * number chosen here: two readings cannot be told apart more finely than their own resampling tells either.
 *
 * Not told apart here (so "no one answer" too): models the plan weighs about three times apart, each run in long
 * stretches, so that whole steps are one model's. Their steps part the same way, and the weights of the models would
 * explain it; but fitting those weights to make the readings meet made a week of heavy answers of one model, which the
 * plan hardly counted, look explained (1% ≈ $3.69 where the truth was $2.24), and no sign found in the steps told the
 * two apart without being chosen for the two cases. Left as it is, said, until something does.
 *
 * Wrong and sure of it: where the wrong group of steps holds most of them and most of their dollars too (nine steps in
 * ten used elsewhere, each with a few dollars of work here, against one in ten of real work), both readings say the
 * same, and nothing in the steps tells. A rise between two samples with no answer here between them would be use
 * elsewhere for certain; but the samples come with the answers here (the hooks module, the status line), so that is
 * almost never seen: 1 rise of 471 in the owner's week. What would tell is a sample taken without an answer here.
 */
export function fitSteps(d, rise) {
    const fit = reading(d, rise, 'dollars');
    const band = bandOf(d, rise, fit.keep);
    const byStep = reading(d, rise, 'steps');
    const same = byStep.keep.length === fit.keep.length && byStep.keep.every((n, i) => n === fit.keep[i]);
    if (!same) {
        const k1 = l1(d, rise, byStep.keep, 'dollars');
        const band1 = bandOf(d, rise, byStep.keep);
        if (band1[1] < band[0] || band[1] < band1[0]) {
            const said = (keep, k, ci) => ({ dollarsPerPercent: per(k), low: per(ci[1]), high: per(ci[0]), steps: keep.length, dollars: keep.reduce((s, n) => s + d[n], 0) });
            return { readings: { dollars: said(fit.keep, fit.k, band), steps: said(byStep.keep, k1, band1) } };
        }
    }

    return { k: fit.k, keep: fit.keep, band };
}

/** The 5th and 95th percentiles of k by dollars over the steps $n resampled. */
function bandOf(d, y, n, rounds = BOOTSTRAP) {
    const next = random(7);
    const draws = [];
    for (let i = 0; i < rounds; i++) {
        const pick = n.map(() => n[Math.floor(next() * n.length)]);
        draws.push(l1(d, y, pick, 'dollars'));
    }
    draws.sort((a, b) => a - b);

    return [draws[Math.floor(0.05 * (draws.length - 1))], draws[Math.ceil(0.95 * (draws.length - 1))]];
}

/** The typical miss: the median of |predicted - risen| / risen. Steps are all about `step` high, so a share of variance explained says nothing. */
function error(X, y, b) {
    return median(X.map((row, n) => Math.abs(predict(row, b) - y[n]) / (y[n] || 1)));
}

/** A seeded generator, so a report reads the same each time. */
function random(seed) {
    return () => {
        seed |= 0;
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** The 5th and 95th percentiles of each weight over resampled intervals. */
function bootstrap(X, y, rounds = BOOTSTRAP) {
    const next = random(7);
    const draws = [];
    for (let i = 0; i < rounds; i++) {
        const pick = X.map(() => Math.floor(next() * X.length));
        draws.push(nnls(pick.map((n) => X[n]), pick.map((n) => y[n])).b);
    }
    const p = X[0]?.length ?? 0;

    return [...Array(p).keys()].map((c) => {
        const s = draws.map((d) => d[c]).sort((a, b) => a - b);
        return [s[Math.floor(0.05 * (s.length - 1))], s[Math.ceil(0.95 * (s.length - 1))]];
    });
}

const per = (k) => (k > 0 ? 1 / k : null);

/**
 * One window's report, as `keepplain limits fit --json` gives it (five_hour, seven_day of report; the app reads it).
 * Always: {window: five_hour | seven_day, intervals: the steps of `step` percent the samples hold, runs, falls, moves,
 * stale, enough}.
 *   absent: true (enough false) — the agent never got this window for the account: the plan has none.
 *   Not enough (enough false, new 1.12.2026): reason says why, usable how many steps a fit could use (work on this
 *   computer, priced), and, but for few, outside (steps with no work here: use elsewhere) and unpricedSteps (steps whose
 *   work here was all by models without a list price):
 *     few        fewer than three steps yet: more work fills it;
 *     outside    too few steps with work here: the percent rose by use elsewhere (claude.ai, another computer);
 *     unpriced   a list price for the models that ran here would have made enough: more work with them will not;
 *     ambiguous  the steps hold two answers (fitSteps): readings {dollars, steps}, each {dollarsPerPercent, low, high
 *                (its 90% band), steps (how many it kept), dollars (theirs)}: what a typical percent costs read by the
 *                steps' dollars, and read one step one say. Either most of the percent rose by use elsewhere while
 *                work ran here (then the first is right), or the plan counted much of the work here for little (then
 *                the second). No one number is given: the person is shown both and why. lag as below.
 *   Fitted (enough true): lag (ms, the alignment of responses), usable, kept (steps fitted), outside, unpricedSteps,
 *   outliers (steps far off), unpriced (responses without a price, in the steps), from, to, risen (percent in all),
 *     m0 {dollarsPerPercent: what a typical 1% of the work costs at list prices (L1: a median of the steps' prices by
 *        their dollars; changed 1.12.2026, it was least squares), low, high (its 90% band), error (the typical miss of a
 *        step), sumsDollarsPerPercent (new 1.12.2026: the kept steps' dollars over their rise, the price of all that
 *        work together; apart for checking, not to be shown: on a mix of models the plan weighs apart it differs from
 *        a typical step's, and the weights explain that)},
 *     tokensPerPercent (tokens of a typical 1% at the mix of models and kinds), kinds and families: null under
 *     weightSteps kept steps, else {error, weights: {name: {relative, low, high, share, thin}}}: relative is the plan's
 *     weight of that part against list price, against the price of the kept work together (sumsDollarsPerPercent; 1.00
 *     for every part of a plan that counts each as priced; spread by share they come to 1.00), mix {kinds, families}
 *     (shares of the spend).
 */
export function analyze(samples, rows, which, { step = STEP } = {}) {
    const { intervals: raw, falls, moves, stale, runs: runCount } = cut(samples, which, step);
    const base = { window: which === 'h' ? 'five_hour' : 'seven_day', intervals: raw.length, runs: runCount, falls, moves, stale };
    // Claude Code never got this window for the account: the plan has none now (Ultra's five hours, some Max accounts).
    if (samples.length && !samples.some((s) => s[which])) return { ...base, enough: false, absent: true };
    if (raw.length < 3) return { ...base, enough: false, usable: fill(raw, rows).intervals.filter((i) => i.dollars >= OUTSIDE_DOLLARS).length, reason: 'few' };

    // The alignment shows on the smallest steps, where one response more or less is a large part of a step.
    const fine = cut(samples, which, 0.1).intervals;
    // Each alignment is judged on the same steps: those every one of them keeps (its reading by dollars). Judged each on
    // its own kept steps, the one that dropped more looked better (the program's check, finding 1). By squares there: a
    // response counted in the step beside its own makes a miss at both, which the squares weigh and absolute misses hardly
    // do (on a clean week the two alignments came 0.1% apart by absolute misses, 3% by squares).
    const aligned = LAGS.map((l) => {
        const filled = fill(fine, rows, l).intervals;
        const at = filled.map((i, n) => n).filter((n) => filled[n].dollars >= OUTSIDE_DOLLARS);
        if (at.length < 3) return null;
        const r = reading(at.map((n) => filled[n].dollars), at.map((n) => filled[n].rise));
        return { l, filled, kept: new Set(r.keep.map((i) => at[i])) };
    });
    let lag = LAGS[0];
    const common = aligned.every(Boolean) ? [...aligned[0].kept].filter((n) => aligned.every((a) => a.kept.has(n))) : [];
    if (common.length >= 3) {
        let best = Infinity;
        for (const a of aligned) {
            const { sse } = nnls(common.map((n) => [a.filled[n].dollars]), common.map((n) => a.filled[n].rise));
            if (sse < best) [best, lag] = [sse, a.l];
        }
    } else lag = aligned.find(Boolean)?.l ?? LAGS[0];

    const { intervals, unpriced } = fill(raw, rows, lag);
    const inside = intervals.filter((i) => i.dollars >= OUTSIDE_DOLLARS);
    // The steps left out: with answers here, all of models without a list price (unpricedSteps), or with no work on
    // this computer at all (outside: use elsewhere).
    const unpricedSteps = intervals.filter((i) => i.dollars < OUTSIDE_DOLLARS && i.unpriced > 0).length;
    if (inside.length < 3) {
        // Why none can be fitted: unpriced when a price for those models would have made it enough.
        const reason = unpricedSteps && inside.length + unpricedSteps >= 3 ? 'unpriced' : 'outside';
        return { ...base, enough: false, usable: inside.length, reason, outside: intervals.length - inside.length - unpricedSteps, unpricedSteps };
    }
    const fit = fitSteps(inside.map((i) => i.dollars), inside.map((i) => i.rise));
    if (fit.readings) return { ...base, enough: false, reason: 'ambiguous', lag, usable: inside.length, outside: intervals.length - inside.length - unpricedSteps, unpricedSteps, readings: fit.readings };
    const ci0 = fit.band;
    const kept = fit.keep.map((n) => inside[n]);
    const y = kept.map((i) => i.rise);
    const k0 = fit.k;

    const spend = kept.reduce((s, i) => s + i.dollars, 0);
    const tokens = kept.reduce((s, i) => s + i.tokens, 0);
    const share = (pick) => Object.fromEntries(pick.map(([name, get]) => [name, spend ? kept.reduce((s, i) => s + get(i), 0) / spend : 0]));
    const kindShare = share(KINDS.map((k) => [k, (i) => i.kinds[k]]));
    const familyShare = share(FAMILIES.map((f) => [f, (i) => i.families[f]]));

    // The weights of kinds and models: least squares (NNLS) on the kept steps, against the price of that work as it ran
    // (its rise over its dollars), so that, spread by spend, they come to 1.00 together, and a plan counting every part as
    // priced gives 1.00 each (against k0, an L1 fit, they would be off by the two fits' difference).
    const kRef = y.reduce((s, v) => s + v, 0) / spend;
    const weights = (names, get, shares) => {
        const used = names.filter((n) => shares[n] > 0);
        if (!used.length || k0 <= 0 || kRef <= 0) return null;
        const X = kept.map((i) => used.map((n) => get(i, n)));
        const f = nnls(X, y);
        const ci = bootstrap(X, y);
        return {
            error: error(X, y, f.b),
            weights: Object.fromEntries(used.map((n, c) => [n, { relative: f.b[c] / kRef, low: ci[c][0] / kRef, high: ci[c][1] / kRef, share: shares[n], thin: shares[n] < THIN }])),
        };
    };

    return {
        ...base,
        enough: true,
        lag,
        usable: inside.length,
        kept: kept.length,
        outside: intervals.length - inside.length - unpricedSteps,
        unpricedSteps,
        outliers: inside.length - kept.length,
        unpriced,
        from: kept[0].from,
        to: kept.at(-1).to,
        risen: y.reduce((s, v) => s + v, 0),
        m0: { dollarsPerPercent: per(k0), low: per(ci0[1]), high: per(ci0[0]), error: error(kept.map((i) => [i.dollars]), y, [k0]), sumsDollarsPerPercent: spend / y.reduce((s, v) => s + v, 0) },
        tokensPerPercent: k0 > 0 && spend ? tokens / spend / k0 : null,
        kinds: kept.length >= WEIGHT_STEPS ? weights(KINDS, (i, k) => i.kinds[k], kindShare) : null,
        families: kept.length >= WEIGHT_STEPS ? weights(FAMILIES, (i, f) => i.families[f], familyShare) : null,
        weightSteps: WEIGHT_STEPS,
        mix: { kinds: kindShare, families: familyShare },
    };
}

/** Both windows, and how many five-hour windows a week holds when both were fitted. */
export function report(samples, rows, options = {}) {
    const h = analyze(samples, rows, 'h', options);
    const w = analyze(samples, rows, 'w', options);
    const ratio = h.enough && w.enough && h.m0.dollarsPerPercent && w.m0.dollarsPerPercent ? w.m0.dollarsPerPercent / h.m0.dollarsPerPercent : null;
    // Answers of models without a list price count for nothing in the fit: the report names them, with how many.
    const unpriced = {};
    for (const r of rows) if (!dollars(r)) unpriced[r.model] = (unpriced[r.model] ?? 0) + 1;

    return { samples: samples.length, first: samples[0]?.at ?? null, last: samples.at(-1)?.at ?? null, responses: rows.length, five_hour: h, seven_day: w, fiveHourWindowsPerWeek: ratio, unpriced };
}
