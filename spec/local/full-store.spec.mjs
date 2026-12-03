// The memory, stage M2 (docs/memory-plan.md on the site): scopes (stack, everywhere), triggers, anchors with roles,
// same_as and replaces, revise_memory, the session limit and the queue, the knowledge section, matched and opened.
// Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { projectOf } from '../../scripts/lib/git.mjs';
import { PrivacyScan } from '../../scripts/lib/privacy.mjs';
import {
    acceptAllSite, allowedThisSession, confirm, drop, feed, inbox, ingestSiteRules, knowledge, noteOpened,
    pendingSiteCount, promptFeed, remember, reviseMemory,
} from '../../scripts/local/memory-records.mjs';
import { getMemory } from '../../scripts/local/memory-records.mjs';
import { main as memoryMain } from '../../scripts/local/memory-cli.mjs';
import { main as indexMain } from '../../scripts/local/cli.mjs';
import { fetchRules } from '../../scripts/lib/rules.mjs';
import { memoryPath, openMemory, projectKeys } from '../../scripts/local/memory-store.mjs';
import { utimesSync, writeFileSync as writeFile } from 'node:fs';

const temp = mkdtempSync(join(tmpdir(), 'kp-full-'));
const home = join(temp, 'kp');
const repo = join(temp, 'shop'); // a project on php/laravel (composer.json below)
const saved = {};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const newScan = () => new PrivacyScan();

function repository(dir, manifests = {}) {
    mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(manifests)) writeFileSync(join(dir, name), body);
    git(dir, 'init', '-q');
    git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '-A');
    git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start');
}

const revise = (args) => reviseMemory(db, args, { newScan });

let db;
// The project of the repository, worked out once: its git does not change here, and each projectOf runs git, which
// under load took seconds a time and ran past Bun's five (2.12.2026, the program's re-check, finding 12).
let projectOnce;
const project = () => (projectOnce ??= projectOf(repo));
const keys = () => projectKeys(db, project());
const STACKS = ['laravel', 'php'];

before(async () => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    repository(repo, { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }) });
    db = await openMemory(memoryPath(home));
});
after(() => {
    db?.close();
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    try {
        rmSync(temp, { recursive: true, force: true });
    } catch {
        // Windows keeps the memory file busy a moment after close; the temp dir goes with the next sweep.
    }
});

const propose = (args) => remember(db, { when: 'always', kind: 'fact', quote: 'так и есть', ...args }, { project: project(), keys: keys(), stacks: STACKS, newScan });

test('a stack record is given to a repository on that stack, a project record only in its project', () => {
    const stackRec = propose({ session_id: 's-stack', scope: 'stack', stack: 'laravel', text: 'Laravel queue workers are restarted by the deploy hook.' });
    assert.equal(stackRec.status, 'candidate');
    assert.equal(confirm(db, stackRec.id, { way: 'cli' }).ok, true);
    // Fed in a repository on the stack.
    assert.ok(feed(db, keys(), { stacks: STACKS }).some((m) => m.id === stackRec.id), 'stack record fed on the stack');
    // Not fed where the stack is absent.
    assert.ok(!feed(db, keys(), { stacks: ['go'] }).some((m) => m.id === stackRec.id), 'stack record not fed off the stack');

    // A stack slug the repository is not on is refused.
    assert.match(propose({ session_id: 's-stack2', scope: 'stack', stack: 'go', text: 'x' }).error, /is not one/);
    assert.match(propose({ session_id: 's-stack3', scope: 'stack', text: 'x' }).error, /stack slug/);
});

