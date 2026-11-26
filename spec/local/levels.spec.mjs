// The memory, stage M4 (docs/memory-plan.md on the site, section 5): feeding by levels — the token budgets of the start
// and the prompt, the count cap, context generations (not fed twice in one generation, fed again after compaction), the
// skipped event and its counter, that fed does not keep a record alive, and the agent-trigger gate (two matched triggers,
// whole-path matching) so one common word never feeds an agent's record. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { projectOf } from '../../scripts/lib/git.mjs';
import { PrivacyScan } from '../../scripts/lib/privacy.mjs';
import {
    acceptAllSite, feed, ingestSiteRules, line, personAdd, PROMPT_TOKENS, promptFeed,
    skippedCount, START_TOKENS, tokensOf,
} from '../../scripts/local/memory-records.mjs';
import { staleActive, STALE_SESSIONS } from '../../scripts/local/memory-lifecycle.mjs';
import { memoryPath, openMemory, projectKeys } from '../../scripts/local/memory-store.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-levels-'));
const home = join(temp, 'kp');
const saved = {};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const newScan = () => new PrivacyScan();
const DAY = 86_400_000;

function mkRepo(manifests = {}) {
    const dir = mkdtempSync(join(temp, 'repo-'));
    for (const [name, body] of Object.entries(manifests)) writeFileSync(join(dir, name), body);
    git(dir, 'init', '-q');
    git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '-A');
    git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start');
    return dir;
}

let db;
const keysOf = (proj) => projectKeys(db, proj);
/** A confirmed record of the person's own (bypasses the per-session proposal limit), with optional triggers. */
const addRecord = (proj, { text, kind = 'fact', when = null } = {}) => {
    const { record } = personAdd(db, { kind, text }, { project: proj, newScan });
    if (when) db.query('update memories set triggers = ? where id = ?').run(JSON.stringify({ keywords: when.keywords ?? [], paths: when.paths ?? [] }), record.id);
    return record.id;
};

before(async () => {
    saved.KEEPPLAIN_HOME = process.env.KEEPPLAIN_HOME;
    process.env.KEEPPLAIN_HOME = home;
    db = await openMemory(memoryPath(home));
});
after(() => {
    db?.close();
    if (saved.KEEPPLAIN_HOME === undefined) delete process.env.KEEPPLAIN_HOME;
    else process.env.KEEPPLAIN_HOME = saved.KEEPPLAIN_HOME;
    try {
        rmSync(temp, { recursive: true, force: true });
    } catch {
        // Windows keeps the memory file busy a moment after close; the temp dir goes with the next sweep.
    }
});

test('gate: the start set is cut to the token budget; what does not fit is skipped, and the kept stays under 1200', () => {
    const repo = mkRepo();
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    // Sixteen records without triggers, each near the 400-char limit, so their lines together far exceed 1200 tokens
    // while the count stays under the 20-record cap — the token budget, not the count, is what bites.
    const N = 16;
    const textOf = (i) => `Record ${i}: ${'detail about this project. '.repeat(13)}`;
    for (let i = 0; i < N; i++) addRecord(proj, { text: textOf(i) });
    const perRecord = tokensOf(line({ id: 1, kind: 'fact', text: textOf(0) }));
    assert.ok(perRecord * N > START_TOKENS && perRecord * N <= perRecord * 20, 'the fixture exceeds the budget on tokens, not the count');

    const fed = feed(db, keys, { session: 'start-budget' });
    const fedTokens = fed.reduce((n, m) => n + tokensOf(line(m)), 0);
    assert.ok(fedTokens <= START_TOKENS, `kept ${fedTokens} tokens, over budget`);
    assert.ok(fed.length < N, 'not all records fit');
    // Everything that did not fit is written as a skipped event (the "did not fit" signal), not silently dropped.
    const skippedRows = db.query("select memory from memory_feeds where session = 'start-budget' and event = 'skipped'").all();
    assert.equal(skippedRows.length, N - fed.length, 'the overflow is marked skipped');
    assert.equal(skippedCount(db, keys), N - fed.length, 'the per-project skipped counter reflects it');
});

