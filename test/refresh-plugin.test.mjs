// keepplain refresh-plugin --agent=a,b|all --json (the app's "bring the plugin to this version"): the connected agents
// named get the plugin of this program's version, each told apart, one failing does not stop the others, and nothing
// else is touched: not auto mode, not the git hooks, not the index, not the account. Without flags it is what `keepplain
// update` runs, as before. Against stand-ins for the claude and codex commands (fixtures/fake-agent.mjs).
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { coders } from './helpers.mjs';

const run = promisify(execFile);
const fake = fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url));
const SITE = 'https://keepplain.com';
const OLD = '0.19.0';

let dir;
let env;
let repo;
const ct = (...parts) => join(dir, 'ct', ...parts);
const cli = (args, { cwd = dir, extra = {} } = {}) =>
    run(...coders(args), { env: { ...env, ...extra }, cwd }).then(
        ({ stdout }) => ({ ok: true, code: 0, out: stdout }),
        (e) => ({ ok: false, code: e.code, out: e.stdout + e.stderr }),
    );
const lines = (out) => out.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
const calls = () => readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const agentState = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
/** Every file of KeepPlain's folder but the laid-out plugin, with its text: what refresh-plugin must leave as it is. */
function kept() {
    const root = ct();
    return Object.fromEntries(readdirSync(root, { recursive: true }).map(String).filter((f) => !f.startsWith('plugin') && statSync(join(root, f)).isFile()).sort().map((f) => [f, readFileSync(join(root, f), 'utf8')]));
}
const hookFile = (kind) => join(repo, '.git', 'hooks', kind);
const hooksNow = () => ['prepare-commit-msg', 'pre-push'].map((k) => [k, readFileSync(hookFile(k), 'utf8'), statSync(hookFile(k)).mtimeMs]);
/** The version of ours each stand-in says it has, as an older program installed it. */
function installedAs(version) {
    const all = agentState();
    for (const agent of ['claude', 'codex']) all[agent].plugins['keepplain@keepplain-local'] = version;
    writeFileSync(join(dir, 'state.json'), JSON.stringify(all));
}

/** Claude Code and Codex connected by enable, in a repository with the git hooks; auto mode on, the index on, signed in. */
beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ct-refresh-'));
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    for (const agent of ['claude', 'codex']) {
        if (process.platform === 'win32') writeFileSync(join(bin, `${agent}.cmd`), `@"${process.execPath}" "${fake}" ${agent} %*\r\n`);
        else {
            writeFileSync(join(bin, agent), `#!/bin/sh\nexec "${process.execPath}" "${fake}" ${agent} "$@"\n`);
            chmodSync(join(bin, agent), 0o755);
        }
    }
    writeFileSync(join(dir, 'state.json'), '{}');
    writeFileSync(join(dir, 'calls.log'), '');
    mkdirSync(join(dir, 'claude'));
    mkdirSync(join(dir, 'codex'));
    repo = join(dir, 'repo');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q', repo]);
    env = {
        ...process.env,
        // The stand-ins, and git for the repository's hooks from its own folder: no agent of this computer is found.
        PATH: `${bin}${process.platform === 'win32' ? ';' : ':'}${execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()}`,
        CLAUDE_CONFIG_DIR: join(dir, 'claude'),
        CODEX_HOME: join(dir, 'codex'),
        KEEPPLAIN_HOME: join(dir, 'ct'),
        KEEPPLAIN_USER_HOME: join(dir, 'home'),
        KEEPPLAIN_CLAUDE_APP_DATA: join(dir, 'app'),
        FAKE_AGENT_STATE: join(dir, 'state.json'),
        FAKE_AGENT_LOG: join(dir, 'calls.log'),
        KEEPPLAIN_NO_UPDATE_CHECK: '1',
    };
    delete env.Path;
    delete env.KEEPPLAIN_URL;
    delete env.KEEPPLAIN_AUTO;
    delete env.KEEPPLAIN_TOKEN;

    const enabled = await cli(['enable', '--yes', '--agent=claude-code,codex', '--git-hooks', '--auto=off'], { cwd: repo });
    assert.equal(enabled.ok, true, enabled.out);
    writeFileSync(ct('auto.json'), JSON.stringify({ [SITE]: { mode: 'all', since: '2026-12-01T00:00:00.000Z', codex: { mode: 'team', since: '2026-12-01T00:00:00.000Z' } } }));
    writeFileSync(ct('auto-sessions.json'), JSON.stringify({ [SITE]: { s1: { agent: 'codex', seen: Date.now() } } }));
    writeFileSync(ct('local.json'), JSON.stringify({ enabled: true }));
    writeFileSync(ct('credentials.json'), JSON.stringify({ [SITE]: { token: 'ct_test', username: 'ann', saved_at: '2026-12-01T00:00:00.000Z' } }));
    // Long ago: a hook written again would show it.
    for (const kind of ['prepare-commit-msg', 'pre-push']) utimesSync(hookFile(kind), new Date('2020-01-01'), new Date('2020-01-01'));
    installedAs(OLD);
    writeFileSync(join(dir, 'calls.log'), '');
});

