// The account is optional (the owner's decision, 3.12.2026): what runs on this computer works without one, and what goes
// to an account is refused before a sign-in, said as not_connected, with nothing switched on (the app author's check of
// step 25 without a sign-in, account-optional.md section 2). The usage reports are an account's: logout turns them off,
// and a consent given under one account sends nothing under another. usage on and serve's usage.consent, which need
// Bun's program, are in spec/local/usage.spec.mjs.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { sendDue, setUsageConsent, usageConsent, usageCount, usageDir, usageReports, utcDay } from '../scripts/lib/usage-metrics.mjs';
import { coders } from './helpers.mjs';

const run = promisify(execFile);
const DAY = 86_400_000;
// Nothing listens here: a request that went would fail, and none should go.
const SITE = 'http://127.0.0.1:9';
const STATE = { state: { index: true, cloud: false, keep_days: null, agents: ['claude-code'] }, size: { sessions: '100-999', memory_active: '1-9', memory_pending: '0', tasks: '10-99' } };

function sandbox() {
    const dir = mkdtempSync(join(tmpdir(), 'ct-account-'));
    const env = { ...process.env, KEEPPLAIN_URL: SITE, KEEPPLAIN_HOME: join(dir, 'kp'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), CODEX_HOME: join(dir, 'codex'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_NO_BROWSER: '1' };
    for (const name of ['KEEPPLAIN_TOKEN', 'CLAUDE_PLUGIN_OPTION_TOKEN', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID']) delete env[name];
    mkdirSync(env.KEEPPLAIN_HOME, { recursive: true });
    const cli = (args) => run(...coders([...args, '--json']), { env }).then(({ stdout }) => ({ ok: true, ...JSON.parse(stdout.trim().split('\n').pop()) }), (e) => ({ ok: false, ...JSON.parse(e.stdout.trim().split('\n').pop()) }));

    return { home: env.KEEPPLAIN_HOME, env, cli };
}

test('limits share and share on before a sign-in: not_connected, and sharing stays off; share off goes', async () => {
    const { home, cli } = sandbox();
    for (const args of [['limits', 'share', 'on'], ['limits', 'share']]) {
        const r = await cli(args);
        assert.equal(r.ok, false, args.join(' '));
        assert.equal(r.code, 'not_connected', args.join(' '));
        assert.match(r.error, /^The fitted numbers go to your KeepPlain account\. This computer is not connected to /);
    }
    // Not switched on: a share.json saying on would send by itself at the next sign-in.
    const state = join(home, 'limits', 'share.json');
    assert.equal(existsSync(state) && JSON.parse(readFileSync(state, 'utf8')).on, false);
    assert.deepEqual(await cli(['limits', 'share', 'off']), { ok: true, on: false });
});

test('logout turns the usage reports off: nothing counted signed out, nothing sent as the next account\'s', async () => {
    const { home, cli } = sandbox();
    writeFileSync(join(home, 'credentials.json'), JSON.stringify({ [SITE]: { token: 'ct_mara', username: 'mara' } }));
    setUsageConsent(home, true, { site: SITE, account: 'mara' });
    assert.equal(usageCount(home, 'screens', 'home'), true);

    assert.deepEqual(await cli(['logout']), { ok: true, signed_out: true, site: SITE, usage_off: true });
    assert.equal(usageConsent(home), null, 'the consent and its install id are gone');
    assert.equal(existsSync(usageDir(home)), false, 'and the counts not sent');
    // Signed out, nothing is counted (the hooks count only with a consent).
    assert.equal(usageCount(home, 'screens', 'home'), false);
    // A logout with nothing to forget leaves the reports as they are.
    assert.deepEqual(await cli(['logout']), { ok: true, signed_out: false, site: SITE, usage_off: false });
});

test('a consent given under one account sends nothing under another, and ends there', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ct-account-usage-'));
    const now = Date.parse('2026-12-03T10:00:00Z');
    setUsageConsent(home, true, { site: SITE, account: 'mara', now: now - 2 * DAY });
    usageCount(home, 'screens', 'home', { now: now - DAY });
    const requests = [];
    const request = async (url, init) => {
        requests.push(url);
        return new Response(JSON.stringify({ result: 'created' }), { status: 201 });
    };
    const send = (account) => sendDue({ home, site: SITE, token: `ct_${account}`, account, version: '0.20.0', gather: async () => STATE, request, now });

    const other = await send('olga');
    assert.deepEqual(other, { sent: [], skipped: 'another_account' });
    assert.deepEqual(requests, [], 'nothing of mara\'s days went as olga\'s');
    assert.equal(usageConsent(home), null);
    assert.equal(existsSync(join(usageDir(home), `counts-${utcDay(now - DAY)}.jsonl`)), false, 'mara\'s counts are gone');
    assert.deepEqual(usageReports(home).days, {});

    // The same account sends as before.
    setUsageConsent(home, true, { site: SITE, account: 'mara', now: now - 2 * DAY });
    usageCount(home, 'screens', 'home', { now: now - DAY });
    const same = await send('mara');
    assert.deepEqual(same.sent.map((s) => s.status), ['sent']);
    assert.equal(requests.length, 1);
});
