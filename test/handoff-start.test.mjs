// How handoff starts the next agent: from the same start line lib/detect.mjs gives the app's "In a terminal", the
// program by its full path. An agent only in its desktop app (Codex's copy in ~/.codex/plugins/.plugin-appserver, which
// a terminal runs only with --no-daemon; the Claude app's claude.exe; the Cursor CLI where its installer put it) starts
// as well, and an agent with no program here is said in words, without a command that would not work. Everything is a
// fake folder; the agent the printed line runs is a stand-in that writes down what it was given.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { detectAgents } from '../scripts/lib/detect.mjs';
import { briefPointer, handoffTargets, startCommand } from '../scripts/lib/handoff.mjs';
import { coders } from './helpers.mjs';

const run = promisify(execFile);
const fake = fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url));
const win = process.platform === 'win32';
const exe = win ? '.exe' : '';
const SID = '11111111-2222-4333-8444-555555555555';

let dir;
let bin;
let env;
const agent = (id) => detectAgents(env).find((a) => a.id === id);

/** An empty file where it stands for a program. */
function file(...parts) {
    mkdirSync(join(dir, ...parts.slice(0, -1)), { recursive: true });
    writeFileSync(join(dir, ...parts), '');

    return join(dir, ...parts);
}

/** A program in PATH that writes down what it was given (test/fixtures/fake-agent.mjs). */
function inPath(name) {
    mkdirSync(bin, { recursive: true });
    if (win) {
        writeFileSync(join(bin, `${name}.cmd`), `@"${process.execPath}" "${fake}" ${name} %*\r\n`);

        return join(bin, `${name}.cmd`);
    }
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${fake}" ${name} "$@"\n`);
    chmodSync(join(bin, name), 0o755);

    return join(bin, name);
}

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ct-handoff-start-'));
    // A folder with a space and a quote: the printed line has to carry the path whole.
    bin = join(dir, "bin O'Neil");
    env = {
        PATH: bin,
        Path: bin,
        CLAUDE_CONFIG_DIR: join(dir, 'claude'),
        CODEX_HOME: join(dir, 'codex'),
        KEEPPLAIN_CLAUDE_APP_DATA: join(dir, 'app'),
        LOCALAPPDATA: join(dir, 'local'),
        KEEPPLAIN_GEMINI_DIR: join(dir, 'gemini'),
        CURSOR_CONFIG_DIR: join(dir, 'cursor'),
        PI_CODING_AGENT_DIR: join(dir, 'pi'),
    };
});

test("the Codex desktop app's copy starts a new session only without the background server, as it resumes one", () => {
    const copy = file('codex', 'plugins', '.plugin-appserver', `codex${exe}`);
    assert.deepEqual(agent('codex').start, [copy, '--no-daemon', '{prompt}']);
    assert.deepEqual(agent('codex').resume, [copy, 'resume', '--no-daemon', '{session}']);
});

test('a codex in PATH is packaged: it starts as it is, and wins over the desktop copy', () => {
    file('codex', 'plugins', '.plugin-appserver', `codex${exe}`);
    const codex = inPath('codex');
    assert.deepEqual(agent('codex').start, [codex, '{prompt}']);
});

test("the Claude desktop app's claude starts by its full path; Cursor's CLI where its installer put it too", () => {
    const claude = file('app', 'claude-code', '2.1.334', 'b1', win ? 'claude.exe' : 'claude');
    assert.deepEqual(agent('claude-code').start, [claude, '{prompt}']);
    if (win) {
        const cursor = file('local', 'cursor-agent', 'cursor-agent.exe');
        assert.deepEqual(agent('cursor').start, [cursor, '{prompt}']);
    }
});

test('Pi and Antigravity keep their words: pi <prompt>, agy -i <prompt>', () => {
    const pi = inPath('pi');
    const agy = inPath('agy');
    assert.deepEqual(agent('pi').start, [pi, '{prompt}']);
    assert.deepEqual(agent('antigravity').start, [agy, '-i', '{prompt}']);
});

