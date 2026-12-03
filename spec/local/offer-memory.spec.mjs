// The waiting records offered at a session's start (docs/memory-plan.md on the site, section 3; the owner's decision of
// 27.11.2026, the way a handoff is offered): where the person sees a hook's message, the start of a session lists what
// the agents proposed, and a `keep N`, `drop N`, `keep all` or `drop all` typed there decides on it. The prompt hook
// answers from the store and the message never reaches the model, with confirming in the chat left off. Real sqlite, real
// git, the hooks run as Claude Code runs them. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { memoryAtStart, memoryCommand } from '../../scripts/local/memory-hooks.mjs';
import { getMemory } from '../../scripts/local/memory-records.mjs';
import { chatConfirmOn } from '../../scripts/local/memory-settings.mjs';
import { memoryPath, openMemory } from '../../scripts/local/memory-store.mjs';
import { callRecord } from '../../scripts/local/mcp.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-offer-'));
const repo = join(temp, 'shop');
const saved = {};

async function call(home, name, args) {
    const answer = await callRecord(home, name, args, { cwd: repo });
    assert.equal(answer.isError, false, answer.content[0].text);

    return JSON.parse(answer.content[0].text);
}
const propose = (home, session, text) => call(home, 'remember', { session_id: session, when: 'always', kind: 'fact', text, quote: 'нет, у нас это устроено иначе' });
async function record(home, id) {
    const db = await openMemory(memoryPath(home));
    try {
        return getMemory(db, id);
    } finally {
        db.close();
    }
}
/** A hook as Claude Code runs it, with $event on stdin: the process. */
const hook = (home, name, event) => spawnSync(process.execPath, [KEEPPLAIN, 'hook', 'claude-code', name], { cwd: repo, encoding: 'utf8', input: JSON.stringify({ cwd: repo, ...event }), env: { ...process.env, KEEPPLAIN_HOME: home } });
const start = (home, session, source = 'startup') => hook(home, 'session-start', { session_id: session, hook_event_name: 'SessionStart', source });
const type = (home, session, prompt) => hook(home, 'prompt', { session_id: session, hook_event_name: 'UserPromptSubmit', prompt });

