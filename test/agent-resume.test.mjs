// How a terminal goes on with an agent's session (agents[].resume of status --json), apart from cli, the program run for
// the agent's plugins. The copy of Codex the desktop app keeps in ~/.codex/plugins/.plugin-appserver is no packaged CLI:
// its terminal UI stops with "this CLI has no complete local package" unless it runs without the shared background
// server, so its line has --no-daemon; a `codex` in PATH is packaged and has none. Everything here is a fake folder.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { detectAgents } from '../scripts/lib/agents.mjs';
import { coders } from './helpers.mjs';

const run = promisify(execFile);
const fake = fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url));
const exe = process.platform === 'win32' ? '.exe' : '';

let dir;
let env;
const agent = (id) => detectAgents(env).find((a) => a.id === id);

/** An empty file where it stands for a program. */
function file(...parts) {
    mkdirSync(join(dir, ...parts.slice(0, -1)), { recursive: true });
    writeFileSync(join(dir, ...parts), '');

    return join(dir, ...parts);
}

/** A program in PATH that answers as the fake agent does. */
function inPath(name) {
    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    if (process.platform === 'win32') {
        writeFileSync(join(bin, `${name}.cmd`), `@"${process.execPath}" "${fake}" ${name} %*\r\n`);

        return join(bin, `${name}.cmd`);
    }
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${fake}" ${name} "$@"\n`);
    chmodSync(join(bin, name), 0o755);

    return join(bin, name);
}

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ct-agent-resume-'));
    env = {
        PATH: join(dir, 'bin'),
        Path: join(dir, 'bin'),
        CLAUDE_CONFIG_DIR: join(dir, 'claude'),
        CODEX_HOME: join(dir, 'codex'),
        KEEPPLAIN_CLAUDE_APP_DATA: join(dir, 'app'),
        LOCALAPPDATA: join(dir, 'local'),
    };
});

test("the Codex desktop app's copy is the plugins' program, and a terminal goes on with it only without the background server", () => {
    const copy = file('codex', 'plugins', '.plugin-appserver', `codex${exe}`);
    assert.equal(agent('codex').cli, copy);
    assert.deepEqual(agent('codex').resume, [copy, 'resume', '--no-daemon', '{session}']);
});

test('a codex in PATH is a packaged CLI: it goes on as it is, and wins over the desktop copy', () => {
    file('codex', 'plugins', '.plugin-appserver', `codex${exe}`);
    const codex = inPath('codex');
    assert.equal(agent('codex').cli, codex);
    assert.deepEqual(agent('codex').resume, [codex, 'resume', '{session}']);
});

test('Codex that is here with no program at all: no terminal line (false), not an unknown one', () => {
    mkdirSync(join(dir, 'codex'), { recursive: true });
    assert.equal(agent('codex').present, true);
    assert.equal(agent('codex').cli, null);
    assert.equal(agent('codex').resume, false);
});

test("the Claude desktop app's Claude Code is the whole CLI: claude --resume", () => {
    const claude = file('app', 'claude-code', '2.1.334', 'b1', process.platform === 'win32' ? 'claude.exe' : 'claude');
    assert.deepEqual(agent('claude-code').resume, [claude, '--resume', '{session}']);
    mkdirSync(join(dir, 'claude'), { recursive: true });
    const inPathClaude = inPath('claude');
    assert.deepEqual(agent('claude-code').resume, [inPathClaude, '--resume', '{session}']);
});

test('Claude Code with no program: false', () => {
    mkdirSync(join(dir, 'claude'), { recursive: true });
    assert.equal(agent('claude-code').present, true);
    assert.equal(agent('claude-code').resume, false);
});

test('where the line is not known here it is null, even with the program found: Cursor and Antigravity', () => {
    const cursor = file('local', 'cursor-agent', 'cursor-agent.exe');
    if (process.platform === 'win32') assert.equal(agent('cursor').cli, cursor);
    const agy = inPath('agy');
    assert.equal(agent('antigravity').cli, agy);
    for (const id of ['cursor', 'antigravity']) assert.equal(agent(id).resume, null, id);
    // Not known stays not known with no program as well: "no program" is not said of them.
    for (const id of ['cursor', 'antigravity']) assert.equal(detectAgents({ ...env, PATH: '', Path: '', LOCALAPPDATA: join(dir, 'none') }).find((a) => a.id === id).resume, null, id);
});

test('Pi goes on with a session by its id: pi --session <id>, the program by its full path; false without one', () => {
    assert.equal(agent('pi').resume, false);
    const pi = inPath('pi');
    assert.deepEqual(agent('pi').resume, [pi, '--session', '{session}']);
    assert.deepEqual(agent('pi').start, [pi, '{prompt}'], 'its start line stays as it was');
});

/** status --json's agents, run with the fake folders. */
async function statusAgents() {
    writeFileSync(join(dir, 'state.json'), '{}');
    const full = {
        ...process.env,
        ...env,
        KEEPPLAIN_HOME: join(dir, 'ct'),
        FAKE_AGENT_STATE: join(dir, 'state.json'),
        FAKE_AGENT_LOG: join(dir, 'calls.log'),
        KEEPPLAIN_NO_UPDATE_CHECK: '1',
    };
    delete full.KEEPPLAIN_URL;
    delete full.KEEPPLAIN_AUTO;
    const { stdout } = await run(...coders(['status', '--json']), { env: full, cwd: dir });

    return JSON.parse(stdout).agents;
}

test('status --json gives each agent its resume next to its cli', async () => {
    const claude = inPath('claude');
    const codex = inPath('codex');
    const pi = inPath('pi');
    mkdirSync(join(dir, 'claude'), { recursive: true });
    mkdirSync(join(dir, 'codex'), { recursive: true });
    const agents = await statusAgents();
    const of = (id) => agents.find((a) => a.id === id);
    assert.equal(of('claude-code').cli, claude);
    assert.deepEqual(of('claude-code').resume, [claude, '--resume', '{session}']);
    assert.equal(of('codex').cli, codex);
    assert.deepEqual(of('codex').resume, [codex, 'resume', '{session}']);
    assert.equal(of('pi').cli, pi);
    assert.deepEqual(of('pi').resume, [pi, '--session', '{session}']);
    for (const id of ['cursor', 'antigravity']) assert.equal(of(id).resume, null, id);
});

test('status --json keeps the no apart from the unknown: Codex here without a program is false', async () => {
    mkdirSync(join(dir, 'codex'), { recursive: true });
    const codex = (await statusAgents()).find((a) => a.id === 'codex');
    assert.equal(codex.present, true);
    assert.equal(codex.cli, null);
    assert.equal(codex.resume, false);
});