test('a record with triggers is not at the start, but a matching prompt feeds it (matchRules)', () => {
    const triggered = propose({ session_id: 's-trig', kind: 'procedure', text: 'Database migrations in this project run only through the deploy hook, never by hand.', when: { label: 'Migrations', keywords: ['migration', 'migrations', 'database'] } });
    assert.equal(confirm(db, triggered.id, { way: 'cli' }).ok, true);
    // Not at the start: triggered records wait for the prompt they match.
    assert.ok(!feed(db, keys(), { stacks: STACKS }).some((m) => m.id === triggered.id), 'triggered record not at start');
    // A prompt it is about: fed through matchRules, with matched and fed events.
    const picked = promptFeed(db, { keys: keys(), stacks: STACKS, prompt: 'how do I run a database migration here', session: 'p-1' });
    assert.ok(picked.some((m) => m.id === triggered.id), 'matched the prompt');
    assert.equal(db.query("select count(*) as n from memory_feeds where session = 'p-1' and memory = ? and event = 'matched'").get(triggered.id).n, 1);
    assert.equal(db.query("select count(*) as n from memory_feeds where session = 'p-1' and memory = ? and event = 'fed'").get(triggered.id).n, 1);
    // Not given twice in the same session.
    assert.ok(!promptFeed(db, { keys: keys(), stacks: STACKS, prompt: 'another migration question', session: 'p-1' }).some((m) => m.id === triggered.id));
    // A prompt it is not about: nothing.
    assert.ok(!promptFeed(db, { keys: keys(), stacks: STACKS, prompt: 'change the button colour', session: 'p-2' }).some((m) => m.id === triggered.id));
});

test('gate: a candidate with replaces does not change the record in force; confirming it supersedes', () => {
    const base = propose({ session_id: 's-rep-a', text: 'The app caches configuration in production.' });
    assert.equal(confirm(db, base.id, { way: 'cli' }).ok, true);
    const repl = propose({ session_id: 's-rep-b', text: 'The app no longer caches configuration in production; it reads .env each time.', replaces: base.id });
    assert.equal(repl.status, 'candidate');
    // The record in force is untouched while the replacement waits.
    assert.equal(getMemory(db, base.id).status, 'active');
    assert.ok(feed(db, keys(), { stacks: STACKS }).some((m) => m.id === base.id), 'the active record is still fed');
    assert.ok(!feed(db, keys(), { stacks: STACKS }).some((m) => m.id === repl.id), 'the candidate is not fed');
    // Confirming the replacement supersedes the base.
    const done = confirm(db, repl.id, { way: 'cli' });
    assert.equal(done.ok, true);
    assert.equal(done.superseded, base.id);
    assert.equal(getMemory(db, base.id).status, 'superseded');
    assert.equal(getMemory(db, base.id).superseded_by, repl.id);
    assert.ok(!feed(db, keys(), { stacks: STACKS }).some((m) => m.id === base.id), 'the superseded record is no longer fed');
});

test('gate: confirming a stale version does not pass', () => {
    const m = propose({ session_id: 's-stale', text: 'Static files are served by nginx.' });
    // The record is revised to a new version by the agent before the person decides.
    assert.equal(revise({ session_id: 's-stale', id: m.id, text: 'Static files are served by a CDN, not nginx.', reason: 'moved to a CDN' }).version, 2);
    // A confirmation naming the version the person saw (1) is refused; the current version (2) passes.
    assert.equal(confirm(db, m.id, { way: 'cli', version: 1 }).why, 'stale');
    assert.equal(getMemory(db, m.id).status, 'candidate');
    assert.equal(confirm(db, m.id, { way: 'cli', version: 2 }).ok, true);
});

