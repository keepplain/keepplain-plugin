// The Claude app's records read again in a hook's run (children.mjs, readAppSessions): the conversation the app says a
// session runs in, and a record that named no session when it was read. The finding of 2.12.2026: a conversation going
// on for two days, its record read by a run of everything while it named no session, and so not read again by its
// session's runs; sessions.get gave the session no app_conversation. Made-up Claude Code and Claude app; real sqlite;
// the program run as the hooks run it. Run with Bun.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { Database } from 'bun:sqlite';
import { hostConversation } from '../../scripts/local/children.mjs';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath } from '../../scripts/local/store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-app-records-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const work = join(temp, 'work');
const appDir = join(temp, 'app', 'account', 'org');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'CLAUDE_CODE_HOST_SESSION_ID']) delete env[name];

const T0 = Date.now() - 24 * 3_600_000;
const id = (k) => `7474e000-0000-4000-8000-${String(k).padStart(12, '0')}`;
const local = (k) => `local_7575e000-0000-4000-8000-${String(k).padStart(12, '0')}`;
// EMPTY: its record named no session when a run of everything read it. EARLY, NEXT: a conversation that went on from
// EARLY in NEXT (a compaction, a restart) after the run read it. AFTER: the same, its hook told nothing (an older app).
// QUEUED_EARLY, QUEUED: the same, its hook's run left in the queue (another run held the index).
const [EMPTY, EARLY, NEXT, AFTER_EARLY, AFTER, QUEUED_EARLY, QUEUED] = [1, 2, 3, 4, 5, 6, 7].map(id);
const [C_EMPTY, C_NEXT, C_AFTER, C_QUEUED] = [1, 2, 3, 4].map(local);

