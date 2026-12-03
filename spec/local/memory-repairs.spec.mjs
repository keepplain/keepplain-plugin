// What the conformance audit of 27.11.2026 found broken (docs/memory-conformance-2026-11-27.md on the site), each as
// the person or the agent meets it: the site's rules reaching the memory from a warm cache (No. 60), a record put in force
// without a terminal (No. 113, 114), taking back a kept replacement (No. 43), two records of one area on one anchor
// (No. 84), a team's rules kept apart from the person's (No. 15), review outside a project's folder (No. 147), and a
// record that matched a prompt but did not fit.
// Real sqlite, real git. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { projectOf } from '../../scripts/lib/git.mjs';
import { PrivacyScan } from '../../scripts/lib/privacy.mjs';
import { fetchRules } from '../../scripts/lib/rules.mjs';
import { main as memoryMain } from '../../scripts/local/memory-cli.mjs';
import { memoryAtStart, memoryCommand } from '../../scripts/local/memory-hooks.mjs';
import { acceptAllSite, confirm, feed, getMemory, ingestSiteRules, knowledge, promptFeed, remember, reviseMemory } from '../../scripts/local/memory-records.mjs';
import { memoryPath, openMemory, projectKeys } from '../../scripts/local/memory-store.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-repairs-'));
const home = join(temp, 'kp');
const repo = join(temp, 'shop');
const saved = {};
const newScan = () => new PrivacyScan();
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function repository(dir, files = {}) {
    mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    git(dir, 'init', '-q');
    git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '-A');
    git(dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start');
}

let db;
const STACKS = ['laravel', 'php'];
/**
 * The project of a folder, asked of git once per folder for the file. Asked anew at every step, one test had git run
 * fourteen times, near the 5 s the runner gives a test; a git the runner stopped then read as "no project".
 */
const named = new Map();
const projectAt = (at) => {
    if (!named.has(at)) named.set(at, projectOf(at));
    return named.get(at);
};
const keys = () => projectKeys(db, projectAt(repo));
const propose = (args, at = repo) => remember(db, { when: 'always', kind: 'fact', quote: 'так и есть', ...args }, { project: projectAt(at), keys: projectKeys(db, projectAt(at)), stacks: STACKS, newScan });
/** A record in force, confirmed in a terminal. */
function inForce(args, at = repo) {
    const made = propose(args, at);
    assert.equal(made.status, 'candidate', JSON.stringify(made));
    assert.equal(confirm(db, made.id, { way: 'cli' }).ok, true);

    return made.id;
}
async function printed(run) {
    const lines = [];
    const log = console.log;
    console.log = (line) => lines.push(String(line));
    try {
        await run();
    } finally {
        console.log = log;
    }

    return lines.join('\n');
}

before(async () => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    repository(repo, { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }), 'mail.php': '<?php\n' });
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

test('rules kept before the site sent records are fetched whole, so a warm cache cannot keep them from the memory', { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(temp, 'rules-'));
    const old = { hash: 'h1', text: '## KeepPlain rules\n- Always answer in Russian.\n', full_text: '## KeepPlain rules\n- Always answer in Russian.\n', matched: [], rules: 1, sections: [], team: null };
    const withRecords = { ...old, records: [{ id: '42', version: 'abc123def456', scope: 'everywhere', stack: '*', label: 'Everywhere', from: 'yours', line: 'Always answer in Russian.', keywords: [] }] };
    const asked = [];
    /** The site: 304 to whoever names the hash it has, as it does (its hash does not cover the records). */
    const site = (body) => async (path, headers) => {
        asked.push(headers['If-None-Match'] ?? null);

        return headers['If-None-Match'] === '"h1"' ? { status: 304, ok: false } : { status: 200, ok: true, json: async () => body };
    };

    // The plugin of before M2 kept an entry without records.
    assert.equal((await fetchRules('http://x', repo, site(old), dir)).records, null);
    // The program with the memory asks again: not conditionally, or the site would answer 304 and nothing would arrive.
    const entry = await fetchRules('http://x', repo, site(withRecords), dir);
    assert.equal(asked.at(-1), null, 'no If-None-Match while the entry has no records');
    assert.equal(entry.records.length, 1);
    // From then on the fetch is conditional again, and a 304 keeps the records for the memory.
    const again = await fetchRules('http://x', repo, site(withRecords), dir);
    assert.equal(asked.at(-1), '"h1"');
    assert.equal(again.records.length, 1);
});

