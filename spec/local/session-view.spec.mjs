// What the app's session screen and Statistics ask of serve (serve.mjs): a search inside one session, its calls with
// their results and the failed ones, the person's prompts whole, its changes with their diffs, the files outside its
// folders beside sessions.files, and in stats.usage the cost of each kind of token and the sessions of each day.
// Made-up Claude Code sessions, real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { indexAll } from '../../scripts/local/index.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-session-view-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const work = join(temp, 'work');
const elsewhere = join(temp, 'elsewhere');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

const H = 3_600_000;
// Two days in UTC: the days of stats.usage are asked in UTC.
const DAY1 = Date.UTC(2026, 9, 10, 9);
const DAY2 = Date.UTC(2026, 9, 11, 9);
const [E, F, G, K] = ['e', 'f', '1', '2'].map((x) => `5e550000-0000-4000-8000-00000000000${x}`);
// A call's tokens: of its cache written, 50 for five minutes, 100 for an hour, 50 for a time it did not say.
const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, cache_creation: { ephemeral_5m_input_tokens: 50, ephemeral_1h_input_tokens: 100 } };

/** A Claude Code session of $lines made by $make(base, n): each line's id, time and folder given by base(at). */
function session(id, make) {
    const dir = join(claude, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    let n = 0;
    const base = (at) => ({ sessionId: id, cwd: work, uuid: `${id}-${n++}`, timestamp: new Date(at).toISOString() });
    const lines = make(base);
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

    return lines;
}
const prompt = (base, at, text) => ({ ...base(at), type: 'user', message: { role: 'user', content: text } });
const reply = (base, at, text, model = 'claude-opus-5-5') => ({ ...base(at), type: 'assistant', message: { id: `m-${at}`, role: 'assistant', model, content: [{ type: 'text', text }], usage: USAGE } });
/** A reply with no tokens counted: the sessions it is in stay out of stats.usage. */
const said = (base, at, text) => ({ ...base(at), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const call = (base, at, use, name, input) => ({ ...base(at), type: 'assistant', message: { id: `c-${at}`, role: 'assistant', content: [{ type: 'tool_use', id: use, name, input }] } });
const result = (base, at, use, content, { error = false, write = null } = {}) => ({
    ...base(at), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content, ...(error ? { is_error: true } : {}) }] },
    ...(write ? { toolUseResult: { type: 'create', filePath: write.file, content: write.content, structuredPatch: [], originalFile: null } } : {}),
});

