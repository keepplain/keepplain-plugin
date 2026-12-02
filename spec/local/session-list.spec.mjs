// What the app's Sessions list asks of sessions.list (serve.mjs): the order it is sorted by (the latest activity, the
// start, the person's prompts; a tree by its top session's key), a query over the titles in any case of any letters with
// how many it found, and each session's first telling line of the person's first prompt, its changed files and its tokens.
// Made-up Claude Code sessions, real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { Database } from 'bun:sqlite';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath } from '../../scripts/local/store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-session-list-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const work = join(temp, 'work');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

const H = 3_600_000;
const T0 = Date.now() - 24 * H;
const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map((x) => `5e550000-0000-4000-8000-00000000000${x}`);
/** D's first prompt: one line longer than a title takes. */
const NOTES = 'Write the release notes for the login fix, every change with its pull request and who made it, and a line for each migration';
const USAGE = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 };

/** A Claude Code session: its prompts at their times, each answered; calls after the first. */
function session(id, prompts, calls = []) {
    const dir = join(claude, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [];
    let n = 0;
    prompts.forEach(([at, text], k) => {
        const base = (dt) => ({ sessionId: id, cwd: work, uuid: `${id}-${n++}`, timestamp: new Date(at + dt).toISOString() });
        lines.push({ ...base(0), type: 'user', message: { role: 'user', content: text } });
        lines.push({ ...base(1000), type: 'assistant', message: { id: `${id}-m${k}`, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'On it.' }], usage: USAGE } });
        if (k === 0) {
            for (const file of calls) {
                const use = `${id}-tool-${n}`;
                lines.push({ ...base(2000), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: 'Write', input: { file_path: join(work, file), content: 'x\n' } }] } });
                lines.push({ ...base(3000), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: 'File created successfully' }] }, toolUseResult: { type: 'create', filePath: join(work, file), content: 'x\n', structuredPatch: [], originalFile: null } });
            }
        }
    });
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/** `keepplain serve --stdio` over the test's home: ok(method, params) its answer, close() it. */
function serve() {
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
    });
    let next = 1;
    return {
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
}

let app;
const ready = (async () => {
    mkdirSync(work, { recursive: true });
    // A repository: its folder is the sessions' project.
    execFileSync('git', ['init', '-q'], { cwd: work });
    // A: begun first, three prompts, two files written (one twice); its last activity an hour in.
    session(A, [[T0, 'Fix the login page redirect please'], [T0 + 0.5 * H, 'And the logout one too'], [T0 + H, 'Thanks, now the tests']], ['a.ts', 'b.ts', 'a.ts']);
    // B: begun at two hours, one prompt that says nothing.
    session(B, [[T0 + 2 * H, 'Давай']]);
    // C: begun at half an hour, its last activity at five; its first prompt says something only on its last line.
    session(C, [[T0 + 0.5 * H, '[Image #1] [Pasted text +3 lines]\n/clear the context\nok\nhttps://example.com/x\nМоя страница входа ломается на редиректе'], [T0 + 5 * H, 'Ещё раз проверь']]);
    // D: started by A (the link set below), the latest activity of all.
    session(D, [[T0 + 6 * H, NOTES]]);
    // E: begun before all, by another session's message; nothing since.
    session(E, [[T0 - H, '<cross-session-message from="local_p" from-name="Planner">Проверь вход ещё раз</cross-session-message>']]);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    await indexAll({ home, env });
    const db = new Database(dbPath(home));
    db.query("update sessions set parent = ?, parent_kind = 'session', root = ? where id = ?").run(A, A, D);
    db.close();
    app = serve();
})();
// The server closed before its folder goes: Windows does not remove a file a process holds.
after(async () => {
    await ready.catch(() => {});
    await app?.close();
    rmSync(temp, { recursive: true, force: true });
});

const ids = (answer) => answer.sessions.map((s) => s.id);

