/**
 * What one percent of a plan's window is made of (docs/limits-research-plan.md on the site). Pure: samples and token
 * rows in, numbers out.
 *
 * Within one window (the same reset time) the percent only rises. Its changes, merged until each step is at least
 * `step` percent, cut time into intervals; each interval rose by so much and holds the responses written in it. A fit
 * without an intercept says how the rise follows the responses' list-price dollars:
 *   m0  rise = k x dollars                       one number: dollars per percent (the kept work's, at its mix)
 *   m1  rise = sum of w_kind x dollars of kind   input, cache writes, cache reads, output
 *   m2  rise = sum of w_family x dollars         fable, opus, sonnet, haiku
 * Weights are given against their mean at the mix of the work: 1 means the plan counts that part as it counts the rest.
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
 * What the steps say a percent costs ($d each step's dollars, $rise how much it rose; $families each step's dollars by
 * model family, $days the day each step ended, for the bands). Changed 2.12.2026, the program's re-check, findings 1-3.
 *
 * The models. A plan may count one model's dollars more than another's (the owner's: Fable 5.2 about 2.4 times Opus
 * 5.5), and where a person runs each in long stretches, whole steps are one model's: their prices part in two groups,
 * and the readings below kept one group each, so that two thirds of the owner's history said "no one answer" (and put
 * it down to use elsewhere). So the steps are read on their dollars weighed by the models' weights (relative to their
 * mean at the work's mix: equal weights read as before), those fitted on the steps both readings take for real work
 * (priced: near their reading's price by their own; a step of use elsewhere with cents here, or one heavy answer the
 * plan hardly counted, is neither), again until the readings keep the same steps. A model none of that work is of
 * (whole days of it, all left out as far by both readings) gets its weight from its own steps (alone). Where the models
 * are mixed within the steps, or one ran, the weights change little. On the grid of step 15 (3 400 synthetic weeks):
 * right 530, no answer 2 802, sure and wrong 68, against 520, 2 816 and 64 before; with each step all one model's,
 * 504, 2 848 and 48 against 396, 2 862 and 142.
 *
 * Read by dollars, and again by steps (reading). Where the two keep other steps and their k are apart beyond the spread
 * of either (their 90% bands over days resampled do not meet), the steps hold two answers: {readings: {dollars, steps},
 * weights}, each {dollarsPerPercent, low, high, steps, dollars}. Else one: {k, keep, priced, price, band, days,
 * weights}: keep what the reading by dollars kept, priced those of them its price is made of, price their dollars
 * over their rise (what the window holds of that work at its mix: changed 2.12.2026, it was k's inverse, a typical
 * step's price, which on a mix of models the plan weighs apart said more than the window holds), band its 5th and 95th
 * percentiles over the days resampled (days: how many), weights the models' (null for one, or none to tell).
 *
 * The bands are over days, not steps (changed 2.12.2026): the steps of one day are much alike (one task, one model),
 * so steps resampled one by one gave a band of ±2% that each next estimate fell out of; days resampled, the next
 * estimate on the owner's history (every six hours) fell inside the band before it 86 times in 92 (90% claimed). A
 * window of one day: its steps resampled.
 *
 * Wrong and sure of it: where the wrong group of steps holds most of them and most of their dollars too (nine steps in
 * ten used elsewhere, each with a few dollars of work here, against one in ten of real work), both readings say the
 * same, and nothing in the steps tells. Use elsewhere spread over the steps that had work here (claude.ai in parallel,
 * a share of each percent) is not told either: a percent looks that much cheaper. A rise between two samples with no
 * answer here between them would be use elsewhere for certain; but the samples come with the answers here (the hooks
 * module, the status line), so that is almost never seen: 1 rise of 471 in the owner's week.
 */
