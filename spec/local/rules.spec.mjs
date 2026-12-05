// The app's Rules section (serve.mjs: rules.list, rules.add, rules.edit, rules.remove, rules.sync; rules-sync.mjs): a
// rule written by hand works with sync off and sends nothing; written first and sync turned on later, each goes to the
// site once and the hourly fetch makes no second record of it; the site's rules come to wait, and one removed there is
// archived here; edits and removals made here reach the site; a conflict, a refusal and no network leave the rule on the
// computer as the contract says; an agent's shell decides nothing.
// The process runs as the app starts it; the site is a local one that keeps rules as the real one does (its
// OwnRulesController). Real sqlite, real git, real HTTP. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { memoryAtPrompt, memoryAtStart } from '../../scripts/local/memory-hooks.mjs';
import { memoryPath, openMemory } from '../../scripts/local/memory-store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-rules-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const APP_REMOVES = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID', 'ELECTRON_RUN_AS_NODE'];
const TOKEN = 'kp_test';

/**
 * A site that keeps a person's rules as KeepPlain does: one rule a symptom a stack (POST of the same answers 200 with
 * the rule there), a revision that grows with each edit and is checked on PUT (409), 404 for a rule that is gone, 422
 * for a text with "sudo" in it. {url, rules, seen (every request to /api/v1/rules…), sent(method), put (a rule made on
 * the site), state: {down, status}}.
 */
async function fakeSite() {
    const rules = new Map();
    const seen = [];
    const state = { down: false, status: null };
    let made = 0;
    const line = (r) => `${r.symptom.replace(/\.+$/, '')} — ${r.avoid}`;
    const version = (r) => createHash('sha256').update(line(r) + JSON.stringify(r.keywords)).digest('hex').slice(0, 12);
    const label = (stack) => ({ '*': 'Everywhere', laravel: 'Laravel', php: 'PHP' })[stack] ?? stack;
    const shown = (r) => ({ id: r.id, version: version(r), stack: r.stack, label: label(r.stack), symptom: r.symptom, avoid: r.avoid, short: null, line: line(r), keywords: r.keywords, revision: r.revision, updated_at: '2026-12-05T10:00:00+00:00' });
    const key = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const put = (stack, symptom, avoid, keywords = []) => {
        const rule = { id: `01RULE${String(++made).padStart(4, '0')}`, stack, symptom, avoid, keywords, revision: 1 };
        rules.set(rule.id, rule);
        return rule;
    };
    const refused = (text) => (/sudo/.test(`${text.symptom} ${text.avoid}`) ? { error: { code: 'invalid_request', message: 'This reads like something an agent must not be told. Rewrite it.', fields: { symptom: ['This reads like something an agent must not be told. Rewrite it.'] } } } : null);
    const server = createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
            const path = new URL(req.url, 'http://site').pathname;
            const send = (status, json) => (status === 204 ? res.writeHead(204).end() : res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json)));
            if (!path.startsWith('/api/v1/rules')) return send(404, {});
            const body = raw ? JSON.parse(raw) : null;
            seen.push({ method: req.method, path, body });
            if (state.down) return req.socket.destroy();
            if (state.status) return send(state.status, { error: { code: 'server_error', message: 'Something went wrong on our side.' } });
            if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: { code: 'invalid_token', message: 'The token is missing, revoked or wrong.' } });
            const id = path.split('/')[4];
            if (req.method === 'GET' && path === '/api/v1/rules/mine') {
                return send(200, { rules: [...rules.values()].map(shown), limit: 12, stacks: [{ value: '*', label: 'Everywhere' }, { value: 'laravel', label: 'Laravel' }, { value: 'php', label: 'PHP' }] });
            }
            if (req.method === 'GET' && path === '/api/v1/rules') {
                // What a session's hourly fetch gets (SessionRules::for): the same rules, as records.
                const records = [...rules.values()].map((r) => ({ id: r.id, version: version(r), scope: r.stack === '*' ? 'everywhere' : 'stack', stack: r.stack, label: label(r.stack), from: 'yours', team: null, line: line(r), keywords: r.keywords }));
                return send(200, { hash: createHash('sha256').update(JSON.stringify(records)).digest('hex').slice(0, 12), text: '', full_text: '', matched: [], records, rules: records.length, sections: [], team: null });
            }
            if (req.method === 'POST' && path === '/api/v1/rules') {
                if (refused(body)) return send(422, refused(body));
                const there = [...rules.values()].find((r) => r.stack === body.stack && key(r.symptom) === key(body.symptom));
                return there ? send(200, { rule: shown(there) }) : send(201, { rule: shown(put(body.stack, body.symptom, body.avoid)) });
            }
            const rule = rules.get(id);
            if (!rule) return send(404, { error: { code: 'not_found', message: 'Not found.' } });
            if (req.method === 'PUT') {
                if (body.revision !== undefined && body.revision !== null && body.revision !== rule.revision) return send(409, { error: { code: 'conflict', message: 'This rule was edited since you read it.', rule: shown(rule) } });
                if (refused(body)) return send(422, refused(body));
                if (body.symptom !== rule.symptom || body.avoid !== rule.avoid) Object.assign(rule, { symptom: body.symptom, avoid: body.avoid, revision: rule.revision + 1 });
                return send(200, { rule: shown(rule) });
            }
            if (req.method === 'DELETE') {
                rules.delete(id);
                return send(204);
            }
            return send(405, {});
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    return { url: `http://127.0.0.1:${server.address().port}`, rules, seen, state, put, sent: (method) => seen.filter((r) => r.method === method), close: () => server.close() };
}

