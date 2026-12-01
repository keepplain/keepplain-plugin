/**
 * List prices, the yardstick the plan's limits are measured against (docs/limits-research-plan.md on the site). The
 * question is not what the work cost but whether the plan weighs it the way these prices do.
 *
 * The table is the one stats.usage prices with (changed 30.11.2026: this module had its own, read 2026-11-08, without the
 * models since, so the two screens of one computer disagreed and Plan limits counted Fable 5.2 and Mythos 5.2 for
 * nothing): the site's, kept on this computer, or the program's own, by local/pricing.mjs's rule, and which entry a model
 * takes, by lib/usage.mjs's. The keepplain file gives it (setPrices: model → {key, price}); this module, run as a file of
 * its own, has none, and prices nothing. A model the table has no price for stays without one, and the report names it.
 *
 * The table's entry: $ per million tokens, {input, output, cache_read, cache_write_5m, cache_write_1h, long: {above,
 * input, output, cache_read, cache_write_5m, cache_write_1h} | null, fast: {input, output, cache_read?, cache_write_5m?,
 * cache_write_1h?} | null}; a request whose prompt is over long.above tokens pays the long prices for all of it; one in
 * fast mode, the fast prices, whatever its length, a cache price fast does not name being the normal one's times fast's
 * input over normal's (changed 1.12.2026: fast's prices were this module's own, for two models, so Fable and Mythos 5.2
 * in fast mode were priced as normal, and stats.usage priced no fast at all). The gaps filled as lib/usage.mjs fills
 * them (its contract): a cache write's price missing is the five-minute one's, then input's; a cache read's, input's.
 */

/** The price of a model: (model) → {key: the table's entry, price: the entry} | null; null until the keepplain file gives one. */
let lookup = null;

/** The table to price with: $find(model) → {key, price} | null (the keepplain file: local/pricing.mjs and lib/usage.mjs). */
export function setPrices(find) {
    lookup = typeof find === 'function' ? find : null;
}


/** The families the fit weighs apart: Claude's (Mythos is Fable's other name), then OpenAI's tiers. */
export const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku', 'astra', 'sol', 'terra', 'luna', 'gpt-5'];

/** The token kinds the fit weighs apart; the two cache writes go together, as their price differs only by a factor. */
export const KINDS = ['input', 'write', 'read', 'output'];

/** The table's entry a model is priced by ('claude-opus-5-5', 'gpt-6-1-terra'), or null when it has no price. */
export function modelKey(id = '') {
    return lookup?.(id)?.key ?? null;
}

export function family(id = '') {
    const s = String(id).toLowerCase();
    const m = s.match(/fable|mythos|opus|sonnet|haiku|astra|sol|terra|luna/);
    if (m) return m[0] === 'mythos' ? 'fable' : m[0];

    return /gpt-5/.test(s) ? 'gpt-5' : null;
}

/** One tier's prices with the gaps filled (lib/usage.mjs, tier). */
function tier(p, long) {
    const pick = (f) => (long && long[f] != null ? long[f] : p[f]);
    const input = Number(pick('input'));
    const w5 = long && long.cache_write_5m != null ? Number(long.cache_write_5m) : p.cache_write_5m != null ? Number(p.cache_write_5m) : input;
    const w1 = long && long.cache_write_1h != null ? Number(long.cache_write_1h) : long && long.cache_write_5m != null ? w5 : p.cache_write_1h != null ? Number(p.cache_write_1h) : w5;
    const read = pick('cache_read');

    return { input, output: Number(pick('output')), read: read == null ? input : Number(read), w5, w1 };
}

/**
 * One response's list-price dollars by kind ({input, write, read, output}), or null for a model without a price.
 * `r` is a token row (tokens.mjs): input, w5, w1, read, output, fast.
 */
export function dollars(r) {
    const found = lookup?.(r.model) ?? null;
    if (!found?.price || found.price.input == null) return null;
    const p = found.price;
    // A fast call is paid at the fast price across its whole context: never at the long one (lib/usage.mjs, usageCost).
    const fast = r.fast && p.fast?.input != null && p.fast?.output != null ? p.fast : null;
    const long = !fast && p.long && r.input + r.read + r.w5 + r.w1 > p.long.above ? p.long : null;
    let rate = tier(p, long);
    if (fast) {
        const ratio = rate.input ? Number(fast.input) / rate.input : 1;
        const own = (name, normal) => (fast[name] != null ? Number(fast[name]) : normal * ratio);
        rate = { input: Number(fast.input), output: Number(fast.output), read: own('cache_read', rate.read), w5: own('cache_write_5m', rate.w5), w1: own('cache_write_1h', rate.w1) };
    }
    const per = (tokens, price) => (tokens * price) / 1e6;

    return {
        input: per(r.input, rate.input),
        write: per(r.w5, rate.w5) + per(r.w1, rate.w1),
        read: per(r.read, rate.read),
        output: per(r.output, rate.output),
    };
}
