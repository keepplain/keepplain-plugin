// `keepplain limits` (scripts/limits/): what a Claude plan's percent is made of. The fit is checked on synthetic work
// whose weights are known; the recorder, the transcript reader and the status line wiring on throwaway folders.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { enabled, install, isOurs, planFrom, planOf, recordCommand, recordSample, render, shareDue, shareNow, shareState, status, summary, uninstall } from '../scripts/limits/cli.mjs';
import { analyze, cut, fitSteps, nnls, report } from '../scripts/limits/fit.mjs';
import { dollars, modelKey, setPrices } from '../scripts/limits/prices.mjs';
import { readSamples, record, sample } from '../scripts/limits/samples.mjs';
import { readRows, transcriptFiles } from '../scripts/limits/tokens.mjs';
import { PRICES } from '../scripts/lib/prices.mjs';
import { priceEntry } from '../scripts/local/pricing.mjs';

// The table the keepplain file gives the module (the program's own here: no saved one in a test's home).
setPrices((model) => {
    const key = priceEntry(PRICES.models, model);
    return key === null ? null : { key, price: PRICES.models[key] };
});

/** A seeded generator for the synthetic work. */
function random(seed) {
    return () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
    };
}

/**
 * A week of synthetic work: responses on Opus and Sonnet with cache reads, writes and output, and the plan's percent
 * as Claude Code would show it, rounded to 0.1, sampled 300 ms after each response. The plan counts each kind's
 * list-price dollars times `weights` (percent per dollar). `lagged`: the percent a response shows leaves it out.
 */
function week({ weights = { input: 0.25, write: 0.25, read: 0.125, output: 0.25 }, outside = [], lagged = false, n = 4000, weekScale = 0.1 } = {}) {
    const next = random(42);
    const rows = [];
    const samples = [];
    let used = 0;
    let at = Date.parse('2026-11-02T08:00:00Z');
    const resetsW = Math.floor(at / 1000) + 7 * 86400;
    for (let i = 0; i < n; i++) {
        at += 20_000 + Math.floor(next() * 60_000);
        const model = next() < 0.7 ? 'claude-opus-5-5' : 'claude-sonnet-5-5';
        const r = { at, model, input: Math.floor(next() * 50), w5: Math.floor(next() * 8000), w1: 0, read: 20_000 + Math.floor(next() * 150_000), output: 100 + Math.floor(next() * 1500), fast: false };
        rows.push(r);
        const before = used;
        const d = dollars(r);
        used += d.input * weights.input + d.write * weights.write + d.read * weights.read + d.output * weights.output;
        for (const o of outside) if (o.at === i) used += o.add;
        const shown = lagged ? before : used;
        const pct = (u) => Math.min(100, Math.round(u * 10) / 10);
        samples.push({ at: at + 300, s: 'abcd1234', h: null, w: [pct(shown * weekScale * 10), resetsW] });
    }

    return { rows, samples };
}

test('prices: fast mode as stats.usage prices it, from the one table: Fable 5.2 too, a long prompt at the fast price', async () => {
    const { usageCost } = await import('../scripts/lib/usage.mjs');
    for (const model of ['claude-opus-5-5', 'claude-fable-5-2']) {
        for (const read of [100_000, 300_000]) {
            const r = { model, input: 1000, w5: 2000, w1: 3000, read, output: 4000, fast: true };
            const d = dollars(r);
            const usd = usageCost({ models: { [model]: { input: 1000, output: 4000, cache_read: read, cache_write: 5000, cache_write_5m: 2000, cache_write_1h: 3000, fast: { input: 1000, output: 4000, cache_read: read, cache_write: 5000, cache_write_5m: 2000, cache_write_1h: 3000 } } } }, PRICES.models).usd;
            assert.ok(Math.abs(d.input + d.write + d.read + d.output - usd) < 1e-9, `${model} ${read}: ${d.input + d.write + d.read + d.output} against ${usd}`);
            const normal = dollars({ ...r, fast: false });
            if (read === 100_000) assert.ok(Math.abs((d.input + d.write + d.read + d.output) / (normal.input + normal.write + normal.read + normal.output) - 2) < 1e-9, `${model}: fast is twice`);
        }
    }
});

test('prices: a model with a long tier and a fast price: a long call in fast mode at the fast price, as usageCost has it', async () => {
    const { usageCost } = await import('../scripts/lib/usage.mjs');
    const table = { 'acme-long-fast': { input: 2, output: 10, cache_read: 0.2, cache_write_5m: 2.5, cache_write_1h: 4, long: { above: 200_000, input: 4, output: 15, cache_read: 0.5, cache_write_5m: 6, cache_write_1h: 9 }, fast: { input: 6, output: 30 } } };
    setPrices((model) => (model === 'acme-long-fast' ? { key: model, price: table[model] } : null));
    try {
        const r = { model: 'acme-long-fast', input: 1000, w5: 2000, w1: 0, read: 300_000, output: 500, fast: true };
        const d = dollars(r);
        const counts = { input: 1000, output: 500, cache_read: 300_000, cache_write: 2000, cache_write_5m: 2000 };
        const usd = usageCost({ models: { 'acme-long-fast': { ...counts, long: { above: 200_000, input: 0, output: 0, cache_read: 0, cache_write: 0 }, fast: counts } } }, table).usd;
        assert.ok(Math.abs(d.input + d.write + d.read + d.output - usd) < 1e-9, `${d.input + d.write + d.read + d.output} against ${usd}`);
    } finally {
        setPrices((model) => {
            const key = priceEntry(PRICES.models, model);
            return key === null ? null : { key, price: PRICES.models[key] };
        });
    }
});