function signIn(home, site) {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'credentials.json'), JSON.stringify({ [site]: { token: TOKEN, username: 'mara' } }));
}

/** `keepplain serve --stdio` as the app starts it, with $extra in its environment: {ok, fail, close}. */
function start(home, site, extra = {}) {
    const env = { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: site, CLAUDE_CONFIG_DIR: join(home, '..', 'claude'), CODEX_HOME: join(home, '..', 'codex') };
    for (const name of [...APP_REMOVES, 'KEEPPLAIN_TOKEN', 'CLAUDE_PLUGIN_OPTION_TOKEN', 'KEEPPLAIN_RULES']) delete env[name];
    Object.assign(env, extra);
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (text) => {
        const m = JSON.parse(text);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
    });
    let next = 1;
    const send = (method, params) => new Promise((resolve) => {
        const id = next++;
        answers.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
    });

    return {
        /** The result of a request that must succeed. */
        ok: async (method, params) => {
            const answer = await send(method, params);
            assert.equal(answer.error, undefined, `${method}: ${JSON.stringify(answer.error)}`);
            return answer.result;
        },
        /** The error of a request that must be refused. */
        fail: async (method, params) => {
            const answer = await send(method, params);
            assert.ok(answer.error, `${method} was answered: ${JSON.stringify(answer.result)}`);
            return answer.error;
        },
        close: async () => {
            child.stdin.end();
            await once(child, 'exit');
        },
    };
}

/** A git repository on Laravel: where a session of the tests runs. */
function laravelRepository(dir) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({ require: { 'laravel/framework': '^12.0' } }));
    execFileSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' });
    for (const args of [['add', '-A'], ['commit', '-q', '-m', 'start']]) execFileSync('git', ['-C', dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { stdio: 'ignore' });

    return dir;
}

const EVERY = { stack: '*', symptom: 'The agent pushes after every commit.', avoid: 'Stop after the commit and wait to be asked to push' };
const QUEUE = { stack: 'laravel', symptom: 'Queue workers keep running the old code after a deploy', avoid: 'Restart the queue workers through the deploy pipeline' };
const byLine = (list, part) => list.rules.find((r) => r.line.includes(part));

