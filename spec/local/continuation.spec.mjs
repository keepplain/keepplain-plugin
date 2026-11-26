// A continued Claude Code conversation (--continue, the app's resume) starts with the earlier one's lines copied, with
// their uuids: the local index keeps them in the earlier session only and links the two (scripts/local/index.mjs).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-cont-'));
const home = join(temp, 'kp');
const folder = join(temp, 'claude', 'projects', '-home-you-shop');
const saved = {};

const user = (uuid, sessionId, text, minute) => JSON.stringify({ type: 'user', uuid, sessionId, cwd: '/home/you/shop', message: { role: 'user', content: text }, timestamp: `2026-09-02T10:${String(minute).padStart(2, '0')}:00.000Z` });
const said = (uuid, sessionId, text, minute) => JSON.stringify({ type: 'assistant', uuid, sessionId, cwd: '/home/you/shop', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: `2026-09-02T10:${String(minute).padStart(2, '0')}:30.000Z` });

before(() => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    mkdirSync(folder, { recursive: true });
    const first = [user('a1', 'p1', 'Set up the parcelwizard importer for the warehouse feed', 1), said('a2', 'p1', 'Parcelwizard importer is in place.', 1)];
    writeFileSync(join(folder, 'p1.jsonl'), `${first.join('\n')}\n`);
    // The continuation: the same lines, now with its own session id, then its own work.
    const copied = [user('a1', 'c1', 'Set up the parcelwizard importer for the warehouse feed', 1), said('a2', 'c1', 'Parcelwizard importer is in place.', 1)];
    writeFileSync(join(folder, 'c1.jsonl'), `${[...copied, user('b1', 'c1', 'Now add retries with backoff to the quokkasync step', 5), said('b2', 'c1', 'Quokkasync retries added.', 5)].join('\n')}\n`);
    utimesSync(join(folder, 'p1.jsonl'), new Date('2026-09-02T10:02:00Z'), new Date('2026-09-02T10:02:00Z'));
    utimesSync(join(folder, 'c1.jsonl'), new Date('2026-09-02T10:06:00Z'), new Date('2026-09-02T10:06:00Z'));
});

after(() => {
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    rmSync(temp, { recursive: true, force: true });
});

test('the copied lines stay with the earlier session; the continuation links to it and joins its task', async () => {
    assert.equal((await indexAll({ home })).indexed, 2);
    const { db } = await openStore(dbPath(home));
    const sessionsOf = (word) => db.query('select distinct p.session from passage_words w join passages p on p.id = w.rowid where passage_words match ?').all(word).map((r) => r.session).sort();
    assert.deepEqual(sessionsOf('"parcelwizard"'), ['p1'], 'the copy is not indexed twice');
    assert.deepEqual(sessionsOf('"quokkasync"'), ['c1']);
    const c1 = db.query('select continues, task, task_link, first_prompt from sessions where id = ?').get('c1');
    assert.equal(c1.continues, 'p1');
    assert.equal(c1.task_link, 'continues');
    assert.equal(c1.task, db.query('select task from sessions where id = ?').get('p1').task);
    assert.match(c1.first_prompt, /^Now add retries/, 'its own first prompt');
    db.close();
});
