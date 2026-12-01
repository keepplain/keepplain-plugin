// The line about the site's rules at a session's start, where the session gets none from the memory (hooks.mjs,
// rulesPointer): run by the program (Bun), an agent read through a reader is told it is not given them yet and where
// they are, not to install the program it runs in. Under Node the old words hold (test/rules.test.mjs). Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { repositoryFacts } from '../../scripts/lib/rules.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const SITE = 'http://127.0.0.1:9';
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-rules-pointer-')));
const home = join(temp, 'kp');
const repo = join(temp, 'shop');
after(() => rmSync(temp, { recursive: true, force: true }));

mkdirSync(home, { recursive: true });
mkdirSync(repo, { recursive: true });
execFileSync('git', ['init', '-q'], { cwd: repo });
writeFileSync(join(repo, 'composer.json'), JSON.stringify({ require: { 'laravel/framework': '^12.0' } }));
// What the last fetch kept for this repository: two rules, fetched a moment ago (so nothing is asked now).
const key = (() => {
    const path = resolve(repo).replace(/\\/g, '/').replace(/\/+$/, '');
    return `${SITE}|${process.platform === 'win32' ? path.toLowerCase() : path}`;
})();
const record = (id) => ({ id, version: `v-${id}`, scope: 'stack', stack: 'laravel', label: 'Laravel', from: 'yours', team: null, line: `Rule ${id}`, keywords: [] });
writeFileSync(join(home, 'rules.json'), JSON.stringify({ off: {}, repos: { [key]: { hash: 'h', text: '', full: '', matched: [], records: [record('r1'), record('r2')], rules: 2, sections: [], team: null, facts: repositoryFacts(repo), checked_at: Date.now(), seen_at: Date.now() } } }));

const env = { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_URL: SITE, KEEPPLAIN_TOKEN: 'kp_pointer', CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_CLAUDE_APP_DATA: join(temp, 'app') };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'KEEPPLAIN_RULES']) delete env[name];

const start = (agent) => new Promise((done) => {
    const child = spawn(process.execPath, [KEEPPLAIN, 'hook', agent, 'session-start'], { env, cwd: repo });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('exit', () => done(out));
    child.stdin.end(JSON.stringify({ session_id: '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f', cwd: repo, hook_event_name: 'SessionStart', source: 'startup' }));
});

test('run by the program, an agent read through a reader is told the truth: not given them yet, and where they are', { timeout: 60_000 }, async () => {
    // A reader's agent shows no message of a start hook: the line waits for the model to say it (lib/unsaid.mjs).
    await start('gemini-cli');
    const out = readFileSync(join(home, 'unsaid', 'gemini-cli-5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f.json'), 'utf8');
    assert.match(out, /you have 2 rules from the site\. Gemini CLI is not given them in its sessions yet; see them in Memory in the KeepPlain app, or with keepplain memory review --site\./);
    assert.doesNotMatch(out, /Install the KeepPlain program/);
    assert.doesNotMatch(out, /Rule r1/, 'a count, never the text');
});