test('written by hand with sync off: nothing is sent, sessions get the rules; turned on later, each goes to the site once and the fetch makes no second record', { timeout: 120_000 }, async () => {
    const root = join(temp, 'first');
    const home = join(root, 'kp');
    const repo = laravelRepository(join(root, 'shop'));
    const site = await fakeSite();
    signIn(home, site.url);
    try {
        // Signed in, "Get my rules from the site" off: by hand only.
        let app = start(home, site.url, { KEEPPLAIN_RULES: '0' });
        const every = (await app.ok('rules.add', EVERY)).rule;
        const queue = (await app.ok('rules.add', QUEUE)).rule;
        assert.deepEqual([every.status, every.from, every.origin, every.site, every.stack, every.label], ['active', 'you', 'hand', null, '*', 'Everywhere']);
        assert.equal(every.line, 'The agent pushes after every commit — Stop after the commit and wait to be asked to push');
        assert.deepEqual([queue.stack, queue.label, queue.editable], ['laravel', 'Laravel', true]);
        const off = await app.ok('rules.sync');
        assert.deepEqual([off.sync.on, off.sync.why, off.rules.length], [false, 'off', 2]);
        assert.ok(off.stacks.some((s) => s.value === 'laravel') && off.stacks[0].value === '*', 'the program\'s own list of stacks');
        assert.equal(site.seen.length, 0, 'nothing went to the site');

        // What is wrong with a rule is said by field, and nothing is kept.
        const bad = await app.fail('rules.add', { stack: 'cobol-on-rails', symptom: 'no', avoid: 'See https://example.com/rules for it' });
        assert.equal(bad.code, -32602);
        assert.deepEqual(Object.keys(bad.data.fields).sort(), ['avoid', 'stack', 'symptom']);
        assert.equal((await app.fail('rules.add', { ...QUEUE, avoid: 'Anything else' })).data.fields.symptom, 'You have this rule on Laravel already.');
        assert.equal((await app.ok('rules.list')).rules.length, 2);
        await app.close();

        // A session in a Laravel repository: the rule for every session at its start, the stack's with the prompt it
        // matters for, by the code that gives sessions their records.
        const atStart = await memoryAtStart({ agent: 'claude-code', session: 'rules-s1', cwd: repo, home });
        assert.ok(atStart.context.includes(every.line), atStart.context);
        assert.ok(!atStart.context.includes(queue.line), 'a stack\'s rule is not said whole at the start');
        assert.equal(await memoryAtPrompt({ agent: 'claude-code', session: 'rules-s1', cwd: repo, prompt: 'rename the settings page', home }), null);
        assert.ok((await memoryAtPrompt({ agent: 'claude-code', session: 'rules-s1', cwd: repo, prompt: 'the queue workers are stuck after the release', home })).includes(queue.line));

        // An agent's shell reads the rules and decides nothing.
        const agent = start(home, site.url, { CLAUDECODE: '1' });
        assert.equal((await agent.ok('rules.list')).rules.length, 2);
        for (const [method, params] of [['rules.add', { stack: '*', symptom: 'The agent asks too often', avoid: 'Decide and go on' }], ['rules.edit', { id: every.id, version: every.version, symptom: 'Anything at all', avoid: 'Do as I say' }], ['rules.remove', { id: every.id, version: every.version }]]) {
            assert.equal((await agent.fail(method, params)).code, -32001, method);
        }
        await agent.close();

        // The switch on: both rules go up, once each, and are the site's rules from then on.
        app = start(home, site.url);
        const on = await app.ok('rules.sync');
        assert.deepEqual([on.sync.on, on.sync.why, on.sync.error, typeof on.sync.synced_at], [true, null, null, 'number']);
        assert.deepEqual(site.sent('POST').map((r) => r.body), [EVERY, QUEUE]);
        assert.deepEqual(on.rules.map((r) => [r.id, r.status, r.origin, r.site.state]), [[every.id, 'active', 'hand', 'synced'], [queue.id, 'active', 'hand', 'synced']]);
        assert.deepEqual(on.rules.map((r) => r.site.id).sort(), [...site.rules.keys()].sort());
        assert.deepEqual(on.stacks.map((s) => s.value), ['*', 'laravel', 'php'], 'the site\'s list of stacks');
        await app.ok('rules.sync');
        assert.equal(site.sent('POST').length, 2, 'a second pass posts nothing');
        await app.close();

        // One more written with the switch off, and the app closed: the hourly fetch of a session's hook sends it, and
        // brings the repository's rules from the site, which are the ones here already.
        // (Not spawnSync: the site answers from this process.)
        app = start(home, site.url, { KEEPPLAIN_RULES: '0' });
        const third = (await app.ok('rules.add', { stack: 'php', symptom: 'Composer is run on the host', avoid: 'Run it in the container' })).rule;
        await app.close();
        assert.equal(site.sent('POST').length, 2);
        const fetch = spawn(process.execPath, [KEEPPLAIN, 'rules-fetch', `--cwd=${repo}`], { cwd: repo, stdio: 'ignore', env: { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_URL: site.url, KEEPPLAIN_NO_UPDATE_CHECK: '1', CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), KEEPPLAIN_TOKEN: '', KEEPPLAIN_RULES: '' } });
        assert.equal((await once(fetch, 'exit'))[0], 0);
        assert.ok(site.seen.some((r) => r.method === 'GET' && r.path === '/api/v1/rules'), 'the fetch asked for the repository\'s rules');
        assert.deepEqual([site.sent('POST').length, site.rules.size], [3, 3], 'the fetch sent the one that waited');
        const db = await openMemory(memoryPath(home));
        try {
            assert.deepEqual(db.query('select id, status, source, site_id is not null as linked from memories order by id').all(), [every, queue, third].map((r) => ({ id: r.id, status: 'active', source: 'person', linked: 1 })), 'no second record of any');
        } finally {
            db.close();
        }
    } finally {
        site.close();
    }
});