test('prices: model ids, the long-prompt tier and fast mode', () => {
    assert.equal(modelKey('claude-opus-5-5'), 'claude-opus-5-5');
    assert.equal(modelKey('claude-sonnet-4-5-20250929'), 'claude-sonnet-4');
    assert.equal(modelKey('gpt-6'), null);
    const d = dollars({ model: 'claude-opus-5-5', input: 1e6, w5: 1e6, w1: 1e6, read: 1e6, output: 1e6, fast: false });
    assert.deepEqual(d, { input: 4, write: 4 * 1.25 + 4 * 2, read: 0.2, output: 20 });
    assert.equal(dollars({ model: 'claude-opus-5-5', input: 1e6, w5: 0, w1: 0, read: 0, output: 0, fast: true }).input, 8);
    assert.equal(dollars({ model: 'claude-haiku-5-5', input: 200_000, w5: 0, w1: 0, read: 0, output: 0, fast: false }).input, 0.1);
});

test('nnls: a weight that least squares would make negative is held at zero', () => {
    const X = [[1, 1], [2, 1], [3, 1], [4, 1]];
    const y = [1, 2, 3, 3.5];
    const { b } = nnls(X, y);
    assert.ok(b.every((v) => v >= 0));
    const exact = nnls([[1, 0], [0, 1], [1, 1]], [2, 3, 5]);
    assert.ok(Math.abs(exact.b[0] - 2) < 1e-9 && Math.abs(exact.b[1] - 3) < 1e-9);
});

test('cut: steps of at least 1 percent within a window; a new reset time starts again, a lower percent under it is stale', () => {
    const s = (at, pct, resets = 1000) => ({ at, w: [pct, resets] });
    const { intervals, falls, stale } = cut([s(1, 0), s(2, 0.4), s(3, 1.0), s(4, 1.5), s(5, 2.3), s(6, 0.1, 999999), s(7, 1.2, 999999), s(8, 0.5, 999999)], 'w');
    assert.deepEqual(intervals.map((i) => [i.from, i.to, i.rise]), [[1, 3, 1], [3, 5, 1.3], [6, 7, 1.1]]);
    assert.equal(falls, 0);
    assert.equal(stale, 1);
});

test('fit: dollars per percent, and cache reads counted at half their price', () => {
    const { rows, samples } = week();
    const w = analyze(samples, rows, 'w');
    assert.ok(w.enough, 'enough steps');
    assert.ok(w.m0.error < 0.1, `typical miss ${w.m0.error}`);
    const kinds = w.kinds.weights;
    const ratio = kinds.read.relative / kinds.output.relative;
    assert.ok(Math.abs(ratio - 0.5) < 0.12, `read/output ${ratio}`);
    assert.ok(Math.abs(kinds.write.relative / kinds.output.relative - 1) < 0.2, 'writes as priced');
    assert.equal(w.outside, 0);
});

test('fit: priced as the API prices it, the kinds come out equal and one percent is 1/k dollars', () => {
    const k = 0.5;
    const { rows, samples } = week({ weights: { input: k, write: k, read: k, output: k }, weekScale: 0.1 });
    const w = analyze(samples, rows, 'w');
    assert.equal(w.lag, 0);
    // The percent shown is used x weekScale x 10 = used; so k percent per dollar.
    assert.ok(Math.abs(w.m0.dollarsPerPercent - 1 / k) / (1 / k) < 0.05, `dollars per percent ${w.m0.dollarsPerPercent}`);
    for (const v of Object.values(w.kinds.weights)) if (!v.thin) assert.ok(Math.abs(v.relative - 1) < 0.15, `relative ${v.relative}`);
    assert.ok(w.m0.low <= w.m0.dollarsPerPercent && w.m0.dollarsPerPercent <= w.m0.high);
});

test('fit: jumps with no work on this computer are left out as use elsewhere', () => {
    const outside = [500, 1500, 2500, 3200].map((at) => ({ at, add: 3 }));
    const clean = analyze(week().samples, week().rows, 'w');
    const { rows, samples } = week({ outside });
    // A jump lands in a step that also holds local work: it is far off and dropped, or it has no work and is outside.
    const w = analyze(samples, rows, 'w');
    assert.ok(w.outside + w.outliers >= 4, `left out ${w.outside} + ${w.outliers}`);
    assert.ok(Math.abs(w.m0.dollarsPerPercent - clean.m0.dollarsPerPercent) / clean.m0.dollarsPerPercent < 0.08);
});

/**
 * Opus at a percent per $4 of list price, Fable 5.2 at three times that, mixed within the steps; one answer in $every
 * of 40M cached tokens the plan counts at a twentieth of its price (the start a fit was pulled by, 30.11.2026).
 */
function heavyWeek(every) {
    let seed = 11;
    const next = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const per = { 'claude-opus-5-5': 1 / 4, 'claude-fable-5-2': 3 / 4 };
    const [rows, samples] = [[], []];
    let [used, usd, pct, big] = [0, 0, 0, 0];
    let at = Date.parse('2026-11-02T08:00:00Z');
    const reset = Math.floor(at / 1000) + 7 * 86400;
    for (let i = 0; i < 5000; i++) {
        at += 20_000 + Math.floor(next() * 40_000);
        const heavy = i % every === every / 2;
        const model = heavy || next() >= 0.3 ? 'claude-opus-5-5' : 'claude-fable-5-2';
        const r = { at, model, input: 20, w5: Math.floor(next() * 4000), w1: 0, read: (heavy ? 40_000_000 : 20_000) + Math.floor(next() * 100_000), output: 100 + Math.floor(next() * 800), fast: false };
        rows.push(r);
        const d = dollars(r);
        const add = (d.input + d.write + d.read + d.output) * per[model] * (heavy ? 0.05 : 1);
        used += add;
        if (heavy) big++;
        else [usd, pct] = [usd + d.input + d.write + d.read + d.output, pct + add];
        samples.push({ at: at + 300, s: 'abcd1234', h: null, w: [Math.round(used * 10) / 10, reset] });
    }
    assert.ok(used < 100);

    return { rows, samples, big, truth: usd / pct };
}

