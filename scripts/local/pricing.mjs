/**
 * What tokens cost at list prices, as the site reckons it: app/Support/ModelPricing.php with its table in config/coders.php
 * (coders.pricing), and the name a person reads from app/Support/SessionUsage.php (modelName). Copied by hand on
 * 27.11.2026: the site keeps the table in its PHP config, which `npm run plugin:sync` does not carry. Change both together.
 *
 * Dollars per million tokens [input, cached input read, output], by the start of the model's key (the longest match
 * wins). A model not in the table has no price: its cost is unknown, never guessed. Cache writes are paid as input, as
 * SessionUsage::totals counts them on the site (the providers charge more for them: Anthropic 1.25 times the input price
 * for a five-minute cache, 2 times for an hour).
 */
export const PRICES = {
    'claude-fable-5-1': [10.0, 0.25, 50.0],
    'claude-fable-5': [10.0, 1.0, 50.0],
    'claude-opus-5-5': [4.0, 0.2, 20.0],
    'claude-opus-5': [5.0, 0.5, 25.0],
    'claude-opus-4': [5.0, 0.5, 25.0],
    'claude-sonnet-5': [2.0, 0.2, 10.0],
    'claude-sonnet-4': [3.0, 0.3, 15.0],
    // Up to 100K tokens of prompt; $0.50 / $2.50 past it.
    'claude-haiku-5-5': [0.1, 0.01, 0.5],
    'claude-haiku-4': [1.0, 0.1, 5.0],
    // OpenAI, standard tier (developers.openai.com/api/docs/pricing, 2026-10-01).
    'gpt-6-astra': [10.0, 1.0, 50.0],
    'gpt-6-1-sol': [2.0, 0.1, 10.0],
    'gpt-6-sol': [2.0, 0.2, 10.0],
    'gpt-6-luna': [0.1, 0.01, 0.5],
    'gpt-5-6-sol': [4.0, 0.4, 20.0],
    'gpt-5-6-terra': [2.0, 0.2, 12.0],
    'gpt-5-6-luna': [0.2, 0.02, 1.2],
    'gpt-5-5': [5.0, 0.5, 30.0],
    'gpt-5-4': [2.5, 0.25, 15.0],
    'gpt-5-3-codex': [1.75, 0.175, 14.0],
    'gpt-5-2': [1.75, 0.175, 14.0],
    'gpt-5-1': [1.25, 0.125, 10.0],
    'gpt-5': [1.25, 0.125, 10.0],
};

/** ModelPricing::key: "Opus 5.5" → "claude-opus-5-5"; "claude-sonnet-5" stays; null for nothing. */
export function priceKey(model) {
    const key = String(model ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!key) return null;

    return /^(opus|sonnet|haiku|fable|mythos)-/.test(key) ? `claude-${key}` : key;
}

/** ModelPricing::price: {input, cache_read, output} in dollars per million tokens, or null when the model is not listed. */
export function priceOf(model) {
    const key = priceKey(model);
    if (key === null) return null;
    let best = null;
    for (const prefix of Object.keys(PRICES)) if (key.startsWith(prefix) && (best === null || prefix.length > best.length)) best = prefix;
    if (best === null) return null;
    const [input, cacheRead, output] = PRICES[best];

    return { input, cache_read: cacheRead, output };
}

/** Dollars for $u ({input, output, cache_read, cache_write}) at $price, cache writes as input; null without a price. */
export function costOf(u, price) {
    if (!price) return null;

    return ((u.input + u.cache_write) * price.input + u.cache_read * price.cache_read + u.output * price.output) / 1_000_000;
}

/** SessionUsage::modelName: "claude-opus-5-5" → "Opus 5.5", "claude-sonnet-4-5-20250929" → "Sonnet 4.5"; others as they are. */
export function modelName(model) {
    const m = String(model).match(/^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i);
    if (!m) return String(model);

    return `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}