/** A Claude Code session of one prompt and its answer, begun $minutes after T0. */
function session(sid, minutes = 0) {
    const dir = join(claude, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const base = (n) => ({ sessionId: sid, cwd: work, uuid: `${sid}-${n}`, timestamp: new Date(T0 + minutes * 60_000 + n * 1000).toISOString(), entrypoint: 'claude-desktop' });
    writeFileSync(join(dir, `${sid}.jsonl`), [
        { ...base(0), type: 'user', message: { role: 'user', content: `Work on ${sid}` } },
        { ...base(1), type: 'assistant', message: { id: `${sid}-m`, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done.' }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/** The app's record of conversation $conversation: its Claude Code session $cli (none while it starts one), the earlier ones $prior. */
function record(conversation, cli = null, prior = []) {
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, `${conversation}.json`), JSON.stringify({ sessionId: conversation, ...(cli ? { cliSessionId: cli } : {}), ...(prior.length ? { priorCliSessionIds: prior } : {}), createdAt: T0, cwd: work, title: 'x' }));
}

/** A hook's run for one session, as the hook starts it: `keepplain index --session`, in the environment the app gave. */
function hookRun(sid, more = {}) {
    const run = spawnSync(process.execPath, [KEEPPLAIN, 'index', `--session=${sid}`, '--agent=claude-code', '--json'], { cwd: temp, env: { ...env, ...more }, encoding: 'utf8' });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
}

const copyOf = (conversation) => {
    const db = new Database(dbPath(home), { readonly: true });
    const row = db.query('select sessions from app_sessions where id = ?').get(conversation);
    db.close();
    return row ? JSON.parse(row.sessions) : null;
};

let app;
const ready = (async () => {
    mkdirSync(work, { recursive: true });
    for (const [sid, at] of [[EMPTY, 0], [EARLY, 0], [AFTER_EARLY, 0], [QUEUED_EARLY, 0]]) session(sid, at);
    // The records as a run of everything finds them: one starting its session; the others on their first session.
    record(C_EMPTY);
    record(C_NEXT, EARLY);
    record(C_AFTER, AFTER_EARLY);
    record(C_QUEUED, QUEUED_EARLY);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    await indexAll({ home, env });
    // Then the app goes on: the first names its session now; the others went on in a new session each.
    session(NEXT, 60);
    session(AFTER, 60);
    session(QUEUED, 60);
    record(C_EMPTY, EMPTY);
    record(C_NEXT, NEXT, [EARLY]);
    record(C_AFTER, AFTER, [AFTER_EARLY]);
    record(C_QUEUED, QUEUED, [QUEUED_EARLY]);

    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
    });
    let next = 1;
    app = {
        ok: (method, params = {}) => new Promise((resolve, reject) => {
            const n = next++;
            answers.set(n, (m) => (m.error ? reject(new Error(`${method}: ${JSON.stringify(m.error)}`)) : resolve(m.result)));
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
        }),
        close: async () => {
            child.stdin.end();
            await once(child, 'exit');
        },
    };
})();
after(async () => {
    await ready.catch(() => {});
    await app?.close();
    rmSync(temp, { recursive: true, force: true });
});

test('a record that named no session when it was read is read again by a session\'s run, and the session has its conversation', { timeout: 120_000 }, async () => {
    await ready;
    assert.deepEqual(copyOf(C_EMPTY), []);
    // Before: the copy names nothing, and nothing names the session.
    assert.equal((await app.ok('sessions.get', { id: EMPTY })).session.app_conversation, null);
    // Its hook's run, the app telling nothing (an older app): the record is read again all the same.
    hookRun(EMPTY);
    assert.deepEqual(copyOf(C_EMPTY), [EMPTY]);
    assert.equal((await app.ok('sessions.get', { id: EMPTY })).session.app_conversation, C_EMPTY);
});

test('a conversation that went on in a new session: the run of that session reads the record the app says it runs in', { timeout: 120_000 }, async () => {
    await ready;
    // The new session's run, in the environment the Claude app gives the Claude Code it starts.
    hookRun(NEXT, { CLAUDE_CODE_HOST_SESSION_ID: C_NEXT });
    assert.deepEqual(copyOf(C_NEXT), [EARLY, NEXT]);
    const got = async (sid) => (await app.ok('sessions.get', { id: sid })).session.app_conversation;
    assert.deepEqual([await got(NEXT), await got(EARLY)], [C_NEXT, C_NEXT]);
    // The conversation the app names is only which record to read: one that does not name the session gives it none.
    hookRun(AFTER, { CLAUDE_CODE_HOST_SESSION_ID: C_EMPTY });
    assert.deepEqual(copyOf(C_AFTER), [AFTER_EARLY]);
    assert.equal(await got(AFTER), null);
});

test('a hook\'s run left in the queue keeps the conversation the app named, and the run that reads the queue reads its record', { timeout: 120_000 }, async () => {
    await ready;
    // Another run holds the index (this process): the hook's run leaves its session in the queue.
    writeFileSync(join(home, 'local.lock'), JSON.stringify({ pid: process.pid, at: Date.now() }));
    try {
        hookRun(QUEUED, { CLAUDE_CODE_HOST_SESSION_ID: C_QUEUED });
    } finally {
        rmSync(join(home, 'local.lock'), { force: true });
    }
    assert.match(readFileSync(join(home, 'index-queue.jsonl'), 'utf8'), new RegExp(`"conversation":"${C_QUEUED}"`));
    assert.deepEqual(copyOf(C_QUEUED), [QUEUED_EARLY]);
    // The run that holds it reads the queue at its end.
    await indexAll({ home, env, sessions: [] });
    assert.deepEqual(copyOf(C_QUEUED), [QUEUED_EARLY, QUEUED]);
    assert.equal((await app.ok('sessions.get', { id: QUEUED })).session.app_conversation, C_QUEUED);
});

test('the conversation the app names is taken only in its own shape', () => {
    assert.equal(hostConversation({ CLAUDE_CODE_HOST_SESSION_ID: C_NEXT }), C_NEXT);
    for (const bad of [undefined, '', 'local_x', '../local_7575e000-0000-4000-8000-000000000002', `${C_NEXT}/..`]) assert.equal(hostConversation({ CLAUDE_CODE_HOST_SESSION_ID: bad }), null, String(bad));
});
