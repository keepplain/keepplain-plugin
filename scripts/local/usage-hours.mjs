/**
 * The tokens a session spent, by the quarter hour they were spent in (BUCKET; "hour" below) and by model, for the app's statistics (serve-storage.mjs).
 * The counting is the site's (lib/usage.mjs, UsageCounter: synced from resources/js/lib/sessionUsage.ts, the same numbers
 * a session sent to the site carries); this only cuts its running result at each hour a session's lines change hour, so
 * the hours of a session add up to exactly its total. A line's hour is its own time (the "timestamp" every agent but
 * Cursor writes); lines before the first time a session gives go to that first hour, and a session that gives none goes
 * to its file's last change.
 *
 * The counter is given the price table (pricing.mjs, priceTable): the long-context thresholds come from it, and the calls
 * past a model's threshold are counted apart (the counts' long). Each row says which threshold that was (above), so a
 * session counted at another one than the table has later is counted again (index.mjs, recountUsage).
 */
import { priceOf, UsageCounter } from '../lib/usage.mjs';

/**
 * The stretch the tokens are kept by: a quarter of an hour (schema 24; an hour before). Every time zone is a whole number
 * of quarters from UTC (+5:30 India, +5:45 Nepal, +12:45 Chatham), so a day of any of them is whole quarters, and its
 * tokens and sessions are that day's; by the hour, up to 45 minutes of work went to the day before or after.
 */
export const BUCKET = 900_000;

