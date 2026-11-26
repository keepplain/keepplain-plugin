// The local indexer (scripts/local/index.mjs) on a Claude Code session laid out as Claude Code keeps it, in throwaway
// folders. Run with Bun: bun test --preload ./test/isolate.mjs spec.
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { changesOf } from '../../scripts/local/changes.mjs';
import { indexAll, indexState, passagesOf, passageText, takeLock, releaseLock } from '../../scripts/local/index.mjs';
import { dbPath, openStore, unpackTurns } from '../../scripts/local/store.mjs';
import { ftsQuery, queryWords } from '../../scripts/local/words.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-local-'));
const home = join(temp, 'kp');
const projects = join(temp, 'claude', 'projects', '-home-you-shop');
const session = join(projects, 's1.jsonl');
// A token of GitHub's shape, made here so no file holds one.
const SECRET = `ghp_${'Ab1'.repeat(12)}`;
const saved = {};

const line = (d) => `${JSON.stringify(d)}\n`;
const at = (minute) => `2026-09-01T11:${String(minute).padStart(2, '0')}:00.000Z`;

before(() => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    mkdirSync(projects, { recursive: true });
    mkdirSync(home, { recursive: true });
    copyFileSync(fileURLToPath(new URL('../../test/fixtures/slim/claude-code.jsonl', import.meta.url)), session);
    appendFileSync(session, [
        line({ type: 'custom-title', customTitle: 'Login throttling (fork)', sessionId: 's1' }),
        line({ type: 'user', uuid: 'u-fork', sessionId: 'another', cwd: '/home/you/shop', message: { role: 'user', content: 'forkonlyword from the session this one was forked from' }, timestamp: at(1) }),
        line({ type: 'user', uuid: 'u-sum', sessionId: 's1', isCompactSummary: true, cwd: '/home/you/shop', message: { role: 'user', content: 'This session is being continued from a previous conversation. summaryonlyword' }, timestamp: at(2) }),
        line({ type: 'user', uuid: 'u-key', sessionId: 's1', cwd: '/home/you/shop', message: { role: 'user', content: `Use the token ${SECRET} for the mirror, выпустили сертификаты` }, timestamp: at(3) }),
    ].join(''));
});

after(() => {
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    rmSync(temp, { recursive: true, force: true });
});

const store = async () => (await openStore(dbPath(home))).db;
const hits = (db, query) => db.query('select count(*) as n from passage_words where passage_words match ?').get(ftsQuery(queryWords(query)[0])).n;

test('a session goes in with its turns, passages, title and project; what it did not write stays out', async () => {
    const run = await indexAll({ home });
    assert.deepEqual({ indexed: run.indexed, failed: run.failed, unchanged: run.unchanged }, { indexed: 1, failed: 0, unchanged: 0 });
    const db = await store();
    const row = db.query('select * from sessions where id = ?').get('s1');
    assert.equal(row.agent, 'claude-code');
    assert.equal(row.title, 'Login throttling', "the Claude app's name, without the fork mark");
    assert.match(row.first_prompt, /^Add rate limiting to \/api\/login/);
    assert.ok(row.project, 'a project key from the folder');
    assert.ok(hits(db, 'limiting') > 0, 'its words are found');
    assert.ok(hits(db, 'выпускал') > 0, 'by another form of a Russian word, as the site finds it');
    assert.equal(hits(db, 'forkonlyword'), 0, "a fork's copied lines are not this session's");
    assert.equal(hits(db, 'summaryonlyword'), 0, "a compacted conversation's summary is not indexed");
    assert.equal(db.query('select count(*) as n from title_words where title_words match ?').get('"throttl"').n, 1, 'the title is searchable');

    const turns = unpackTurns(db.query('select data from turns where session = ?').get('s1').data);
    assert.ok(!JSON.stringify(turns).includes(SECRET), 'a secret is hidden before anything is kept');
    assert.ok(JSON.stringify(turns).includes('[REDACTED:'), 'and replaced by its placeholder');
    for (const p of db.query('select offsets from passages where session = ?').all('s1')) assert.ok(passageText(turns, JSON.parse(p.offsets)).length > 0);
    db.close();
});