test('fit: two models the plan weighs three times apart, and a few steps of many dollars it hardly counts: one percent as the work costs, those steps dropped', () => {
    // Nine heavy steps among some ninety: a third of the dollars here.
    const { rows, samples, big, truth } = heavyWeek(600);
    const w = analyze(samples, rows, 'w');
    // What a percent takes of the work as it mostly is, the heavy steps dropped as far off.
    assert.ok(Math.abs(w.m0.dollarsPerPercent - truth) / truth < 0.1, `1% ≈ $${w.m0.dollarsPerPercent} against $${truth}`);
    assert.ok(w.outliers >= big * 0.7, `dropped ${w.outliers} of ${big} heavy`);
    // Fable weighed about three times Opus.
    const ratio = w.families.weights.fable.relative / w.families.weights.opus.relative;
    assert.ok(ratio > 2 && ratio < 4, `fable / opus ${ratio}`);
    // The weights against the same fit with one weight: as the spend is spread, they come to 1.00 together.
    for (const part of [w.kinds, w.families]) {
        const mean = Object.values(part.weights).reduce((s, v) => s + v.share * v.relative, 0);
        assert.ok(Math.abs(mean - 1) < 0.03, `weights by spend ${mean}`);
    }
});

test('fit: two models in stretches of their own: their weights three apart, and together 1.00 as the spend is spread', () => {
    // Forty answers of Opus, then forty of Opus, then forty of Fable 5.2, and again: steps of one model or two. A percent's
    // price by the steps' middle is not the mix's, so the weights are taken against the mix's (its rise over its dollars).
    let seed = 3;
    const next = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const per = { 'claude-opus-5-5': 1 / 4, 'claude-fable-5-2': 3 / 4 };
    const [rows, samples] = [[], []];
    let used = 0;
    let at = Date.parse('2026-11-02T08:00:00Z');
    const reset = Math.floor(at / 1000) + 7 * 86400;
    for (let i = 0; i < 5000; i++) {
        at += 20_000 + Math.floor(next() * 40_000);
        const model = Math.floor(i / 40) % 3 === 2 ? 'claude-fable-5-2' : 'claude-opus-5-5';
        const r = { at, model, input: 20, w5: Math.floor(next() * 4000), w1: 0, read: 20_000 + Math.floor(next() * 100_000), output: 100 + Math.floor(next() * 800), fast: false };
        rows.push(r);
        const d = dollars(r);
        used += (d.input + d.write + d.read + d.output) * per[model];
        samples.push({ at: at + 300, s: 'abcd1234', h: null, w: [Math.round(used * 10) / 10, reset] });
    }
    const w = analyze(samples, rows, 'w');
    assert.ok(w.enough, w.reason);
    const { fable, opus } = w.families.weights;
    assert.ok(fable.relative / opus.relative > 2.7 && fable.relative / opus.relative < 3.3, `fable / opus ${fable.relative / opus.relative}`);
    const mean = fable.share * fable.relative + opus.share * opus.relative;
    assert.ok(Math.abs(mean - 1) < 0.03, `weights by spend ${mean}`);
});

/**
 * The program's check, finding 1: a week of 1% steps at $25 of work here each, but in $share of them the percent rose
 * by use elsewhere while one answer of about ten cents ran here.
 */
function elsewhereWeek(share, seed = 5) {
    const next = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const [rows, samples] = [[], []];
    let at = Date.parse('2026-11-02T08:00:00Z');
    const reset = Math.floor(at / 1000) + 7 * 86400;
    let used = 0;
    let [usd, pct] = [0, 0];
    for (let step = 0; step < 90; step++) {
        if (next() < share) {
            at += 600_000;
            rows.push({ at, model: 'claude-opus-5-5', input: 10, w5: 0, w1: 0, read: 50_000 + Math.floor(next() * 100_000), output: 200, fast: false });
            used += 1;
            samples.push({ at: at + 300, s: 'abcd1234', h: null, w: [used, reset] });
            continue;
        }
        let d = 0;
        while (d < 25 * (0.9 + 0.2 * next())) {
            at += 30_000;
            const r = { at, model: 'claude-opus-5-5', input: 20, w5: 2000, w1: 0, read: 1_500_000, output: 1500, fast: false };
            rows.push(r);
            const x = dollars(r);
            d += x.input + x.write + x.read + x.output;
            samples.push({ at: at + 300, s: 'abcd1234', h: null, w: [used, reset] });
        }
        used += 1;
        [usd, pct] = [usd + d, pct + 1];
        samples.push({ at: at + 400, s: 'abcd1234', h: null, w: [used, reset] });
    }

    return { rows, samples, truth: usd / pct };
}

test('fit: use elsewhere in some steps is left out; in most of them, no one answer, the right one named among two', () => {
    // A third of the steps: one answer, the right price.
    const few = elsewhereWeek(0.3);
    const w = analyze(few.samples, few.rows, 'w');
    assert.ok(w.enough, w.reason);
    assert.ok(Math.abs(w.m0.dollarsPerPercent - few.truth) / few.truth < 0.1, `1% ≈ $${w.m0.dollarsPerPercent} against $${few.truth}`);
    // Two thirds (the check's week): by steps a percent would cost cents; never said as the answer.
    const most = elsewhereWeek(0.65);
    const m = analyze(most.samples, most.rows, 'w');
    assert.deepEqual([m.enough, m.reason], [false, 'ambiguous']);
    assert.ok(Math.abs(m.readings.dollars.dollarsPerPercent - most.truth) / most.truth < 0.1, `by dollars $${m.readings.dollars.dollarsPerPercent} against $${most.truth}`);
    assert.ok(m.readings.steps.dollarsPerPercent < 1);
});

