// The cost of the agents' tokens as the site reckons it (pricing.mjs, lib/usage.mjs; the protocol in serve.mjs's
// header): the shared cases give the site's figures through what the index keeps of the counts; five minutes and an hour
// of cache are each at their price; a call past the model's threshold is all at the upper prices; the table comes from
// the site by a conditional request that sends nothing of the person, and a failure leaves the table there was; a
// session counted at a threshold the table no longer has is counted again from its file. Real sqlite, real HTTP, the
// server as the app starts it. Run with Bun.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { PRICES } from '../../scripts/lib/prices.mjs';
import { usageCost, usageOfJsonl } from '../../scripts/lib/usage.mjs';
import { priceTable, refreshPrices } from '../../scripts/local/pricing.mjs';
import { countsOf, rowOf } from '../../scripts/local/usage-hours.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const CASES = JSON.parse(readFileSync(new URL('../../test/fixtures/usage/cost.json', import.meta.url), 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'kp-prices-'));
after(() => rmSync(temp, { recursive: true, force: true }));

const APP_REMOVES = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID', 'ELECTRON_RUN_AS_NODE'];
const NO_SITE = 'http://127.0.0.1:9';
const HOUR = 3_600_000;
const close = (a, b) => Math.abs(a - b) < 1e-9;

function world(name) {
    const root = join(temp, name);
    mkdirSync(join(root, 'work'), { recursive: true });

    return { root, home: join(root, 'kp'), claude: join(root, 'claude'), cwd: join(root, 'work') };
}

/** A Claude Code session: each call an answer with the usage Claude Code writes on it ($usage, $model, at $at). */
function claudeSession(w, id, calls) {
    const dir = join(w.claude, 'projects', w.cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [];
    calls.forEach((c, n) => {
        const at = new Date(c.at).toISOString();
        lines.push({ sessionId: id, cwd: w.cwd, uuid: `${id}-u${n}`, timestamp: at, type: 'user', message: { role: 'user', content: `Step ${n}` } });
        lines.push({ sessionId: id, cwd: w.cwd, uuid: `${id}-a${n}`, timestamp: at, type: 'assistant', message: { id: `${id}-m${n}`, role: 'assistant', model: c.model, content: [{ type: 'text', text: 'Done.' }], usage: c.usage } });
    });
    const file = join(dir, `${id}.jsonl`);
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

    return file;
}

/** The environment the program runs in for $w: its folders, the site at $site, the agents' marks removed. */
function serverEnv(w, site = NO_SITE) {
    const env = { ...process.env, KEEPPLAIN_HOME: w.home, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: join(w.root, 'codex'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: site };
    for (const name of APP_REMOVES) delete env[name];

    return env;
}

/** `keepplain serve --stdio` as the app starts it, the site at $site. */
function start(w, { site = NO_SITE } = {}) {
    const env = serverEnv(w, site);
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    const notes = [];
    const waiters = [];
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) return answers.get(m.id)?.(m);
        notes.push(m);
        for (const wt of [...waiters]) if (wt.test(m)) waiters.splice(waiters.indexOf(wt), 1) && wt.resolve(m);
    });
    let next = 1;
    const send = (method, params) => new Promise((resolve) => {
        const id = next++;
        answers.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
    });
    const note = (method, test = () => true, since = 0) => {
        const had = notes.slice(since).find((m) => m.method === method && test(m));
        return had ? Promise.resolve(had) : new Promise((resolve) => waiters.push({ test: (m) => m.method === method && test(m), resolve }));
    };

    return {
        notes, send, note,
        ok: async (method, params) => {
            const answer = await send(method, params);
            assert.equal(answer.error, undefined, `${method}: ${JSON.stringify(answer.error)}`);
            return answer.result;
        },
        run: async () => {
            const since = notes.length;
            const answer = await send('index.run');
            return (await note('index.finished', (m) => m.params.run.pid === answer.result.run.pid, since)).params.run;
        },
        close: async () => {
            child.stdin.end();
            await once(child, 'exit');
        },
    };
}