let app;
const ready = (async () => {
    mkdirSync(work, { recursive: true });
    mkdirSync(elsewhere, { recursive: true });
    const inWork = join(work, 'login.ts');
    const outside = join(elsewhere, 'notes.md');
    session(E, (b) => [
        prompt(b, DAY1, 'Почини вход\nредирект ломается после ЛОГИНА\nи проверь тесты'),
        reply(b, DAY1 + 1000, 'Смотрю.'),
        // Two calls at once, then their results in the same order; the second fails.
        call(b, DAY1 + 2000, 'u1', 'Bash', { command: 'npm test -- login', description: 'Run the login tests' }),
        call(b, DAY1 + 2100, 'u2', 'Bash', { command: 'git status --short' }),
        result(b, DAY1 + 3000, 'u1', '12 passing'),
        result(b, DAY1 + 3100, 'u2', 'fatal: not a git repository', { error: true }),
        call(b, DAY1 + 4000, 'u3', 'Write', { file_path: inWork, content: 'export const login = 1;\nexport const redirect = 2;\n' }),
        result(b, DAY1 + 4100, 'u3', 'File created successfully', { write: { file: inWork, content: 'export const login = 1;\nexport const redirect = 2;\n' } }),
        call(b, DAY1 + 5000, 'u4', 'Write', { file_path: outside, content: 'Логин: заметки\n' }),
        result(b, DAY1 + 5100, 'u4', 'File created successfully', { write: { file: outside, content: 'Логин: заметки\n' } }),
        // Another session's message: not a prompt of the person's.
        prompt(b, DAY1 + 6000, '<cross-session-message from="local_p" from-name="Planner">Проверь логин ещё раз</cross-session-message>'),
        prompt(b, DAY1 + H, 'Теперь выход'),
        reply(b, DAY1 + H + 1000, 'Готово.'),
    ]);
    // F: a day later too, and a model with no price.
    session(F, (b) => [prompt(b, DAY1 + 2 * H, 'Hello there'), reply(b, DAY1 + 2 * H + 1000, 'Hi.'), prompt(b, DAY2, 'Again please'), reply(b, DAY2 + 1000, 'Hi.', 'acme-zeta-1')]);
    // G, then K: an edit of G's second prompt in the Claude app. K starts with a copy of G's lines before it, and G's
    // lines after them are the version the edit went back on (rewound in K). K writes the env file: its diff withheld.
    const envFile = join(work, '.env');
    const g = session(G, (b) => [prompt(b, DAY1 + 3 * H, 'Опиши деплой'), said(b, DAY1 + 3 * H + 1000, 'Описал.'), prompt(b, DAY1 + 3 * H + 2000, 'Добавь раздел про rsync'), said(b, DAY1 + 3 * H + 3000, 'Добавил раздел про rsync.')]);
    session(K, (b) => [
        ...g.slice(0, 2),
        prompt(b, DAY1 + 4 * H, 'Добавь раздел про Docker'),
        call(b, DAY1 + 4 * H + 1000, 'k1', 'Write', { file_path: envFile, content: 'DB_PASSWORD=Hunter2-not-shown\n' }),
        result(b, DAY1 + 4 * H + 1100, 'k1', 'File created successfully', { write: { file: envFile, content: 'DB_PASSWORD=Hunter2-not-shown\n' } }),
        // Two calls at once, answered as they finished: the Read made second first, then the Bash, which failed.
        call(b, DAY1 + 4 * H + 1200, 'k2', 'Bash', { command: 'npm run deploy' }),
        call(b, DAY1 + 4 * H + 1201, 'k3', 'Read', { file_path: join(work, 'deploy.md') }),
        result(b, DAY1 + 4 * H + 1300, 'k3', '1→How to deploy'),
        result(b, DAY1 + 4 * H + 1400, 'k2', 'deploy: permission denied', { error: true }),
        said(b, DAY1 + 4 * H + 2000, 'Добавил раздел про Docker.'),
    ]);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    await indexAll({ home, env });
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
    });
    let next = 1;
    app = {
        ok: (method, params = {}) => new Promise((resolve, reject) => {
            const id = next++;
            answers.set(id, (m) => (m.error ? reject(new Error(`${method}: ${JSON.stringify(m.error)}`)) : resolve(m.result)));
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        }),
        close: async () => {
            child.stdin.end();
            await once(child, 'exit');
        },
    };
})();
// The server closed before its folder goes: Windows does not remove a file a process holds.
after(async () => {
    await ready.catch(() => {});
    await app?.close();
    rmSync(temp, { recursive: true, force: true });
});

test('sessions.find: any case of any letters in every kind of turn, where each is, the match marked, by pages', { timeout: 120_000 }, async () => {
    await ready;
    const all = await app.ok('sessions.find', { id: E, query: 'логин' });
    assert.deepEqual(all.items.map((x) => x.in), ['prompt', 'call', 'output', 'message']);
    assert.equal(all.total, 4);
    for (const x of all.items) assert.equal(x.excerpt.slice(...x.mark).toLowerCase(), 'логин');
    const first = await app.ok('sessions.find', { id: E, query: 'ЛОГИН', limit: 1 });
    assert.deepEqual([first.items.length, first.total], [1, 4]);
    const rest = await app.ok('sessions.find', { id: E, query: 'ЛОГИН', cursor: first.next_cursor });
    assert.deepEqual(rest.items.map((x) => x.cursor), all.items.slice(1).map((x) => x.cursor));
});

test('sessions.calls: each call with its own result, calls made at once too; the failed ones alone', { timeout: 120_000 }, async () => {
    await ready;
    const all = await app.ok('sessions.calls', { id: E });
    assert.deepEqual([all.calls, all.failed], [4, 1]);
    assert.deepEqual(all.items.slice(0, 2).map((x) => [x.summary, x.failed, x.output_head]), [['npm test -- login', false, '12 passing'], ['git status --short', true, 'fatal: not a git repository']]);
    assert.ok(all.items[2].summary.endsWith('login.ts'), all.items[2].summary);
    const failed = await app.ok('sessions.calls', { id: E, failed: true });
    assert.deepEqual(failed.items.map((x) => x.summary), ['git status --short']);
});