test('gate: the session limit falls to one when little is accepted lately, and twenty candidates crowd out the oldest', () => {
    const t = mkdtempSync(join(temp, 'queue-'));
    repository(t);
    const proj = projectOf(t);
    const k = projectKeys(db, proj);
    const make = (session, text, extra = {}) => remember(db, { session_id: session, when: 'always', kind: 'fact', text, quote: 'q', ...extra }, { project: proj, keys: k, stacks: [], newScan });

    // Twenty decided candidates, all rejected: the acceptance share is zero, so the limit is one.
    for (let i = 0; i < 20; i++) {
        const made = make(`q-dec-${i}`, `Decided fact number ${i} about the queue project.`);
        drop(db, made.id, { way: 'cli', session: `q-dec-${i}` });
    }
    assert.equal(allowedThisSession(db), 1);
    const one = make('q-lim', 'A first fact this session about the queue project.');
    assert.equal(one.status, 'candidate');
    assert.match(make('q-lim', 'A second fact this session about the queue project.').error, /one record a session/);

    // The queue holds twenty undecided candidates; a twenty-first pushes the oldest to the archive.
    const ids = [];
    for (let i = 0; i < 20; i++) ids.push(make(`q-fill-${i}`, `Queued fact number ${i} about the queue project.`).id);
    const count = () => db.query("select count(*) as n from memories where status = 'candidate' and project = ?").get(proj.key).n;
    assert.equal(count(), 20);
    const over = make('q-over', 'One more queued fact about the queue project that crowds the oldest out.');
    assert.equal(over.crowded_out.id, ids[0]);
    assert.equal(getMemory(db, ids[0]).status, 'archived');
    assert.equal(getMemory(db, ids[0]).archive_reason, 'crowded_out');
    assert.equal(count(), 20);
});

test('same_as adds a confirming link, dependent when the session was given the record', () => {
    const base = propose({ session_id: 's-same-a', text: 'Background jobs use a single worker on the server.' });
    assert.equal(confirm(db, base.id, { way: 'cli' }).ok, true);
    // A session that was not given the record: an independent confirmation.
    const indep = remember(db, { session_id: 's-same-b', same_as: base.id, scope: 'project' }, { project: project(), keys: keys(), stacks: STACKS, newScan });
    assert.equal(indep.same_as, base.id);
    assert.match(indep.next, /independent/i);
    // A session that was fed it: a dependent link that does not raise its standing.
    feed(db, keys(), { session: 's-same-c', stacks: STACKS });
    const dep = remember(db, { session_id: 's-same-c', same_as: base.id, scope: 'project' }, { project: project(), keys: keys(), stacks: STACKS, newScan });
    assert.match(dep.next, /dependent/i);
    const links = getMemory(db, base.id).evidence.filter((e) => e.kind === 'confirms');
    assert.equal(links.length, 2);
    assert.equal(links.filter((e) => e.dependent).length, 1);
});

test('a narrower area overrides a broader one over a shared anchor', () => {
    const t = mkdtempSync(join(temp, 'override-'));
    repository(t, { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }) });
    const proj = projectOf(t);
    const k = projectKeys(db, proj);
    const anchors = [{ type: 'file', value: 'config/queue.php', role: 'relates_to' }];
    const broad = remember(db, { session_id: 'ov-stack', when: 'always', kind: 'fact', text: 'Laravel queues default to the sync driver.', quote: 'q', scope: 'stack', stack: 'laravel', anchors }, { project: proj, keys: k, stacks: ['laravel', 'php'], newScan });
    const narrow = remember(db, { session_id: 'ov-proj', when: 'always', kind: 'fact', text: 'This project runs queues on Redis, set in config/queue.php.', quote: 'q', scope: 'project', anchors }, { project: proj, keys: k, stacks: ['laravel', 'php'], newScan });
    confirm(db, broad.id, { way: 'cli' });
    confirm(db, narrow.id, { way: 'cli' });
    const fed = feed(db, k, { stacks: ['laravel', 'php'] }).map((m) => m.id);
    assert.ok(fed.includes(narrow.id), 'the project record is fed');
    assert.ok(!fed.includes(broad.id), 'the stack record about the same file is overridden');
});

