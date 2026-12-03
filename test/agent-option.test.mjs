// --agent names agents, or the command does not run: a name that is none, an empty value, or a list for a command
// that serves one agent is refused before anything is read or written (it used to mean Claude Code without a word, so
// `auto on --agent=codex,cursor` turned on the one agent nobody named). And `auto` for several agents at once, each told
// apart (--agent=a,b or all, the app's switch for them). Against stand-ins for the claude and codex commands
// (fixtures/fake-agent.mjs), as test/enable.test.mjs.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { coders } from './helpers.mjs';

const run = promisify(execFile);
const fake = fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url));
const SITE = 'https://keepplain.com';

let dir;
let env;
const cli = (args, extra = {}) =>
    run(...coders(args), { env: { ...env, ...extra }, cwd: dir }).then(
        ({ stdout }) => ({ ok: true, code: 0, out: stdout }),
        (e) => ({ ok: false, code: e.code, out: e.stdout + e.stderr }),
    );
const lines = (out) => out.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
const autoFile = () => join(dir, 'ct', 'auto.json');
const modes = () => (existsSync(autoFile()) ? (JSON.parse(readFileSync(autoFile(), 'utf8'))[SITE] ?? {}) : {});
/** Every file under the KeepPlain folder: what a refused command must leave as it was. */
const files = (root = join(dir, 'ct')) => (existsSync(root) ? readdirSync(root, { recursive: true }).map(String).sort() : []);
const signedIn = { KEEPPLAIN_TOKEN: 'ct_test' };

/** A computer with Claude Code and Codex, nothing of KeepPlain, and Grok (read here, no hooks of KeepPlain in it). */
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ct-agent-option-'));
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
    mkdirSync(join(dir, 'home', '.grok', 'sessions'), { recursive: true });
    env = {
        ...process.env,
        PATH: bin,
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
});

const KNOWN = /--agent takes claude-code, codex, cursor, pi, antigravity or an agent KeepPlain reads \(copilot, .*grok\), not /;

test('a name that is no agent is refused by every command that takes --agent, before it reads or writes anything', async () => {
    const before = files();
    // Commands that serve one agent, and those that take several.
    const commands = [['auto', 'on'], ['auto', 'off'], ['auto'], ['preview'], ['send', 'x'], ['build'], ['discard', 'x'], ['nudge', 'off'], ['rules', 'off'], ['handoff', 'off'], ['privacy'], ['index', '--session=x'], ['mcp-call', 'x'], ['import-past'], ['enable', '--yes'], ['disable', '--yes'], ['status'], ['refresh-plugin']];
    for (const command of commands) {
        for (const value of ['codx', 'claude-code,codx', '', ',']) {
            const r = await cli([...command, `--agent=${value}`], signedIn);
            const said = `${command.join(' ')} --agent=${value}`;
            assert.equal(r.ok, false, said);
            assert.notEqual(r.code, 0, said);
            assert.match(r.out, KNOWN, said);
            assert.match(r.out, value.replace(/,/g, '') ? /, not codx\./ : /, not nothing\./, said);
            assert.match(r.out, /Nothing was changed\./, said);
        }
    }
    // A list, where the command serves one agent.
    for (const command of [['nudge', 'off'], ['preview'], ['rules', 'off'], ['handoff', 'off']]) {
        const r = await cli([...command, '--agent=codex,cursor'], signedIn);
        assert.equal(r.ok, false, command.join(' '));
        assert.match(r.out, /, not codex,cursor\. One of them: this command serves one agent\. Nothing was changed\./, command.join(' '));
    }
    // all, where the command does not take it; and next to other names where it does.
    assert.match((await cli(['enable', '--yes', '--agent=all'])).out, /, not all\. Several are separated by commas\. Nothing was changed\./);
    assert.match((await cli(['nudge', 'off', '--agent=all'])).out, /, not all\. One of them/);
    assert.match((await cli(['auto', 'on', '--agent=all,codex'], signedIn)).out, /--agent=all is every agent already, not with others \(all,codex\)\. Nothing was changed\./);
    // As JSON for the app: the error and its words, and the same exit code.
    const json = await cli(['auto', 'on', '--agent=codex,codx', '--json'], signedIn);
    assert.notEqual(json.code, 0);
    assert.match(lines(json.out)[0].error, /, not codx\. Several are separated by commas; all is every one connected here\. Nothing was changed\./);

    assert.deepEqual(files(), before, 'nothing written');
    assert.deepEqual(readFileSync(join(dir, 'calls.log'), 'utf8'), '', 'no agent asked');
});