test('sessions.turns kind prompt: the person\'s prompts alone, whole, numbered', { timeout: 120_000 }, async () => {
    await ready;
    const a = await app.ok('sessions.turns', { id: E, kind: 'prompt', limit: 1 });
    assert.deepEqual(a.turns.map((t) => [t.prompt, t.text]), [[1, 'Почини вход\nредирект ломается после ЛОГИНА\nи проверь тесты']]);
    const b = await app.ok('sessions.turns', { id: E, kind: 'prompt', cursor: a.next_cursor });
    assert.deepEqual([b.total, b.turns.map((t) => [t.prompt, t.text]), b.next_cursor], [2, [[2, 'Теперь выход']], null]);
});

test('sessions.changes with each diff; sessions.files with the files outside the folders: the head\'s count from one answer', { timeout: 120_000 }, async () => {
    await ready;
    const { changes, total } = await app.ok('sessions.changes', { id: E });
    assert.equal(total, 2);
    assert.equal(changes[0].path, 'login.ts');
    assert.match(changes[0].diff, /\+export const redirect = 2;/);
    assert.equal(changes[1].outside, true);
    assert.match(changes[1].diff, /\+Логин: заметки/);
    const files = await app.ok('sessions.files', { id: E });
    assert.deepEqual([files.files.map((f) => f.path), files.outside.length], [['login.ts'], 1]);
    const { stats } = await app.ok('sessions.get', { id: E });
    assert.equal(files.files.length + files.outside.length, stats.files);
});

test('a file that may hold secrets: no diff, the reason, its content in no answer; what an edit went back on is found as such', { timeout: 120_000 }, async () => {
    await ready;
    const changes = await app.ok('sessions.changes', { id: K });
    assert.deepEqual(changes.changes.map((c) => [c.path, c.diff, c.withheld]), [['.env', null, 'sensitive']]);
    for (const answer of [changes, await app.ok('sessions.find', { id: K, query: 'DB_PASSWORD' }), await app.ok('sessions.calls', { id: K })]) assert.doesNotMatch(JSON.stringify(answer), /Hunter2/);
    // G's lines after the copy are K's start, marked: the version the edit went back on.
    const old = await app.ok('sessions.find', { id: K, query: 'RSYNC' });
    assert.deepEqual(old.items.map((x) => [x.in, x.rewound]), [['prompt', true], ['reply', true]]);
    // Each call with its own result, by the call's id: the failure is the Bash's, the Read's output is the Read's.
    const calls = await app.ok('sessions.calls', { id: K });
    assert.deepEqual(calls.items.slice(1).map((x) => [x.tool, x.failed, x.output_head]), [['Bash', true, 'deploy: permission denied'], ['Read', false, '1→How to deploy']]);
    assert.deepEqual((await app.ok('sessions.calls', { id: K, failed: true })).items.map((x) => x.summary), ['npm run deploy']);
    const own = await app.ok('sessions.find', { id: K, query: 'docker' });
    assert.ok(own.items.length && own.items.every((x) => !x.rewound), JSON.stringify(own.items));
});

test('stats.usage: each kind of token with its cost, adding up to the whole; the sessions of each day', { timeout: 120_000 }, async () => {
    await ready;
    const u = await app.ok('stats.usage', { tz: 'UTC' });
    // The model's answers: two of E's, two of F's (the last one's model with no price).
    const calls = 4;
    const tokens = Object.fromEntries(u.kinds.map((k) => [k.kind, k.tokens]));
    assert.deepEqual(tokens, { input: 100 * calls, cache_write_5m: 50 * calls, cache_write_1h: 100 * calls, cache_write_unknown: 50 * calls, cache_read: 1000 * calls, output: 50 * calls });
    assert.equal(u.kinds.reduce((n, k) => n + k.tokens, 0), u.total.tokens);
    // The model with no price: its tokens counted, not its cost; the kinds' cost is the whole's.
    assert.ok(u.total.unpriced > 0);
    assert.ok(Math.abs(u.kinds.reduce((n, k) => n + k.usd, 0) - u.total.usd) < 1e-5, JSON.stringify(u.kinds));
    // Written for an hour costs more than for five minutes, the same tokens of it priced as written for five.
    const usd = Object.fromEntries(u.kinds.map((k) => [k.kind, k.usd]));
    assert.ok(usd.cache_write_1h > 2 * usd.cache_write_5m);
    assert.equal(usd.cache_write_unknown, usd.cache_write_5m);
    assert.deepEqual(u.days.map((d) => [d.date, d.sessions]), [['2026-10-10', 2], ['2026-10-11', 1]]);
});
