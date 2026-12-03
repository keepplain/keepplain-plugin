// The memory out of the agent's work (docs/memory-plan.md on the site, section 3; the owner's decision of 27.11.2026).
// By default an agent proposes a record silently and goes on with the work, a `keep N` typed in the session it was
// proposed in is words to the model, and the person hears of what waits at a session's start: here the one line with the
// count, for where they do not see a hook's message; the list they answer with `keep N` is in offer-memory.spec.
// `keepplain memory chat on` brings the reply in the chat back (its own tests: records.spec, cursor-memory.spec).
// Real sqlite, real git, the hooks run as the agents run them. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { main as memoryMain } from '../../scripts/local/memory-cli.mjs';
import { memoryAtStart, memoryCommand } from '../../scripts/local/memory-hooks.mjs';
import { acceptAllSite, archive, confirm, getMemory, ingestSiteRules } from '../../scripts/local/memory-records.mjs';
import { chatConfirmOn } from '../../scripts/local/memory-settings.mjs';
import { memoryPath, openMemory } from '../../scripts/local/memory-store.mjs';
import { callRecord, serve } from '../../scripts/local/mcp.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-quiet-'));
const repo = join(temp, 'shop');
const other = join(temp, 'blog');
const saved = {};

function repository(dir) {
    mkdirSync(dir, { recursive: true });
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    git('init', '-q');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start');
}

/** One call of a memory tool, as the agent's server runs it in $cwd: the tool's answer. */
async function call(home, name, args, cwd = repo) {
    const answer = await callRecord(home, name, args, { cwd });
    assert.equal(answer.isError, false, answer.content[0].text);

    return JSON.parse(answer.content[0].text);
}
const propose = (home, session, text, cwd = repo) => call(home, 'remember', { session_id: session, when: 'always', kind: 'fact', text, quote: 'нет, у нас это устроено иначе' }, cwd);
/** The store of $home, open for $run. */
async function inStore(home, run) {
    const db = await openMemory(memoryPath(home));
    try {
        return run(db);
    } finally {
        db.close();
    }
}
const statusOf = (home, id) => inStore(home, (db) => getMemory(db, id).status);
/** A hook as the agent runs it, with $event on stdin: the process. */
const hook = (home, agent, name, event) => spawnSync(process.execPath, [KEEPPLAIN, 'hook', agent, name], { cwd: repo, encoding: 'utf8', input: JSON.stringify({ cwd: repo, ...event }), env: { ...process.env, KEEPPLAIN_HOME: home } });
/** `keepplain memory chat …` as a person runs it. */
const chat = (home, ...args) => spawnSync(process.execPath, [KEEPPLAIN, 'memory', 'chat', ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_NO_UPDATE_CHECK: '1' } });

/** What the server says at initialize and of its remember tool, as an agent connecting to it reads them. */
async function served(home) {
    const input = new PassThrough();
    const output = new PassThrough();
    const replies = [];
    output.on('data', (chunk) => String(chunk).split('\n').filter(Boolean).forEach((l) => replies.push(JSON.parse(l))));
    const done = serve({ home, input, output });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
    input.end();
    await done;
    const byId = Object.fromEntries(replies.map((r) => [r.id, r.result]));

    return { instructions: byId[1].instructions, description: byId[2].tools.find((t) => t.name === 'remember').description };
}

/**
 * The five texts an agent reads about a record it proposes, gathered in $session: the line at the session's start, the
 * server's instructions, the remember tool's description, its answer, and revise_memory's answer on a record in force.
 */
async function agentTexts(home, session) {
    const start = (await memoryAtStart({ agent: 'claude-code', session, cwd: repo, tools: true, home })).context;
    const { instructions, description } = await served(home);
    const made = await propose(home, session, `Почта проекта идёт через Cloudflare (${session}).`);
    await inStore(home, (db) => assert.equal(confirm(db, made.id, { way: 'cli' }).ok, true));
    const revised = await call(home, 'revise_memory', { session_id: session, id: made.id, text: `Почта проекта идёт через Postmark (${session}).`, reason: 'Сменили провайдера.' });

    return { start, instructions, description, next: made.next, revise: revised.next };
}