test('a rule made on the site waits here, is accepted, and goes to the archive when it is removed there; edits and removals made here reach the site', { timeout: 120_000 }, async () => {
    const home = join(temp, 'second', 'kp');
    const site = await fakeSite();
    signIn(home, site.url);
    const theirs = site.put('php', 'Composer scripts run on every install', 'Pass --no-scripts in CI', ['composer', 'install']);
    const app = start(home, site.url);
    try {
        // From the site: it waits, as the site's rules do, and the person accepts it.
        let list = await app.ok('rules.sync');
        const waiting = byLine(list, 'Composer scripts');
        assert.deepEqual([list.rules.length, waiting.status, waiting.from, waiting.origin, waiting.site.state, waiting.site.id, waiting.symptom, waiting.avoid], [1, 'waiting', 'you', 'site', 'synced', theirs.id, theirs.symptom, theirs.avoid]);
        await app.ok('memory.accept', { id: waiting.id, version: waiting.version });
        assert.equal(byLine(await app.ok('rules.list'), 'Composer scripts').status, 'active');

        // Written here with sync on: on the site at once.
        const mine = (await app.ok('rules.add', EVERY)).rule;
        assert.equal(mine.site.state, 'synced');
        assert.deepEqual([...site.rules.values()].map((r) => r.symptom).sort(), [theirs.symptom, EVERY.symptom].sort());

        // Rewritten here: put there, with the revision the site gave.
        const edited = (await app.ok('rules.edit', { id: mine.id, version: mine.version, symptom: EVERY.symptom, avoid: 'Commit, then stop: pushing is asked for' })).rule;
        assert.deepEqual([edited.version, edited.site.state, edited.avoid], [mine.version + 1, 'synced', 'Commit, then stop: pushing is asked for']);
        assert.deepEqual(site.sent('PUT').map((r) => [r.path, r.body.revision]), [[`/api/v1/rules/${mine.site.id}`, 1]]);
        assert.deepEqual([site.rules.get(mine.site.id).avoid, site.rules.get(mine.site.id).revision], ['Commit, then stop: pushing is asked for', 2]);
        assert.equal((await app.fail('rules.edit', { id: mine.id, version: mine.version, symptom: EVERY.symptom, avoid: 'An edit of what was shown before' })).code, -32003, 'a stale version is refused');

        // Removed here: gone from the site; restored, it is a new rule there at the next pass.
        assert.deepEqual(await app.ok('rules.remove', { id: mine.id, version: edited.version }), { removed: true, id: mine.id });
        assert.deepEqual([site.sent('DELETE').length, site.rules.has(mine.site.id), (await app.ok('rules.list')).rules.length], [1, false, 1]);
        await app.ok('memory.restore', { id: mine.id });
        list = await app.ok('rules.sync');
        const back = list.rules.find((r) => r.id === mine.id);
        assert.deepEqual([back.status, back.site.state, back.site.id !== mine.site.id, site.rules.get(back.site.id)?.avoid], ['active', 'synced', true, 'Commit, then stop: pushing is asked for']);

        // Removed on the site: archived here, with why, and restorable.
        site.rules.delete(theirs.id);
        list = await app.ok('rules.sync');
        assert.deepEqual(list.rules.map((r) => r.id), [mine.id]);
        const gone = await app.ok('memory.get', { id: waiting.id });
        assert.deepEqual([gone.status, gone.archive_reason, gone.site_id], ['archived', 'removed on the site', null]);
        assert.equal(site.sent('POST').length, 2, 'the rule written here and its return, nothing else');
    } finally {
        await app.close();
        site.close();
    }
});