test('revise_memory: own candidate changes in place; a record in force is untouched', () => {
    const own = propose({ session_id: 's-rev', text: 'The queue uses three retries.' });
    const revised = revise({ session_id: 's-rev', id: own.id, text: 'The queue uses five retries.', reason: 'raised to five' });
    assert.equal(revised.version, 2);
    assert.equal(getMemory(db, own.id).text, 'The queue uses five retries.');
    assert.equal(getMemory(db, own.id).status, 'candidate');

    const live = propose({ session_id: 's-rev2', text: 'Emails are sent through the queue.' });
    confirm(db, live.id, { way: 'cli' });
    // A replacement proposal: nothing changes until the person confirms.
    const asRepl = revise({ session_id: 's-rev2', id: live.id, text: 'Emails are sent synchronously now.', reason: 'queue removed' });
    assert.equal(asRepl.replaces, live.id);
    assert.equal(getMemory(db, live.id).status, 'active');
    // An archive request: nothing changes, it waits in the inbox.
    const asArchive = revise({ session_id: 's-rev2', id: live.id, archive: true, reason: 'no longer true' });
    assert.equal(asArchive.proposed, 'archive');
    assert.equal(getMemory(db, live.id).status, 'active');
    assert.ok(inbox(db, keys(), STACKS).archive_requests.some((m) => m.id === live.id));
});

async function quiet(run) {
    const lines = [];
    const log = console.log;
    console.log = (line) => lines.push(String(line));
    try {
        await run();
    } finally {
        console.log = log;
    }
    return lines;
}

// The CLI as it runs: each command finds its project with git (memory-cli.mjs, projectOf), about twenty git processes
// here. Bun's own five seconds are for a test that starts none; a test that starts processes has the hundred and
// twenty the other specs have (finding 12 of the re-check: under load it ran past five).
test('the CLI: add, show, export; review and archive ask at a keyboard, with no --yes', { timeout: 120_000 }, async () => {
    const t = mkdtempSync(join(temp, 'cli-'));
    repository(t);
    const opts = { home, cwd: t };
    // add: a record of the person's own, in force at once, so from a terminal only (memory-repairs.spec has the refusal).
    await quiet(() => memoryMain(['add', '--kind', 'preference', '--text', 'Answer in Russian in this project.'], { ...opts, json: true, interactive: true }));
    const listed = JSON.parse((await quiet(() => memoryMain(['list'], { ...opts, json: true })))[0]);
    const mine = listed.records.find((m) => m.text.includes('Answer in Russian'));
    assert.equal(mine.status, 'active');
    // show and export read without a terminal.
    const shownOut = JSON.parse((await quiet(() => memoryMain(['show', String(mine.id)], { ...opts, json: true })))[0]);
    assert.equal(shownOut.id, mine.id);
    assert.ok(JSON.parse((await quiet(() => memoryMain(['export'], { ...opts, json: true })))[0]).records.length >= 1);

    // review and archive need an interactive terminal and refuse --yes.
    await assert.rejects(memoryMain(['review'], { ...opts, interactive: false }), /asked at the keyboard/);
    await assert.rejects(memoryMain(['review', '--yes'], { ...opts, interactive: true }), /no --yes/);
    await assert.rejects(memoryMain(['archive', String(mine.id)], { ...opts, interactive: false }), /asked at the keyboard/);

    // review at a keyboard: a candidate is kept.
    const cand = remember(db, { session_id: 'cli-cand', when: 'always', kind: 'fact', text: 'This project is deployed on Fridays.', quote: 'q' }, { project: projectOf(t), keys: projectKeys(db, projectOf(t)), stacks: [], newScan });
    const reviewed = await quiet(() => memoryMain(['review'], { ...opts, interactive: true, ask: async () => 'k', env: { CLAUDECODE: '1', PATH: '/bin' } }));
    assert.match(reviewed.join('\n'), /keep: 1, drop: 0/);
    const read = getMemory(db, cand.id);
    assert.equal(read.status, 'active');
    assert.equal(read.confirmed_by, 'cli');
    assert.equal(read.history.at(-1).note, 'environment: CLAUDECODE');
});

