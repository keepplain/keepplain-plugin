/**
 * What tokens cost at list prices, as the site reckons it. The rule (which entry a model takes, and the formula: five
 * minutes and an hour of cache at their own prices, a call past the model's long-context threshold all at the upper ones)
 * is lib/usage.mjs's, synced from the site's resources/js/lib/sessionUsage.ts, whose header is the contract; this file
 * only says which table it is given.
 *
 * The table lives on the site (the owner's decision of 28.11.2026), which updates it from LiteLLM's file up to three times
 * a day and serves it at GET /api/v1/pricing to anyone, with no sign-in. Which table is used, in this order:
 *   site      the last answer of the site, when the last time this computer asked it, it answered (200, or 304: what
 *             it had did not change);
 *   saved     the same table, when the last time it was asked it did not answer (no network, the site down, the
 *             person turned asking off): ~/.keepplain/prices.json, as the site last sent it;
 *   built_in  lib/prices.mjs, the site's table as of the program's build (`npm run plugin:sync`), when none was ever got,
 *             or when it is newer than the saved one (a program updated since).
 *
 * Only `keepplain serve`, the app's process, asks the site (serve.mjs: at its start and every three hours while it runs,
 * never more than once an hour, never waited for): the app is the one place costs are shown. The agents' hooks, the index
 * runs and the agents' MCP server never go to the network for it; an index run counts with the table on disk. What is
 * sent: GET <site>/api/v1/pricing with the headers Accept, User-Agent (keepplain/<version>), and If-None-Match /
 * If-Modified-Since from the last answer; no token, no cookie, nothing of the person or the computer (the address the
 * request comes from is the network's). The site is the program's own address (lib/config.mjs, siteUrl). A failure
 * (no network, a timeout, an answer that is not a table) leaves the table as it was and says nothing but in
 * priceSource's failed_at. The person can turn asking off (local.json prices_online false; serve.mjs, stats.prices).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpRequest } from '../lib/http.mjs';
import { PRICES } from '../lib/prices.mjs';
import { priceKey } from '../lib/usage.mjs';

export { priceKey, priceOf, usageCost } from '../lib/usage.mjs';

export const PRICES_PATH = '/api/v1/pricing';
/** The site's answer is cached for an hour (Cache-Control: max-age=3600): asking again sooner gets nothing newer. */
export const ASK_EVERY_MS = 3_600_000;
const TIMEOUT_MS = 10_000;
const UNIT = 'usd_per_million_tokens';
const FIELDS = ['input', 'output', 'cache_read', 'cache_write_5m', 'cache_write_1h'];

const savedFile = (home) => join(home, 'prices.json');
const settingsFile = (home) => join(home, 'local.json');

/** A price table as the site sends it, checked: {version, unit, source, models}, or null for anything else. */
export function checkedTable(body) {
    if (!body || typeof body !== 'object' || body.unit !== UNIT || typeof body.version !== 'string' || !body.version) return null;
    const models = body.models;
    if (!models || typeof models !== 'object' || Array.isArray(models) || !Object.keys(models).length) return null;
    const price = (v) => v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
    for (const [key, p] of Object.entries(models)) {
        if (!key || !p || typeof p !== 'object' || !FIELDS.every((f) => price(p[f]))) return null;
        if (p.long === undefined || p.long === null) continue;
        if (typeof p.long !== 'object' || !(typeof p.long.above === 'number' && p.long.above > 0) || !FIELDS.every((f) => price(p.long[f]))) return null;
    }

    return { version: body.version, unit: UNIT, source: typeof body.source === 'string' ? body.source : null, models };
}

/**
 * What prices.json keeps: {site (the table's), table, etag, last_modified, fetched_at, checked_at, asked_at, asked_site
 * (the address asked last), failed_at, failed_site, error}.
 */
function readSaved(home) {
    try {
        const s = JSON.parse(readFileSync(savedFile(home), 'utf8'));
        if (!s || typeof s !== 'object') return {};
        return { ...s, table: checkedTable(s.table) };
    } catch {
        return {};
    }
}

