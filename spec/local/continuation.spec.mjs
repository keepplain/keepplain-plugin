// A continued Claude Code conversation (--continue, the app's resume) starts with the earlier one's lines copied, with
// their uuids: the local index keeps them in the earlier session only and links the two (scripts/local/index.mjs).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { indexAll, recountUsage } from '../../scripts/local/index.mjs';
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

// A conversation continued twice (r1 → r2 → r3). r2's file is the newest of the three though nothing was said in it
// since: the Claude app wrote its name into it. A first build, reading the oldest file first, meets r3 before r2.
const chain = join(temp, 'claude', 'projects', '-home-you-depot');
const turn = (type, uuid, sessionId, minute, text, message = null) => JSON.stringify({
    type, uuid, sessionId, cwd: '/home/you/depot', timestamp: `2026-09-03T10:${String(minute).padStart(2, '0')}:00.000Z`,
    message: type === 'user' ? { role: 'user', content: text } : { role: 'assistant', id: message, model: 'claude-sonnet-4-5', content: [{ type: 'text', text }], usage: { input_tokens: 1000, output_tokens: 100 } },
});
const CHAIN = {
    r1: [['user', 'd1', 1, 'Plan the zebrafeed importer'], ['assistant', 'd2', 2, 'Planned.', 'msg-1']],
    r2: [['user', 'd3', 10, 'Add the walrusqueue retries'], ['assistant', 'd4', 11, 'Retries added.', 'msg-2']],
    r3: [['user', 'd5', 20, 'Write the narwhaldocs'], ['assistant', 'd6', 21, 'Docs written.', 'msg-3']],
};
function writeChain() {
    mkdirSync(chain, { recursive: true });
    const own = { r1: CHAIN.r1, r2: [...CHAIN.r1, ...CHAIN.r2], r3: [...CHAIN.r1, ...CHAIN.r2, ...CHAIN.r3] };
    for (const [id, rows] of Object.entries(own)) {
        const lines = rows.map(([type, uuid, minute, text, message]) => turn(type, uuid, id, minute, text, message));
        if (id === 'r2') lines.push(JSON.stringify({ type: 'custom-title', customTitle: 'Zebrafeed importer', sessionId: 'r2' }));
        writeFileSync(join(chain, `${id}.jsonl`), `${lines.join('\n')}\n`);
    }
    utimesSync(join(chain, 'r1.jsonl'), new Date('2026-09-03T10:03:00Z'), new Date('2026-09-03T10:03:00Z'));
    utimesSync(join(chain, 'r3.jsonl'), new Date('2026-09-03T10:22:00Z'), new Date('2026-09-03T10:22:00Z'));
    utimesSync(join(chain, 'r2.jsonl'), new Date('2026-09-03T11:30:00Z'), new Date('2026-09-03T11:30:00Z'));
}
const session = (id) => ({ agent: 'claude-code', id, path: join(chain, `${id}.jsonl`) });

/** What an index holds of the chain: each session's predecessor, tokens, prompts and own words. */
async function held(home) {
    const { db } = await openStore(dbPath(home));
    const { unpackTurns } = await import('../../scripts/local/store.mjs');
    const out = {};
    for (const id of Object.keys(CHAIN)) {
        const row = db.query('select continues, prompts, first_prompt from sessions where id = ?').get(id);
        const tokens = db.query('select coalesce(sum(input + output + cache_read + cache_write), 0) as t from usage where session = ?').get(id).t;
        const words = unpackTurns(db.query('select data from turns where session = ?').get(id).data).filter((t) => !t.rewound).map((t) => t.text);
        out[id] = { continues: row.continues, prompts: row.prompts, first_prompt: row.first_prompt, tokens, words };
    }
    db.close();
    return out;
}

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