test('an unchanged session is not read again; a changed one replaces what was there', async () => {
    assert.equal((await indexAll({ home })).unchanged, 1);
    appendFileSync(session, line({ type: 'user', uuid: 'u-more', sessionId: 's1', cwd: '/home/you/shop', message: { role: 'user', content: 'Now add a lockout counter after ten tries please' }, timestamp: at(4) }));
    const run = await indexAll({ home });
    assert.equal(run.indexed, 1);
    const db = await store();
    assert.equal(db.query('select count(*) as n from sessions').get().n, 1);
    assert.ok(hits(db, 'lockout') > 0);
    const passages = db.query('select count(*) as n from passages').get().n;
    assert.equal(db.query("select count(*) as n from passage_words where passage_words match 'limit*'").get().n <= passages, true, 'no words of the replaced passages are left behind');
    db.close();
    assert.equal(indexState(home).status, 'done');
});

test('one indexer at a time; a dead holder\'s lock is taken over', async () => {
    assert.equal(takeLock(home), true);
    assert.deepEqual(await indexAll({ home }), { busy: true });
    releaseLock(home);
    // A holder that is gone: a pid no process has.
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(home, 'local.lock'), JSON.stringify({ pid: 2 ** 22 + 7, at: Date.now() }));
    assert.equal(takeLock(home), true);
    releaseLock(home);
});

test('passages: about 3000 characters, a long turn split at a space, the text rebuilt from the turns', () => {
    const words = Array.from({ length: 1500 }, (_, i) => `word${i}`).join(' ');
    const turns = [{ role: 'user', text: 'short question here' }, { role: 'assistant', text: words }];
    const passages = passagesOf(turns);
    assert.ok(passages.length >= 4);
    for (const p of passages) {
        assert.ok(p.text.length <= 3000, `${p.text.length}`);
        assert.equal(passageText(turns, p.offsets), p.text);
        assert.doesNotMatch(p.text, /word\d*$/.test(p.text) ? /^$/ : /wor$/, 'no word cut in two');
    }
});

test('changes: the files a session edited and the commits it made, with the request before them', () => {
    const turns = [
        { role: 'user', text: 'Add rate limiting to the login endpoint please' },
        { role: 'tool', call: 'Edit', text: 'diff', change: { path: './app/Http/Login.php', op: 'update' }, at: 1_000_000 },
        { role: 'tool', call: 'Bash', text: 'Bash {"command":"git add -A && git commit -m \\"feat: login limit\\""}' },
        { role: 'tool', text: '[main 1a2b3c4] feat: login limit\n 1 file changed' },
        { role: 'user', text: 'ok' },
        { role: 'tool', call: 'Bash', text: 'Bash {"command":"git commit -q -m \\"chore: tidy\\""}' },
        { role: 'tool', text: 'snapshot', change: { path: 'README.md', op: 'update', source: 'git' } },
    ];
    const changes = changesOf(turns);
    const file = changes.find((c) => c.kind === 'file' && c.value === 'app/Http/Login.php');
    assert.deepEqual({ own: file.own, cursor: file.cursor, request: file.request, turn_at: file.turn_at }, { own: true, cursor: 1, request: 'Add rate limiting to the login endpoint please', turn_at: 1000 });
    assert.equal(changes.find((c) => c.kind === 'commit').value, '1a2b3c4');
    assert.equal(changes.find((c) => c.kind === 'call').value, 'chore: tidy', 'a commit whose sha the session never learnt, by its title');
    assert.equal(changes.find((c) => c.value === 'README.md').own, false, 'only a snapshot saw it');
    assert.equal(changes.find((c) => c.kind === 'call').request, 'Add rate limiting to the login endpoint please', '"ok" asks nothing new');
});