function writeSaved(home, saved) {
    mkdirSync(home, { recursive: true });
    // Whole or not at all: an index run may read it while this writes.
    const temp = `${savedFile(home)}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(saved));
    renameSync(temp, savedFile(home));
}

/** Whether the program may ask the site for its table (local.json prices_online; on unless the person turned it off). */
export function pricesOnline(home) {
    try {
        return JSON.parse(readFileSync(settingsFile(home), 'utf8'))?.prices_online !== false;
    } catch {
        return true;
    }
}

/** Turns asking the site on or off (the person's: serve.mjs, stats.prices), beside the index's other settings. */
export function setPricesOnline(home, on) {
    let kept = {};
    try {
        kept = JSON.parse(readFileSync(settingsFile(home), 'utf8')) ?? {};
    } catch {
        // none yet
    }
    mkdirSync(home, { recursive: true });
    writeFileSync(settingsFile(home), JSON.stringify({ ...kept, prices_online: on === true }));
}

/**
 * The table to price with, and where it is from: {models: {key: entry}, source: PriceSource}. PriceSource: {from: "site" |
 * "saved" | "built_in", version, site: the address it came from | null, fetched_at: when that table came | null,
 * checked_at: when the site last said it is current | null, failed_at: when asking it last failed, after that | null,
 * failed: that failure, {at, site: the address asked, error: what went wrong, as a sentence} | null, online: whether
 * asking is on}. $site, the address the program asks now: a table got from another one is "saved", not "site".
 */
export function priceTable(home, { site = null } = {}) {
    const saved = readSaved(home);
    const online = pricesOnline(home);
    const failure = (after) => (saved.failed_at && saved.failed_at >= after ? { at: saved.failed_at, site: saved.failed_site ?? saved.site ?? null, error: saved.error ?? null } : null);
    // A saved table older than the program's own (an update came since) gives way to it.
    if (!saved.table || saved.table.version < PRICES.version) {
        const failed = failure(0);
        return { models: PRICES.models, source: { from: 'built_in', version: PRICES.version, site: null, fetched_at: null, checked_at: null, failed_at: failed?.at ?? null, failed, online } };
    }
    const failed = failure(saved.checked_at ?? 0);
    const elsewhere = site !== null && saved.site !== site;

    return {
        models: saved.table.models,
        source: { from: failed || !online || elsewhere ? 'saved' : 'site', version: saved.table.version, site: saved.site ?? null, fetched_at: saved.fetched_at ?? null, checked_at: saved.checked_at ?? null, failed_at: failed?.at ?? null, failed, online },
    };
}

/** Each model key's long-context threshold in a table, to tell whether a new table moved one. */
const thresholds = (models) => JSON.stringify(Object.keys(models).sort().map((k) => [k, models[k]?.long?.above ?? null]));

/**
 * Asks the site for its table, when asking is on and it was not asked within the hour ($force: now, whatever the time):
 * a conditional GET, ten seconds at most. {asked: false, why: "off" | "recent"} without asking; {asked: true, status: 200 |
 * 304, changed, thresholds_changed} when it answered; {asked: true, status: "failed", error} when not (the table stays).
 * changed: another table than before; thresholds_changed: a model's threshold moved, or a model got or lost one (the
 * sessions counted at the old one are counted again at the next run of everything).
 */
export async function refreshPrices({ home, site, version = '0', now = Date.now(), force = false, request = httpRequest } = {}) {
    if (!pricesOnline(home)) return { asked: false, why: 'off' };
    const saved = readSaved(home);
    // Within the hour, the same site is not asked again; another address (the program pointed elsewhere) is, at once.
    const askedHere = (saved.asked_site ?? saved.site) === site;
    if (!force && askedHere && saved.asked_at && now - saved.asked_at < ASK_EVERY_MS && now >= saved.asked_at) return { asked: false, why: 'recent' };
    const was = priceTable(home, { site });
    const before = was.models;
    const headers = { Accept: 'application/json', 'User-Agent': `keepplain/${version}` };
    // The validators are of the table kept, from this same site.
    const same = saved.table && saved.site === site;
    if (same && saved.etag) headers['If-None-Match'] = saved.etag;
    if (same && saved.last_modified) headers['If-Modified-Since'] = saved.last_modified;
    try {
        const response = await request(`${site}${PRICES_PATH}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (response.status === 304 && same) {
            writeSaved(home, { ...saved, asked_at: now, asked_site: site, checked_at: now, failed_at: null, failed_site: null, error: null });
            return { asked: true, status: 304, changed: false, thresholds_changed: false };
        }
        if (response.status !== 200) throw new Error(`the site answered ${response.status}`);
        const table = checkedTable(await response.json().catch(() => null));
        if (!table) throw new Error('the answer is not a price table');
        writeSaved(home, { site, table, etag: response.headers.get('etag'), last_modified: response.headers.get('last-modified'), fetched_at: now, checked_at: now, asked_at: now, asked_site: site, failed_at: null, failed_site: null, error: null });
        const got = priceTable(home, { site });
        const after = got.models;

        return { asked: true, status: 200, changed: got.source.version !== was.source.version || JSON.stringify(after) !== JSON.stringify(before), thresholds_changed: thresholds(after) !== thresholds(before) };
    } catch (e) {
        const error = e?.name === 'TimeoutError' ? 'no answer in 10 s' : String(e?.message ?? e).slice(0, 200);
        try {
            writeSaved(home, { ...saved, asked_at: now, asked_site: site, failed_at: now, failed_site: site, error });
        } catch {
            // KeepPlain's folder cannot be written: asked again at the next turn
        }

        return { asked: true, status: 'failed', error };
    }
}

/**
 * The key of the table's entry $model is priced by, by lib/usage.mjs's rule (priceOf: the longest key the model's own key
 * starts with; an entry with no input price is none), or null when it has no price. Apart from priceKey when the model is
 * priced as its family ("claude-opus-4-8" by "claude-opus-4"). Here, not in lib/usage.mjs, which is the site's: the site
 * can give the same (sessionUsage.ts, ModelPricing), and this one should then go.
 */
export function priceEntry(models, model) {
    const key = priceKey(model);
    if (key === null || !models) return null;
    let best = null;
    for (const prefix of Object.keys(models)) if (key.startsWith(prefix) && (best === null || prefix.length > best.length)) best = prefix;

    return best === null || models[best]?.input == null ? null : best;
}

/** SessionUsage::modelName: "claude-opus-5-5" → "Opus 5.5", "claude-sonnet-4-5-20250929" → "Sonnet 4.5"; others as they are. */
export function modelName(model) {
    const m = String(model).match(/^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i);
    if (!m) return String(model);

    return `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}