test('knowledge returns only records in force of the area, and opened is noted', () => {
    const t = mkdtempSync(join(temp, 'know-'));
    repository(t, { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }) });
    const proj = projectOf(t);
    const k = projectKeys(db, proj);
    const live = remember(db, { session_id: 'kn-1', when: 'always', kind: 'fact', text: 'This project deploys from the release branch only.', quote: 'q' }, { project: proj, keys: k, stacks: ['laravel'], newScan });
    const cand = remember(db, { session_id: 'kn-2', when: 'always', kind: 'fact', text: 'A candidate fact nobody confirmed about this project.', quote: 'q' }, { project: proj, keys: k, stacks: ['laravel'], newScan });
    confirm(db, live.id, { way: 'cli' });
    const know = knowledge(db, k, ['laravel']);
    assert.ok(know.some((m) => m.id === live.id), 'the confirmed record is knowledge');
    assert.ok(!know.some((m) => m.id === cand.id), 'the candidate is not knowledge');

    noteOpened(db, live.id, { session: 'kn-open' });
    assert.equal(db.query("select count(*) as n from memory_feeds where session = 'kn-open' and memory = ? and event = 'opened'").get(live.id).n, 1);
});

test('the indexer verifies a record\'s source quote against its session, and deleting the session leaves the quote', async () => {
    const quote = 'нет, письма у нас уходят через очередь, не напрямую';
    // A session of this project whose person's words are the quote.
    const dir = join(temp, 'claude', 'projects', '-cite-shop');
    mkdirSync(dir, { recursive: true });
    const lines = [
        { type: 'user', uuid: 'cu1', sessionId: 'cite1', cwd: repo, timestamp: '2026-11-20T10:00:00.000Z', message: { role: 'user', content: quote } },
        { type: 'assistant', uuid: 'ca1', sessionId: 'cite1', cwd: repo, timestamp: '2026-11-20T10:01:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Понял, через очередь.' }] } },
    ];
    writeFile(join(dir, 'cite1.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    utimesSync(join(dir, 'cite1.jsonl'), new Date('2026-11-20T10:59:00Z'), new Date('2026-11-20T10:59:00Z'));
    // A session where the words are someone else's: another session's message, and text the person pasted.
    const told = 'кэш сбрасывается только через artisan, не руками';
    const pasted = 'Deadlock found when trying to get lock on table orders';
    const others = [
        { type: 'user', uuid: 'cu2', sessionId: 'cite2', cwd: repo, timestamp: '2026-11-20T11:00:00.000Z', message: { role: 'user', content: `Another Claude session sent a message:\n<cross-session-message from="local_1" from-name="Ops">\n${told}\n</cross-session-message>` } },
        { type: 'assistant', uuid: 'ca2', sessionId: 'cite2', cwd: repo, timestamp: '2026-11-20T11:01:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Хорошо.' }] } },
        { type: 'user', uuid: 'cu3', sessionId: 'cite2', cwd: repo, timestamp: '2026-11-20T11:02:00.000Z', message: { role: 'user', content: `Почему так:\n<pasted_content id="a1">\n${pasted}\n</pasted_content id="a1">` } },
    ];
    writeFile(join(dir, 'cite2.jsonl'), `${others.map((l) => JSON.stringify(l)).join('\n')}\n`);
    utimesSync(join(dir, 'cite2.jsonl'), new Date('2026-11-20T11:59:00Z'), new Date('2026-11-20T11:59:00Z'));

    const found = remember(db, { session_id: 'cite1', when: 'always', kind: 'fact', text: 'Email in this project is sent through the queue, not directly.', quote }, { project: project(), keys: keys(), stacks: STACKS, newScan });
    const missing = remember(db, { session_id: 'cite1', when: 'always', kind: 'fact', text: 'A second fact whose quote is nowhere in the session.', quote: 'эти слова человек в сессии не писал вовсе' }, { project: project(), keys: keys(), stacks: STACKS, newScan });
    const fromSession = remember(db, { session_id: 'cite2', when: 'always', kind: 'procedure', text: 'The cache is cleared only through artisan, never by hand.', quote: told }, { project: project(), keys: keys(), stacks: STACKS, newScan });
    const fromPaste = remember(db, { session_id: 'cite2', when: 'always', kind: 'fact', text: 'Orders deadlock under concurrent checkout.', quote: pasted }, { project: project(), keys: keys(), stacks: STACKS, newScan });
    assert.equal(getMemory(db, found.id).evidence[0].quote_state, 'agent_said');

    await quiet(() => indexMain([], { json: true, home }));

    const verified = getMemory(db, found.id).evidence[0];
    assert.equal(verified.quote_state, 'verified');
    assert.equal(verified.turn, 0, 'bound to the user turn it is in');
    assert.equal(getMemory(db, missing.id).evidence[0].quote_state, 'not_found');
    // Words another session sent, or the person pasted, are in the session but not the person's: never "verified".
    assert.deepEqual([getMemory(db, fromSession.id).evidence[0].quote_state, getMemory(db, fromSession.id).evidence[0].turn], ['others_said', 0]);
    assert.equal(getMemory(db, fromPaste.id).evidence[0].quote_state, 'others_said');

    // Retention removes the session from the index; the quote stays in memory.db, a file of its own.
    const { dbPath, openStore } = await import('../../scripts/local/store.mjs');
    const { forget } = await import('../../scripts/local/index.mjs');
    const index = (await openStore(dbPath(home))).db;
    forget(index, 'cite1');
    index.close();
    assert.equal(getMemory(db, found.id).evidence[0].quote, quote, 'the quote survives the session going');
});