before(() => {
    for (const [name, value] of Object.entries({ CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    mkdirSync(repo, { recursive: true });
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    git('init', '-q');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start');
});
after(() => {
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    rmSync(temp, { recursive: true, force: true });
});

test('the start of a session lists what waits, and a keep N typed there keeps it without the model, with chat off', { timeout: 60_000 }, async () => {
    const home = join(temp, 'kp-one');
    const made = await propose(home, 'sessionWork1', 'Очередь писем обслуживает Horizon.');
    assert.equal(chatConfirmOn(home), false);

    // The session the agent proposed it in was shown nothing by the hook: a reply there is words to the model.
    const early = type(home, 'sessionWork1', `keep ${made.id}`);
    assert.ok(!early.stdout.includes('"decision"'), early.stdout);
    assert.equal((await record(home, made.id)).status, 'candidate');

    // The next session: the person is shown the record itself and what to type; the agent's context gets none of it.
    const started = start(home, 'sessionNext1');
    assert.equal(started.status, 0, started.stderr);
    const out = JSON.parse(started.stdout);
    assert.match(out.systemMessage, /^KeepPlain memory: 1 record an agent proposed for this project waits for your decision\. No session gets it until you keep it\./);
    assert.match(out.systemMessage, new RegExp(`#${made.id} \\(fact\\): "Очередь писем обслуживает Horizon\\."`));
    assert.match(out.systemMessage, /From: "нет, у нас это устроено иначе"/);
    assert.match(out.systemMessage, new RegExp(`Type "keep ${made.id}" to accept it or "drop ${made.id}" to reject it`));
    assert.ok(!(out.hookSpecificOutput?.additionalContext ?? '').includes('Horizon'), 'a candidate is given to no session');

    // A message that is more than the command goes on to the model; the command alone is answered and stopped.
    const more = type(home, 'sessionNext1', `keep ${made.id} and run the tests`);
    assert.ok(!more.stdout.includes('"decision"'), more.stdout);
    assert.equal((await record(home, made.id)).status, 'candidate');
    const kept = type(home, 'sessionNext1', `keep ${made.id}`);
    assert.equal(kept.status, 0, kept.stderr);
    const answer = JSON.parse(kept.stdout);
    assert.equal(answer.decision, 'block');
    assert.match(answer.reason, new RegExp(`^KeepPlain memory: keep ${made.id} done\\. New sessions in this project start with it\\.`));
    assert.match(answer.reason, new RegExp(`Undo: drop ${made.id}`));
    const read = await record(home, made.id);
    assert.equal(read.status, 'active');
    assert.deepEqual(read.history.map((e) => [e.event, e.by, e.way, e.session_id]), [['proposed', 'agent', 'mcp', 'sessionWork1'], ['confirmed', 'person', 'chat', 'sessionNext1']]);

    // Nothing waits now: the next start says nothing to the person, and the agent's context has the record.
    const after = JSON.parse(start(home, 'sessionNext2').stdout);
    assert.equal(after.systemMessage, undefined);
    assert.match(after.hookSpecificOutput.additionalContext, /Очередь писем обслуживает Horizon/);

    // The undo, in the session that kept it.
    assert.match(JSON.parse(type(home, 'sessionNext1', `drop ${made.id}`).stdout).reason, new RegExp(`drop ${made.id} done, the keep is taken back`));
    assert.equal((await record(home, made.id)).status, 'archived');
});

test('five are listed and the rest counted; keep all takes the listed only, and never a text changed after it was read', { timeout: 60_000 }, async () => {
    const home = join(temp, 'kp-many');
    const ids = [];
    // A session proposes two records at most, so each comes from a session of its own.
    for (let i = 1; i <= 7; i++) ids.push((await propose(home, `sessionWork2${i}`, `Факт номер ${i} про магазин.`)).id);
    const say = (session, prompt) => memoryCommand({ agent: 'claude-code', session, prompt, cwd: repo, home });
    const statuses = async () => Promise.all(ids.map(async (id) => (await record(home, id)).status));

    // Where the person does not see a hook's message nothing is listed, so nothing can be decided by a reply.
    const counted = await memoryAtStart({ agent: 'cursor', session: 'sessionHidden1', cwd: repo, home });
    assert.match(counted.line, /^KeepPlain: 7 records the agents proposed for this project's memory wait for your decision; .*keepplain memory review$/);
    assert.equal(await say('sessionHidden1', 'keep all'), null);
    // Nor at a compaction, which comes in the middle of the work.
    assert.ok(!(await memoryAtStart({ agent: 'claude-code', session: 'sessionSquash1', cwd: repo, visible: true, source: 'compact', home })).line.includes('\n'));
    assert.equal(await say('sessionSquash1', `keep ${ids[0]}`), null);

    const listed = (await memoryAtStart({ agent: 'claude-code', session: 'sessionMany1', cwd: repo, visible: true, source: 'startup', home })).line;
    assert.match(listed, /^KeepPlain memory: 7 records the agents proposed for this project wait for your decision\./);
    for (const id of ids.slice(0, 5)) assert.ok(listed.includes(`#${id} (fact)`), listed);
    for (const id of ids.slice(5)) assert.ok(!listed.includes(`#${id} (fact)`), listed);
    assert.match(listed, /"keep all" or "drop all" for the 5 listed/);
    assert.match(listed, /\n2 more wait: keepplain memory review$/);

    // One that was not listed here is not decided here.
    assert.match((await say('sessionMany1', `keep ${ids[6]}`)).message, /was not proposed in this session and not listed at its start/);
    // The agent rewrites one after the person read it: their keep must not confirm a text they did not see.
    await call(home, 'revise_memory', { session_id: 'sessionWork22', id: ids[1], text: 'Факт номер два, уже другой.' });
    assert.match((await say('sessionMany1', `keep ${ids[1]}`)).message, /changed while you were deciding, so keep did nothing/);

    assert.match((await say('sessionMany1', `drop ${ids[0]}`)).message, new RegExp(`drop ${ids[0]} done\\. No session is given it`));
    const all = await say('sessionMany1', 'keep all');
    assert.match(all.message, /^KeepPlain memory: keep all done, 3 records\. New sessions in this project start with them\./);
    assert.match(all.message, new RegExp(`#${ids[1]} changed while you were deciding`));
    assert.deepEqual(await statuses(), ['archived', 'candidate', 'active', 'active', 'active', 'candidate', 'candidate']);

    // The next start lists what is left, with the changed one as it reads now; then it can be kept.
    const next = (await memoryAtStart({ agent: 'claude-code', session: 'sessionMany2', cwd: repo, visible: true, source: 'startup', home })).line;
    assert.match(next, /Факт номер два, уже другой\./);
    assert.match((await say('sessionMany2', 'drop all')).message, /^KeepPlain memory: drop all done, 3 records\. No session is given them\./);
    assert.deepEqual(await statuses(), ['archived', 'archived', 'active', 'active', 'active', 'archived', 'archived']);
});