test('gate: a record is put in force, or pinned, only from a terminal; an agent\'s shell is refused', { timeout: 60_000 }, async () => {
    const opts = { home, cwd: repo };
    const add = ['add', '--kind', 'fact', '--text', 'The agent wrote this one for itself.', '--scope', 'everywhere'];
    await assert.rejects(memoryMain(add, { ...opts, interactive: false }), /in a terminal/);
    assert.equal(db.query("select count(*) as n from memories where text like 'The agent wrote%'").get().n, 0);

    // A person at a terminal; the agents' variables found in the environment are kept in the history, as for confirm.
    await printed(() => memoryMain(['add', '--kind', 'preference', '--text', 'Answers in this project are in Russian.'], { ...opts, interactive: true, env: { CLAUDECODE: '1' } }));
    const mine = db.query("select id from memories where text like 'Answers in this project%'").get();
    const read = getMemory(db, mine.id);
    assert.equal(read.status, 'active');
    assert.deepEqual(read.history.map((e) => [e.event, e.by, e.way, e.note]), [['added', 'person', 'cli', 'environment: CLAUDECODE']]);

    await assert.rejects(memoryMain(['pin', String(mine.id)], { ...opts, interactive: false }), /in a terminal/);
    assert.equal(getMemory(db, mine.id).pinned, false);
    await printed(() => memoryMain(['pin', String(mine.id)], { ...opts, interactive: true }));
    assert.equal(getMemory(db, mine.id).pinned, true);
});

test('taking back a kept replacement puts the record it replaced in force again', { timeout: 60_000 }, async () => {
    const old = inForce({ session_id: 's-undo-1', text: 'Mail of the shop goes out through Cloudflare.' });
    const next = reviseMemory(db, { session_id: 's-undo-2', id: old, text: 'Mail of the shop goes out through Postmark.', reason: 'The provider changed.' }, { newScan });
    assert.equal(next.replaces, old);

    // The next session lists the replacement with what it would replace; the person keeps it, then takes that back.
    const say = (prompt) => memoryCommand({ agent: 'claude-code', session: 's-undo-3', prompt, cwd: repo, home });
    const listed = (await memoryAtStart({ agent: 'claude-code', session: 's-undo-3', cwd: repo, visible: true, source: 'startup', home })).line;
    assert.match(listed, new RegExp(`Replaces #${old}: "Mail of the shop goes out through Cloudflare\\."`));
    const kept = (await say(`keep ${next.id}`)).message;
    assert.match(kept, new RegExp(`#${next.id} replaced #${old}.*Undo: drop ${next.id}`));
    assert.equal(getMemory(db, old).status, 'superseded');

    const undone = (await say(`drop ${next.id}`)).message;
    assert.match(undone, new RegExp(`#${old}, which it replaced, is in force again`));
    assert.equal(getMemory(db, next.id).status, 'archived');
    const back = getMemory(db, old);
    assert.equal(back.status, 'active');
    assert.equal(back.superseded_by, null);
    assert.equal(back.history.at(-1).event, 'restored');
    assert.ok(feed(db, keys(), { stacks: STACKS }).some((m) => m.id === old), 'and sessions start with it again');
});

test('two records of one area on one anchor are both given; only a narrower area overrides a broader one', { timeout: 60_000 }, () => {
    const anchors = [{ type: 'file', value: 'mail.php', role: 'relates_to' }];
    const first = inForce({ session_id: 's-topic-1', text: 'Outgoing mail is queued, never sent inline.', anchors });
    const second = inForce({ session_id: 's-topic-2', text: 'Mail templates live next to the mailer class.', anchors });
    const broad = inForce({ session_id: 's-topic-3', scope: 'stack', stack: 'laravel', text: 'Laravel mailers are tested with the array driver.', anchors });

    for (const given of [feed(db, keys(), { stacks: STACKS }), knowledge(db, keys(), STACKS)]) {
        const ids = given.map((m) => m.id);
        assert.ok(ids.includes(first) && ids.includes(second), 'neither project record hides the other');
        assert.ok(!ids.includes(broad), 'the stack record on the same file gives way to the project\'s');
    }
});

test('a record that matched a prompt but did not fit is given by a later prompt of the session', { timeout: 60_000 }, () => {
    const when = { label: 'Invoices', keywords: ['invoice', 'invoices', 'billing'] };
    const a = inForce({ session_id: 's-fit-1', kind: 'procedure', text: 'Invoices are numbered per calendar year.', when });
    const b = inForce({ session_id: 's-fit-2', kind: 'procedure', text: 'Billing runs on the first working day of the month.', when });
    const ask = () => promptFeed(db, { keys: keys(), stacks: STACKS, prompt: 'change how invoices are numbered in billing', session: 's-fit-3', limit: 1 }).map((m) => m.id);

    const firstTime = ask();
    assert.equal(firstTime.length, 1);
    const later = ask();
    assert.deepEqual([...firstTime, ...later].sort(), [a, b].sort(), 'the one left out the first time comes the second');
    assert.deepEqual(ask(), [], 'and none is given twice');
});