test('a quote\'s turn is the turn it is in after the session is read again with its turns shifted, and after a memory bound by an older program', async () => {
    // A continuation read before the conversation it continues: its first reading counts the copied lines as its own
    // turns; once the earlier one is read, it is read again without them, and its turns shift.
    const quote = 'теперь добавь повторы с паузой в шаг выгрузки';
    const dir = join(temp, 'claude', 'projects', '-shift-shop');
    mkdirSync(dir, { recursive: true });
    const line = (type, uuid, sessionId, text, at) => JSON.stringify({ type, uuid, sessionId, cwd: repo, timestamp: at, message: type === 'user' ? { role: 'user', content: text } : { role: 'assistant', content: [{ type: 'text', text }] } });
    const earlier = [line('user', 'sh1', 'shp', 'Настрой импорт складского фида', '2026-11-21T10:00:00.000Z'), line('assistant', 'sh2', 'shp', 'Импорт настроен.', '2026-11-21T10:01:00.000Z')];
    const copied = [line('user', 'sh1', 'shc', 'Настрой импорт складского фида', '2026-11-21T10:00:00.000Z'), line('assistant', 'sh2', 'shc', 'Импорт настроен.', '2026-11-21T10:01:00.000Z')];
    const own = [line('user', 'sh3', 'shc', quote, '2026-11-21T11:00:00.000Z'), line('assistant', 'sh4', 'shc', 'Повторы добавлены.', '2026-11-21T11:01:00.000Z')];
    const write = (id, lines, at) => {
        writeFile(join(dir, `${id}.jsonl`), `${lines.join('\n')}\n`);
        utimesSync(join(dir, `${id}.jsonl`), new Date(at), new Date(at));
    };
    write('shc', [...copied, ...own], '2026-11-21T11:59:00Z');
    const rec = remember(db, { session_id: 'shc', when: 'always', kind: 'procedure', text: 'The export step retries with a pause between attempts.', quote }, { project: project(), keys: keys(), stacks: STACKS, newScan });
    const { indexAll } = await import('../../scripts/local/index.mjs');
    const { dbPath, openStore, unpackTurns } = await import('../../scripts/local/store.mjs');
    const turnOf = async () => {
        const index = (await openStore(dbPath(home), { readonly: true })).db;
        const turns = unpackTurns(index.query("select data from turns where session = 'shc'").get().data);
        index.close();
        return turns.findIndex((t) => t.role === 'user' && t.text === quote);
    };
    const evidence = () => getMemory(db, rec.id).evidence[0];

    await indexAll({ home, sessions: [{ agent: 'claude-code', id: 'shc', path: join(dir, 'shc.jsonl') }] });
    const first = await turnOf();
    assert.equal(first, 2, 'first read with the copied turns before its own');
    assert.deepEqual([evidence().quote_state, evidence().turn], ['verified', first]);

    write('shp', earlier, '2026-11-21T10:59:00Z');
    await quiet(() => indexMain([], { json: true, home }));
    const now = await turnOf();
    assert.equal(now, 0, 'read again without the copy: its turns shifted');
    assert.deepEqual([evidence().quote_state, evidence().turn], ['verified', now], 'the quote follows its turn');

    // A memory whose quote an older program bound to a reading since replaced (a rebuild it did not see): the next index
    // run binds it to the index's turns, the session's file unchanged.
    db.query('update memory_evidence set turn = 7, turn_indexed_at = null where memory = ?').run(rec.id);
    await quiet(() => indexMain([], { json: true, home }));
    assert.deepEqual([evidence().quote_state, evidence().turn], ['verified', now]);
});