test('fit: steps the plan hardly counts with most of the dollars here: never a sure wrong answer; the heavy steps left out', () => {
    // Seventeen heavy steps among some ninety hold half the dollars: by dollars they are the work, by steps the rest is.
    // The same picture as most steps rising by use elsewhere at another scale (fit.mjs, reading). Read with the models'
    // weights (the heavy answers are one model's, the rest a mix of two) the readings meet, and the price is made of the
    // steps near it by their own price: the heavy ones are far (2.12.2026; before, no one answer, both named).
    const { rows, samples, truth, big } = heavyWeek(300);
    const w = analyze(samples, rows, 'w');
    assert.equal(w.enough, true, w.reason);
    assert.ok(Math.abs(w.m0.dollarsPerPercent - truth) / truth < 0.1, `1% ≈ $${w.m0.dollarsPerPercent} against $${truth}`);
    assert.ok(w.outliers >= big * 0.7, `left out ${w.outliers} of ${big} heavy`);
});

test("fit: the owner's history: two models in whole days of their own, weighed 2.4 times apart, one answer, the window's price", () => {
    // Fable 5.2 a whole day, then Opus 5.5 a day, and again: steps all of one model, their prices about 2.4 apart. Read
    // without the models' weights the two kinds of days were two answers ("no one answer", put down to use elsewhere),
    // and a typical step's price was more than the window held (the program's re-check, findings 1 and 2).
    let seed = 9;
    const next = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
    const per = { 'claude-opus-5-5': 0.71 / 25, 'claude-fable-5-2': 1.67 / 25 };
    const [rows, samples] = [[], []];
    let [used, usd] = [0, 0];
    const start = Date.parse('2026-11-02T00:00:00Z');
    const reset = Math.floor(start / 1000) + 30 * 86400;
    let at = start;
    for (let i = 0; i < 6000; i++) {
        at += 40_000 + Math.floor(next() * 40_000);
        const dayOf = Math.floor((at - start) / 86_400_000);
        const model = dayOf % 2 ? 'claude-opus-5-5' : 'claude-fable-5-2';
        const r = { at, model, input: 20, w5: Math.floor(next() * 40_000), w1: 0, read: 200_000 + Math.floor(next() * 2_000_000), output: 1000 + Math.floor(next() * 8000), fast: false };
        rows.push(r);
        const d = dollars(r);
        const total = d.input + d.write + d.read + d.output;
        used += total * per[model];
        usd += total;
        samples.push({ at: at + 300, s: 'abcd1234', h: null, w: [Math.round(used * 10) / 10, reset] });
    }
    const truth = usd / used;
    const w = analyze(samples, rows, 'w');
    assert.equal(w.enough, true, `${w.reason} ${JSON.stringify(w.readings ?? {})}`);
    // What the window holds of this work: its dollars over the percent it raised.
    assert.ok(Math.abs(w.m0.dollarsPerPercent - truth) / truth < 0.05, `1% ≈ $${w.m0.dollarsPerPercent} against $${truth}`);
    const { fable, opus } = w.families.weights;
    assert.ok(Math.abs(fable.relative / opus.relative - 1.67 / 0.71) < 0.35, `fable / opus ${fable.relative / opus.relative}`);
    // Spread by spend the weights make 1.00, exactly.
    assert.ok(Math.abs(fable.share * fable.relative + opus.share * opus.relative - 1) < 1e-9);
    // Each model's own percent, as the words give it: the mix's over its weight.
    const text = render({ ...report(samples, rows), agent: 'claude' });
    assert.match(text, /the whole window, at this mix of work, ≈ \$\d+/);
    for (const [name, v, rate] of [['fable', fable, 25 / 1.67], ['opus', opus, 25 / 0.71]]) {
        assert.ok(Math.abs(w.m0.dollarsPerPercent / v.relative - rate) / rate < 0.1, `${name}: $${w.m0.dollarsPerPercent / v.relative} against $${rate}`);
        assert.match(text, new RegExp(`${name} +\\d\\.\\d\\d .*1% of its work ≈ \\$\\d+\\.\\d\\d`));
    }
});

test('fit: the band is over days: days of other prices make it as wide as they part, a band of one day is the price', () => {
    // Ten days of twelve steps, all steps of a day at the day's price, the days 15% apart around $25: the next day's
    // price is that uncertain, whatever the number of steps (resampled one by one they made a band of ±2%).
    const d = [];
    const days = [];
    for (let day = 0; day < 10; day++) for (let s = 0; s < 12; s++) {
        d.push(25 * (1 + 0.15 * Math.sin(day * 2.1)));
        days.push(day);
    }
    const rise = d.map(() => 1);
    const f = fitSteps(d, rise, { days });
    assert.equal(f.days, 10);
    assert.ok((f.band[1] - f.band[0]) / f.price > 0.08, `band ${f.band[0]} to ${f.band[1]} of ${f.price}`);
    // One day: its steps resampled, the spread there is.
    const day = fitSteps([20, 25, 30, 22, 28], [1, 1, 1, 1, 1], { days: [7, 7, 7, 7, 7] });
    assert.ok(day.days === 1 && day.band[0] < day.price && day.price < day.band[1], JSON.stringify(day));
});

test('fit: a price made of the steps near it only, however few: two steps of cents (use elsewhere) do not halve it', () => {
    // The check's quiet start: four steps, two of them a percent risen elsewhere with cents here.
    const f = fitSteps([25, 27, 0.1, 0.2], [1, 1, 1, 1]);
    assert.ok(Math.abs(f.price - 26) < 0.5, `1% ≈ $${f.price}`);
    assert.deepEqual(f.priced, [0, 1]);
});

