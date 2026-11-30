// A store a newer version of KeepPlain wrote (local.db, tree.db): this program neither empties it nor writes into it,
// and says so (store.mjs, NewerStore; serve -32008, index.status newer; the agents' hooks skip their runs quietly, the
// terminal tells the person to update). A run that a newer version's update overtakes stops at its next session. The
// memory, whose schema only grows, is used as it is. The newer version is played by its stores' schema number, which
// is what this program reads them by. Made-up Claude Code sessions, real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { Database } from 'bun:sqlite';
import { indexAll } from '../../scripts/local/index.mjs';
import { memoryPath, openMemory } from '../../scripts/local/memory-store.mjs';
import { dbPath, SCHEMA } from '../../scripts/local/store.mjs';
import { openTree, TREE_SCHEMA, treePath } from '../../scripts/local/tree-store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-newer-store-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const work = join(temp, 'work');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

const T0 = Date.parse('2026-11-20T09:00:00Z');
const H = 3_600_000;
const id = (k) => `feed0000-0000-4000-8000-0000000000${String(k).padStart(2, '0')}`;
const sessionFile = (sid) => join(claude, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'), `${sid}.jsonl`);

/** A Claude Code session: a prompt and an answer at $at. */
function session(sid, at, prompt) {
    mkdirSync(dirname(sessionFile(sid)), { recursive: true });
    const lines = [
        { sessionId: sid, cwd: work, uuid: `${sid}-0`, timestamp: new Date(at).toISOString(), type: 'user', message: { role: 'user', content: prompt } },
        { sessionId: sid, cwd: work, uuid: `${sid}-1`, timestamp: new Date(at + 1000).toISOString(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
    ];
    writeFileSync(sessionFile(sid), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/** A store's schema and its counts, read without writing. */
function look(file, counts) {
    const db = new Database(file, { readonly: true });
    try {
        return { schema: db.query('pragma user_version').get().user_version, ...Object.fromEntries(counts.map((t) => [t, db.query(`select count(*) as n from ${t}`).get().n])) };
    } finally {
        db.close();
    }
}
/** Sets a store's schema number, as a newer (or this) version would have it. */
function schema(file, n) {
    const db = new Database(file);
    try {
        db.exec(`pragma user_version = ${n}`);
    } finally {
        db.close();
    }
}

const ready = (async () => {
    mkdirSync(work, { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    for (let k = 1; k <= 3; k++) session(id(k), T0 + k * H, `Write the report of part ${k} please`);
    await indexAll({ home, env, now: T0 + 5 * H });
    // A record of the memory, for the memory to be shown working beside a newer index.
    const memory = await openMemory(memoryPath(home));
    memory.close();
})();
after(() => rmSync(temp, { recursive: true, force: true }));

function serve() {
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
    });
    let next = 1;
    const send = (method, params = {}) => new Promise((resolve) => {
        const n = next++;
        answers.set(n, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
    });
    return { send, close: async () => { child.stdin.end(); await once(child, 'exit'); } };
}

const cli = (args) => spawnSync(process.execPath, [KEEPPLAIN, ...args], { env, encoding: 'utf8', timeout: 60_000 });
const NEWER = /written by a newer version of KeepPlain/;

test('a newer version\'s index: no run of this one reads into it or empties it, a rebuild neither; the hook ends quietly, the terminal says update', { timeout: 120_000 }, async () => {
    await ready;
    schema(dbPath(home), SCHEMA + 1);
    try {
        const before = look(dbPath(home), ['sessions', 'changes', 'index_meta']);
        session(id(4), T0 + 6 * H, 'Write the report of part four please');
        const want = { newer: { store: 'local.db', schema: SCHEMA + 1, reads: SCHEMA } };
        assert.deepEqual(await indexAll({ home, env, sessions: [{ agent: 'claude-code', id: id(4), path: sessionFile(id(4)) }] }), want);
        assert.deepEqual(await indexAll({ home, env }), want);
        assert.deepEqual(await indexAll({ home, env, rebuild: true }), want);
        // An agent's hook: exit 0, said in its own output only.
        const hook = cli(['index', `--session=${id(4)}`, '--agent=claude-code']);
        assert.deepEqual([hook.status, NEWER.test(hook.stdout)], [0, true], hook.stdout + hook.stderr);
        // The person at the terminal: told to update, a failure.
        const run = cli(['index']);
        assert.notEqual(run.status, 0);
        assert.match(run.stdout + run.stderr, /Update KeepPlain/);
        const status = cli(['index', 'status']);
        assert.deepEqual([status.status, NEWER.test(status.stdout)], [0, true], status.stdout + status.stderr);
        assert.deepEqual(look(dbPath(home), ['sessions', 'changes', 'index_meta']), before);
    } finally {
        schema(dbPath(home), SCHEMA);
    }
});

test('the app\'s server beside a newer version\'s index: -32008 for what reads or writes it, index.status says newer, the memory and storage.usage go on', { timeout: 120_000 }, async () => {
    await ready;
    schema(dbPath(home), SCHEMA + 1);
    const app = serve();
    try {
        const before = look(dbPath(home), ['sessions', 'changes', 'index_meta']);
        const status = (await app.send('index.status')).result;
        assert.deepEqual([status.built, status.newer], [false, { store: 'local.db', schema: SCHEMA + 1, reads: SCHEMA }]);
        for (const [method, params] of [['sessions.list', {}], ['index.run', {}], ['index.run', { rebuild: true }], ['storage.clear', { parts: ['index'] }]]) {
            const a = await app.send(method, params);
            assert.deepEqual([a.error?.code, a.error?.data?.store], [-32008, 'local.db'], `${method}: ${JSON.stringify(a)}`);
        }
        assert.equal((await app.send('memory.list')).error, undefined);
        assert.equal((await app.send('storage.usage')).error, undefined);
        assert.deepEqual(look(dbPath(home), ['sessions', 'changes', 'index_meta']), before);
    } finally {
        await app.close();
        schema(dbPath(home), SCHEMA);
    }
});

test('a newer version\'s tree.db: not brought down to this schema nor written; the index run skips; read, it is read', { timeout: 120_000 }, async () => {
    await ready;
    schema(treePath(home), TREE_SCHEMA + 1);
    try {
        const before = look(treePath(home), ['sessions', 'intervals']);
        assert.deepEqual(await indexAll({ home, env }), { newer: { store: 'tree.db', schema: TREE_SCHEMA + 1, reads: TREE_SCHEMA } });
        await assert.rejects(openTree(home), (e) => e.code === 'newer_store' && e.store === 'tree.db');
        const readonly = await openTree(home, { readonly: true });
        readonly.close();
        assert.deepEqual(look(treePath(home), ['sessions', 'intervals']), before);
    } finally {
        schema(treePath(home), TREE_SCHEMA);
    }
});

test('a run a newer version\'s update overtakes: it stops at its next session, nothing more written, its end neither', { timeout: 120_000 }, async () => {
    await ready;
    for (let k = 5; k <= 7; k++) session(id(k), T0 + (2 + k) * H, `Write the report of part ${k} again`);
    const before = look(dbPath(home), ['sessions']);
    // After the first session read, the newer version takes the index (its schema raised under this run).
    let taken = false;
    const onSession = () => {
        if (taken) return;
        taken = true;
        schema(dbPath(home), SCHEMA + 1);
    };
    try {
        await assert.rejects(indexAll({ home, env, onSession, sessions: [5, 6, 7].map((k) => ({ agent: 'claude-code', id: id(k), path: sessionFile(id(k)) })) }), (e) => e.code === 'newer_store');
        assert.deepEqual(look(dbPath(home), ['sessions']), { schema: SCHEMA + 1, sessions: before.sessions + 1 });
    } finally {
        schema(dbPath(home), SCHEMA);
    }
    // Taken after its last session: its end (the grouping, the links, the notes) is not written into it either.
    session(id(8), T0 + 11 * H, 'Write the report of part eight please');
    try {
        await assert.rejects(indexAll({ home, env, onSession: () => schema(dbPath(home), SCHEMA + 1), sessions: [{ agent: 'claude-code', id: id(8), path: sessionFile(id(8)) }] }), (e) => e.code === 'newer_store');
    } finally {
        schema(dbPath(home), SCHEMA);
    }
});

test('two programs of two schemas on one home, in turns and at once: the older one never empties the newer\'s index; forward, the newer brings the older\'s up', { timeout: 240_000 }, async () => {
    await ready;
    // The older version: this program, its index's schema one back (as the next release will be to this one).
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const older = join(temp, 'older');
    cpSync(join(root, 'scripts'), join(older, 'scripts'), { recursive: true });
    cpSync(join(root, '.claude-plugin'), join(older, '.claude-plugin'), { recursive: true });
    const store = join(older, 'scripts', 'local', 'store.mjs');
    writeFileSync(store, readFileSync(store, 'utf8').replace(`export const SCHEMA = ${SCHEMA};`, `export const SCHEMA = ${SCHEMA - 1};`));
    const OLD = join(older, 'scripts', 'keepplain.mjs');
    const run = (program, args) => new Promise((resolve) => {
        const child = spawn(process.execPath, [program, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        child.on('exit', (code) => resolve({ code, out }));
    });
    // In turns: the older one is told, the index stays.
    const before = look(dbPath(home), ['sessions', 'changes']);
    const told = await run(OLD, ['index']);
    assert.deepEqual([told.code !== 0, NEWER.test(told.out)], [true, true], told.out);
    assert.equal((await run(OLD, ['index', `--session=${id(1)}`, '--agent=claude-code'])).code, 0);
    assert.deepEqual(look(dbPath(home), ['sessions', 'changes']), before);
    // At once: this one reads a new session, the older one's hook and run beside it.
    session(id(9), T0 + 12 * H, 'Write the report of part nine please');
    const [now, hook, plain] = await Promise.all([run(KEEPPLAIN, ['index', '--wait=30']), run(OLD, ['index', `--session=${id(9)}`, '--agent=claude-code']), run(OLD, ['index'])]);
    assert.deepEqual([now.code, hook.code, plain.code !== 0], [0, 0, true], `${now.out}\n${hook.out}\n${plain.out}`);
    // Every session on the disk read by this one (those the tests before left too).
    const onDisk = readdirSync(dirname(sessionFile(id(1)))).length;
    assert.deepEqual(look(dbPath(home), ['sessions']), { schema: SCHEMA, sessions: onDisk });
    // Forward: the older one's index (its schema) is its own to read; this one brings it up to its schema and reads it again.
    schema(dbPath(home), SCHEMA - 1);
    assert.equal((await run(OLD, ['index'])).code, 0);
    assert.equal(look(dbPath(home), []).schema, SCHEMA - 1);
    const forward = await run(KEEPPLAIN, ['index']);
    assert.equal(forward.code, 0, forward.out);
    assert.deepEqual(look(dbPath(home), ['sessions']), { schema: SCHEMA, sessions: onDisk });
    assert.match((await run(OLD, ['index'])).out, NEWER);
});

test('the index an update emptied while another run went: once that run is over, the app\'s server reads it again itself', { timeout: 240_000 }, async () => {
    await ready;
    // Another run going (an older version's, about to stop at the update): a process the state file names.
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'ignore' });
    writeFileSync(join(home, 'index-state.json'), JSON.stringify({ status: 'running', pid: other.pid, scope: 'all', rebuild: false, started_at: Date.now(), total: 10, done: 1, indexed: 1, failed: 0 }));
    // The update: an index of the schema before, brought up by this program's server as it opens it.
    schema(dbPath(home), SCHEMA - 1);
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const notes = [];
    createInterface({ input: child.stdout }).on('line', (line) => notes.push(JSON.parse(line)));
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'index.status', params: {} })}\n`);
    try {
        let read = null;
        for (let i = 0; i < 1800 && !read; i++) {
            read = notes.find((m) => m.method === 'index.finished' && m.params.run.upgrade) ?? null;
            await new Promise((r) => setTimeout(r, 100));
        }
        assert.ok(read, JSON.stringify(notes.map((m) => [m.method ?? m.id, m.params?.run?.status, m.params?.run?.upgrade])));
        assert.deepEqual([read.params.run.status, look(dbPath(home), []).schema], ['done', SCHEMA]);
    } finally {
        child.stdin.end();
        await once(child, 'exit');
    }
});

test('the memory of a newer version: used as it is, its schema kept', { timeout: 60_000 }, async () => {
    await ready;
    const file = memoryPath(home);
    const now = look(file, ['memories']).schema;
    schema(file, now + 1);
    try {
        const db = await openMemory(file);
        db.close();
        assert.equal(look(file, ['memories']).schema, now + 1);
    } finally {
        schema(file, now);
    }
});