test('a team\'s rule from the site is kept for the repository it came for, and reaches no other project', { timeout: 60_000 }, () => {
    const client = join(temp, 'client');
    repository(client, { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }) });
    const clientKeys = projectKeys(db, projectAt(client));
    const rules = [
        { id: 'team-1', version: 'v1', scope: 'everywhere', stack: '*', from: 'Acme team', team: 'acme', line: 'Acme: never push to main without a review.', keywords: [] },
        { id: 'team-2', version: 'v1', scope: 'stack', stack: 'laravel', from: 'Acme team', team: 'acme', line: 'Acme: restart Horizon through the deploy pipeline.', keywords: ['horizon', 'queue', 'deploy'] },
        { id: 'mine-1', version: 'v1', scope: 'everywhere', stack: '*', from: 'yours', team: null, line: 'Stop after the commit unless asked to push.', keywords: [] },
    ];
    // Fetched for the shop, the team's repository; the person accepts them.
    assert.deepEqual(ingestSiteRules(db, rules, { project: projectAt(repo) }), { added: 3, updated: 0, replaced: 0, unchanged: 0 });
    // A team's rule that comes with no repository to keep it for is left out.
    assert.equal(ingestSiteRules(db, [{ ...rules[0], id: 'team-9' }]).added, 0);
    acceptAllSite(db);

    const atStart = (k) => feed(db, k, { stacks: STACKS }).map((m) => m.text);
    const atPrompt = (k, session) => promptFeed(db, { keys: k, stacks: STACKS, prompt: 'restart the horizon queue after the deploy', session }).map((m) => m.text);
    assert.ok(atStart(keys()).includes('Acme: never push to main without a review.'));
    assert.ok(atPrompt(keys(), 's-team-1').includes('Acme: restart Horizon through the deploy pipeline.'));
    // Another client's repository, on the same stack: the person's own rule, none of the team's.
    assert.ok(atStart(clientKeys).includes('Stop after the commit unless asked to push.'));
    assert.ok(!atStart(clientKeys).some((t) => t.startsWith('Acme:')));
    assert.deepEqual(atPrompt(clientKeys, 's-team-2'), []);

    // A second repository of the team gets its own copies when its rules are fetched; the person's rule is not doubled.
    assert.deepEqual(ingestSiteRules(db, rules, { project: projectAt(client) }), { added: 2, updated: 0, replaced: 0, unchanged: 1 });
    assert.deepEqual(ingestSiteRules(db, rules, { project: projectAt(repo) }), { added: 0, updated: 0, replaced: 0, unchanged: 3 });
});

test('review in a folder that is no project goes through what waits in every project, each named', { timeout: 60_000 }, async () => {
    const blog = join(temp, 'blog');
    repository(blog);
    const inShop = propose({ session_id: 's-rev-1', text: 'The shop deploys on Fridays.' });
    const inBlog = propose({ session_id: 's-rev-2', text: 'The blog is built with a static generator.' }, blog);
    const nowhere = mkdtempSync(join(temp, 'loose-'));
    assert.equal(projectOf(nowhere), null);

    // In one project's folder: that project's, and a word about the rest.
    const answers = [];
    const one = await printed(() => memoryMain(['review'], { home, cwd: blog, interactive: true, ask: async (q) => { answers.push(q); return 's'; } }));
    assert.match(one, /The blog is built with a static generator/);
    assert.doesNotMatch(one, /The shop deploys on Fridays/);
    assert.match(one, /more wait in other projects: keepplain memory review --all/);

    // Outside any project: all of them, each under its project's name; the person keeps them.
    const all = await printed(() => memoryMain(['review'], { home, cwd: nowhere, interactive: true, ask: async () => 'k' }));
    assert.match(all, /waiting in every project/);
    assert.match(all, /shop\n#\d+ \(fact\): "The shop deploys on Fridays\."/);
    assert.match(all, /blog\n#\d+ \(fact\): "The blog is built with a static generator\."/);
    assert.equal(getMemory(db, inShop.id).status, 'active');
    assert.equal(getMemory(db, inBlog.id).status, 'active');
});