test('fit: steps enough but none usable says why, and more work is not the answer', () => {
    const { rows, samples } = week();
    // The percent rose, and no work here: all of it elsewhere.
    const away = report(samples, []);
    assert.equal(away.seven_day.enough, false);
    assert.equal(away.seven_day.reason, 'outside');
    assert.equal(away.seven_day.usable, 0);
    assert.ok(away.seven_day.intervals >= 3);
    // Work here, all by a model without a list price.
    const unpriced = report(samples, rows.map((r) => ({ ...r, model: 'claude-zzz-9' })));
    assert.equal(unpriced.seven_day.reason, 'unpriced');
    assert.equal(unpriced.seven_day.usable, 0);
    assert.equal(unpriced.seven_day.unpricedSteps, unpriced.seven_day.intervals);
    const [a, u] = [render({ ...away, agent: 'claude' }), render({ ...unpriced, agent: 'claude' })];
    assert.match(a, /Weekly window: none of the \d+ steps of 1% can be fitted: not one had work on this computer/);
    assert.match(u, /Weekly window: none of the \d+ steps of 1% can be fitted: \d+ had work here only by models without a list price/);
    for (const text of [a, u]) assert.doesNotMatch(text.split('Five-hour')[0], /work some more/i);
    // A fit made: how many steps it could use (all but those with no work here), beside those it kept of them.
    const jumps = week({ outside: [500, 1500, 2500, 3200].map((at) => ({ at, add: 3 })) });
    const w = analyze(jumps.samples, jumps.rows, 'w');
    assert.ok(w.outliers > 0, 'some steps far off');
    assert.deepEqual([w.usable, w.usable], [w.intervals - w.outside - w.unpricedSteps, w.kept + w.outliers]);
});

test('fit: the alignment is found when the percent a response shows leaves that response out', () => {
    const { rows, samples } = week({ lagged: true });
    const w = analyze(samples, rows, 'w');
    assert.equal(w.lag, 5000);
    const r = report(samples, rows);
    assert.equal(r.five_hour.enough, false);
    // The window is a hundred of the percent's price: what it holds of this work at its mix.
    const { m0 } = r.seven_day;
    const window = Math.round(m0.dollarsPerPercent * 100);
    assert.match(render(r), /Weekly window\n {2}1% of your work here ≈ \$\d+\.\d\d at Claude API list prices \(90%: .*, over \d+ days?\); the whole window, at this mix of work, ≈ \$\d+/);
    assert.ok(render(r).includes(`the whole window, at this mix of work, ≈ $${window}`));
    // What is left out of use elsewhere, and what cannot be: no promise of noise left out.
    assert.match(render(r), /is left out where a whole step rose by it; while work ran here it cannot be told apart, and a percent then looks cheaper than it is\./);
    assert.doesNotMatch(render(r), /left out as noise/);
});

test('record: a line when a percent changes or ten minutes passed, nothing without limits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-limits-'));
    const input = (h, w) => ({ session_id: 'abcdef123456', version: '2.1.310', model: { id: 'claude-opus-5-5' }, rate_limits: { five_hour: { used_percentage: h, resets_at: 1 }, seven_day: { used_percentage: w, resets_at: 2 } } });
    const t = 1_000_000;
    assert.equal(record({ session_id: 'x' }, dir, t), false);
    assert.equal(record(input(1.2, 3.4), dir, t), true);
    assert.equal(record(input(1.2, 3.4), dir, t + 1000), false);
    assert.equal(record(input(1.3, 3.4), dir, t + 2000), true);
    assert.equal(record(input(1.3, 3.4), dir, t + 2000 + 10 * 60_000), true);
    const s = readSamples(dir);
    assert.equal(s.length, 3);
    assert.deepEqual(s[1], { at: t + 2000, s: 'abcdef12', v: '2.1.310', m: 'claude-opus-5-5', src: 'statusline', h: [1.3, 1], w: [3.4, 2] });
    assert.equal(sample({ rate_limits: {} }), null);
});

test('tokens: one row per message id across files and subagents, and a summary compaction estimated', () => {
    const claude = mkdtempSync(join(tmpdir(), 'ct-limits-claude-'));
    const project = join(claude, 'projects', 'E--work');
    mkdirSync(join(project, 's1', 'subagents'), { recursive: true });
    const a = (id, ts, usage, model = 'claude-opus-5-5') => JSON.stringify({ type: 'assistant', timestamp: ts, message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'secret words' }], usage } });
    const u = { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50, cache_creation: { ephemeral_5m_input_tokens: 60, ephemeral_1h_input_tokens: 40 } };
    writeFileSync(join(project, 's1.jsonl'), [
        a('m1', '2026-11-02T10:00:00Z', { ...u, output_tokens: 10 }),
        a('m1', '2026-11-02T10:00:02Z', u),
        JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: 'b1', timestamp: '2026-11-02T10:05:00Z', compactMetadata: { preTokens: 300000 } }),
        JSON.stringify({ type: 'user', isCompactSummary: true, message: { content: 'x'.repeat(3500) } }),
        a('m2', '2026-11-02T10:06:00Z', u, '<synthetic>'),
    ].join('\n') + '\n');
    writeFileSync(join(project, 'fork.jsonl'), a('m1', '2026-11-02T10:00:02Z', u) + '\n');
    writeFileSync(join(project, 's1', 'subagents', 'agent-1.jsonl'), a('m3', '2026-11-02T10:01:00Z', u, 'claude-haiku-5-5') + '\n');
    const rows = readRows(transcriptFiles(claude));
    assert.equal(rows.length, 3);
    assert.deepEqual(rows[0], { at: Date.parse('2026-11-02T10:00:02Z'), model: 'claude-opus-5-5', input: 5, w5: 60, w1: 40, read: 1000, output: 50, fast: false });
    assert.equal(rows[1].model, 'claude-haiku-5-5');
    assert.equal(rows[2].read, 300000);
    assert.equal(rows[2].output, Math.round(3502 / 3.5));
    assert.ok(!JSON.stringify(rows).includes('secret'));
});