test('refresh-plugin --agent: only the agents named get this version, and auto mode, the git hooks, the index and the account stay as they are', async () => {
    const before = kept();
    const hooks = hooksNow();
    const r = await cli(['refresh-plugin', '--agent=codex', '--json']);
    assert.equal(r.code, 0, r.out);
    const [answer] = lines(r.out);
    assert.equal(lines(r.out).length, 1, r.out);
    assert.ok(answer.version, r.out);
    assert.deepEqual(answer.agents, [{ agent: 'codex', ok: true, from: OLD, to: answer.version, restart: 'Start a new Codex session' }]);

    const asked = calls().map((c) => `${c.agent} ${c.args.join(' ')}`);
    assert.ok(asked.includes('codex plugin add keepplain@keepplain-local'), asked.join('\n'));
    assert.ok(!asked.some((c) => c.startsWith('claude ')), `Claude Code was not named:\n${asked.join('\n')}`);
    assert.equal(agentState().claude.plugins['keepplain@keepplain-local'], OLD);

    assert.deepEqual(kept(), before, 'auto mode, its sessions, the index, the account and the choices as they were');
    assert.deepEqual(hooksNow(), hooks, 'the git hooks not written again');
});

test('refresh-plugin --agent=all: every connected agent; one failing does not stop the others, and the exit code says so', async () => {
    env.FAKE_AGENT_BROKEN = 'claude';
    const before = kept();
    const r = await cli(['refresh-plugin', '--agent=all', '--json']);
    assert.notEqual(r.code, 0, 'one agent failed');
    const [answer] = lines(r.out);
    assert.deepEqual(answer.agents.map((a) => `${a.agent} ${a.ok}`), ['claude-code false', 'codex true']);
    const [claude, codex] = answer.agents;
    assert.equal(claude.code, 'failed');
    assert.equal(claude.error, 'Claude Code said: Error: EACCES: permission denied, mkdir plugins/cache');
    assert.match(claude.details, /claude(\.cmd)? plugin update keepplain@keepplain-local\n[^]*EACCES/);
    assert.equal(codex.from, OLD);
    assert.equal(agentState().codex.plugins['keepplain@keepplain-local'], answer.version, 'Codex was brought to it after Claude Code failed');
    assert.deepEqual(kept(), before);

    // In words, for a terminal.
    delete env.FAKE_AGENT_BROKEN;
    installedAs(OLD);
    const text = await cli(['refresh-plugin', '--agent=all']);
    assert.equal(text.code, 0, text.out);
    assert.match(text.out, new RegExp(`Claude Code: keepplain@keepplain-local ${OLD} → ${answer.version.replace(/\./g, '\\.')}\\. Restart Claude Code to load it\\.`));
    assert.match(text.out, /Codex: keepplain@keepplain-local .+ Start a new Codex session to load it\./);
});

test('refresh-plugin names what it cannot bring up: an agent not connected here, one not on this computer; and it connects none', async () => {
    // Claude Code without ours: the stand-in has none.
    const all = agentState();
    delete all.claude.plugins['keepplain@keepplain-local'];
    writeFileSync(join(dir, 'state.json'), JSON.stringify(all));
    const r = await cli(['refresh-plugin', '--agent=claude-code,pi,codex', '--json']);
    assert.notEqual(r.code, 0);
    const [answer] = lines(r.out);
    assert.deepEqual(answer.agents.map(({ agent, ok, code }) => ({ agent, ok, code })), [
        { agent: 'claude-code', ok: false, code: 'not_connected' },
        { agent: 'pi', ok: false, code: 'not_found' },
        { agent: 'codex', ok: true, code: undefined },
    ]);
    assert.equal(answer.agents[0].error, 'KeepPlain is not connected to Claude Code here: keepplain enable --agent=claude-code connects it.');
    assert.equal(answer.agents[1].error, 'Pi is not on this computer.');
    assert.ok(!calls().some((c) => c.agent === 'claude' && ['install', 'update'].includes(c.args[1])), 'not installed by a refresh');
    // all: the connected ones only.
    assert.deepEqual(lines((await cli(['refresh-plugin', '--agent=all', '--json'])).out)[0].agents.map((a) => a.agent), ['codex']);
});

test('refresh-plugin without flags is what keepplain update runs: quiet, every connected agent, and the git hooks with the program\'s path', async () => {
    const hooks = hooksNow();
    const r = await cli(['refresh-plugin']);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.out, '');
    const asked = calls().map((c) => `${c.agent} ${c.args.join(' ')}`);
    assert.ok(asked.includes('claude plugin update keepplain@keepplain-local') && asked.includes('codex plugin add keepplain@keepplain-local'), asked.join('\n'));
    assert.notDeepEqual(hooksNow().map(([, , mtime]) => mtime), hooks.map(([, , mtime]) => mtime), 'written again: the program may be another file now');
    assert.ok(existsSync(ct('plugin')));
});