/** The table kept on disk as the site last sent it ($models), the server told not to ask the site. */
function keptTable(w, models, version = '2099-01-01T00:00:00Z') {
    mkdirSync(w.home, { recursive: true });
    writeFileSync(join(w.home, 'local.json'), JSON.stringify({ prices_online: false }));
    writeFileSync(join(w.home, 'prices.json'), JSON.stringify({ site: 'http://site.test', table: { version, unit: 'usd_per_million_tokens', source: 'model_prices', models }, fetched_at: 1, checked_at: 1, asked_at: 1 }));
}

test('the shared cases: what the index keeps of the counts costs what the site says, with its notes and unpriced models', () => {
    for (const c of CASES.cases) {
        let usd = null;
        const notes = new Set();
        const unpriced = [];
        for (const [model, u] of Object.entries(c.usage.models)) {
            const cost = usageCost({ models: { [model]: countsOf(rowOf(u)) } }, CASES.prices);
            if (cost.usd !== null) usd = (usd ?? 0) + cost.usd;
            cost.notes.forEach((n) => notes.add(n));
            unpriced.push(...cost.unpriced);
        }
        assert.ok(c.usd === null ? usd === null : close(usd, c.usd), `${c.name}: ${usd} ≠ ${c.usd}`);
        assert.deepEqual([...notes].sort(), [...c.notes].sort(), c.name);
        assert.deepEqual(unpriced.sort(), [...c.unpriced].sort(), c.name);
    }
});

test('the bill: five minutes and an hour of cache at their prices, a call past the threshold all at the upper ones; the hours add up to the file', { timeout: 120_000 }, async () => {
    const w = world('bill');
    const t0 = Date.parse('2026-11-20T10:00:00Z');
    const file = claudeSession(w, 'bill', [
        // The shared case "an hour of cache costs twice the input": 0.274 dollars.
        { at: t0, model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 100000, cache_creation_input_tokens: 30000, cache_creation: { ephemeral_5m_input_tokens: 10000, ephemeral_1h_input_tokens: 20000 }, speed: 'standard' } },
        // The same call in fast mode: twice the price, cache and all (lib/usage.mjs, the fast tier).
        { at: t0 + 60_000, model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 100000, cache_creation_input_tokens: 30000, cache_creation: { ephemeral_5m_input_tokens: 10000, ephemeral_1h_input_tokens: 20000 }, speed: 'fast' } },
        // Two calls of one message, their numbers only in iterations (the message's own are zero): the first's prompt is
        // 1 140 000 tokens, past Haiku 5.5's 100 000; the second's is 100 000 exactly, not past it.
        {
            at: t0 + 2 * HOUR, model: 'claude-haiku-5-5', usage: {
                input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
                iterations: [
                    { input_tokens: 200000, output_tokens: 2000, cache_read_input_tokens: 900000, cache_creation_input_tokens: 40000, cache_creation: { ephemeral_1h_input_tokens: 40000 } },
                    { input_tokens: 50000, output_tokens: 1000, cache_read_input_tokens: 40000, cache_creation_input_tokens: 10000, cache_creation: { ephemeral_1h_input_tokens: 10000 } },
                ],
            },
        },
        { at: t0 + 3 * HOUR, model: 'claude-opus-4-8', usage: { input_tokens: 10, output_tokens: 10 } },
        { at: t0 + 3 * HOUR, model: 'mystery-model-2', usage: { input_tokens: 10, output_tokens: 10 } },
    ]);
    const app = start(w);
    try {
        assert.equal((await app.run()).indexed, 1);
        const stats = await app.ok('stats.usage', { tz: 'UTC' });
        const haiku = stats.models.find((m) => m.model === 'claude-haiku-5-5');
        const opus = stats.models.find((m) => m.model === 'claude-opus-5-5');
        // Opus: 1000 × 4 + 2000 × 20 + 100000 × 0.2 + 10000 × 5 + 20000 × 8, and the fast call twice that.
        assert.ok(close(opus.usd, 0.274 * 3), String(opus.usd));
        // Which entry priced it: its own; a model the table has only the family of says so; one with none, none.
        assert.deepEqual([opus.price_key, opus.price_entry], ['claude-opus-5-5', 'claude-opus-5-5']);
        const family = stats.models.find((m) => m.model === 'claude-opus-4-8');
        assert.deepEqual([family.price_key, family.price_entry, family.price], ['claude-opus-4-8', 'claude-opus-4', PRICES.models['claude-opus-4']]);
        const unknown = stats.models.find((m) => m.model === 'mystery-model-2');
        assert.deepEqual([unknown.price_key, unknown.price_entry, unknown.usd], ['mystery-model-2', null, null]);
        assert.deepEqual([opus.cache_write, opus.cache_write_5m, opus.cache_write_1h, opus.notes], [60000, 20000, 40000, []]);
        // Haiku: the long call at the upper prices (200000 × 0.5 + 2000 × 2.5 + 900000 × 0.05 + 40000 × 1), the other at
        // the lower (50000 × 0.1 + 1000 × 0.5 + 40000 × 0.01 + 10000 × 0.2).
        assert.ok(close(haiku.usd, (190000 + 7900) / 1e6), String(haiku.usd));
        assert.deepEqual([haiku.input, haiku.output, haiku.cache_read, haiku.cache_write, haiku.long_tokens], [250000, 3000, 940000, 50000, 1142000], 'the calls counted from iterations');
        assert.deepEqual(haiku.price, PRICES.models['claude-haiku-5-5'], 'its prices whole, the long ones too');
        // And Opus 4.8 at Opus 4's: 10 × 5 + 10 × 25.
        assert.ok(close(stats.total.usd, 0.274 * 3 + 0.1979 + 0.0003), String(stats.total.usd));
        // Opus 4.8 priced as the family's (Opus 4): the figure says so, and so does the model (by_family).
        assert.deepEqual(stats.total.notes, ['priced_by_family']);
        assert.deepEqual([opus.by_family, stats.models.find((m) => m.model === 'claude-opus-4-8').by_family], [false, true]);
        // What the index kept, hour by hour, is what the site makes of the whole file.
        const site = usageCost(usageOfJsonl(readFileSync(file, 'utf8'), PRICES.models), PRICES.models);
        assert.ok(close(stats.total.usd, site.usd), `${stats.total.usd} ≠ ${site.usd}`);
        assert.deepEqual(stats.days.map((d) => d.date), ['2026-11-20']);
    } finally {
        await app.close();
    }
});

