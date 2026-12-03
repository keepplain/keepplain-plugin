// The memory in Pi and Antigravity (docs/memory-plan.md on the site; the owner's decision of 27.11.2026: the memory needs
// no stopped prompt, only the records in the agent's context and a way to call remember). Pi: its extension passes the
// events to `keepplain hook pi …`, shows the person what the start lists, asks `hook pi reply` about a message that is a
// decision, and its tools run `keepplain mcp-call`. Antigravity: its hooks' output is turned into steps injected before
// the model's call, its tools come from this computer's server, and no reply decides there. The hooks and the program run
// as the agents run them; real sqlite, real git. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { memoryCommand } from '../../scripts/local/memory-hooks.mjs';
import { confirm, getMemory } from '../../scripts/local/memory-records.mjs';
import { setChatConfirm } from '../../scripts/local/memory-settings.mjs';
import { memoryPath, openMemory } from '../../scripts/local/memory-store.mjs';
import { RECORDS, serve } from '../../scripts/local/mcp.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-agents-'));
const repo = join(temp, 'shop');
const saved = {};

/** A KeepPlain folder with the local index on, as `keepplain index on` leaves it. */
function freshHome(name) {
    const home = join(temp, name);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));

    return home;
}
const envOf = (home) => ({ ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_GEMINI_DIR: join(temp, 'gemini'), KEEPPLAIN_NO_UPDATE_CHECK: '1' });
/** `keepplain …` as an agent's hook or tool runs it, with $input on stdin: the process. */
const keepplain = (home, args, input = '') => spawnSync(process.execPath, [KEEPPLAIN, ...args], { cwd: repo, encoding: 'utf8', input, env: envOf(home) });
const json = (run) => JSON.parse(run.stdout || '{}');
async function inStore(home, run) {
    const db = await openMemory(memoryPath(home));
    try {
        return run(db);
    } finally {
        db.close();
    }
}
const record = (home, id) => inStore(home, (db) => getMemory(db, id));
/** One of the memory's tools as Pi's extension calls it: the tool's answer. */
function piTool(home, session, name, args) {
    const run = keepplain(home, ['mcp-call', name, '--stdin', '--agent=pi'], JSON.stringify({ ...args, session_id: session, client: 'pi_plugin' }));
    assert.equal(run.status, 0, run.stderr);

    return JSON.parse(run.stdout);
}
const piHook = (home, name, session, extra = {}) => keepplain(home, ['hook', 'pi', name], JSON.stringify({ hook_event_name: name, session_id: session, transcript_path: null, cwd: repo, ...extra }));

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

