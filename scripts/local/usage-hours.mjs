/**
 * The tokens a session spent, by the hour they were spent in and by model, for the app's statistics (serve-storage.mjs).
 * The counting is the site's (lib/usage.mjs, UsageCounter: synced from resources/js/lib/sessionUsage.ts, the same numbers
 * a session sent to the site carries); this only cuts its running result at each hour a session's lines change hour, so
 * the hours of a session add up to exactly its total. A line's hour is its own time (the "timestamp" every agent but
 * Cursor writes); lines before the first time a session gives go to that first hour, and a session that gives none goes
 * to its file's last change.
 */
import { UsageCounter } from '../lib/usage.mjs';

const HOUR = 3_600_000;

/** A line's own time, in ms, or null. */
function lineTime(d) {
    const v = d.timestamp ?? d.payload?.timestamp ?? d.created_at ?? d.time ?? null;
    const ms = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : typeof v === 'string' ? Date.parse(v) : NaN;

    return Number.isFinite(ms) && ms > 0 ? ms : null;
}

const KEYS = ['input', 'output', 'cache_read', 'cache_write'];

export class HourlyUsage {
    counter = new UsageCounter();
    /** [hour, the counter's result once that hour's last line was added], at each change of hour. */
    cuts = [];
    hour = null;

    /** One parsed line of the session, before slimming, in the file's order. */
    add(d) {
        if (!d || typeof d !== 'object') return;
        const at = lineTime(d);
        const hour = at === null ? null : Math.floor(at / HOUR) * HOUR;
        // A new hour: what was counted until now belongs to the hours before it.
        if (hour !== null && this.hour !== null && hour !== this.hour) this.cuts.push([this.hour, this.counter.result()]);
        if (hour !== null) this.hour = hour;
        this.counter.add(d);
    }

    /** [{hour, model, input, output, cache_read, cache_write}], each hour's own; $fallback the hour of a session with no times. */
    rows(fallback) {
        const cuts = [...this.cuts, [this.hour ?? Math.floor(fallback / HOUR) * HOUR, this.counter.result()]];
        const out = new Map();
        let before = {};
        for (const [hour, result] of cuts) {
            const models = result?.models ?? {};
            for (const [model, u] of Object.entries(models)) {
                const was = before[model] ?? {};
                const own = Object.fromEntries(KEYS.map((k) => [k, (u[k] ?? 0) - (was[k] ?? 0)]));
                if (!KEYS.some((k) => own[k] !== 0)) continue;
                const key = `${hour} ${model}`;
                const row = out.get(key) ?? { hour, model, input: 0, output: 0, cache_read: 0, cache_write: 0 };
                for (const k of KEYS) row[k] += own[k];
                out.set(key, row);
            }
            before = models;
        }

        return [...out.values()];
    }
}