test('gate: a site rule arrives as a candidate; after accept-all it is fed the same way (matchRules); a re-fetch makes no second candidate; an edit is a replacement', () => {
    const t = mkdtempSync(join(temp, 'site-'));
    repository(t, { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }) });
    const proj = projectOf(t);
    const k = projectKeys(db, proj);
    const ST = ['laravel', 'php'];
    const records = [
        { id: 'site-everywhere-1', version: 'v1', scope: 'everywhere', line: 'Always answer in Russian in this project.', keywords: [] },
        { id: 'site-stack-1', version: 'v1', scope: 'stack', stack: 'laravel', line: 'Run Laravel database migrations only through the deploy hook.', keywords: ['migration', 'migrations', 'database'] },
    ];
    assert.deepEqual(ingestSiteRules(db, records), { added: 2, updated: 0, replaced: 0, unchanged: 0 });
    assert.equal(pendingSiteCount(db), 2);
    // Not fed until accepted: neither at the start nor to a matching prompt.
    assert.ok(!feed(db, k, { stacks: ST }).some((m) => m.text.includes('answer in Russian')), 'site everywhere rule not fed before acceptance');
    assert.ok(!promptFeed(db, { keys: k, stacks: ST, prompt: 'how do I run a database migration', session: 'site-pre' }).some((m) => m.text.includes('deploy hook')), 'site stack rule not matched before acceptance');

    // A re-fetch of the same rules makes no second candidate (same id + version).
    assert.deepEqual(ingestSiteRules(db, records), { added: 0, updated: 0, replaced: 0, unchanged: 2 });
    assert.equal(pendingSiteCount(db), 2);

    // Accept all: both become records in force.
    assert.equal(acceptAllSite(db), 2);
    assert.equal(pendingSiteCount(db), 0);
    const everywhereId = db.query("select id from memories where site_id = 'site-everywhere-1' and status = 'active'").get().id;
    const stackId = db.query("select id from memories where site_id = 'site-stack-1' and status = 'active'").get().id;
    // The everywhere rule is fed at the start; the stack rule (triggers) comes with the prompt it matches — matchRules.
    assert.ok(feed(db, k, { stacks: ST }).some((m) => m.id === everywhereId), 'everywhere rule fed at start after acceptance');
    assert.ok(!feed(db, k, { stacks: ST }).some((m) => m.id === stackId), 'stack rule with triggers not at start');
    assert.ok(promptFeed(db, { keys: k, stacks: ST, prompt: 'how do I run a database migration here', session: 'site-post' }).some((m) => m.id === stackId), 'stack rule fed to a matching prompt, same path as before');

    // An edit on the site (same id, new version) comes as a replacement of the record in force, not a new candidate.
    const active = db.query("select id from memories where site_id = 'site-stack-1' and status = 'active'").get();
    const ingest = ingestSiteRules(db, [{ id: 'site-stack-1', version: 'v2', scope: 'stack', stack: 'laravel', line: 'Run Laravel database migrations only in CI, never by hand.', keywords: ['migration', 'migrations'] }]);
    assert.deepEqual(ingest, { added: 0, updated: 0, replaced: 1, unchanged: 0 });
    assert.equal(getMemory(db, active.id).status, 'active', 'the record in force is untouched by the edit');
    const repl = db.query("select id, replaces from memories where site_id = 'site-stack-1' and status = 'candidate'").get();
    assert.equal(repl.replaces, active.id);
    // A re-fetch of the edited rule (same new version) makes no third candidate.
    assert.equal(ingestSiteRules(db, [{ id: 'site-stack-1', version: 'v2', scope: 'stack', stack: 'laravel', line: 'Run Laravel database migrations only in CI, never by hand.', keywords: ['migration', 'migrations'] }]).unchanged, 1);
});