test('a Codex thread that changed its model: the hours add up to what the site makes of the file, nothing counted twice', { timeout: 120_000 }, async () => {
    const w = world('codex-models');
    const id = '01a0b8a6-0000-7000-8000-0000000000aa';
    const t0 = Date.now() - 5 * HOUR;
    const at = (h) => new Date(t0 + h * HOUR).toISOString();
    const day = join(w.root, 'codex', 'sessions', ...new Date(t0).toISOString().slice(0, 10).split('-'));
    mkdirSync(day, { recursive: true });
    const file = join(day, `rollout-${at(0).slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`);
    const say = (h, role, text) => ({ timestamp: at(h), type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
    const spent = (h, total, last) => ({ timestamp: at(h), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } } });
    const lines = [
        { timestamp: at(0), type: 'session_meta', payload: { id, cwd: w.cwd } },
        { timestamp: at(0), type: 'turn_context', payload: { model: 'gpt-6.1-sol', cwd: w.cwd } },
        say(0, 'user', 'Plan the queue'), say(0, 'assistant', 'Planned.'),
        spent(0, { input_tokens: 30000, cached_input_tokens: 20000, output_tokens: 1000 }, { input_tokens: 30000, cached_input_tokens: 20000, output_tokens: 1000 }),
        // Two hours later the person switches the model; Codex's totals go on.
        { timestamp: at(2), type: 'turn_context', payload: { model: 'gpt-6-astra', cwd: w.cwd } },
        say(2, 'user', 'Now write it'), say(2, 'assistant', 'Written.'),
        spent(2, { input_tokens: 80000, cached_input_tokens: 60000, output_tokens: 3000 }, { input_tokens: 50000, cached_input_tokens: 40000, output_tokens: 2000 }),
    ];
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const app = start(w);
    try {
        assert.equal((await app.run()).indexed, 1);
        const stats = await app.ok('stats.usage', { tz: 'UTC' });
        const site = usageOfJsonl(readFileSync(file, 'utf8'), PRICES.models);
        const tokens = (u) => u.input + u.output + u.cache_read + u.cache_write;
        assert.deepEqual(stats.models.map((m) => [m.model, m.tokens]), Object.entries(site.models).map(([m, u]) => [m, tokens(u)]));
        assert.equal(stats.total.tokens, 83000, 'the thread\'s last total, once');
        assert.ok(close(stats.total.usd, usageCost(site, PRICES.models).usd));
    } finally {
        await app.close();
    }
});