before(() => {
    for (const [name, value] of Object.entries({ CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    repository(repo);
    repository(other);
});
after(() => {
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    rmSync(temp, { recursive: true, force: true });
});

test('by default every text an agent reads has it propose silently; with chat on they name keep N', { timeout: 60_000 }, async () => {
    const home = join(temp, 'kp-texts');
    assert.equal(chatConfirmOn(home), false, 'off until the person turns it on');

    const quiet = await agentTexts(home, 'sessionQuiet1');
    for (const [name, text] of Object.entries(quiet)) {
        // No number to pass on, no reply to ask for.
        assert.doesNotMatch(text, /keep N|keep \d|"keep|tell them its number|Tell the person its number/, name);
        assert.match(text, /do not tell (the person|them) about/i, name);
        // What holds in both modes: nothing is given until the person confirms, and the agent confirms nothing itself.
        assert.match(text, /until the person confirms it/, name);
        assert.match(text, /(never|not) confirm (it|one) yourself/i, name);
    }
    // The agent is still told to make the call, and to go on after it.
    assert.match(quiet.start, /call the remember tool of the keepplain server with this session_id/);
    assert.match(quiet.next, /Go on with the work/);

    const printed = [];
    const log = console.log;
    console.log = (line) => printed.push(String(line));
    try {
        await memoryMain(['chat', 'on'], { json: true, home });
    } finally {
        console.log = log;
    }
    assert.deepEqual(JSON.parse(printed[0]), { chat: true });
    const loud = await agentTexts(home, 'sessionLoud1');
    for (const [name, text] of Object.entries(loud)) assert.match(text, /keep (N|\d+)/, name);
    assert.match(loud.next, /Do not confirm it yourself/);
    assert.match(loud.instructions, /never confirm one yourself/);
});

test('by default a keep N typed in the chat goes to the model and the record stays a candidate', { timeout: 60_000 }, async () => {
    const home = join(temp, 'kp-reply');
    const session = 'sessionReply1';
    const made = await propose(home, session, 'Деплой только из ветки release.');

    for (const agent of ['claude-code', 'codex', 'cursor']) {
        for (const prompt of ['keep', `keep ${made.id}`, `drop ${made.id}`]) {
            assert.equal(await memoryCommand({ agent, session, prompt, cwd: repo, home }), null, `${agent}: ${prompt}`);
        }
    }
    // The prompt hook as Claude Code runs it: not stopped, nothing decided.
    const passed = hook(home, 'claude-code', 'prompt', { session_id: session, hook_event_name: 'UserPromptSubmit', prompt: `keep ${made.id}` });
    assert.equal(passed.status, 0, passed.stderr);
    assert.ok(!passed.stdout.includes('"decision"'), passed.stdout);
    assert.equal(await statusOf(home, made.id), 'candidate');

    // The person turns confirming in the chat on: the same message is now their decision, answered and stopped.
    const on = chat(home, 'on');
    assert.equal(on.status, 0, on.stderr);
    assert.match(on.stdout, /keep N/);
    const kept = hook(home, 'claude-code', 'prompt', { session_id: session, hook_event_name: 'UserPromptSubmit', prompt: `keep ${made.id}` });
    assert.equal(JSON.parse(kept.stdout).decision, 'block');
    assert.equal(await statusOf(home, made.id), 'active');

    // And off again: the next one stays a candidate.
    assert.equal(chat(home, 'off').status, 0);
    assert.equal(chatConfirmOn(home), false);
    const second = await propose(home, session, 'Логи приложения лежат в storage/logs.');
    assert.equal(await memoryCommand({ agent: 'claude-code', session, prompt: `keep ${second.id}`, cwd: repo, home }), null);
    assert.equal(await statusOf(home, second.id), 'candidate');
    assert.equal(chat(home, 'maybe').status, 1);
});

test('a session\'s start tells the person how many proposed records wait, in one line with the site\'s rules, and nothing when none do', { timeout: 60_000 }, async () => {
    const home = join(temp, 'kp-waiting');
    const line = async (cwd = repo) => (await memoryAtStart({ agent: 'claude-code', session: 'sessionWait9', cwd, home }))?.line ?? null;
    assert.equal(await line(), null, 'no store yet');

    const first = await propose(home, 'sessionWait1', 'Очередь писем обслуживает Horizon.');
    assert.match(await line(), /^KeepPlain: 1 record an agent proposed for this project's memory waits for your decision; .*Review: keepplain memory review$/);
    assert.equal(await line(other), null, 'another project has nothing waiting');

    // This is the line where the person does not see a hook's message (the Codex app, Cursor) and the model says it.
    // Where they do see one, the records themselves are listed with the replies that decide on them: offer-memory.spec.

    const second = await propose(home, 'sessionWait1', 'Кэш конфигурации в проде всегда включён.');
    assert.match(await line(), /^KeepPlain: 2 records the agents proposed for this project's memory wait for your decision/);

    // Rules from the site wait too: still one line, and one command for both.
    await inStore(home, (db) => ingestSiteRules(db, [{ id: 'rule-1', version: 'v1', scope: 'everywhere', line: 'Run the full suite before reporting.' }]));
    const both = await line();
    assert.match(both, /2 records the agents proposed for this project's memory and 1 rule from the site wait for your decision; .*Review: keepplain memory review$/);
    assert.ok(!both.includes('\n'), both);
    assert.match(await line(other), /^KeepPlain: 1 rule from the site waits to be accepted .*Review: keepplain memory review --site$/, 'a project with nothing proposed hears of the site\'s rules alone');

    // The person decides: one kept, one dropped. Only the site's rules are left; accepted, nothing waits.
    await inStore(home, (db) => {
        assert.equal(confirm(db, first.id, { way: 'cli' }).ok, true);
        assert.equal(archive(db, second.id, { reason: 'rejected' }).ok, true);
    });
    assert.match(await line(), /^KeepPlain: 1 rule from the site waits to be accepted/);
    await inStore(home, (db) => assert.equal(acceptAllSite(db), 1));
    assert.equal(await line(), null);
});