/** A line's own time, in ms, or null. */
function lineTime(d) {
    const v = d.timestamp ?? d.payload?.timestamp ?? d.created_at ?? d.time ?? null;
    const ms = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : typeof v === 'string' ? Date.parse(v) : NaN;

    return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** The counts of a row, as lib/usage.mjs names them; long_* are the same of the calls past the threshold. */
export const KEYS = ['input', 'output', 'cache_read', 'cache_write', 'cache_write_5m', 'cache_write_1h'];
export const LONG_KEYS = KEYS.map((k) => `long_${k}`);
/** fast_*: the same of the calls the agent said ran in fast mode (lib/usage.mjs, fast; schema 24). */
export const FAST_KEYS = KEYS.map((k) => `fast_${k}`);

/** A model's long-context threshold in $table, or null (UsageCounter.threshold). */
export function thresholdOf(table, model) {
    const above = priceOf(table, model)?.long?.above;

    return typeof above === 'number' && above > 0 ? above : null;
}

/** One model's counts (lib/usage.mjs) as a row's flat numbers. */
function flat(u) {
    const row = {};
    for (const k of KEYS) row[k] = u?.[k] ?? 0;
    for (const k of KEYS) row[`long_${k}`] = u?.long?.[k] ?? 0;
    for (const k of KEYS) row[`fast_${k}`] = u?.fast?.[k] ?? 0;

    return row;
}

export class HourlyUsage {
    /** [hour, the counter's result once that hour's last line was added], at each change of hour. */
    cuts = [];
    hour = null;

    /** $table: the price table the thresholds come from ({key: entry}, pricing.mjs); null counts no call apart. */
    constructor(table = null) {
        this.table = table;
        this.counter = new UsageCounter(table);
    }

    /** One parsed line of the session, before slimming, in the file's order. */
    add(d) {
        if (!d || typeof d !== 'object') return;
        const at = lineTime(d);
        const hour = at === null ? null : Math.floor(at / BUCKET) * BUCKET;
        // A new hour: what was counted until now belongs to the hours before it.
        if (hour !== null && this.hour !== null && hour !== this.hour) this.cuts.push([this.hour, this.counter.result()]);
        if (hour !== null) this.hour = hour;
        this.counter.add(d);
    }

    /** The whole session's counts, as lib/usage.mjs gives them ({models} or null). */
    result() {
        return this.counter.result();
    }

    /**
     * [{hour, model, ...KEYS, above, split, ...LONG_KEYS}], each hour's own; $fallback the hour of a session with no
     * times. above: the model's threshold in the table counted with (null: none); split: whether the counter told the
     * calls past it apart (it does not for a file with no calls in it, Hermes's totals).
     */
    rows(fallback) {
        const cuts = [...this.cuts, [this.hour ?? Math.floor(fallback / BUCKET) * BUCKET, this.counter.result()]];
        // The whole session decides split: a model the counter could not split at its end is split in none of its hours.
        const end = cuts.at(-1)[1]?.models ?? {};
        // A Codex thread's spending is all its last model's (UsageCounter: one running total, named by the latest
        // turn_context), so when the model changes, the total moves to the new name. The old name's hours go with it:
        // the model that took its place at that cut, followed to one the session ends with.
        const replaced = new Map();
        const deltas = [];
        let before = {};
        for (const [hour, result] of cuts) {
            const models = result?.models ?? {};
            const gone = Object.keys(before).filter((m) => !(m in models));
            const came = Object.keys(models).filter((m) => !(m in before));
            if (gone.length && came.length === 1) for (const m of gone) replaced.set(m, came[0]);
            // Every name seen before or now: what went is taken back where it went, so the hours add up to the end.
            for (const model of new Set([...Object.keys(before), ...Object.keys(models)])) {
                const now = flat(models[model]);
                const was = flat(before[model]);
                const own = Object.fromEntries(Object.keys(now).map((k) => [k, now[k] - was[k]]));
                if (Object.values(own).some((v) => v !== 0)) deltas.push([hour, model, own]);
            }
            before = models;
        }
        const named = (model) => {
            for (let m = model, steps = 0; steps <= replaced.size; steps++) {
                if (m in end) return m;
                if (!replaced.has(m)) break;
                m = replaced.get(m);
            }
            return model;
        };
        const out = new Map();
        for (const [hour, raw, own] of deltas) {
            const model = named(raw);
            const key = `${hour} ${model}`;
            // speed: whether the agent said the speed of this model's calls (Claude Code does); fast_* is then the part of
            // them that ran fast (zeros: none), else nothing is known of it (usageCost: fast_unknown).
            const row = out.get(key) ?? { hour, model, above: thresholdOf(this.table, model), split: end[model]?.long ? 1 : 0, speed: end[model]?.fast ? 1 : 0, ...flat(null) };
            for (const k of [...KEYS, ...LONG_KEYS, ...FAST_KEYS]) row[k] += own[k];
            out.set(key, row);
        }

        return [...out.values()].filter((r) => [...KEYS, ...LONG_KEYS, ...FAST_KEYS].some((k) => r[k] !== 0));
    }
}

/**
 * The sessions of index $db whose tokens were counted at another long-context threshold than $prices (a price table's
 * models) has for their model now: it changed since, or the model got one (they were counted with none). Not when the
 * model lost it: every call is then at the lower prices, the split counted is not read (usageCost), and the cost is right
 * as it is; counting such a session again would change nothing.
 * [id]. Here, not in index.mjs, so the server reads it (stats.usage, recount_waiting) without loading the indexer.
 */
export function recountDue(db, prices) {
    const stale = db.query('select distinct model, above from usage').all().filter((r) => {
        const now = thresholdOf(prices, r.model);
        return now !== null && now !== (r.above ?? null);
    });
    const ids = new Set();
    const of = db.query('select distinct session from usage where model = ? and above is ?');
    for (const r of stale) for (const { session } of of.all(r.model, r.above)) ids.add(session);

    return [...ids];
}

/** One model's counts (lib/usage.mjs) as a row keeps them: the inverse of countsOf. */
export const rowOf = (u) => ({ ...flat(u), above: u?.long ? u.long.above ?? null : null, split: u?.long ? 1 : 0, speed: u?.fast ? 1 : 0 });

/** A row (or a sum of rows of one model, above and split) as lib/usage.mjs's counts of that model, for usageCost. */
export function countsOf(r) {
    const u = {};
    for (const k of KEYS) if (k.startsWith('cache_write_') ? r[k] > 0 : true) u[k] = r[k] ?? 0;
    if (r.split) {
        u.long = { above: r.above };
        for (const k of KEYS) if (k.startsWith('cache_write_') ? r[`long_${k}`] > 0 : true) u.long[k] = r[`long_${k}`] ?? 0;
    }
    if (r.speed) {
        u.fast = {};
        for (const k of KEYS) if (k.startsWith('cache_write_') ? r[`fast_${k}`] > 0 : true) u.fast[k] = r[`fast_${k}`] ?? 0;
    }

    return u;
}
