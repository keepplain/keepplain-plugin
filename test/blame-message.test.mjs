// The sessions a commit names (lib/blame.mjs details): every `Agent-Session:` line of its message, not only its
// trailer block, as a squash merge leaves them: GitHub's keeps the commits' messages one under another, git merge
// --squash indents them under "Squashed commit of the following:". A mention inside a sentence names nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { details } from '../scripts/lib/blame.mjs';

const A = 'a1a2a3a4-0000-4000-8000-00000000000a';
const B = 'b1b2b3b4-0000-4000-8000-00000000000b';
const C = 'c1c2c3c4-0000-4000-8000-00000000000c';

const repo = mkdtempSync(join(tmpdir(), 'ct-blame-message-'));
const env = { ...process.env, GIT_AUTHOR_DATE: '2026-11-20T09:00:00Z', GIT_COMMITTER_DATE: '2026-11-20T09:00:00Z', GIT_EDITOR: 'true' };
const git = (...args) => execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
const commit = (file, message) => {
    writeFileSync(join(repo, file), `${file} ${message.length}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
};

test('every Agent-Session line of a squashed message names its session, in order, once; a sentence names none', async () => {
    git('init', '-q', '-b', 'main');
    commit('README.md', 'Start');

    // GitHub's squash merge: the first commit's trailer is now in the middle of the message.
    const github = commit('a.ts', `Login limit (#12)\n\n* Add login limit\n\nAgent-Session: ${A}\n\n* Key the login limit by account\n\nAgent-Session: claude:${B}`);

    // git merge --squash: the squashed commits' messages indented under its header, the newest first.
    git('checkout', '-q', '-b', 'work');
    commit('b.ts', `Add the window\n\nAgent-Session: ${B}`);
    commit('c.ts', `Raise the window\n\nAgent-Session: ${C}`);
    commit('d.ts', `Fix a typo\n\nAgent-Session: ${B}`);
    git('checkout', '-q', 'main');
    git('merge', '--squash', '-q', 'work');
    git('commit', '-q', '--no-edit');
    const squashed = git('rev-parse', 'HEAD');

    // Mentions in sentences, a quoted and a commented line: none of them is a line of its own naming a session.
    const prose = commit('e.ts', `Explain the hook\n\nThe hook writes Agent-Session: ${A} into the message.\nAgent-Session: lines are what it adds.\n> Agent-Session: ${B}`);

    // A plain trailer still names its session, whatever the key's case.
    const trailer = commit('f.ts', `Plain\n\nagent-session: ${C}`);

    const found = await details(repo, [github, squashed, prose, trailer]);
    assert.deepEqual(found[github].agent_sessions, [A, `claude:${B}`]);
    assert.deepEqual(found[squashed].agent_sessions, [B, C]);
    assert.deepEqual(found[prose].agent_sessions, []);
    assert.deepEqual(found[trailer].agent_sessions, [C]);
    // The commit's time as git writes it (%cI): Git 2.45 and later write UTC as Z, older ones as +00:00.
    assert.equal(Date.parse(found[github].committed_at), Date.parse('2026-11-20T09:00:00Z'), found[github].committed_at);
});