test('gate: the prompt set is capped at six records and six hundred tokens; the rest is skipped', () => {
    const repo = mkRepo();
    const proj = projectOf(repo);
    const keys = keysOf(proj);

    // Count cap: eight short triggered records all matching the same two-keyword prompt — at most six are fed.
    for (let i = 0; i < 8; i++) addRecord(proj, { kind: 'procedure', text: `Short rule ${i} about database migrations.`, when: { keywords: ['migration', 'database'] } });
    const picked = promptFeed(db, { keys, stacks: [], prompt: 'how do I run a database migration here', session: 'cap-6' });
    assert.equal(picked.length, 6, 'the prompt gives at most six records');
    assert.equal(db.query("select count(*) as n from memory_feeds where session = 'cap-6' and event = 'skipped'").get().n, 2, 'the two that did not fit are skipped');

    // Token cap: seven near-max triggered records (~100+ tokens each), so the 600-token budget admits fewer than the
    // six-record count cap — the token budget, not the count, is the limit here.
    const repo2 = mkRepo();
    const proj2 = projectOf(repo2);
    const keys2 = keysOf(proj2);
    const longText = (i) => (`Rule ${i}: ${'always run every database migration through the deploy pipeline. '.repeat(6)}`).slice(0, 398);
    for (let i = 0; i < 7; i++) addRecord(proj2, { kind: 'procedure', text: longText(i), when: { keywords: ['migration', 'database'] } });
    const long = promptFeed(db, { keys: keys2, stacks: [], prompt: 'running a database migration', session: 'cap-tok' });
    const tokens = long.reduce((n, m) => n + tokensOf(line(m)), 0);
    assert.ok(tokens <= PROMPT_TOKENS, `prompt feed ${tokens} tokens, over budget`);
    assert.ok(long.length < 6, 'the token budget cut below the six-record cap');
    assert.equal(db.query("select count(*) as n from memory_feeds where session = 'cap-tok' and event = 'skipped'").get().n, 7 - long.length, 'the rest are skipped');
});

test('gate: a record is not fed twice in one generation, and is fed again after a new generation (compaction)', () => {
    const repo = mkRepo();
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const id = addRecord(proj, { kind: 'procedure', text: 'Database migrations run only through the deploy hook.', when: { keywords: ['migration', 'database'] } });
    const prompt = 'how do I run a database migration';
    const S = 'gen-session';

    // Generation 0: the start opens it, the prompt feeds the record once.
    feed(db, keys, { session: S });
    assert.ok(promptFeed(db, { keys, stacks: [], prompt, session: S }).some((m) => m.id === id), 'fed in generation 0');
    // Same generation, the same (or another) prompt: not fed again.
    assert.ok(!promptFeed(db, { keys, stacks: [], prompt, session: S }).some((m) => m.id === id), 'not fed twice in one generation');
    const afterGen0 = db.query("select count(*) as n from memory_feeds where session = ? and memory = ? and event = 'fed'").get(S, id).n;
    assert.equal(afterGen0, 1, 'exactly one fed event in generation 0');

    // A compaction: the start hook runs again on the same session id and opens the next generation.
    feed(db, keys, { session: S });
    assert.ok(promptFeed(db, { keys, stacks: [], prompt, session: S }).some((m) => m.id === id), 'fed again in the new generation');
    const total = db.query("select count(*) as n from memory_feeds where session = ? and memory = ? and event = 'fed'").get(S, id).n;
    assert.equal(total, 2, 'one fed event per generation');
    // The two fed events sit in two different generations.
    const gens = db.query("select distinct generation from memory_feeds where session = ? and memory = ? and event = 'fed' order by generation").all(S, id).map((r) => r.generation);
    assert.deepEqual(gens, [0, 1]);
});

