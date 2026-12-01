// Generated from the site's resources/js/lib/sessionUsage.ts by `npm run plugin:sync`. Do not edit here: change the site's
// file and sync again. test/generated.test.mjs checks this hash of everything below, so an edit here fails the tests.
// sha256:27cc1a4012118a8d275c04613439e7364722af607b514eb60482747791f29f7e

/**
 * The tokens a session spent, per model (plan: private and team Builds, phase 3), and what they cost at list prices.
 * Slimming drops the bookkeeping that carries them, so this reads the lines before they are slimmed: in the browser on
 * the import page, and in the agent plugins and the desktop app (scripts/lib/usage.mjs via `npm run plugin:sync`). Only
 * counts leave the machine.
 *
 * Claude Code writes one line per block of an assistant message, each with the message's usage: the last line of a
 * message id counts. A message's usage may list its model calls in `iterations` (each with its own counts and cache
 * split); when it does, they are the calls (the top-level counts can be zero then). Codex writes running totals in
 * token_count events, with the last call's usage beside them, and names the model in turn_context: the last total
 * counts, less another thread's history the thread started on; a total that did not move is not a call. Codex input
 * includes the cached part and the cache written; here "input" is what was neither read from nor written to the cache.
 * Hermes's session export keeps the session's totals on the session (no calls). Pi puts each assistant message's usage
 * on the message, and the tokens of other model work (a cache warm) in `usage` entries. Antigravity puts each model
 * step's tokens on the step (input is what was not read from the cache) and names the model only where the person
 * picks it, in their message ("Gemini 3.8 Flash (High)": the effort is not the model).
 *
 * Lines a session inherited (a fork's, a continuation's copy) are left out by the caller: add() never sees them.
 * A Claude Code session's subagents spend in their own files (slimSession.ts, SUBAGENTS): their lines go into the same
 * counter as the session's (a message id counts once), and each subagent's head carries its own counts in this form
 * (a counter over its lines alone): the part of the session's counts that was theirs.
 *
 * THE CONTRACT (28.11.2026; the site's app/Support/SessionUsage.php checks it, app/Support/ModelPricing.php prices it the
 * same way, tests/Fixtures/usage/cost.json holds cases both must agree on, to 1e-9 dollars).
 *
 * Counts, per model: {"models": {"<model>": {
 *     input, output, cache_read, cache_write,  — every call of that model; cache_write is all its cache writes
 *     cache_write_5m?, cache_write_1h?,        — the part of cache_write the agent said was written for 5 minutes, for
 *                                                an hour (Claude Code: usage.cache_creation.ephemeral_5m/1h_input_tokens);
 *                                                written only when more than zero; the rest of cache_write is of no known
 *                                                lifetime (Pi's cacheWrite, Codex's cache_write_input_tokens, Hermes)
 *     long?: {above, input, output, cache_read, cache_write, cache_write_5m?, cache_write_1h?}
 *                                              — the calls whose prompt (input + cache_read + cache_write of that call)
 *                                                was over `above` tokens: a part of the counts above, not more of them.
 *                                                Present only when the counter knew the model's threshold (from the price
 *                                                table it was given) and saw each call (not Hermes's totals); present
 *                                                with zeros when no call passed it.
 *     fast?: {input, output, cache_read, cache_write, cache_write_5m?, cache_write_1h?}
 *                                              — the calls the agent said ran in fast mode (Claude Code: usage.speed
 *                                                "fast"): a part of the counts above, like long. A fast call is never also
 *                                                in long: fast pricing covers the whole context window. Present when the
 *                                                agent said the speed of the model's calls (Claude Code since it writes
 *                                                usage.speed), with zeros when none was fast; absent: not said.
 * }}}. A count of the older form (the four only) is this form without what it did not know: everything reads both.
 *
 * Price table (GET /api/v1/pricing → models; ModelPricing::table): {"<key>": {input, output, cache_read, cache_write_5m,
 * cache_write_1h, long: {above, input, output, cache_read, cache_write_5m, cache_write_1h} | null, fast?: {input, output,
 * cache_read?, cache_write_5m?, cache_write_1h?} | null}}, dollars per million tokens, null where the provider sells no
 * such price; fast: the fast mode's prices, absent or null where the model has none. A model takes the entry of the
 * longest key its own key (priceKey: "gpt-6.1-sol" → "gpt-6-1-sol", "Opus 5.5" → "claude-opus-5-5") starts with; none:
 * no price, the cost is unknown, never guessed.
 *
 * Cost of one model's counts u at entry p, in dollars:
 *   tiers: normal = p; long = p.long, a kind it does not name at p's price. In each tier a missing cache_read or
 *          cache_write_5m price is the input price, a missing cache_write_1h the tier's cache_write_5m (the long tier
 *          takes p's cache_write_1h only when it names no cache_write_5m either). fast = p.fast's input and output; its
 *          cache_read, cache_write_5m, cache_write_1h, unless it names them, the normal tier's × (fast input / normal
 *          input): the provider's cache multipliers on top of the fast price.
 *   parts: fast part = u.fast, when p has a fast price and u.fast is there; long part = u.long, when p has a long tier
 *          and u.long is there; normal part = u − u.long − u.fast (field by field).
 *   part × tier = input·input + output·output + cache_read·cache_read + w5m·cache_write_5m + w1h·cache_write_1h
 *                 + unknown·cache_write_5m, where w5m, w1h = the part's cache_write_5m, cache_write_1h (0 if absent),
 *                 unknown = cache_write − w5m − w1h;
 *   cost = (normal part × normal tier + long part × long tier + fast part × fast tier) / 1e6, summed over the models
 *          that have a price. Fast calls of a model with no fast price (p.fast absent or null) stay in the normal part.
 * Writes of no known lifetime are priced at 5 minutes: that is what the APIs write when the caller names none (an
 * Anthropic cache_control without a ttl, OpenAI's default), and the figure says so: note cache_ttl_unknown whenever the
 * 1-hour price differs. Notes (what the figure could not know): priced_by_family (the model took another model's
 * entry, a shorter key than its own or its own without a date: the family's price, not known for it); cache_ttl_unknown; long_context_unknown (the model has
 * a threshold, the counts do not say which calls passed it: all at the normal price); long_threshold_changed (counted
 * at another threshold than the table's now: priced by the split as counted); fast_unknown (the model has a fast price,
 * the counts do not say which calls ran fast: all at the normal price); fast_price_unknown (fast calls of a model the
 * table has no fast price for: at the normal price). unpriced: the models with tokens and no price, left out of usd.
 *
 * The threshold is the provider's: a call is long when its whole prompt, cached and written included, is over it, and
 * then all of that call (its output too) is paid at the long prices. So LiteLLM's cost code reckons it (prompt_tokens =
 * input + cache read + cache creation for Anthropic; input_tokens with cached for OpenAI, against "_above_<N>k_tokens").
 * The counter learns the threshold from the table it is given when it counts; a session counted without a table, or
 * before the threshold changed, says so in its counts (no long, or another `above`), and the program, which keeps the
 * session file, counts it again; the site, which keeps no bookkeeping lines, prices what it has and notes the rest.
 */
