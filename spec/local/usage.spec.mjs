// The daily usage report (lib/usage-metrics.mjs; the contract lib/usage-report.mjs), only with the person's consent:
// without it nothing is counted, no file written, no request made; the consent is the person's (refused from an agent's
// shell, asked at the keyboard in a terminal); a day over goes once, checked by the contract before it goes, the site's
// answers handled as the contract says; missed days go, the last 7. The server as the app starts it. Run with Bun.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { SCREENS, usageReportProblems } from '../../scripts/lib/usage-report.mjs';
import { pendingDays, sendDue, setUsageConsent, usageConsent, usageCount, usageDir, usageReports } from '../../scripts/lib/usage-metrics.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-usage-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const APP_REMOVES = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID', 'ELECTRON_RUN_AS_NODE'];
const DAY = 86_400_000;
const STATE = { state: { index: true, cloud: false, keep_days: null, agents: ['claude-code'] }, size: { sessions: '100-999', memory_active: '1-9', memory_pending: '0', tasks: '10-99' } };

/** A site that answers $answer(request) and keeps every request it got: {url, seen, close}. */
async function site(answer) {
    const seen = [];
    const server = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            const r = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
            seen.push(r);
            const [status, json] = answer(r);
            res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json));
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() };
}

function start(home, siteUrl, { agent = null } = {}) {
    const env = { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: siteUrl, CLAUDE_CONFIG_DIR: join(home, '..', 'claude'), CODEX_HOME: join(home, '..', 'codex') };
    for (const name of APP_REMOVES) delete env[name];
    Object.assign(env, agent ?? {});
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
    });
    let next = 1;
    const send = (method, params) => new Promise((resolve) => {
        const id = next++;
        answers.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
    });

    const exited = once(child, 'exit');

    return { send, exited, kill: () => child.kill(), close: async () => { child.stdin.end(); await exited; } };
}

const files = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

test('without the consent nothing is counted, no file is written and no request is made', { timeout: 60_000 }, async () => {
    const home = join(temp, 'off');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'credentials.json'), JSON.stringify({}));
    const fake = await site(() => [201, { result: 'created' }]);
    const before = files(home).sort();
    // A hook's counts, and the app's, with no consent.
    assert.equal(usageCount(home, 'hooks.memory', 'claude-code'), false);
    const app = start(home, fake.url);
    try {
        assert.equal((await app.send('serve.hello', { app: '0.4.0' })).result.server, 'keepplain');
        assert.equal((await app.send('usage.count', { screen: 'home' })).result.counted, false);
        const status = (await app.send('usage.status')).result;
        assert.equal(status.on, false);
        // What the app may count is known before any refusal: the contract's lists, but what the program counts itself.
        assert.deepEqual(status.allowed.screens, SCREENS);
        assert.deepEqual(status.allowed.faults, ['program_outdated']);
        assert.ok(status.allowed.actions.includes('session_send') && !status.allowed.actions.includes('blame') && !status.allowed.actions.includes('storage_keep'));
        // The question before the yes shows the app's version it was told, written nowhere.
        assert.equal((await app.send('usage.preview')).result.today.report.app, '0.4.0');
        // The server's first send would go 5 s after its start.
        await new Promise((r) => setTimeout(r, 7000));
    } finally {
        await app.close();
        fake.close();
    }
    assert.equal(existsSync(usageDir(home)), false, 'no folder of the reports');
    assert.deepEqual(files(home).filter((f) => !before.includes(f) && /usage|report/i.test(f)), []);
    assert.deepEqual(fake.seen.filter((r) => r.url.startsWith('/api/v1/usage')), [], 'not a single request');
});