test('gate: fed does not keep a record alive; only matched and opened reset the forget clock', async () => {
    const repo = mkRepo({ 'svc.js': 'x\n' });
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const T0 = Date.UTC(2026, 0, 1);
    const id = addRecord(proj, { kind: 'procedure', text: 'Run database migrations through the deploy hook only.', when: { keywords: ['migration', 'database'] } });
    db.query('update memories set confirmed_at = ? where id = ?').run(T0, id);
    // Many fed events, all recent — but only fed, never matched or opened.
    for (let i = 0; i < 5; i++) db.query("insert into memory_feeds (session, generation, memory, version, event, at) values (?, 0, ?, 1, 'fed', ?)").run(`feed-${i}`, id, T0 + (35 + i) * DAY);

    const idxHome = join(temp, 'idx-fed');
    const idx = (await openStore(dbPath(idxHome))).db;
    const insert = idx.query('insert into sessions (id, agent, path, cwd, project, started_at, ended_at, source_mtime, source_size, indexed_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (let i = 0; i <= STALE_SESSIONS + 1; i++) insert.run(`fs-${i}`, 'claude-code', `p-${i}`, repo, proj.key, T0 + DAY, T0 + DAY, T0 + DAY, 0, T0 + DAY);
    try {
        const now = T0 + 45 * DAY;
        // Despite five recent fed events, the record is still offered for the archive: fed does not count.
        assert.ok(staleActive(db, idx, { keys, stacks: [], now }).some((s) => s.id === id), 'fed events do not keep it alive');
        // A single matched event, older than the fed ones, is what resets the clock.
        db.query("insert into memory_feeds (session, generation, memory, version, event, at) values ('m', 0, ?, 1, 'matched', ?)").run(id, now - DAY);
        assert.ok(!staleActive(db, idx, { keys, stacks: [], now }).some((s) => s.id === id), 'a match does keep it');
    } finally {
        idx.close();
    }
});

test('gate: one common word does not feed an agent record (two triggers needed), but a site rule still matches on one', () => {
    const repo = mkRepo({ 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }) });
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const ST = ['laravel', 'php'];

    // An agent's record with two trigger concepts.
    const agentId = addRecord(proj, { kind: 'procedure', text: 'Run database migrations only through the deploy hook.', when: { keywords: ['migration', 'database'] } });
    // One common word (only "migration" lands; "run"/"here" are stop words): below the two-trigger gate, not fed.
    assert.ok(!promptFeed(db, { keys, stacks: ST, prompt: 'run a migration here', session: 'one-word' }).some((m) => m.id === agentId), 'one word does not feed the agent record');
    // Two trigger concepts land (database + migration): fed.
    assert.ok(promptFeed(db, { keys, stacks: ST, prompt: 'how to run a database migration', session: 'two-words' }).some((m) => m.id === agentId), 'two triggers feed it');

    // A site rule with the same single keyword IS fed on one word — a model wrote its keywords, so it keeps MIN_SCORE.
    assert.deepEqual(ingestSiteRules(db, [{ id: 'site-mig', version: 'v1', scope: 'stack', stack: 'laravel', line: 'Run Laravel migrations through CI.', keywords: ['migration'] }]), { added: 1, updated: 0, replaced: 0, unchanged: 0 });
    assert.equal(acceptAllSite(db), 1);
    const siteId = db.query("select id from memories where site_id = 'site-mig' and status = 'active'").get().id;
    assert.ok(promptFeed(db, { keys, stacks: ST, prompt: 'run a migration here', session: 'site-one-word' }).some((m) => m.id === siteId), 'a site rule still matches on one word');
});

test('gate: a trigger path matches whole, not split into words', () => {
    const repo = mkRepo();
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const id = addRecord(proj, { kind: 'procedure', text: 'The prompt hooks live in scripts/lib/hooks.mjs; edit them there.', when: { keywords: ['hooks'], paths: ['scripts/lib/hooks.mjs'] } });

    // The whole path named, plus the keyword: two triggers, fed.
    assert.ok(promptFeed(db, { keys, stacks: [], prompt: 'change the hooks in scripts/lib/hooks.mjs', session: 'path-whole' }).some((m) => m.id === id), 'the whole path plus keyword feeds it');
    // Only "lib" and "hooks" as words, no whole path: the keyword alone is one trigger — not fed.
    assert.ok(!promptFeed(db, { keys, stacks: [], prompt: 'look at the hooks under lib', session: 'path-split' }).some((m) => m.id === id), 'a path is not split into lib/hooks');
});

test('a record edited mid-session may be fed again in the same generation (new version)', () => {
    const repo = mkRepo();
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const id = addRecord(proj, { kind: 'procedure', text: 'Database migrations run through the deploy hook.', when: { keywords: ['migration', 'database'] } });
    const S = 'edit-session';
    const prompt = 'running a database migration';
    feed(db, keys, { session: S });
    assert.ok(promptFeed(db, { keys, stacks: [], prompt, session: S }).some((m) => m.id === id), 'fed at version 1');
    assert.ok(!promptFeed(db, { keys, stacks: [], prompt, session: S }).some((m) => m.id === id), 'not fed again at the same version');
    // A person's edit bumps the version; the same generation may feed the new version.
    db.query('update memories set version = version + 1 where id = ?').run(id);
    assert.ok(promptFeed(db, { keys, stacks: [], prompt, session: S }).some((m) => m.id === id), 'fed again after the version changed');
});