const MAX_MODELS = 10;
const FIELDS = ['input', 'output', 'cache_read', 'cache_write'];
const SPLIT = ['cache_write_5m', 'cache_write_1h'];
function count(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}
const zero = () => ({ input: 0, output: 0, cache_read: 0, cache_write: 0 });
/** Adds b into a; the split only where it is more than zero. */
function addInto(a, b) {
    for (const f of FIELDS)
        a[f] += b[f];
    for (const f of SPLIT)
        if ((b[f] ?? 0) > 0)
            a[f] = (a[f] ?? 0) + (b[f] ?? 0);
    return a;
}
/** The prompt of one call: what it sent, cached and written included (what the long-context threshold is about). */
const prompt = (c) => c.input + c.cache_read + c.cache_write;
/**
 * One Claude Code model call (a message's usage, or one of its iterations), with the cache split when it is given, and
 * its speed (usage.speed: "standard", "fast"; an iteration without one ran at its message's).
 */
function claudeCall(u, message = u) {
    const speed = typeof u.speed === 'string' ? u.speed : typeof message.speed === 'string' ? message.speed : undefined;
    const call = {
        ...(speed !== undefined ? { speed } : {}), input: count(u.input_tokens), output: count(u.output_tokens), cache_read: count(u.cache_read_input_tokens), cache_write: count(u.cache_creation_input_tokens)
    };
    const split = u.cache_creation;
    if (split && typeof split === 'object') {
        const w5m = count(split.ephemeral_5m_input_tokens);
        const w1h = count(split.ephemeral_1h_input_tokens);
        if (w5m > 0)
            call.cache_write_5m = w5m;
        if (w1h > 0)
            call.cache_write_1h = w1h;
        call.cache_write = Math.max(call.cache_write, w5m + w1h);
    }
    return call;
}
/** A Codex usage; its input includes the cached part and the cache written, here "input" is neither. */
function codexUsage(t) {
    const cached = count(t.cached_input_tokens);
    const written = count(t.cache_write_input_tokens);
    return { input: Math.max(0, count(t.input_tokens) - cached - written), output: count(t.output_tokens), cache_read: cached, cache_write: written };
}
function minus(a, b) {
    return { input: Math.max(0, a.input - b.input), output: Math.max(0, a.output - b.output), cache_read: Math.max(0, a.cache_read - b.cache_read), cache_write: Math.max(0, a.cache_write - b.cache_write) };
}
function modelName(value) {
    return typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 64) : 'unknown';
}
/** ModelPricing::key: "Opus 5.5" → "claude-opus-5-5", "gpt-6.1-sol" → "gpt-6-1-sol"; null for nothing. */
export function priceKey(model) {
    const key = String(model ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!key)
        return null;
    return /^(opus|sonnet|haiku|fable|mythos)-/.test(key) ? `claude-${key}` : key;
}
/** ModelPricing::rates: the entry of the longest key the model's key starts with; null when there is none. */
export function priceOf(table, model) {
    const best = pricedAs(table, model);
    return best === null ? null : table[best];
}
/** ModelPricing::pricedAs: the key of the entry a model takes (priceOf); null when it has no price. */
export function pricedAs(table, model) {
    const key = priceKey(model);
    if (key === null || !table)
        return null;
    let best = null;
    for (const prefix of Object.keys(table))
        if (key.startsWith(prefix) && (best === null || prefix.length > best.length))
            best = prefix;
    return best === null || table[best].input == null ? null : best;
}
/**
 * ModelPricing::byFamily: whether a model takes another model's entry, the key it is priced as being neither its own nor
 * its own without a date ("claude-opus-5-5-20261101"): its price is the family's, not known for it (gpt-5.1-codex-mini
 * priced as gpt-5-1). Its cost says so: priced_by_family.
 */