test('a threshold the table changed: the session is counted again from its file at the next run; with its file gone, the figure says so', { timeout: 120_000 }, async () => {
    const w = world('threshold');
    const t0 = Date.parse('2026-11-20T10:00:00Z');
    const long = { input_tokens: 200000, output_tokens: 2000, cache_read_input_tokens: 900000, cache_creation_input_tokens: 40000, cache_creation: { ephemeral_1h_input_tokens: 40000 } };
    // An id as Claude Code makes them: the hook's run finds the session's file by it.
    const id = '5d1c2a90-0000-4000-8000-00000000aa01';
    const file = claudeSession(w, id, [{ at: t0, model: 'claude-haiku-5-5', usage: long }]);
    const haikuAt = (above) => ({ ...PRICES.models, 'claude-haiku-5-5': { ...PRICES.models['claude-haiku-5-5'], long: { ...PRICES.models['claude-haiku-5-5'].long, above } } });
    // First counted with a table whose Haiku has no threshold at all.
    keptTable(w, { ...PRICES.models, 'claude-haiku-5-5': { ...PRICES.models['claude-haiku-5-5'], long: null } });
    const app = start(w);
    try {
        assert.equal((await app.run()).indexed, 1);
        const lower = (200000 * 0.1 + 2000 * 0.5 + 900000 * 0.01 + 40000 * 0.2) / 1e6;
        assert.ok(close((await app.ok('stats.usage')).total.usd, lower));

        // The site's table got the threshold. An agent's hook runs the index for this session (its file unchanged): it
        // takes its second, not the recount, which waits for a run of everything; meanwhile the figure says what it does
        // not know, and how many sessions wait.
        keptTable(w, haikuAt(100000), '2099-01-02T00:00:00Z');
        const hook = spawnSync(process.execPath, [KEEPPLAIN, 'index', `--session=${id}`, '--agent=claude-code', '--json'], { encoding: 'utf8', env: { ...serverEnv(w), CLAUDECODE: '1' } });
        assert.equal(hook.status, 0, `${hook.stdout}${hook.stderr}`);
        assert.equal(JSON.parse(hook.stdout.trim().split('\n').pop()).recounted, 0, 'a hook\'s run counts nothing again');
        const before = await app.ok('stats.usage');
        assert.deepEqual([before.total.notes, before.recount_waiting], [['long_context_unknown'], 1], 'until then, the figure says what it does not know');
        // The run of everything (the app's) counts the session again, nothing else of it read.
        const run = await app.run();
        assert.deepEqual([run.indexed, run.recounted], [0, 1]);
        const upper = (200000 * 0.5 + 2000 * 2.5 + 900000 * 0.05 + 40000 * 1) / 1e6;
        const now = await app.ok('stats.usage');
        assert.ok(close(now.total.usd, upper), String(now.total.usd));
        assert.deepEqual([now.total.notes, now.total.long_tokens, now.recount_waiting], [[], 1142000, 0]);
        assert.equal((await app.run()).recounted, 0, 'counted once');

        // The table drops the threshold: the calls told apart by it are at the lower prices now, so they are no longer
        // the tokens paid at the upper ones. The cost is right as it is: nothing waits, nothing is counted again, and
        // no note speaks of an old split.
        keptTable(w, { ...PRICES.models, 'claude-haiku-5-5': { ...PRICES.models['claude-haiku-5-5'], long: null } }, '2099-01-02T12:00:00Z');
        const dropped = await app.ok('stats.usage');
        assert.deepEqual([dropped.total.long_tokens, dropped.recount_waiting, dropped.total.notes], [0, 0, []]);
        assert.ok(close(dropped.total.usd, lower));
        assert.equal((await app.run()).recounted, 0);
        // And back, at the threshold it was counted by: priced by that split again, with nothing to count.
        keptTable(w, haikuAt(100000), '2099-01-02T18:00:00Z');
        const back = await app.ok('stats.usage');
        assert.deepEqual([back.total.long_tokens, back.recount_waiting], [1142000, 0]);
        assert.ok(close(back.total.usd, upper));
        assert.equal((await app.run()).recounted, 0);

        // The threshold moves again, and the agent has removed the file: the counts stay, priced by the split as
        // counted, and say so.
        rmSync(file);
        keptTable(w, haikuAt(2000000), '2099-01-03T00:00:00Z');
        assert.equal((await app.run()).recounted, 0);
        const gone = await app.ok('stats.usage');
        assert.ok(close(gone.total.usd, upper));
        assert.deepEqual(gone.total.notes, ['long_threshold_changed']);
    } finally {
        await app.close();
    }
});