test('sessions.list sorted by the latest activity, the start or the prompts; a tree by its top session\'s own key', { timeout: 120_000 }, async () => {
    await ready;
    assert.deepEqual(ids(await app.ok('sessions.list')), [D, C, B, A, E]);
    assert.deepEqual(ids(await app.ok('sessions.list', { sort: 'started' })), [D, B, C, A, E]);
    assert.deepEqual(ids(await app.ok('sessions.list', { sort: 'prompts' })), [A, C, D, B, E]);
    // A's tree holds D, the newest of all: it comes by A's own activity, after C and B.
    assert.deepEqual(ids(await app.ok('sessions.list', { tree: true })), [C, B, A, E]);
    assert.deepEqual(ids(await app.ok('sessions.list', { tree: true, sort: 'started' })), [B, C, A, E]);
});

test('sessions.list query: any case of any letters in the titles the list shows; found of total', { timeout: 120_000 }, async () => {
    await ready;
    const ru = await app.ok('sessions.list', { query: 'ВХОДА' });
    assert.deepEqual([ids(ru), ru.found, ru.total], [[C], 1, 5]);
    // The case of the title's own letters too: it says "Моя".
    assert.deepEqual(ids(await app.ok('sessions.list', { query: 'моя СТРАНИЦА' })), [C]);
    const en = await app.ok('sessions.list', { query: 'LOGIN', sort: 'started' });
    assert.deepEqual([ids(en), en.found], [[D, A], 2]);
    // The project's folder: every session ran in it, no title says it.
    const folder = await app.ok('sessions.list', { query: temp.split(/[\\/]/).pop().toUpperCase() });
    assert.equal(folder.found, 5);
    await assert.rejects(app.ok('sessions.list', { query: 'x'.repeat(201) }), /-32602/);
});

test('each session: the first line of the person\'s first prompt that says something, its changed files, its tokens', { timeout: 120_000 }, async () => {
    await ready;
    const by = Object.fromEntries((await app.ok('sessions.list')).sessions.map((s) => [s.id, s]));
    assert.deepEqual([by[A].first_prompt_title, by[B].first_prompt_title, by[C].first_prompt_title], ['Fix the login page redirect please', null, 'Моя страница входа ломается на редиректе']);
    // None for a session another one began: by its message (E), or started by it (D, linked to A: its first prompt is
    // A's brief; changed 2.12.2026, the program's re-check, finding 10). Cut at 120 for the person's own (below).
    assert.deepEqual([by[D].first_prompt_title, by[E].first_prompt_title], [null, null]);
    assert.deepEqual([by[A].files_changed, by[C].files_changed], [2, 0]);
    const per = USAGE.input_tokens + USAGE.output_tokens + USAGE.cache_read_input_tokens + USAGE.cache_creation_input_tokens;
    assert.deepEqual([by[A].tokens, by[B].tokens], [3 * per, per]);
});

test('an index without its index for speed: a run holding the base is not waited for, and it is made once the base is free', { timeout: 120_000 }, async () => {
    await ready;
    const has = () => {
        const db = new Database(dbPath(home), { readonly: true });
        const found = Boolean(db.query("select 1 from sqlite_master where name = 'changes_files'").get());
        db.close();
        return found;
    };
    const db = new Database(dbPath(home));
    db.exec('pragma busy_timeout = 5000; drop index if exists changes_files');
    db.close();
    // Another process writing, as an index run does, until told to stop.
    const holder = spawn(process.execPath, ['-e', `const { Database } = require('bun:sqlite'); const db = new Database(${JSON.stringify(dbPath(home))}); db.exec('begin exclusive'); console.log('held'); process.stdin.on('end', () => { db.exec('rollback'); db.close(); }); process.stdin.resume();`], { stdio: ['pipe', 'pipe', 'inherit'] });
    await once(holder.stdout, 'data');
    const other = serve();
    try {
        const t0 = Date.now();
        assert.equal((await other.ok('sessions.list')).sessions.length, 5);
        assert.ok(Date.now() - t0 < 4000, `answered in ${Date.now() - t0} ms, not after the base's wait`);
        assert.equal(has(), false);
        holder.stdin.end();
        await once(holder, 'exit');
        await other.ok('sessions.list');
        assert.equal(has(), true, 'made by the same server once the base was free');
    } finally {
        if (holder.exitCode === null) holder.kill();
        await other.close();
    }
});
