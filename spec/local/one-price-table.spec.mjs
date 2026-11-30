// One price table for Statistics and Plan limits: the same tokens of a model the site's table (here, as this computer
// kept it: prices.json) prices and the program's own does not are priced in stats.usage and in `keepplain limits fit`
// alike (Plan limits had a table of its own, without the models since, and counted them for nothing). Real sqlite, a
// made-up Claude Code session and limit samples. Run with Bun.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { PRICES } from '../../scripts/lib/prices.mjs';
import { indexAll } from '../../scripts/local/index.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-one-price-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const work = join(temp, 'work');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

// A model of the site's table that neither the program's own table nor the old one of Plan limits has.
const MODEL = 'claude-fable-5-9';
assert.equal(PRICES.models[MODEL], undefined);
const ID = 'cab00000-0000-4000-8000-0000000000a1';
after(() => rmSync(temp, { recursive: true, force: true }));

test('the same tokens of a model the site\'s table prices: priced in stats.usage and in Plan limits', { timeout: 120_000 }, async () => {
    mkdirSync(work, { recursive: true });
    mkdirSync(join(home, 'limits'), { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true, prices_online: false }));
    // The site's table as this computer kept it: newer than the program's own, with the model in it.
    const table = { ...PRICES, version: '2099-01-01T00:00:00Z', models: { ...PRICES.models, [MODEL]: { input: 6, output: 30, cache_read: 0.6, cache_write_5m: 7.5, cache_write_1h: 12, long: null } } };
    writeFileSync(join(home, 'prices.json'), JSON.stringify({ site: 'http://127.0.0.1:9', table, fetched_at: Date.now(), checked_at: Date.now() }));
    // One answer of the model, with its tokens; the plan's percent before and after it.
    const at = Date.now() - 30 * 60_000;
    const dir = join(claude, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const usage = { input_tokens: 1000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 2000, cache_creation: { ephemeral_5m_input_tokens: 2000, ephemeral_1h_input_tokens: 0 }, output_tokens: 800 };
    writeFileSync(join(dir, `${ID}.jsonl`), [
        { sessionId: ID, cwd: work, uuid: 'u1', timestamp: new Date(at).toISOString(), type: 'user', message: { role: 'user', content: 'Write the plan of the week please' } },
        { sessionId: ID, cwd: work, uuid: 'a1', timestamp: new Date(at + 5000).toISOString(), type: 'assistant', message: { id: 'msg_1', role: 'assistant', model: MODEL, content: [{ type: 'text', text: 'Planned.' }], usage } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    const reset = Math.floor(Date.now() / 1000) + 3 * 86400;
    writeFileSync(join(home, 'limits', 'samples.jsonl'), [
        { at: at - 60_000, s: 'cab00000', src: 'statusline', h: [10, reset], w: [5, reset] },
        { at: at + 60_000, s: 'cab00000', src: 'statusline', h: [12, reset], w: [6, reset] },
    ].map((s) => JSON.stringify(s)).join('\n') + '\n');

    // Statistics.
    await indexAll({ home, env });
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answer = new Promise((resolve) => createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id === 1) resolve(m);
    }));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'stats.usage', params: { since: new Date(at - 3_600_000).toISOString() } })}\n`);
    const stats = await answer;
    child.stdin.end();
    await once(child, 'exit');
    const row = stats.result?.models?.find((m) => m.model === MODEL);
    // By the site's entry of the model itself, not its family's in the program's own table.
    assert.ok(row?.price && row.usd > 0 && row.price_entry === MODEL, JSON.stringify(stats.result?.models ?? stats.error));

    // Plan limits.
    const fit = spawnSync(process.execPath, [KEEPPLAIN, 'limits', 'fit', '--json'], { env, encoding: 'utf8', timeout: 60_000 });
    const report = JSON.parse(fit.stdout.trim().split('\n').pop());
    assert.deepEqual([report.responses, report.unpriced], [1, {}], fit.stdout + fit.stderr);
});