test('install keeps the status line you had and shows it; uninstall puts it back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-limits-home-'));
    const claude = mkdtempSync(join(tmpdir(), 'ct-limits-claude-'));
    writeFileSync(join(claude, 'settings.json'), JSON.stringify({ model: 'opus', statusLine: { type: 'command', command: 'echo mine', padding: 1 } }));
    const r = install({ dir, claude });
    const settings = JSON.parse(readFileSync(join(claude, 'settings.json'), 'utf8'));
    assert.equal(settings.model, 'opus');
    assert.equal(settings.statusLine.padding, 1);
    assert.ok(isOurs(settings.statusLine.command, dir), settings.statusLine.command);
    assert.equal(r.chained, 'echo mine');
    assert.ok(readFileSync(join(dir, 'module', 'cli.mjs'), 'utf8').includes('limits record'));
    // Installing again refreshes the copy and keeps the first status line as the one to show.
    assert.equal(install({ dir, claude }).refreshed, true);
    assert.equal(JSON.parse(readFileSync(join(dir, 'chain.json'), 'utf8')).statusLine.command, 'echo mine');
    assert.equal(status({ dir, claude }).installed, true);

    let shown = '';
    recordCommand(JSON.stringify({ rate_limits: { seven_day: { used_percentage: 4.2, resets_at: 9 } } }), { dir, env: { ...process.env, SHELL: '' }, out: { write: (t) => (shown += t) } });
    assert.match(shown, /mine/);
    assert.equal(readSamples(dir).at(-1).w[0], 4.2);

    assert.deepEqual(uninstall({ dir, claude }), { changed: true, restored: 'echo mine' });
    assert.deepEqual(JSON.parse(readFileSync(join(claude, 'settings.json'), 'utf8')).statusLine, { type: 'command', command: 'echo mine', padding: 1 });
    assert.equal(enabled({ dir, claude }), false);
    assert.deepEqual(uninstall({ dir, claude }), { changed: false, restored: null });
});

test('uninstall leaves settings.json as it was: none where there was none, the same bytes where it had its own way', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-limits-home-'));
    // No settings.json: install makes one, uninstall takes it away again.
    const none = mkdtempSync(join(tmpdir(), 'ct-limits-claude-'));
    install({ dir, claude: none });
    assert.ok(readFileSync(join(none, 'settings.json'), 'utf8').includes('statusLine'));
    uninstall({ dir, claude: none });
    assert.equal(existsSync(join(none, 'settings.json')), false);
    // A file of the person's: tabs, CRLF, its own status line, or none: back byte for byte.
    for (const original of [
        '{\r\n\t"model": "opus",\r\n\t"statusLine": {\r\n\t\t"type": "command",\r\n\t\t"command": "echo mine",\r\n\t\t"padding": 2\r\n\t},\r\n\t"theme": "dark"\r\n}\r\n',
        '{\n    "model": "opus"\n}',
    ]) {
        const claude = mkdtempSync(join(tmpdir(), 'ct-limits-claude-'));
        writeFileSync(join(claude, 'settings.json'), original);
        install({ dir, claude });
        uninstall({ dir, claude });
        assert.equal(readFileSync(join(claude, 'settings.json'), 'utf8'), original);
    }
    // A folder an older program left a kept status line in (it kept chain.json after uninstall): an install with no
    // status line of the person's does not give that one back.
    const old = mkdtempSync(join(tmpdir(), 'ct-limits-home-'));
    writeFileSync(join(old, 'chain.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo long-gone' } }));
    const fresh = mkdtempSync(join(tmpdir(), 'ct-limits-claude-'));
    writeFileSync(join(fresh, 'settings.json'), '{\n  "model": "opus"\n}\n');
    install({ dir: old, claude: fresh });
    assert.deepEqual(uninstall({ dir: old, claude: fresh }), { changed: true, restored: null });
    assert.equal(readFileSync(join(fresh, 'settings.json'), 'utf8'), '{\n  "model": "opus"\n}\n');
});

test("the hooks module's samples are kept only while recording is on", () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-limits-home-'));
    const claude = mkdtempSync(join(tmpdir(), 'ct-limits-claude-'));
    const json = JSON.stringify({ session_id: 'd06767bb-3a90', source: 'module', rate_limits: { seven_day: { used_percentage: 41.3, resets_at: 1794600000 } } });
    assert.equal(enabled({ dir, claude }), false);
    assert.equal(recordSample(json, { dir, claude }), false);
    assert.deepEqual(readSamples(dir), []);
    install({ dir, claude });
    assert.equal(enabled({ dir, claude }), true);
    assert.equal(recordSample(json, { dir, claude }), true);
    assert.equal(recordSample('not json', { dir, claude }), false);
    const [s] = readSamples(dir);
    assert.equal(s.src, 'module');
    assert.deepEqual(s.w, [41.3, 1794600000]);
    assert.equal(s.h, null);
    // Someone who changed the status line again by hand still records through the module: the marker says so.
    writeFileSync(join(claude, 'settings.json'), '{}');
    assert.equal(enabled({ dir, claude }), true);
    assert.deepEqual(uninstall({ dir, claude }), { changed: true, restored: null });
    assert.equal(enabled({ dir, claude }), false);
});