export function fitSteps(d, rise, { families = null, days = null } = {}) {
    const day = days ?? d.map((_, n) => n);
    const weighed = (w) => (w ? families.map((f) => Object.entries(f).reduce((t, [name, v]) => t + v * (w[name] ?? 1), 0)) : d);
    let weights = null;
    let a = d;
    let D = reading(a, rise, 'dollars');
    let S = reading(a, rise, 'steps');
    if (families) {
        for (let round = 0; round < 8; round++) {
            // The work both readings take for real (priced by each): what the weights are fitted on. A model none of
            // that work is of gets its weight from its own steps (alone).
            const pD = priced(a, rise, D.keep, D.k);
            const pS = new Set(priced(a, rise, S.keep, S.k));
            const both = pD.filter((n) => pS.has(n));
            const fitted = alone(d, rise, families, both.length >= WEIGHT_STEPS ? both : [...pS], familyWeights(d, rise, families, both.length >= WEIGHT_STEPS ? both : [...pS]));
            const a2 = weighed(fitted);
            const D2 = reading(a2, rise, 'dollars');
            const S2 = reading(a2, rise, 'steps');
            const stable = sameSteps(D2.keep, D.keep) && sameSteps(S2.keep, S.keep);
            [weights, a, D, S] = [fitted, a2, D2, S2];
            if (stable) break;
        }
    }
    const bD = dayBand(day, (pick) => l1(a, rise, pick, 'dollars'), D.keep);
    const one = (keep, k) => {
        const p = priced(a, rise, keep, k);
        const b = dayBand(day, (pick) => sum(d, pick) / sum(rise, pick), p);
        return { price: sum(d, p) / sum(rise, p), priced: p, low: b[0], high: b[1], days: b[2], dollars: sum(d, p) };
    };
    if (!sameSteps(D.keep, S.keep)) {
        const bS = dayBand(day, (pick) => l1(a, rise, pick, 'dollars'), S.keep);
        if (bS[1] < bD[0] || bD[1] < bS[0]) {
            const said = (r) => {
                const o = one(r.keep, r.k);
                return { dollarsPerPercent: o.price, low: o.low, high: o.high, steps: o.priced.length, dollars: o.dollars };
            };
            return { readings: { dollars: said(D), steps: said(S) }, weights };
        }
    }
    const o = one(D.keep, D.k);

    return { k: D.k, keep: D.keep, priced: o.priced, price: o.price, band: [o.low, o.high], days: o.days, weights };
}

const sum = (v, n) => n.reduce((t, i) => t + v[i], 0);
const sameSteps = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);

/**
 * The steps of $keep whose own price is near k's: in logs, within three robust deviations of them (weighed by dollars:
 * the work's, not a step's that cost cents), at least a quarter of a step. The work a price is made of. A step a reading
 * keeps for costing it nothing (a few cents here, a percent risen: use elsewhere) is not: in a sum of dollars over rise
 * it would make a percent look cheap.
 */
function priced(d, y, keep, k) {
    const l = keep.map((n) => Math.log(Math.max(d[n] * k, 1e-12) / y[n]));
    const scale = 1.4826 * weightedMedian(l.map(Math.abs), keep.map((n) => d[n]));
    const out = keep.filter((n, i) => Math.abs(l[i]) <= Math.max(3 * scale, Math.log1p(0.25 / y[n])));

    // Never empty: the step nearest the price is in it (the median by dollars is one of them).
    return out.length ? out : keep;
}

/** Below this, a model's relative weight is held there for reading the steps: no step is free of the plan. */
const WEIGHT_FLOOR = 0.05;

/**
 * The models' relative weights from the steps $n (the work taken for real): least squares (NNLS) of the rise on each
 * family's dollars, against their mean at the mix of those steps (so equal weights are 1 each); a family under THIN of
 * their dollars keeps 1 (too little to tell), its dollars counted at the mean. Null with fewer than two to tell apart.
 *
 * Not on every step (a least squares, or least absolute deviations, over all of them): where the work is of one mix of
 * models step after step, the weights are free along that mix, and the steps of another kind decide them. A heavy
 * answer the plan hardly counted, all of one model, then read as that model counted at a third (1% ≈ $3.69 where the
 * truth was $2.24, 2.12.2026).
 */
function familyWeights(d, y, families, n) {
    const total = sum(d, n);
    if (!(total > 0)) return null;
    const share = {};
    for (const i of n) for (const [f, v] of Object.entries(families[i])) if (v > 0) share[f] = (share[f] ?? 0) + v / total;
    const used = Object.keys(share).filter((f) => share[f] >= THIN);
    if (used.length < 2) return null;
    const mean = sum(y, n) / total;
    const X = n.map((i) => used.map((f) => families[i][f] ?? 0));
    const rest = n.map((i, r) => y[i] - (d[i] - X[r].reduce((t, v) => t + v, 0)) * mean);
    const { b } = nnls(X, rest);
    const avg = used.reduce((t, f, c) => t + share[f] * b[c], 0) / used.reduce((t, f) => t + share[f], 0);
    if (!(avg > 0)) return null;

    return Object.fromEntries(Object.keys(share).map((f) => [f, used.includes(f) ? Math.max(b[used.indexOf(f)] / avg, WEIGHT_FLOOR) : 1]));
}