test('the plugin parses the site\'s new records field (fixture of GET /rules) and ingests it', async () => {
    // A fixture shaped exactly as the site's SessionRules::for() now returns it: the old fields plus records.
    const fixture = {
        hash: 'h1', text: '## KeepPlain rules\n- Always answer in Russian.\n', full_text: '## KeepPlain rules\n- Always answer in Russian.\n',
        matched: [{ id: '43', label: 'Laravel', from: 'the Acme team', line: 'Restart queue workers via the pipeline.', keywords: ['queue', 'workers'] }],
        records: [
            { id: '42', version: 'abc123def456', scope: 'everywhere', stack: '*', label: 'Everywhere', from: 'yours', line: 'Always answer in Russian.', keywords: [] },
            { id: '43', version: 'ghi789jkl012', scope: 'stack', stack: 'laravel', label: 'Laravel', from: 'the Acme team', line: 'Restart queue workers via the pipeline.', keywords: ['queue', 'workers'] },
        ],
        off: false, stacks: ['laravel', 'php'], team: null, sections: [], rules: 2, url: 'http://x/rules',
    };
    const get = async () => ({ status: 200, ok: true, json: async () => fixture, headers: { get: () => 'application/json' } });
    const dir = mkdtempSync(join(temp, 'fetch-'));
    const entry = await fetchRules('http://x', repo, get, dir);
    assert.equal(entry.records.length, 2, 'the plugin kept both records');
    assert.deepEqual(entry.records[0], { id: '42', version: 'abc123def456', scope: 'everywhere', stack: '*', label: 'Everywhere', from: 'yours', team: null, line: 'Always answer in Russian.', keywords: [] });
    assert.equal(entry.records[1].scope, 'stack');
    assert.deepEqual(entry.records[1].keywords, ['queue', 'workers']);

    // And ingesting those records makes one candidate each, keyed by the site id.
    const t = mkdtempSync(join(temp, 'fetch-ingest-'));
    const { openMemory: open, memoryPath: mp } = await import('../../scripts/local/memory-store.mjs');
    const idb = await open(mp(join(t, 'home')));
    try {
        assert.deepEqual(ingestSiteRules(idb, entry.records), { added: 2, updated: 0, replaced: 0, unchanged: 0 });
        assert.equal(idb.query("select count(*) as n from memories where source = 'site' and site_id in ('42', '43')").get().n, 2);
    } finally {
        idb.close();
    }
});