test('an agent here without its program has no start line, and handoff prints no command for it', () => {
    mkdirSync(join(dir, 'codex'), { recursive: true });
    mkdirSync(join(dir, 'cursor'), { recursive: true });
    for (const id of ['codex', 'claude-code', 'cursor', 'pi', 'antigravity']) assert.equal(agent(id).start, false, id);
    const target = handoffTargets('claude-code', env).find((t) => t.id === 'codex');
    assert.equal(target.start, false);
    assert.equal(startCommand(target, join(dir, 'b.md'), 'win32'), null);
    assert.equal(startCommand(target, join(dir, 'b.md'), 'linux'), null);
});

test('handoff takes its targets\' start lines from detection, and nowhere else', () => {
    const copy = file('codex', 'plugins', '.plugin-appserver', `codex${exe}`);
    inPath('pi');
    const targets = handoffTargets('claude-code', env);
    for (const t of targets) assert.deepEqual(t.start, agent(t.id).start, t.id);
    const codex = targets.find((t) => t.id === 'codex');
    assert.equal(startCommand(codex, 'C:\\h\\b.md', 'win32'), `& '${copy.replace(/'/g, "''")}' --no-daemon '${briefPointer('C:\\h\\b.md')}'`);
});

/** A Claude Code session of the fake folder, for handoff to brief. */
function session() {
    const folder = join(dir, 'claude', 'projects', 'p');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${SID}.jsonl`), `${JSON.stringify({ type: 'user', sessionId: SID, cwd: dir, message: { role: 'user', content: 'fix the build' } })}\n`);
    writeFileSync(join(dir, 'state.json'), '{}');
    writeFileSync(join(dir, 'calls.log'), '');

    return { ...process.env, ...env, KEEPPLAIN_HOME: join(dir, 'ct'), KEEPPLAIN_NO_UPDATE_CHECK: '1', FAKE_AGENT_STATE: join(dir, 'state.json'), FAKE_AGENT_LOG: join(dir, 'calls.log') };
}

test('the line handoff prints runs the agent by its path with the brief, from a folder outside PATH as well', async () => {
    const codex = inPath('codex');
    const full = session();
    const { stdout } = await run(...coders(['handoff', 'codex', `--session=${SID}`, '--no-copy', '--json']), { env: full, cwd: dir });
    const out = JSON.parse(stdout.trim().split('\n').at(-1));
    const command = out.targets[0].command;
    assert.ok(existsSync(out.file));
    assert.ok(command.includes(win ? `'${codex.replace(/'/g, "''")}'` : codex.replace(/'/g, `'\\''`)), command);
    // The line runs in a shell whose PATH has no agent at all: the program goes by its path.
    const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
    const shellEnv = { ...full, PATH: win ? system : '/usr/bin:/bin', Path: undefined };
    // The stand-in knows no such command and ends with 1: what counts is what it was given.
    const started = win ? run(join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', command], { env: shellEnv, cwd: dir }) : run('sh', ['-c', command], { env: shellEnv, cwd: dir });
    // What it was given, as each system's line gives it: on Windows the words naming the brief's file, elsewhere the brief.
    await started.catch((e) => assert.match(e.stderr, win ? /fake codex: unknown command Continue the work/ : /fake codex: unknown command # Handoff from Claude Code\n/));
    const calls = readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].agent, 'codex');
    assert.deepEqual(calls[0].args, win ? [briefPointer(out.file)] : [readFileSync(out.file, 'utf8')]);
});

test('Codex here without a program: handoff says so in words, prints no command, and the brief is still written', async () => {
    mkdirSync(join(dir, 'codex'), { recursive: true });
    const full = session();
    const r = await run(...coders(['handoff', 'codex', `--session=${SID}`, '--no-copy']), { env: full, cwd: dir });
    assert.match(r.stdout, /Codex: no program on this computer starts it from a terminal; paste the brief into its chat\./);
    assert.doesNotMatch(r.stdout, /Or start Codex on it/);
    assert.doesNotMatch(r.stdout, /^\s+(&|codex)\b/m);
    const json = JSON.parse((await run(...coders(['handoff', 'codex', `--session=${SID}`, '--no-copy', '--json']), { env: full, cwd: dir })).stdout.trim().split('\n').at(-1));
    assert.equal(json.targets[0].command, null);
    assert.ok(existsSync(json.file));
    const listed = (await run(...coders(['handoff', '--targets']), { env: full, cwd: dir })).stdout;
    assert.match(listed, /codex: Codex \(no program here starts it from a terminal: the brief goes to the clipboard only\)/);
});