test('edited on both sides, the site\'s text comes as a replacement to accept; a text the site refuses and a site that does not answer leave the rule in force here', { timeout: 120_000 }, async () => {
    const home = join(temp, 'third', 'kp');
    const site = await fakeSite();
    signIn(home, site.url);
    const app = start(home, site.url);
    try {
        // 409: the rule was edited on the site since this computer read it.
        const rule = (await app.ok('rules.add', EVERY)).rule;
        Object.assign(site.rules.get(rule.site.id), { avoid: 'Ask before every push', revision: 2 });
        const kept = (await app.ok('rules.edit', { id: rule.id, version: rule.version, symptom: EVERY.symptom, avoid: 'Never push at all' })).rule;
        assert.deepEqual([kept.status, kept.avoid, kept.site.state], ['active', 'Never push at all', 'synced'], 'the edit made here stays in force and is not sent again');
        assert.equal(site.rules.get(rule.site.id).avoid, 'Ask before every push', 'the site keeps its text');
        let list = await app.ok('rules.list');
        const offered = list.rules.find((r) => r.replaces === rule.id);
        assert.deepEqual([list.rules.length, offered.status, offered.avoid, offered.origin], [2, 'waiting', 'Ask before every push', 'site']);
        await app.ok('rules.sync');
        assert.equal(site.sent('PUT').length, 1, 'the dropped edit is not put again');
        await app.ok('memory.accept', { id: offered.id, version: offered.version });
        list = await app.ok('rules.sync');
        assert.deepEqual(list.rules.map((r) => [r.id, r.status, r.avoid]), [[offered.id, 'active', 'Ask before every push']]);

        // 422: the site does not take the text. The rule is in force here, marked, and not sent again until edited.
        const posts = site.sent('POST').length;
        const refused = (await app.ok('rules.add', { stack: 'php', symptom: 'The agent reaches for sudo when a command fails', avoid: 'Read the error and fix the cause' })).rule;
        assert.deepEqual([refused.status, refused.site.id, refused.site.state], ['active', null, 'refused']);
        assert.match(refused.site.reason, /must not be told/);
        await app.ok('rules.sync');
        assert.equal(site.sent('POST').length, posts + 1, 'not retried');
        const fixed = (await app.ok('rules.edit', { id: refused.id, version: refused.version, symptom: 'The agent reaches for root when a command fails', avoid: 'Read the error and fix the cause' })).rule;
        assert.deepEqual([fixed.site.state, site.sent('POST').length], ['synced', posts + 2], 'edited, it is sent again');

        // No answer: the rule is kept and works; the failure is told, and the next pass sends it, once.
        site.state.down = true;
        const offline = (await app.ok('rules.add', QUEUE)).rule;
        assert.deepEqual([offline.status, offline.site], ['active', null]);
        list = await app.ok('rules.sync');
        assert.equal(list.sync.error.kind, 'offline');
        assert.ok(list.sync.synced_at > 0, 'when it last went through is kept');
        site.state.down = false;
        site.state.status = 503;
        assert.equal((await app.ok('rules.sync')).sync.error.kind, 'server');
        site.state.status = null;
        const tried = site.sent('POST').length;
        list = await app.ok('rules.sync');
        assert.deepEqual([list.sync.error, list.rules.find((r) => r.id === offline.id).site.state], [null, 'synced']);
        await app.ok('rules.sync');
        assert.equal(site.sent('POST').length, tried + 1, 'posted once when the site is back');
        assert.equal([...site.rules.values()].filter((r) => r.symptom === QUEUE.symptom).length, 1);
    } finally {
        await app.close();
        site.close();
    }
});