test('Pi: the agent proposes with its tool, the next session lists the record, and the person\'s keep N is taken at the input event', { timeout: 90_000 }, async () => {
    const home = freshHome('kp-pi');
    const made = piTool(home, 'pi-work-1', 'remember', { when: 'always', kind: 'procedure', text: 'Deploys go out only from the release branch.', quote: 'нет, деплоим только из release' });
    assert.equal(made.status, 'candidate');
    // Quiet by default: the answer tells the agent to go on, and names no reply.
    assert.match(made.next, /Go on with the work/);
    assert.doesNotMatch(made.next, /keep \d/);

    // The next session, with a screen: the person is shown the record; the agent's context has the instruction, with
    // Pi's own name for the tool, and none of the candidate.
    const started = json(piHook(home, 'session-start', 'pi-next-1', { shows_messages: true }));
    assert.match(started.systemMessage, new RegExp(`#${made.id} \\(procedure\\): "Deploys go out only from the release branch\\."`));
    assert.match(started.systemMessage, new RegExp(`Type "keep ${made.id}" to accept it`));
    const context = started.hookSpecificOutput.additionalContext;
    assert.match(context, /call KeepPlain's remember tool with this session_id/);
    assert.ok(!context.includes('release branch'), context);

    // Pi's prompt event cannot stop a message, so it decides nothing; the input event's question does.
    const atPrompt = piHook(home, 'prompt', 'pi-next-1', { prompt: `keep ${made.id}` });
    assert.ok(!atPrompt.stdout.includes('"decision"'), atPrompt.stdout);
    assert.equal((await record(home, made.id)).status, 'candidate');
    assert.equal(piHook(home, 'reply', 'pi-next-1', { prompt: `keep ${made.id} please` }).stdout.trim(), '', 'not one command: nothing is answered');
    const reply = json(piHook(home, 'reply', 'pi-next-1', { prompt: `keep ${made.id}` }));
    assert.equal(reply.decision, 'block');
    assert.match(reply.reason, new RegExp(`^KeepPlain memory: keep ${made.id} done\\.`));
    const kept = await record(home, made.id);
    assert.equal(kept.status, 'active');
    assert.deepEqual(kept.history.map((e) => [e.event, e.by, e.way, e.session_id]), [['proposed', 'agent', 'mcp', 'pi-work-1'], ['confirmed', 'person', 'chat', 'pi-next-1']]);

    // From then on Pi's sessions start with it, and its tools read it.
    assert.match(json(piHook(home, 'session-start', 'pi-next-2', { shows_messages: true })).hookSpecificOutput.additionalContext, /- #\d+ \(procedure\) Deploys go out only from the release branch\./);
    assert.equal(piTool(home, 'pi-next-2', 'get_memory', { id: made.id }).status, 'active');

    // Without a screen (print mode) nothing is listed, so nothing can be decided by a reply: the count only.
    const second = piTool(home, 'pi-work-2', 'remember', { when: 'always', kind: 'fact', text: 'Application logs are kept one file per day.', quote: 'логи у нас по файлу на день' });
    const headless = json(piHook(home, 'session-start', 'pi-headless-1', { shows_messages: false }));
    assert.equal(headless.systemMessage, undefined);
    assert.equal(piHook(home, 'reply', 'pi-headless-1', { prompt: `keep ${second.id}` }).stdout.trim(), '');
    assert.equal((await record(home, second.id)).status, 'candidate');
});

test('Pi: without the local index the memory\'s tools say what is missing', () => {
    const home = join(temp, 'kp-pi-off');
    const run = keepplain(home, ['mcp-call', 'remember', '--stdin', '--agent=pi'], JSON.stringify({ session_id: 'pi-off-1', when: 'always', kind: 'fact', text: 'x', quote: 'x' }));
    assert.equal(run.status, 1);
    assert.match(run.stderr, /keepplain index on/);
});

test('Antigravity: the records and the instruction are injected as its hooks take them, and no reply decides there', { timeout: 90_000 }, async () => {
    const home = freshHome('kp-agy');
    const session = '0f2c1d3e-aaaa-bbbb-cccc-000011112222';
    const event = { conversationId: session, workspacePaths: [repo.replace(/\\/g, '/')], modelName: 'gemini' };
    const start = (id = session) => json(keepplain(home, ['hook', 'antigravity', 'session-start'], JSON.stringify({ ...event, conversationId: id })));
    const injected = (out) => out.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';

    // A record in force, confirmed in a terminal, and a candidate another agent proposed.
    const active = piTool(home, 'agy-seed-1', 'remember', { when: 'always', kind: 'fact', text: 'Mail of the shop goes out through Postmark.', quote: 'почта у нас через Postmark' });
    await inStore(home, (db) => assert.equal(confirm(db, active.id, { way: 'cli' }).ok, true));
    const waiting = piTool(home, 'agy-seed-2', 'remember', { when: 'always', kind: 'fact', text: 'The staging database is refreshed nightly.', quote: 'стейджинг обновляется каждую ночь' });

    const out = start();
    // Antigravity fails a hook whose output has a field it does not know: the steps to inject and nothing else.
    assert.deepEqual(Object.keys(out), ['injectSteps']);
    const text = injected(out);
    assert.match(text, /- #\d+ \(fact\) Mail of the shop goes out through Postmark\./);
    // The id alone on its line: no dot after it for the model to take as part of it.
    assert.match(text, new RegExp(`this session is\\nsession_id=${session}\\n`));
    assert.match(text, /call the remember tool of the keepplain server/);
    assert.ok(!text.includes('staging database'), 'a candidate is given to no session');
    // Nothing is listed to the person there (they do not see a hook's message), and the instruction is the quiet one
    // even with confirming in the chat turned on: a reply typed in Antigravity cannot be stopped before the model.
    setChatConfirm(true, home);
    assert.doesNotMatch(injected(start('0f2c1d3e-aaaa-bbbb-cccc-000011113333')), /keep N|tell them its number/);
    assert.equal(await memoryCommand({ agent: 'antigravity', session, prompt: `keep ${waiting.id}`, cwd: repo, home }), null);
    assert.equal((await record(home, waiting.id)).status, 'candidate');

    // Its server, started as mcp_config.json starts it, tells the agent the same: propose and go on.
    const input = new PassThrough();
    const output = new PassThrough();
    const replies = [];
    output.on('data', (chunk) => String(chunk).split('\n').filter(Boolean).forEach((l) => replies.push(JSON.parse(l))));
    const done = serve({ home, input, output, agent: 'antigravity' });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
    input.end();
    await done;
    const byId = Object.fromEntries(replies.map((r) => [r.id, r.result]));
    assert.doesNotMatch(byId[1].instructions, /keep N/);
    assert.doesNotMatch(byId[2].tools.find((t) => t.name === 'remember').description, /keep N/);
    // The same server for an agent it was not told about (Claude Code's) follows the setting.
    const loud = new PassThrough();
    const heard = [];
    const reader = new PassThrough();
    reader.on('data', (chunk) => String(chunk).split('\n').filter(Boolean).forEach((l) => heard.push(JSON.parse(l))));
    const told = serve({ home, input: loud, output: reader });
    loud.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
    await told;
    assert.match(heard[0].result.instructions, /keep N/);
});

test('the memory\'s tools Pi\'s extension registers are the server\'s: the same names and arguments, without the session', () => {
    const source = readFileSync(fileURLToPath(new URL('../../pi/extensions/keepplain.js', import.meta.url)), 'utf8');
    const block = source.slice(source.indexOf('const RECORDS = ['), source.indexOf('/** A message that is nothing but'));
    // Each tool's text: from its name to the next one's.
    const starts = [...block.matchAll(/name: '(\w+)', label:/g)];
    assert.deepEqual(starts.map((m) => m[1]), RECORDS.map((t) => t.name));
    for (const tool of RECORDS) {
        const at = starts.findIndex((m) => m[1] === tool.name);
        const text = block.slice(starts[at].index, starts[at + 1]?.index ?? block.length);
        const parameters = text.slice(text.indexOf('parameters: () => ({'));
        const wanted = Object.keys(tool.inputSchema.properties).filter((key) => !['session_id', 'client'].includes(key));
        for (const key of wanted) assert.match(parameters, new RegExp(`\\b${key}: Type\\.`), `${tool.name}.${key}`);
        assert.doesNotMatch(parameters, /\bsession_id: Type\./, tool.name);
    }
});