export function byFamily(model, priced) {
    const own = priceKey(model) ?? '';
    return priced !== own && priced !== own.replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '');
}
export class UsageCounter {
    messages = new Map();
    codexModel = 'unknown';
    antigravityModel = 'unknown';
    codexTotal = null;
    codexLastTotal = null;
    codexCalls = [];
    codexPerCall = true;
    /** undefined until session_meta; false: no other thread's history; null: there is one, its spending not seen yet. */
    codexBase = undefined;
    table;
    /** With the price table the long-context thresholds come from; without one no call is told apart as long. */
    constructor(table = null) {
        this.table = table;
    }
    /** One parsed session line, before slimming. */
    add(d) {
        if (!d || typeof d !== 'object')
            return;
        // A line of `hermes sessions export` is a whole session, with its totals and its model.
        if (Array.isArray(d.messages) && typeof d.input_tokens === 'number') {
            this.messages.set(`session-${this.messages.size}`, {
                model: modelName(d.model),
                calls: [{ input: count(d.input_tokens), output: count(d.output_tokens), cache_read: count(d.cache_read_tokens), cache_write: count(d.cache_write_tokens) }],
                perCall: false,
            });
            return;
        }
        // Pi: every assistant message carries its own usage (input is what was not read from the cache), and a `usage`
        // entry the tokens of work outside the conversation (a cache warm). The entry's id counts a message once.
        const piUsage = d.type === 'message' && d.message?.role === 'assistant' ? d.message : d.type === 'usage' ? d : null;
        if (piUsage && piUsage.usage && typeof piUsage.usage === 'object') {
            const u = piUsage.usage;
            this.messages.set(`pi-${typeof d.id === 'string' && d.id ? d.id : this.messages.size}`, {
                model: modelName(piUsage.model),
                calls: [{ input: count(u.input), output: count(u.output), cache_read: count(u.cacheRead), cache_write: count(u.cacheWrite) }],
                perCall: true,
            });
            return;
        }
        if (typeof d.step_index === 'number' && typeof d.source === 'string') {
            const picked = d.type === 'USER_INPUT' && typeof d.content === 'string' ? d.content.match(/`Model Selection` from [^\n]*? to ([^\n]+?)(?: \([A-Za-z]+\))?\.(?: |\n|$)/) : null;
            if (picked)
                this.antigravityModel = modelName(picked[1]);
            if (d.type === 'PLANNER_RESPONSE') {
                this.messages.set(`antigravity-${d.step_index}`, {
                    model: this.antigravityModel,
                    calls: [{ input: count(d.input_tokens), output: count(d.output_tokens), cache_read: count(d.cache_read_tokens), cache_write: 0 }],
                    perCall: true,
                });
            }
            return;
        }
        if (d.type === 'assistant' && d.message && typeof d.message === 'object') {
            const m = d.message;
            const u = m.usage;
            if (!u || typeof u !== 'object')
                return;
            const id = typeof m.id === 'string' && m.id ? m.id : `line-${this.messages.size}`;
            const iterations = Array.isArray(u.iterations) ? u.iterations.filter((i) => i && typeof i === 'object') : [];
            this.messages.set(id, { model: modelName(m.model), calls: iterations.length ? iterations.map((i) => claudeCall(i, u)) : [claudeCall(u)], perCall: true });
            return;
        }
        const p = d.payload;
        if (!p || typeof p !== 'object')
            return;
        // A thread started on another thread's history (grouping plan, 24.1): its totals start with what that thread
        // spent, which is counted there.
        if (d.type === 'session_meta' && this.codexBase === undefined) {
            const base = p.history_base?.thread_id;
            this.codexBase = typeof base === 'string' && base !== p.id ? null : false;
        }
        if (d.type === 'turn_context' && typeof p.model === 'string')
            this.codexModel = modelName(p.model);
        if (d.type === 'event_msg' && p.type === 'token_count') {
            const t = p.info?.total_token_usage;
            if (t && typeof t === 'object') {
                const total = codexUsage(t);
                const key = JSON.stringify(total);
                // A total that did not move is the same call told again (Codex repeats it with rate limits).
                if (key === this.codexLastTotal)
                    return;
                this.codexLastTotal = key;
                this.codexTotal = total;
                const last = p.info?.last_token_usage;
                if (last && typeof last === 'object')
                    this.codexCalls.push(codexUsage(last));
                else
                    this.codexPerCall = false;
                // The first total less the first turn's own usage: what the other thread had spent.
                if (this.codexBase === null)
                    this.codexBase = minus(total, codexUsage(last ?? {}));
            }
        }
    }
    codexOwn() {
        const t = this.codexTotal;
        const b = this.codexBase;
        if (!t || !b)
            return t;
        return minus(t, b);
    }
    threshold(model) {
        const above = priceOf(this.table, model)?.long?.above;
        return typeof above === 'number' && above > 0 ? above : null;
    }
    /** Per model, the busiest first; null when the session carries no usage at all. */
    result() {
        const models = {};
        const long = {};
        const fast = {};
        const unchecked = new Set();
        for (const { model, calls, perCall } of this.messages.values()) {
            const above = this.threshold(model);
            for (const call of calls) {
                addInto((models[model] ??= zero()), call);
                // A fast call is paid at the fast price across its whole context: never also long.
                if (call.speed !== undefined)
                    addInto((fast[model] ??= zero()), call.speed === 'fast' ? call : zero());
                if (call.speed === 'fast')
                    continue;
                if (perCall && above !== null && prompt(call) > above)
                    addInto((long[model] ??= zero()), call);
            }
            if (!perCall)
                unchecked.add(model);
        }
        const codex = this.codexOwn();
        if (codex) {
            const model = this.codexModel;
            addInto((models[model] ??= zero()), codex);
            const above = this.threshold(model);
            if (!this.codexPerCall)
                unchecked.add(model);
            else if (above !== null) {
                const calls = this.codexCalls.filter((c) => prompt(c) > above).reduce((sum, c) => addInto(sum, c), zero());
                // Never more than the thread's own spending (the calls before a history's base are not in it).
                const own = { input: Math.min(calls.input, codex.input), output: Math.min(calls.output, codex.output), cache_read: Math.min(calls.cache_read, codex.cache_read), cache_write: Math.min(calls.cache_write, codex.cache_write) };
                addInto((long[model] ??= zero()), own);
            }
        }
        for (const [model, u] of Object.entries(models)) {
            const above = this.threshold(model);
            if (above !== null && !unchecked.has(model))
                u.long = { above, ...(long[model] ?? zero()) };
            if (fast[model])
                u.fast = fast[model];
        }
        const total = (u) => u.input + u.output + u.cache_read + u.cache_write;
        const kept = Object.entries(models)
            .filter(([, u]) => total(u) > 0)
            .sort(([, a], [, b]) => total(b) - total(a))
            .slice(0, MAX_MODELS);
        return kept.length ? { models: Object.fromEntries(kept) } : null;
    }
}
/** The usage of a whole session file's text (JSON lines); null for anything else. With the table, long calls apart. */
export function usageOfJsonl(text, table = null) {
    const counter = new UsageCounter(table);
    for (const line of text.split(/\r?\n/)) {
        if (line.trim() === '')
            continue;
        try {
            counter.add(JSON.parse(line));
        }
        catch {
            // not a JSON line: nothing to count there
        }
    }
    return counter.result();
}
/** One tier's prices with the gaps filled, as the contract above says (ModelPricing::tier). */
function tier(p, long) {
    const pick = (f) => (long !== null && long[f] != null ? long[f] : p[f]);
    const input = Number(pick('input'));
    const w5m = long !== null && long.cache_write_5m != null ? Number(long.cache_write_5m) : p.cache_write_5m != null ? Number(p.cache_write_5m) : input;
    const w1h = long !== null && long.cache_write_1h != null ? Number(long.cache_write_1h) : long !== null && long.cache_write_5m != null ? w5m : p.cache_write_1h != null ? Number(p.cache_write_1h) : w5m;
    const read = pick('cache_read');
    return { input, output: Number(pick('output')), cache_read: read == null ? input : Number(read), cache_write_5m: w5m, cache_write_1h: w1h };
}
/**
 * The fast tier (ModelPricing::fastTier): its own input and output; a cache price it does not name is the normal tier's
 * times the fast input over the normal one, the provider's cache multipliers on top of the fast price.
 */