test('each message of a chain is counted in one session only, whatever order its sessions are read in', async () => {
    writeChain();
    // A first build (oldest file first: r1, r3, r2); one session at a time, in the chain's order and out of it, as the
    // hooks read them; and the tokens counted again from the files once the index has the whole chain.
    const homes = { build: join(temp, 'kp-build'), inOrder: join(temp, 'kp-order'), outOfOrder: join(temp, 'kp-disorder') };
    await indexAll({ home: homes.build, sessions: Object.keys(CHAIN).map((id) => ({ ...session(id), mtimeMs: statSync(session(id).path).mtimeMs })) });
    for (const id of ['r1', 'r2', 'r3']) await indexAll({ home: homes.inOrder, sessions: [session(id)] });
    for (const id of ['r3', 'r1', 'r2']) await indexAll({ home: homes.outOfOrder, sessions: [session(id)] });

    const build = await held(homes.build);
    // Three messages, each 1100 tokens: 3300 in all, each in the session that said it.
    assert.deepEqual(Object.values(build).map((s) => s.tokens), [1100, 1100, 1100]);
    assert.deepEqual([build.r2.continues, build.r3.continues], ['r1', 'r2']);
    for (const word of ['zebrafeed', 'walrusqueue', 'narwhaldocs']) {
        assert.equal(Object.values(build).filter((s) => s.words.some((w) => w.toLowerCase().includes(word))).length, 1, `${word} in one session`);
    }
    assert.deepEqual(Object.values(build).map((s) => [s.prompts, s.first_prompt]), [[1, 'Plan the zebrafeed importer'], [1, 'Add the walrusqueue retries'], [1, 'Write the narwhaldocs']]);
    assert.deepEqual(await held(homes.inOrder), build);
    assert.deepEqual(await held(homes.outOfOrder), build);

    const { db } = await openStore(dbPath(homes.outOfOrder));
    for (const id of Object.keys(CHAIN)) await recountUsage(db, { ...session(id), cwd: '/home/you/depot' }, null);
    db.close();
    assert.deepEqual(await held(homes.outOfOrder), build);
});

test('a fork holds copies of the original\'s lines: the original, continued after it, keeps them all the same', async () => {
    // o1 forked at its second line (f1 copies them with o1's id, as Claude Code writes a fork), then both went on: the
    // fork's own lines are older than the original's own after the fork point.
    const dir = join(temp, 'claude', 'projects', '-home-you-forked');
    mkdirSync(dir, { recursive: true });
    const line = (type, uuid, sessionId, minute, text, message = null) => turn(type, uuid, sessionId, minute, text, message).replace('/home/you/depot', '/home/you/forked');
    const start = [['user', 'o1', 1, 'Map the koalabridge endpoints'], ['assistant', 'o2', 2, 'Mapped.', 'msg-o1']];
    const files = {
        f1: [...start.map((r) => line(r[0], r[1], 'o1', ...r.slice(2))), line('user', 'f3', 'f1', 10, 'Try the quaggaproxy instead'), line('assistant', 'f4', 'f1', 11, 'Tried.', 'msg-f1')],
        o1: [...start.map((r) => line(r[0], r[1], 'o1', ...r.slice(2))), line('user', 'o3', 'o1', 30, 'Now the dingopool limits'), line('assistant', 'o4', 'o1', 31, 'Limited.', 'msg-o2')],
    };
    for (const [id, lines] of Object.entries(files)) writeFileSync(join(dir, `${id}.jsonl`), `${lines.join('\n')}\n`);
    utimesSync(join(dir, 'f1.jsonl'), new Date('2026-09-03T10:12:00Z'), new Date('2026-09-03T10:12:00Z'));
    utimesSync(join(dir, 'o1.jsonl'), new Date('2026-09-03T10:32:00Z'), new Date('2026-09-03T10:32:00Z'));
    const of = (id) => ({ agent: 'claude-code', id, path: join(dir, `${id}.jsonl`), mtimeMs: statSync(join(dir, `${id}.jsonl`)).mtimeMs });
    const tokens = async (home) => {
        const { db } = await openStore(dbPath(home));
        const out = Object.fromEntries(['o1', 'f1'].map((id) => [id, db.query('select coalesce(sum(input + output + cache_read + cache_write), 0) as t from usage where session = ?').get(id).t]));
        db.close();
        return out;
    };
    // Read the fork first (a first build, oldest file first), and the other way round.
    await indexAll({ home: join(temp, 'kp-fork'), sessions: [of('f1'), of('o1')] });
    for (const id of ['o1', 'f1']) await indexAll({ home: join(temp, 'kp-fork2'), sessions: [of(id)] });
    assert.deepEqual(await tokens(join(temp, 'kp-fork')), { o1: 2200, f1: 1100 }, 'each message once: the original\'s two, the fork\'s own');
    assert.deepEqual(await tokens(join(temp, 'kp-fork2')), { o1: 2200, f1: 1100 });
});
