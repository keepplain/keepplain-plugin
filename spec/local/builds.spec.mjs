// What became of the sessions sent to the site (lib/build-state.mjs, serve-builds.mjs; the contract is the header of the
// site's BuildStateController): asked only with a sign-in and when something was sent; in batches with their etags; the
// answer kept and shown with when it was checked while the site is down; 401 stops until another sign-in; a session's
// link outlives sent.json's 90 days; the sessions' lists and sessions.get carry it, and builds.changed tells the app.
// Real HTTP, the server as the app starts it. Run with Bun.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { buildState, refreshBuilds, sentSession } from '../../scripts/lib/build-state.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-builds-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const APP_REMOVES = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID', 'ELECTRON_RUN_AS_NODE'];
const ID = '5d1c2a90-0000-4000-8000-00000000bb01';
const draft = (extra = {}) => ({ state: 'draft', title: 'Queue fix', space: null, url: 'https://site.test/b/q', edit_url: 'https://site.test/compose/q', share: null, published_at: null, updated_at: '2026-11-28T10:00:00Z', ...extra });

/** A site whose answer to builds/state is $answer(body); every request kept. */
async function site(answer) {
    const seen = [];
    const server = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            const r = { url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
            seen.push(r);
            const [status, json] = answer(r);
            res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json));
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() };
}

function signIn(home, siteUrl, token = 'kp_test') {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'credentials.json'), JSON.stringify({ [siteUrl]: { token, username: 'mara' } }));
}
const sent = (home, siteUrl, ids, at = Date.now()) => writeFileSync(join(home, 'sent.json'), JSON.stringify({ [siteUrl]: Object.fromEntries(ids.map((id) => [id, { at, url: `${siteUrl}/compose/${id}` }])) }));

test('asked only with a sign-in and a send; batches with etags; the answer kept through the site\'s outage, a 401, and sent.json forgetting', async () => {
    const home = join(temp, 'lib');
    mkdirSync(home, { recursive: true });
    let state = 'draft';
    let down = false;
    const fake = await site((r) => {
        if (down) return [503, {}];
        if (r.headers.authorization === 'Bearer kp_old') return [401, { error: { code: 'invalid_token' } }];
        const etag = state.padEnd(64, '0').replace(/[^0-9a-f]/g, 'a');
        if (r.body.etag === etag) return [200, { etag, unchanged: true }];
        return [200, { etag, unchanged: false, sessions: Object.fromEntries(r.body.sessions.map((id) => [id, state === 'deleted' ? null : 'q'])), builds: state === 'deleted' ? {} : { q: draft(state === 'published' ? { state: 'published', share: { url: 'https://site.test/b/q?utm_medium=link', audience: 'anyone' } } : {}) } }];
    });
    const ask = (token = 'kp_test') => refreshBuilds({ home, site: fake.url, token, account: 'mara', version: '0.20.0' });
    try {
        assert.equal((await ask(null)).skipped, 'signed_out');
        assert.equal((await ask()).skipped, 'nothing_sent');
        assert.equal(fake.seen.length, 0, 'not a single request');

        // 501 sessions sent: two batches, each in a fixed order.
        const ids = [ID, ...Array.from({ length: 500 }, (_, i) => `s${String(i).padStart(3, '0')}`)];
        sent(home, fake.url, ids);
        const first = await ask();
        assert.equal(first.changed.length, 501);
        assert.deepEqual(fake.seen.map((r) => r.body.sessions.length), [500, 1]);
        assert.deepEqual(fake.seen[0].body.sessions, [...fake.seen[0].body.sessions].sort());
        let one = sentSession(buildState(home, fake.url, 'mara'), ID);
        assert.deepEqual([one.build.state, one.build.share, one.draft_url], ['draft', null, `${fake.url}/compose/${ID}`]);

        // Nothing changed: the etags sent back, nothing rewritten.
        assert.deepEqual((await ask()).changed, []);
        assert.ok(fake.seen.slice(2).every((r) => typeof r.body.etag === 'string'), 'each batch its etag');

        // Published on the site; the site down after: the answer kept, with when it was checked.
        state = 'published';
        assert.equal((await ask()).changed.length, 501);
        one = sentSession(buildState(home, fake.url, 'mara'), ID);
        assert.deepEqual([one.build.state, one.build.share.audience], ['published', 'anyone']);
        down = true;
        const failed = await ask();
        assert.ok(failed.error);
        const kept = buildState(home, fake.url, 'mara');
        assert.deepEqual([sentSession(kept, ID).build.state, Boolean(sentSession(kept, ID).build.checked_at), kept.failed.http], ['published', true, 503]);
        down = false;

        // A token the site refuses: not asked again with it; another sign-in asks.
        const n = fake.seen.length;
        assert.equal((await ask('kp_old')).http, 401);
        assert.equal((await ask('kp_old')).skipped, 'unauthorized');
        assert.equal(fake.seen.length, n + 1);

        // sent.json forgets the send (90 days): the link stays, while the Build is there.
        writeFileSync(join(home, 'sent.json'), '{}');
        assert.equal(sentSession(buildState(home, fake.url, 'mara'), ID).build.state, 'published');
        // Deleted on the site: said, and the draft's link no longer offered.
        state = 'deleted';
        await ask();
        one = sentSession(buildState(home, fake.url, 'mara'), ID);
        assert.deepEqual([one.deleted_on_site, one.build, one.draft_url], [true, null, null]);
        // Another account on this computer: none of this one's.
        assert.equal(sentSession(buildState(home, fake.url, 'other'), ID), null);
    } finally {
        fake.close();
    }
});