/**
 * The weights $w (of the work $n taken for real; null: one model there) with a weight for each model none of that
 * work is of (under THIN of its dollars) but whose own steps are many (at least three, all but a fifth of their dollars
 * that model's): its steps' rise over their dollars against that of the work $n. The owner's history: whole days of
 * Fable 5.2, whole days of Opus 5.5, the plan weighing them 2.4 apart; the Opus days, a fifth of the steps, were far
 * from the Fable days' price and read as far off, so the price was Fable's alone. A model the work for real is of is
 * not reweighed by its steps apart: those may be a heavy answer the plan hardly counted (its weight is told by the work).
 */
function alone(d, y, families, n, w) {
    const total = sum(d, n);
    if (!(total > 0)) return w;
    const share = {};
    for (const i of n) for (const [f, v] of Object.entries(families[i])) if (v > 0) share[f] = (share[f] ?? 0) + v / total;
    const inWork = new Set(Object.keys(share).filter((f) => share[f] >= THIN));
    const rate = sum(y, n) / total;
    const own = {};
    for (const f of new Set(families.flatMap((x) => Object.keys(x).filter((k) => x[k] > 0)))) {
        if (inWork.has(f)) continue;
        const steps = d.map((_, i) => i).filter((i) => d[i] > 0 && (families[i][f] ?? 0) >= 0.8 * d[i]);
        if (steps.length < 3) continue;
        // Its own price, read by steps as the others' (L1): steps of use elsewhere among them do not make it.
        const r = reading(steps.map((i) => d[i]), steps.map((i) => y[i]), 'steps');
        if (r.k > 0) own[f] = r.k / rate;
    }
    if (!Object.keys(own).length) return w;
    const base = w ?? {};
    // Against the mean at the mix of the work for real (the others' mean is 1 there): a share-weighted mean is kept at 1
    // for the work the price is made of; these models are not in it.
    return { ...Object.fromEntries([...inWork].map((f) => [f, base[f] ?? 1])), ...Object.fromEntries(Object.entries(own).map(([f, v]) => [f, Math.max(v, WEIGHT_FLOOR)])) };
}

/**
 * The 5th and 95th percentiles of $stat over the steps $n resampled by their days, and how many days: [low, high,
 * days]. The days with replacement, each with all its steps: the steps of one day are much alike (one task, one model),
 * so it is the days that say how far the next estimate may go. One day: its steps resampled, the only spread there is.
 * (Resampling the steps within each drawn day too made the band wider than the next estimates went: on the owner's
 * history it held 91 of 92, against 90% claimed, and it let more sure-wrong answers through on the grid.)
 */
function dayBand(day, stat, n, rounds = BOOTSTRAP) {
    const list = byDay(day, n);
    const next = random(7);
    const draws = [];
    for (let r = 0; r < rounds; r++) draws.push(stat(resample(list, next)));
    draws.sort((x, z) => x - z);

    return [draws[Math.floor(0.05 * (draws.length - 1))], draws[Math.ceil(0.95 * (draws.length - 1))], list.length];
}

/** The steps $n by their day. */
function byDay(day, n) {
    const groups = new Map();
    for (const i of n) groups.set(day[i], [...(groups.get(day[i]) ?? []), i]);

    return [...groups.values()];
}