test('without --agent auto is Claude Code\'s, as before; one --agent answers as before; a name is any case, claude is Claude Code', async () => {
    assert.deepEqual(lines((await cli(['auto', 'on', '--json'], signedIn)).out), [{ agent: 'claude-code', auto: 'on' }]);
    assert.deepEqual(lines((await cli(['auto', 'team', '--agent=Codex', '--json'], signedIn)).out), [{ agent: 'codex', auto: 'team' }]);
    assert.deepEqual(lines((await cli(['auto', '--agent=claude', '--json'])).out), [{ agent: 'claude-code', auto: 'on' }]);
    assert.equal(modes().mode, 'all');
    assert.equal(modes().codex.mode, 'team');
});

test('auto for several agents: each named one set at once, and one that cannot be is told by agent and keeps its mode', async () => {
    // Not signed in: on, team and push need the account; nothing is written.
    const out = await cli(['auto', 'on', '--agent=claude-code,codex', '--json']);
    assert.notEqual(out.code, 0);
    assert.ok(lines(out.out)[0].error, out.out);
    assert.equal(existsSync(autoFile()), false);

    const on = await cli(['auto', 'on', '--agent=claude-code,codex', '--json'], signedIn);
    assert.equal(on.code, 0, on.out);
    assert.deepEqual(lines(on.out), [{ auto: 'on', agents: [{ agent: 'claude-code', auto: 'on', ok: true }, { agent: 'codex', auto: 'on', ok: true }] }]);
    assert.equal(modes().mode, 'all');
    assert.equal(modes().codex.mode, 'all');

    // Pi is not on this computer, Grok runs no hooks of KeepPlain: each said, each keeps what it had; Codex is set.
    const some = await cli(['auto', 'team', '--agent=codex,pi,grok', '--json'], signedIn);
    assert.notEqual(some.code, 0, 'not every agent was set');
    const [answer] = lines(some.out);
    assert.equal(answer.auto, 'team');
    assert.deepEqual(answer.agents.map(({ agent, auto, ok, code }) => ({ agent, auto, ok, code })), [
        { agent: 'codex', auto: 'team', ok: true, code: undefined },
        { agent: 'pi', auto: 'off', ok: false, code: 'not_found' },
        { agent: 'grok', auto: 'off', ok: false, code: 'no_hooks' },
    ]);
    assert.match(answer.agents[1].error, /^Pi is not on this computer\.$/);
    assert.match(answer.agents[2].error, /^Grok runs no hooks of KeepPlain here/);
    assert.deepEqual(Object.keys(modes()).sort(), ['codex', 'mode', 'since'], 'only Claude Code and Codex in auto.json');
    assert.equal(modes().mode, 'all', 'Claude Code was not named: as it was');

    // Without a mode: each one's; one with none is said, and reading it is no failure.
    const read = await cli(['auto', '--agent=claude-code,codex,pi', '--json']);
    assert.equal(read.code, 0, read.out);
    assert.deepEqual(lines(read.out), [{ agents: [{ agent: 'claude-code', auto: 'on', ok: true }, { agent: 'codex', auto: 'team', ok: true }, { agent: 'pi', auto: 'off', ok: false, code: 'not_found', error: 'Pi is not on this computer.' }] }]);

    // Off for both forgets what each saw of its sessions, and needs no account.
    writeFileSync(join(dir, 'ct', 'auto-sessions.json'), JSON.stringify({ [SITE]: { a: { agent: 'codex', seen: Date.now() }, b: { seen: Date.now() }, c: { agent: 'codex', seen: Date.now(), own: 'on' } } }));
    const off = await cli(['auto', 'off', '--agent=claude-code,codex']);
    assert.equal(off.code, 0, off.out);
    assert.match(off.out, /Claude Code +auto mode off\n +Codex +auto mode off/);
    assert.equal(existsSync(autoFile()) && JSON.parse(readFileSync(autoFile(), 'utf8'))[SITE], undefined);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, 'ct', 'auto-sessions.json'), 'utf8'))[SITE]), ['c'], 'a session turned on for itself stays');

    // auto session is one session's.
    assert.match((await cli(['auto', 'session', 'on', '--agent=claude-code,codex'], signedIn)).out, /session is for one session of one agent, not for a list of agents/);
});

test('auto --agent=all: the agents KeepPlain is connected to here that run its hooks', async () => {
    assert.deepEqual(lines((await cli(['auto', 'on', '--agent=all', '--json'], signedIn)).out), [{ auto: 'on', agents: [] }], 'nothing connected yet');
    assert.equal(existsSync(autoFile()), false);
    assert.match((await cli(['auto', 'on', '--agent=all'], signedIn)).out, /No agent here runs KeepPlain's hooks yet: keepplain enable connects them\./);

    assert.equal((await cli(['enable', '--yes', '--agent=codex'])).ok, true);
    const one = await cli(['auto', 'on', '--agent=all', '--json'], signedIn);
    assert.equal(one.code, 0, one.out);
    assert.deepEqual(lines(one.out), [{ auto: 'on', agents: [{ agent: 'codex', auto: 'on', ok: true }] }]);
    assert.equal(modes().mode, undefined, 'Claude Code is not connected: not turned on');
    assert.equal(modes().codex.mode, 'all');
});