test('the table from the site: 200, then 304 by its validators, nothing of the person sent; a failure keeps the table there was; asking off asks nothing', { timeout: 60_000 }, async () => {
    const w = world('site');
    const body = { version: '2099-02-01T00:00:00Z', unit: 'usd_per_million_tokens', source: 'model_prices', models: { ...PRICES.models, 'claude-opus-5-5': { ...PRICES.models['claude-opus-5-5'], input: 3 } } };
    const seen = [];
    let answer = 'table';
    const site = createServer((req, res) => {
        seen.push({ method: req.method, url: req.url, headers: req.headers });
        if (answer === 'broken') return res.writeHead(500).end('no');
        if (answer === 'garbage') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"models": []}');
        if (req.headers['if-none-match'] === '"v1"') return res.writeHead(304).end();
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"v1"', 'Last-Modified': 'Sun, 01 Feb 2099 00:00:00 GMT' }).end(JSON.stringify(body));
    });
    site.listen(0, '127.0.0.1');
    await once(site, 'listening');
    const url = `http://127.0.0.1:${site.address().port}`;
    try {
        assert.equal(priceTable(w.home).source.from, 'built_in', 'never reached: the program\'s own');
        const first = await refreshPrices({ home: w.home, site: url, version: '9.9.9', now: 1000 });
        assert.deepEqual([first.status, first.changed, first.thresholds_changed], [200, true, false]);
        assert.deepEqual([priceTable(w.home).source.from, priceTable(w.home).source.version, priceTable(w.home).models['claude-opus-5-5'].input], ['site', body.version, 3]);
        // What went: the path, and these headers only.
        assert.deepEqual([seen[0].method, seen[0].url], ['GET', '/api/v1/pricing']);
        const allowed = ['host', 'accept', 'user-agent', 'if-none-match', 'if-modified-since', 'accept-encoding', 'connection'];
        assert.deepEqual(Object.keys(seen[0].headers).filter((h) => !allowed.includes(h)), [], JSON.stringify(seen[0].headers));
        assert.equal(seen[0].headers['user-agent'], 'keepplain/9.9.9');

        assert.deepEqual(await refreshPrices({ home: w.home, site: url, now: 1000 + 60_000 }), { asked: false, why: 'recent' }, 'not again within the hour');
        const second = await refreshPrices({ home: w.home, site: url, now: 1000 + 2 * HOUR });
        assert.deepEqual([second.status, seen[1].headers['if-none-match'], seen[1].headers['if-modified-since']], [304, '"v1"', 'Sun, 01 Feb 2099 00:00:00 GMT']);
        assert.equal(priceTable(w.home).source.checked_at, 1000 + 2 * HOUR);

        // The site down, broken, or sending something else: the table stays, and says it was not checked.
        for (const [what, at] of [['broken', 4], ['garbage', 6]]) {
            answer = what;
            const failed = await refreshPrices({ home: w.home, site: url, now: 1000 + at * HOUR });
            assert.equal(failed.status, 'failed', what);
            const kept = priceTable(w.home);
            assert.deepEqual([kept.source.from, kept.source.version, kept.models['claude-opus-5-5'].input, kept.source.failed_at], ['saved', body.version, 3, 1000 + at * HOUR], what);
            // What did not answer, and why, for the screen to say.
            assert.deepEqual(kept.source.failed, { at: 1000 + at * HOUR, site: url, error: what === 'broken' ? 'the site answered 500' : 'the answer is not a price table' });
        }
        // The program pointed at another address: the table got from this one is not that site's, and the new one is
        // asked at once, the hour not waited out.
        const other = 'http://127.0.0.1:9';
        assert.equal(priceTable(w.home, { site: other }).source.from, 'saved');
        const elsewhere = await refreshPrices({ home: w.home, site: other, now: 1000 + 6 * HOUR + 60_000 });
        assert.equal(elsewhere.asked, true, 'asked at once');
        assert.equal(priceTable(w.home, { site: other }).source.failed.site, other);
        site.close();
        const down = await refreshPrices({ home: w.home, site: url, now: 1000 + 8 * HOUR });
        assert.equal(down.status, 'failed');
        assert.equal(priceTable(w.home).models['claude-opus-5-5'].input, 3);

        // Asked off by the person: no request.
        writeFileSync(join(w.home, 'local.json'), JSON.stringify({ prices_online: false }));
        const count = seen.length;
        assert.deepEqual(await refreshPrices({ home: w.home, site: url, now: 1000 + 20 * HOUR, force: true }), { asked: false, why: 'off' });
        assert.equal(seen.length, count);
    } finally {
        site.close();
    }
});