test('the hooks module asks whether recording is on and passes its sample as an argument', () => {
    const text = readFileSync(new URL('../hooks/limits.tsx', import.meta.url), 'utf8');
    assert.ok(readFileSync(new URL('../hooks/handoff.tsx', import.meta.url), 'utf8').includes('registerLimits(on);'));
    assert.ok(text.includes("'limits', 'enabled'"));
    assert.ok(text.includes("'limits', 'record', `--sample=${JSON.stringify(input)}`"));
    for (const event of ['turn.step', 'turn.complete']) assert.ok(text.includes(`'${event}'`), event);
});

test('record with no status line before: the two windows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-limits-home-'));
    let shown = '';
    recordCommand(JSON.stringify({ rate_limits: { five_hour: { used_percentage: 12.5, resets_at: 1 }, seven_day: { used_percentage: 40.1, resets_at: 2 } } }), { dir, out: { write: (t) => (shown += t) } });
    assert.equal(shown, '5h 12.5% · week 40.1%\n');
    shown = '';
    recordCommand('not json', { dir, out: { write: (t) => (shown += t) } });
    assert.equal(shown, '\n');
});

test('plan: from the two oauthAccount fields Claude Code keeps, never anything else', () => {
    assert.deepEqual(planFrom('claude_max', 'default_claude_max_20x'), { plan: 'max_20x', tier: 'default_claude_max_20x' });
    assert.deepEqual(planFrom('claude_max', 'default_claude_max_5x'), { plan: 'max_5x', tier: 'default_claude_max_5x' });
    assert.equal(planFrom('claude_ultra', 'default_claude_ultra').plan, 'ultra');
    assert.equal(planFrom('claude_pro', null).plan, 'pro');
    assert.equal(planFrom('claude_max', 'something new').plan, 'max');
    assert.equal(planFrom('claude_max', 'something new').tier, null);
    assert.deepEqual(planFrom(undefined, undefined), { plan: null, tier: null });
    const home = mkdtempSync(join(tmpdir(), 'ct-limits-plan-'));
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'a@b.c', organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x' } }));
    assert.equal(planOf({ env: {}, home }).plan, 'max_20x');
    assert.equal(planOf({ env: { CLAUDE_CONFIG_DIR: join(home, 'none') }, home }).plan, null);
});

test('share: the summary holds the fitted numbers and dates only', () => {
    const { rows, samples } = week();
    const r = report(samples, rows);
    const s = summary(r, { plan: 'max_20x', tier: 'default_claude_max_20x', version: '2.1.310' });
    // Method 3 (2.12.2026): the kept work's dollars over its rise, read with the models' weights; bands over days.
    assert.equal(s.method, 3);
    assert.ok(s.seven_day.days >= 1);
    assert.equal(s.plan, 'max_20x');
    // The plan says it; the account's raw tier stays here.
    assert.equal('tier' in s, false);
    assert.ok(s.seven_day.enough);
    assert.ok(s.seven_day.dollars_per_percent > 0);
    assert.ok(s.seven_day.kinds.weights.read.weight > 0);
    assert.match(s.from, /^2026-11-02T/);
    const text = JSON.stringify(s);
    for (const leak of ['claude-opus-5-5', 'session', 'path']) assert.ok(!text.includes(leak), leak);
    assert.deepEqual(summary({ samples: 0, responses: 0, first: null, last: null, five_hour: { enough: false, intervals: 1 }, seven_day: { enough: false, intervals: 0 }, fiveHourWindowsPerWeek: null }).seven_day, { enough: false, steps: 0 });
    // A window of two answers: why, never either price.
    const two = elsewhereWeek(0.65);
    const sent = summary(report(two.samples, two.rows)).seven_day;
    assert.deepEqual([sent.enough, sent.reason, sent.dollars_per_percent], [false, 'ambiguous', undefined]);
    assert.ok(!JSON.stringify(sent).includes('readings'));
});

test('share: sent through the given request, then once a day; a failure waits an hour', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-limits-share-'));
    const claude = mkdtempSync(join(tmpdir(), 'ct-limits-claude-'));
    const fit = async () => ({ samples: 3, responses: 9, first: 1, last: 2, five_hour: { enough: false, intervals: 0 }, seven_day: { enough: false, intervals: 2 }, fiveHourWindowsPerWeek: null });
    const sent = [];
    const send = async (payload) => (sent.push(payload), { url: 'https://keepplain.test/limits/mine' });
    const now = Date.parse('2026-11-08T12:00:00Z');
    assert.equal(shareDue(dir, now), false);
    const r = await shareNow(send, { dir, claude, env: { CLAUDE_CONFIG_DIR: claude }, now, fit });
    assert.equal(r.url, 'https://keepplain.test/limits/mine');
    assert.equal(sent[0].samples, 3);
    writeFileSync(join(dir, 'share.json'), JSON.stringify({ ...shareState(dir), on: true }));
    assert.equal(shareDue(dir, now + 3600_000), false);
    assert.equal(shareDue(dir, now + 24 * 3600_000), true);
    await assert.rejects(shareNow(async () => { throw new Error('offline'); }, { dir, claude, env: {}, now: now + 24 * 3600_000, fit }), /offline/);
    assert.match(shareState(dir).error, /^offline/);
    assert.equal(shareDue(dir, now + 24.5 * 3600_000), false);
    assert.equal(shareDue(dir, now + 25 * 3600_000), true);
});

test('fit: the weights of kinds and models wait for enough steps; what a percent is worth does not', () => {
    const { rows, samples } = week();
    const short = samples.filter((s) => !s.w || s.w[0] < 6);
    const w = analyze(short, rows, 'w');
    assert.ok(w.enough, `${w.intervals} steps`);
    assert.ok(w.kept < w.weightSteps, `${w.kept} kept`);
    assert.ok(w.m0.dollarsPerPercent > 0);
    assert.equal(w.kinds, null);
    assert.equal(w.families, null);
    assert.match(render(report(short, rows)), /Token kinds and models: from 12 steps/);
});