test('the consent is the person\'s: refused from an agent\'s shell and from a pipe; the app counts only what the contract lists', { timeout: 60_000 }, async () => {
    const home = join(temp, 'consent');
    mkdirSync(home, { recursive: true });
    // The reports go with an account (3.12.2026): before a sign-in the yes is refused, and no install id is made.
    const before = start(home, 'http://127.0.0.1:9');
    try {
        const refused = await before.send('usage.consent', { on: true });
        assert.equal(refused.error?.code, -32009);
        assert.deepEqual(refused.error?.data, { why: 'not_connected', site: 'http://127.0.0.1:9' });
        assert.equal((await before.send('usage.status')).result.signed_in, false);
        assert.equal(usageConsent(home), null);
        assert.equal(existsSync(usageDir(home)), false, 'nothing written');
        // A no always goes.
        assert.equal((await before.send('usage.consent', { on: false })).result.on, false);
    } finally {
        await before.close();
    }
    const unsigned = { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
    delete unsigned.KEEPPLAIN_TOKEN;
    for (const args of [['usage', 'on'], ['usage', 'on', '--json']]) {
        const r = spawnSync(process.execPath, [KEEPPLAIN, ...args, '--json'], { encoding: 'utf8', env: unsigned, input: 'yes\n' });
        assert.equal(r.status, 1, args.join(' '));
        assert.equal(JSON.parse(r.stdout.trim()).code, 'not_connected', args.join(' '));
        assert.match(JSON.parse(r.stdout.trim()).error, /^Usage reports go with your KeepPlain account: without one nothing is counted or sent\. /);
        assert.equal(usageConsent(home), null, args.join(' '));
    }

    writeFileSync(join(home, 'credentials.json'), JSON.stringify({ 'http://127.0.0.1:9': { token: 'ct_mara', username: 'mara' } }));
    const agent = start(home, 'http://127.0.0.1:9', { agent: { CLAUDECODE: '1' } });
    const app = start(home, 'http://127.0.0.1:9');
    try {
        assert.equal((await agent.send('usage.consent', { on: true })).error?.code, -32001);
        assert.equal((await agent.send('usage.forget')).error?.code, -32001);
        const on = (await app.send('usage.consent', { on: true })).result;
        assert.equal(on.on, true);
        assert.equal(on.account, 'mara', 'the account it was given under');
        assert.match(on.install, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        assert.equal((await app.send('usage.count', { screen: 'home' })).result.counted, true);
        assert.equal((await app.send('usage.count', { action: 'search_empty' })).result.counted, true);
        // The contract's new actions the app counts are taken; those the program counts itself are not.
        assert.equal((await app.send('usage.count', { action: 'link_copy' })).result.counted, true);
        for (const bad of [{ screen: 'dashboard' }, { action: 'blame' }, { action: 'storage_keep' }, { action: 'export' }, { screen: 'home', action: 'search' }, {}]) {
            assert.equal((await app.send('usage.count', bad)).error?.code, -32602, JSON.stringify(bad));
        }
        // Setting how long sessions are kept is counted by the method that does it; reading it is not.
        assert.equal((await app.send('storage.keep', { days: 90 })).error, undefined);
        await app.send('storage.keep', {});
        const preview = (await app.send('usage.preview')).result;
        assert.deepEqual([preview.today.report.used.screens, preview.today.report.used.actions], [{ home: 1 }, { search_empty: 1, link_copy: 1, storage_keep: 1 }]);
        assert.deepEqual(usageReportProblems(preview.today.report, '2999-01-01').filter((x) => x.code !== 'day_too_old'), [], 'a report the site takes');
        assert.ok(preview.notes.install, 'notes beside the keys');
        // Off: the id and the counts not sent go.
        assert.equal((await app.send('usage.consent', { on: false })).result.on, false);
        assert.equal(usageConsent(home), null);
        assert.deepEqual(files(usageDir(home)).filter((f) => f.startsWith('counts-')), []);
    } finally {
        await agent.close();
        await app.close();
    }
    // In a terminal it is asked at the keyboard; a pipe or --json cannot say yes.
    const env = { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
    for (const args of [['usage', 'on'], ['usage', 'on', '--json']]) {
        const run = spawnSync(process.execPath, [KEEPPLAIN, ...args], { encoding: 'utf8', env, input: 'yes\n' });
        assert.equal(run.status, 1, args.join(' '));
        assert.equal(usageConsent(home), null, args.join(' '));
    }
    const json = spawnSync(process.execPath, [KEEPPLAIN, 'usage', 'on', '--json'], { encoding: 'utf8', env });
    assert.equal(JSON.parse(json.stdout.trim()).code, 'needs_person');
});

test('a server that ended unasked is counted when the next one starts; one closed as asked is not', { timeout: 60_000 }, async () => {
    const home = join(temp, 'restarts');
    mkdirSync(home, { recursive: true });
    setUsageConsent(home, true);
    const crashed = start(home, 'http://127.0.0.1:9');
    const closed = start(home, 'http://127.0.0.1:9');
    await crashed.send('serve.hello');
    await closed.send('serve.hello');
    await closed.close();
    crashed.kill();
    await crashed.exited;
    const next = start(home, 'http://127.0.0.1:9');
    try {
        assert.equal((await next.send('usage.preview')).result.today.report.faults.serve_restarts, 1);
    } finally {
        await next.close();
    }
});

test('a day over goes once, as the contract checks it; the site\'s answers as the contract says; missed days, the last 7', { timeout: 60_000 }, async () => {
    const home = join(temp, 'send');
    const now = Date.parse('2026-11-29T09:00:00Z');
    setUsageConsent(home, true, { site: 'x', account: 'mara' });
    const count = (day, kind, name) => usageCount(home, kind, name, { now: Date.parse(`${day}T12:00:00Z`) });
    count('2026-11-28', 'screens', 'home');
    count('2026-11-28', 'hooks.memory', 'codex');
    count('2026-11-26', 'actions', 'app_start');
    count('2026-11-20', 'actions', 'app_start');
    count('2026-11-29', 'screens', 'stats');
    assert.deepEqual(pendingDays(home, now), ['2026-11-26', '2026-11-28'], 'the last 7 complete days, not today, not older');

    const seen = [];
    let answer = () => ({ status: 201, body: { result: 'created' } });
    const request = async (url, init) => {
        seen.push({ url, init, body: JSON.parse(init.body) });
        const { status, body } = answer(seen.at(-1));
        return { status, json: async () => body, headers: { get: () => null } };
    };
    const go = () => sendDue({ home, site: 'https://site.test', token: 'kp_1', account: 'mara', version: '0.20.0', gather: async () => STATE, request, now });
    const first = await go();
    assert.deepEqual(first.sent.map((s) => [s.day, s.status, s.result]), [['2026-11-26', 'sent', 'created'], ['2026-11-28', 'sent', 'created']], 'oldest first');
    for (const r of seen) {
        assert.equal(r.url, 'https://site.test/api/v1/usage');
        assert.deepEqual(usageReportProblems(r.body, '2026-11-29'), [], 'what went passes the contract');
        assert.equal(r.init.headers.Authorization, 'Bearer kp_1');
    }
    assert.deepEqual(seen[1].body.hooks.memory, { codex: 1 });
    assert.deepEqual(usageReports(home, now).days['2026-11-28'].report, seen[1].body, 'kept as it went, for the person to see');
    assert.equal((await go()).sent.length, 0, 'sent once');

    // The site's answers: 422 not again unless every problem is day_not_over; 409 a new install id; 401 stops; 429 waits.
    const later = Date.parse('2026-11-30T09:00:00Z');
    const goLater = (token = 'kp_1', at = later) => sendDue({ home, site: 'https://site.test', token, account: 'mara', version: '0.20.0', gather: async () => STATE, request, now: at });
    count('2026-11-29', 'screens', 'home');
    answer = () => ({ status: 422, body: { error: { code: 'invalid_report', problems: [{ path: 'day', code: 'day_not_over' }] } } });
    assert.equal((await goLater()).sent[0].status, 'waiting', 'the site\'s clock behind: again later');
    const install = usageConsent(home).install;
    let tries = 0;
    answer = () => (tries++ === 0 ? { status: 409, body: { error: { code: 'install_taken' } } } : { status: 201, body: { result: 'created' } });
    const taken = await goLater('kp_1', later + 2 * 3_600_000);
    assert.deepEqual([taken.sent[0].status, usageConsent(home).install !== install, seen.at(-1).body.install], ['sent', true, usageConsent(home).install]);
    count('2026-11-30', 'screens', 'home');
    const next = Date.parse('2026-12-01T09:00:00Z');
    answer = () => ({ status: 401, body: { error: { code: 'invalid_token' } } });
    assert.equal((await goLater('kp_1', next)).sent[0].status, 'waiting');
    const asked = seen.length;
    assert.equal((await goLater('kp_1', next + 2 * 3_600_000)).skipped, 'unauthorized', 'not again with that token');
    assert.equal(seen.length, asked);
    answer = () => ({ status: 429, body: { error: { code: 'rate_limited', retry_after: 1800 } } });
    assert.equal((await goLater('kp_2', next + 2 * 3_600_000)).sent[0].status, 'waiting', 'another sign-in asks again');
    assert.equal((await goLater('kp_2', next + 2 * 3_600_000 + 60_000)).skipped, 'rate_limited');
    answer = () => ({ status: 422, body: { error: { code: 'invalid_report', problems: [{ path: 'program', code: 'bad_format' }] } } });
    const refused = await goLater('kp_2', next + 3 * 3_600_000);
    assert.equal(refused.sent[0].status, 'rejected');
    assert.equal(pendingDays(home, next + 3 * 3_600_000).length, 0, 'a refused day is not sent again');
    // A report that would not pass the contract is not sent, and that is written down.
    count('2026-12-01', 'screens', 'home');
    const nextDay = Date.parse('2026-12-02T09:00:00Z');
    const n = seen.length;
    const bad = await sendDue({ home, site: 'https://site.test', token: 'kp_2', account: 'mara', version: 'dev-build', gather: async () => STATE, request, now: nextDay });
    assert.deepEqual([bad.sent[0].status, bad.sent[0].problems[0], seen.length], ['invalid', { path: 'program', code: 'bad_format' }, n]);
});