test('the server asks the site at its start and when the app asks; the switch is the person\'s', { timeout: 60_000 }, async () => {
    const w = world('serve');
    mkdirSync(w.home, { recursive: true });
    const seen = [];
    const site = createServer((req, res) => {
        seen.push(req.url);
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"s1"' }).end(JSON.stringify({ ...PRICES, version: '2099-03-01T00:00:00Z' }));
    });
    site.listen(0, '127.0.0.1');
    await once(site, 'listening');
    const app = start(w, { site: `http://127.0.0.1:${site.address().port}` });
    let agent = null;
    try {
        // Shortly after the start, in the background.
        const told = await app.note('stats.prices');
        assert.deepEqual([told.params.prices.from, told.params.prices.version, seen], ['site', '2099-03-01T00:00:00Z', ['/api/v1/pricing']]);
        // An agent's shell starts one too, once the app's has asked (one that failed first would keep it from asking for
        // the hour: the site is asked at most once an hour, from this computer, whichever process asks).
        const agentEnv = { ...process.env, KEEPPLAIN_HOME: w.home, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: NO_SITE, CLAUDECODE: '1' };
        agent = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env: agentEnv, stdio: ['pipe', 'pipe', 'pipe'] });
        const since = app.notes.length;
        const asked = await app.ok('stats.prices', { refresh: true });
        assert.equal(asked.asking, true);
        assert.equal((await app.note('stats.prices', () => true, since)).params.asked.status, 200);
        // Turning it off is the person's: refused from an agent's shell.
        // Its answer, not a notification of its own (it asks the site too).
        const line = new Promise((resolve) => createInterface({ input: agent.stdout }).on('line', (l) => JSON.parse(l).id === 1 && resolve(JSON.parse(l))));
        agent.stdin.write('{"jsonrpc":"2.0","id":1,"method":"stats.prices","params":{"online":false}}\n');
        assert.equal((await line).error?.code, -32001);
        const off = await app.ok('stats.prices', { online: false });
        assert.deepEqual([off.online, off.prices.from], [false, 'saved']);
    } finally {
        agent?.stdin.end();
        await Promise.all([app.close(), agent && agent.exitCode === null ? once(agent, 'exit') : null]);
        site.close();
    }
});