function fastTier(f, normal) {
    const input = Number(f.input);
    const ratio = normal.input > 0 ? input / normal.input : 1;
    const own = (k) => (f[k] != null ? Number(f[k]) : normal[k] * ratio);
    return { input, output: Number(f.output), cache_read: own('cache_read'), cache_write_5m: own('cache_write_5m'), cache_write_1h: own('cache_write_1h') };
}
/** Dollars × 1e6 for one part of a model's counts at one tier's prices (ModelPricing::partCost). */
function partCost(u, r, notes) {
    const w5m = u.cache_write_5m ?? 0;
    const w1h = u.cache_write_1h ?? 0;
    const unknown = Math.max(0, (u.cache_write ?? 0) - w5m - w1h);
    if (unknown > 0 && r.cache_write_1h !== r.cache_write_5m)
        notes.push('cache_ttl_unknown');
    return (u.input ?? 0) * r.input + (u.output ?? 0) * r.output + (u.cache_read ?? 0) * r.cache_read + w5m * r.cache_write_5m + w1h * r.cache_write_1h + unknown * r.cache_write_5m;
}
/** What a session's counts cost at the table's prices, by the contract above (ModelPricing::usageCost). */
export function usageCost(usage, table) {
    let usd = null;
    const models = {};
    const unpriced = [];
    const notes = [];
    for (const [model, u] of Object.entries(usage?.models ?? {})) {
        const priced = pricedAs(table, model);
        if (priced === null) {
            models[model] = null;
            if ((u.input ?? 0) + (u.output ?? 0) + (u.cache_read ?? 0) + (u.cache_write ?? 0) > 0)
                unpriced.push(model);
            continue;
        }
        const p = table[priced];
        if (byFamily(model, priced))
            notes.push('priced_by_family');
        const normal = tier(p, null);
        const long = p.long ? tier(p, p.long) : null;
        const counted = u.fast && typeof u.fast === 'object' ? u.fast : null;
        if (counted !== null && !p.fast && FIELDS.some((f) => (counted[f] ?? 0) > 0))
            notes.push('fast_price_unknown');
        // The model has a fast price, the counts do not say which calls ran fast: all at the normal price.
        if (counted === null && p.fast)
            notes.push('fast_unknown');
        const fast = counted !== null && p.fast ? fastTier(p.fast, normal) : null;
        const fastPart = fast !== null ? counted : null;
        let longPart = null;
        if (long !== null && p.long) {
            if (!u.long || typeof u.long !== 'object')
                notes.push('long_context_unknown');
            else {
                if (Number(u.long.above ?? 0) !== Number(p.long.above))
                    notes.push('long_threshold_changed');
                longPart = u.long;
            }
        }
        const normalPart = {};
        for (const f of [...FIELDS, ...SPLIT])
            normalPart[f] = Math.max(0, (u[f] ?? 0) - (longPart?.[f] ?? 0) - (fastPart?.[f] ?? 0));
        const cost = partCost(normalPart, normal, notes) + (longPart !== null && long !== null ? partCost(longPart, long, notes) : 0) + (fastPart !== null && fast !== null ? partCost(fastPart, fast, notes) : 0);
        models[model] = cost / 1_000_000;
        usd = (usd ?? 0) + cost / 1_000_000;
    }
    return { usd, models, unpriced, notes: [...new Set(notes)] };
}