test('the server asks at its start; sessions.get and the lists carry the Build; builds.changed tells the app', { timeout: 120_000 }, async () => {
    const root = join(temp, 'serve');
    const home = join(root, 'kp');
    const claude = join(root, 'claude');
    const cwd = join(root, 'work');
    mkdirSync(cwd, { recursive: true });
    const dir = join(claude, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const at = new Date().toISOString();
    writeFileSync(join(dir, `${ID}.jsonl`), [
        { sessionId: ID, cwd, uuid: 'u1', timestamp: at, type: 'user', message: { role: 'user', content: 'Fix the queue' } },
        { sessionId: ID, cwd, uuid: 'a1', timestamp: at, type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 1, output_tokens: 1 } } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    const fake = await site((r) => (r.url === '/api/v1/builds/state' ? [200, { etag: 'a'.repeat(64), unchanged: false, sessions: { [ID]: 'q' }, builds: { q: draft() } }] : [404, {}]));
    signIn(home, fake.url);
    sent(home, fake.url, [ID]);
    const env = { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: fake.url, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(root, 'codex') };
    for (const name of APP_REMOVES) delete env[name];
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    const notes = [];
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
        else notes.push(m);
    });
    let next = 1;
    const send = (method, params) => new Promise((resolve) => {
        const id = next++;
        answers.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
    });
    const waitFor = async (test, ms = 30_000) => {
        for (const until = Date.now() + ms; Date.now() < until; await new Promise((r) => setTimeout(r, 200))) {
            const hit = notes.find(test);
            if (hit) return hit;
        }
        return null;
    };
    try {
        const run = (await send('index.run')).result;
        assert.ok(run.started);
        await waitFor((m) => m.method === 'index.finished', 60_000);
        const changed = await waitFor((m) => m.method === 'builds.changed');
        assert.deepEqual(changed?.params.sessions, [ID], 'told at the start');
        assert.equal(fake.seen.find((r) => r.url === '/api/v1/builds/state').headers.authorization, 'Bearer kp_test');
        const got = (await send('sessions.get', { id: ID })).result.session.sent;
        assert.deepEqual([got.build.state, got.build.edit_url, got.draft_url, got.how], ['draft', 'https://site.test/compose/q', `${fake.url}/compose/${ID}`, 'manual']);
        assert.equal((await send('sessions.list')).result.sessions.find((s) => s.id === ID).sent.build.slug, 'q');
        // Asked again by the app: at most once a minute.
        assert.equal((await send('builds.refresh')).result.asking, false);
    } finally {
        child.stdin.end();
        await once(child, 'exit');
        fake.close();
    }
});