test('fit: a window Claude Code never got is said to be absent, not short of steps', () => {
    const { rows, samples } = week();
    const r = report(samples, rows);
    assert.equal(r.five_hour.absent, true);
    assert.equal(r.seven_day.absent, undefined);
    assert.match(render(r), /Five-hour window: none/);
    assert.equal(summary(r).five_hour.absent, true);
});

test('fit: windows that reset (five hours from the first message, the week) are cut at each reset, with or without its time', () => {
    const next = random(3);
    const K = { h: 0.9, w: 0.09 };
    for (const known of [true, false]) {
        const rows = [];
        const samples = [];
        let at = Date.parse('2026-11-01T08:00:00Z');
        let [hStart, hUsed, wStart, wUsed] = [null, 0, at, 0];
        for (let i = 0; i < 6000; i++) {
            at += 30_000 + Math.floor(next() * 90_000);
            if (next() < 0.002) at += 6 * 3600_000;
            const r = { at, model: next() < 0.7 ? 'claude-opus-5-5' : 'claude-sonnet-5-5', input: 20, w5: Math.floor(next() * 6000), w1: 0, read: 20_000 + Math.floor(next() * 120_000), output: 100 + Math.floor(next() * 1500), fast: false };
            if (hStart === null || at >= hStart + 5 * 3600_000) [hStart, hUsed] = [at, 0];
            if (at >= wStart + 5 * 864e5) [wStart, wUsed] = [at, 0];
            const d = dollars(r);
            const total = d.input + d.write + d.read + d.output;
            hUsed += total * K.h;
            wUsed += total * K.w;
            rows.push(r);
            const pct = (u) => Math.min(100, Math.round(u * 10) / 10);
            samples.push({ at: at + 300, h: [pct(hUsed), known ? Math.floor((hStart + 5 * 3600_000) / 1000) : null], w: [pct(wUsed), known ? Math.floor((wStart + 7 * 864e5) / 1000) : null] });
        }
        for (const which of ['h', 'w']) {
            const c = cut(samples, which);
            assert.ok(c.runs > 1, `${which}: ${c.runs} runs`);
            assert.ok(c.intervals.every((i) => i.rise < 2), `${which}: a step spans a reset`);
            const a = analyze(samples, rows, which);
            assert.ok(Math.abs(1 / a.m0.dollarsPerPercent / K[which] - 1) < 0.03, `${which} ${known}: ${1 / a.m0.dollarsPerPercent}`);
        }
    }
});

test('runs: a lower percent under the same reset time is another session\'s older answer, left out; without one it is a reset', () => {
    const at = (i) => Date.parse('2026-11-10T10:00:00Z') + i * 60_000;
    const values = [10, 10.5, 11, 10.2, 11.4, 12.1, 11.6, 12.5, 13.2];
    const known = values.map((p, i) => ({ at: at(i), w: [p, 1794600000] }));
    const c = cut(known, 'w');
    assert.equal(c.runs, 1);
    assert.equal(c.stale, 2);
    assert.equal(c.falls, 0);
    assert.deepEqual(c.intervals.map((i) => i.rise), [1, 1.1, 1.1]);
    const unknown = cut(values.map((p, i) => ({ at: at(i), w: [p, null] })), 'w');
    assert.equal(unknown.falls, 2);
    assert.equal(unknown.stale, 0);
});

test('report: models without a list price are named, with how many answers', () => {
    const { rows, samples } = week();
    const r = report(samples, [...rows, { ...rows[5], model: 'codex-mini-latest' }, { ...rows[6], model: 'codex-mini-latest' }]);
    assert.deepEqual(r.unpriced, { 'codex-mini-latest': 2 });
    assert.match(render(r), /No list price for codex-mini-latest \(2 answers\)/);
});

test('share: nothing recorded, nothing sent, and the day not counted as sent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-limits-share-'));
    const none = { samples: 0, responses: 0, first: null, last: null, five_hour: { enough: false, intervals: 0 }, seven_day: { enough: false, intervals: 0 }, fiveHourWindowsPerWeek: null };
    const sent = [];
    const r = await shareNow(async (p) => (sent.push(p), { url: 'x' }), { dir, env: {}, fit: async (_a, { agent } = {}) => ({ ...none, agent }), now: 5 });
    assert.deepEqual([sent.length, r.sent, r.payloads], [0, false, []]);
    assert.equal(shareState(dir).sentAt, null);
});

test('share: an agent the site turns down does not hold back the other or the day', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-limits-share-'));
    const one = { samples: 5, responses: 9, first: 1, last: 2, five_hour: { enough: false, intervals: 0 }, seven_day: { enough: false, intervals: 2 }, fiveHourWindowsPerWeek: null };
    const fit = async (_a, { agent } = {}) => ({ ...one, agent });
    const send = async (p) => {
        if (p.agent === 'codex') throw new Error('The plan field is invalid.');
        return { url: 'https://keepplain.test/limits/mine' };
    };
    const now = Date.parse('2026-11-12T12:00:00Z');
    const r = await shareNow(send, { dir, env: {}, fit, now });
    assert.deepEqual(r.payloads.map((p) => p.agent), ['claude']);
    assert.deepEqual(r.failed, ['The plan field is invalid.']);
    assert.equal(shareState(dir).sentAt, now);
    await assert.rejects(shareNow(async () => { throw new Error('offline'); }, { dir, env: {}, fit, now: now + 1 }), /offline/);
    assert.equal(shareState(dir).sentAt, now);
});