/** One draw (dayBand): the days with replacement, each with all its steps; of a single day, its steps with replacement. */
function resample(list, next) {
    if (list.length === 1) return list[0].map(() => list[0][Math.floor(next() * list[0].length)]);

    return list.map(() => list[Math.floor(next() * list.length)]).flat();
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

/** The 5th and 95th percentiles of each weight (as $relative makes it) over the steps resampled by their $days. */
function bootstrap(X, y, relative, days, rounds = BOOTSTRAP) {
    const list = byDay(days, X.map((_, n) => n));
    const next = random(7);
    const draws = [];
    const p = X[0]?.length ?? 0;
    for (let i = 0; i < rounds; i++) {
        const pick = resample(list, next);
        draws.push(relative(nnls(pick.map((n) => X[n]), pick.map((n) => y[n])).b) ?? Array(p).fill(0));
    }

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
 *     ambiguous  the steps hold two answers (fitSteps), the models' weights read in: readings {dollars, steps}, each
 *                {dollarsPerPercent, low, high (its 90% band over days), steps (how many it is made of), dollars
 *                (theirs)}: what a percent took of the work read by the steps' dollars, and read one step one say.
 *                Either most of the percent rose by use elsewhere while work ran here (then the first is right), or
 *                the plan counted much of the work here for little (then the second). No one number is given: the
 *                person is shown both and why. models (new 2.12.2026): the models' weights the steps were read with
 *                ({family: relative}, null when one model ran or none could be told): not what parts the two. lag as below.
 *   Fitted (enough true): lag (ms, the alignment of responses), usable, kept (steps the price is made of), outside,
 *   unpricedSteps, outliers (steps far from the price: usable less kept), unpriced (responses without a price, in the
 *   steps), from, to, risen (percent in all of the kept),
 *     m0 {dollarsPerPercent: what a percent took of the work here at list prices, at the mix of models and kinds that
 *        ran (the kept steps' dollars over their rise: what the window holds of that work, a hundred of it; changed
 *        2.12.2026, it was a typical step's price, which on a mix of models the plan weighs apart said up to a fifth more
 *        than the window held), low, high (its 90% band, over the days resampled: changed 2.12.2026, over the steps it was
 *        much too narrow), days (new 2.12.2026: how many days the band is over; 1: no band, low and high the price), error
 *        (the typical miss of a step, its dollars weighed by the models)}; sumsDollarsPerPercent is gone (2.12.2026:
 *        dollarsPerPercent is it now),
 *     models (new 2.12.2026): the models' weights the steps were read with, {family: relative}, or null,
 *     tokensPerPercent (tokens of a percent at that mix), kinds and families: null under weightSteps kept steps, else
 *     {error, weights: {name: {relative, low, high, share, thin}}}: relative is the plan's weight of that part against
 *     list price, against the mean of them at the mix of the kept work (Σ share × weight; changed 2.12.2026: against the
 *     work's rise over its dollars, so they came to 0.94-0.97), 1.00 for every part of a plan that counts each as
 *     priced; spread by share they make 1.00 exactly; low and high over days resampled. A family's own percent, work
 *     all of it, takes dollarsPerPercent / its relative. mix {kinds, families} (shares of the spend).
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
    // A step's day, for the bands: its end, in days since the epoch (UTC); the steps of one day go together.
    const days = inside.map((i) => Math.floor(i.to / 86_400_000));
    const fit = fitSteps(inside.map((i) => i.dollars), inside.map((i) => i.rise), { families: inside.map((i) => i.families), days });
    if (fit.readings) return { ...base, enough: false, reason: 'ambiguous', lag, usable: inside.length, outside: intervals.length - inside.length - unpricedSteps, unpricedSteps, readings: fit.readings, models: fit.weights };
    const kept = fit.priced.map((n) => inside[n]);
    const keptDays = fit.priced.map((n) => days[n]);
    const y = kept.map((i) => i.rise);
    const risen = y.reduce((s, v) => s + v, 0);

    const spend = kept.reduce((s, i) => s + i.dollars, 0);
    const tokens = kept.reduce((s, i) => s + i.tokens, 0);
    const share = (pick) => Object.fromEntries(pick.map(([name, get]) => [name, spend ? kept.reduce((s, i) => s + get(i), 0) / spend : 0]));
    const kindShare = share(KINDS.map((k) => [k, (i) => i.kinds[k]]));
    const familyShare = share(FAMILIES.map((f) => [f, (i) => i.families[f]]));
    // Each kept step's dollars as the plan weighs the models (fit.weights; as listed without them): the typical miss is of these.
    const weighed = kept.map((i) => (fit.weights ? Object.entries(i.families).reduce((t, [f, v]) => t + v * (fit.weights[f] ?? 1), 0) : i.dollars));
    const kW = risen / weighed.reduce((s, v) => s + v, 0);

    // The weights of kinds and models: least squares (NNLS) on the kept steps, each against their mean at the mix of that
    // work (Σ share × weight), so that, spread by spend, they come to 1.00 exactly, and a plan counting every part as
    // priced gives 1.00 each (changed 2.12.2026: against the work's rise over its dollars they came to 0.94-0.97, not 1).
    // Their bands over days resampled, as the price's.
    const weights = (names, get, shares) => {
        const used = names.filter((n) => shares[n] > 0);
        if (!used.length) return null;
        const X = kept.map((i) => used.map((n) => get(i, n)));
        const relative = (b) => {
            const mean = used.reduce((t, n, c) => t + shares[n] * b[c], 0) / used.reduce((t, n) => t + shares[n], 0);
            return mean > 0 ? b.map((v) => v / mean) : null;
        };
        const f = nnls(X, y);
        const r = relative(f.b);
        if (!r) return null;
        const ci = bootstrap(X, y, relative, keptDays);
        return {
            error: error(X, y, f.b),
            weights: Object.fromEntries(used.map((n, c) => [n, { relative: r[c], low: ci[c][0], high: ci[c][1], share: shares[n], thin: shares[n] < THIN }])),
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
        risen,
        m0: { dollarsPerPercent: fit.price, low: fit.band[0], high: fit.band[1], days: fit.days, error: error(weighed.map((v) => [v]), y, [kW]) },
        models: fit.weights,
        tokensPerPercent: risen ? tokens / risen : null,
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
