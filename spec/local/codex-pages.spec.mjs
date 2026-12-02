// A Codex thread kept in pages (Codex 0.160+, lib/session.mjs lastRollout) in the index: the page it goes on in stands
// for it, whatever times Codex gave the files, and a run reads that page even when it listed the thread before the page
// began (an edited prompt starts one). The owner's thread (2.12.2026, step 25): its first page alone was read, the way
// the edit left, 3 prompts and 2 min of a thread of 7 and 32 min. Real sqlite: run with Bun.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';
import { findRollout } from '../../scripts/lib/session.mjs';
import { allSessions } from '../../scripts/lib/sessions.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-codex-pages-'));
after(() => rmSync(temp, { recursive: true, force: true }));

const THREAD = '01a129fa-b861-7851-bc4a-b64436105f42';
const PAGE = '01a12c27-1b70-7782-99a2-bcd1470c7e77';

/** A world whose thread's first file has three prompts, the third one edited: the page goes on from before it. */
function world(name) {
    const root = join(temp, name);
    const w = { root, home: join(root, 'kp'), claude: join(root, 'claude'), codex: join(root, 'codex'), app: join(root, 'app'), cwd: join(root, 'work') };
    mkdirSync(w.app, { recursive: true });
    mkdirSync(w.cwd, { recursive: true });
    w.env = { ...process.env, KEEPPLAIN_HOME: w.home, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: w.codex, KEEPPLAIN_CLAUDE_APP_DIR: w.app, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
    for (const n of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete w.env[n];
    const day = join(w.codex, 'sessions', '2026', '12', '02');
    mkdirSync(day, { recursive: true });
    const line = (ordinal, type, payload, at) => JSON.stringify({ timestamp: `2026-12-02T${at}Z`, ordinal, type, payload });
    const say = (role, text) => ({ type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });
    w.base = join(day, `rollout-2026-12-02T09-00-00-${THREAD}.jsonl`);
    writeFileSync(w.base, [
        line(0, 'session_meta', { id: THREAD, cwd: w.cwd, history_mode: 'paginated' }, '09:00:00'),
        line(1, 'response_item', say('user', 'Fix the flaky queue test'), '09:00:01'),
        line(2, 'response_item', say('assistant', 'Fixed the timing.'), '09:01:00'),
        line(3, 'response_item', say('user', 'Abandoned prompt'), '09:02:00'),
        line(4, 'response_item', say('assistant', 'Abandoned answer'), '09:03:00'),
    ].join('\n') + '\n');
    w.next = join(day, `rollout-2026-12-02T09-15-54-${THREAD}_${PAGE}.jsonl`);
    w.page = () =>
        writeFileSync(w.next, [
            line(0, 'session_meta', { id: THREAD, cwd: w.cwd, history_mode: 'paginated', history_base: { thread_id: THREAD, end_ordinal_exclusive: 3, end_byte_offset: 10 } }, '09:15:54'),
            line(3, 'response_item', say('user', 'Now cover it with a test'), '09:16:00'),
            line(4, 'response_item', say('assistant', 'Added the test.'), '09:20:00'),
            line(5, 'response_item', say('user', 'And run the suite'), '09:30:00'),
            line(6, 'response_item', say('assistant', 'All green.'), '09:45:00'),
        ].join('\n') + '\n');
    return w;
}

/** Runs $fn with the world's variables in this process (indexAll reads the agents' folders from them). */
async function using(w, fn) {
    const saved = Object.fromEntries(['KEEPPLAIN_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'KEEPPLAIN_CLAUDE_APP_DIR'].map((k) => [k, process.env[k]]));
    Object.assign(process.env, { KEEPPLAIN_HOME: w.home, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: w.codex, KEEPPLAIN_CLAUDE_APP_DIR: w.app });
    try {
        return await fn();
    } finally {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
}

const row = async (w) => {
    const { db } = await openStore(dbPath(w.home));
    try {
        return db.query('select path, prompts from sessions where id = ?').get(THREAD);
    } finally {
        db.close();
    }
};

test('a thread\'s first file timed after its page: the page stands for the thread, and the index reads it whole', { timeout: 120_000 }, async () => {
    const w = world('timed');
    w.page();
    // Codex sets the files' times itself: here the first file's is the later one.
    utimesSync(w.next, new Date('2026-12-02T09:45:00Z'), new Date('2026-12-02T09:45:00Z'));
    utimesSync(w.base, new Date('2026-12-02T10:00:00Z'), new Date('2026-12-02T10:00:00Z'));

    assert.equal(findRollout(THREAD, w.codex), w.next);
    const listed = allSessions({ env: w.env, now: Date.parse('2026-12-02T12:00:00Z'), days: 30 }).filter((s) => s.id === THREAD);
    assert.deepEqual(listed.map((s) => s.path), [w.next]);

    await using(w, () => indexAll({ home: w.home, env: w.env, now: Date.parse('2026-12-02T12:00:00Z') }));
    const r = await row(w);
    assert.equal(r.path, w.next);
    assert.equal(r.prompts, 3, 'The first file up to the edit and the page: not the abandoned prompt.');
});

test('a thread listed before its page began is read from the page: a run reads what is there when it comes to it', { timeout: 120_000 }, async () => {
    const w = world('late');
    utimesSync(w.base, new Date('2026-12-02T09:13:38Z'), new Date('2026-12-02T09:13:38Z'));
    // Listed while only the first file was there, as a run of everything lists at its start.
    const [listed] = allSessions({ env: w.env, now: Date.parse('2026-12-02T09:14:24Z'), days: 30 }).filter((s) => s.id === THREAD);
    assert.equal(listed.path, w.base);
    // The page begins before the run comes to the thread.
    w.page();
    utimesSync(w.next, new Date('2026-12-02T09:45:22Z'), new Date('2026-12-02T09:45:22Z'));

    await using(w, () => indexAll({ home: w.home, env: w.env, sessions: [listed], now: Date.parse('2026-12-02T09:50:00Z') }));
    const r = await row(w);
    assert.equal(r.path, w.next);
    assert.equal(r.prompts, 3);
});
