// The memory on Cursor (docs/memory-plan.md, stage M0; Cursor added as a memory agent): with confirming in the chat
// turned on (`keepplain memory chat on`; off by default) its `keep N` is answered and
// stops the prompt the way Cursor's beforeSubmitPrompt wants, and a record it proposes is tied to the current
// conversation the prompt hook noted, not the id an IDE race may have dropped (cursor-integration-facts). Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { currentCursorSession, noteCursorEvent } from '../../scripts/lib/cursor.mjs';
import { blockOutput, memoryCommand } from '../../scripts/local/memory-hooks.mjs';
import { getMemory } from '../../scripts/local/memory-records.mjs';
import { setChatConfirm } from '../../scripts/local/memory-settings.mjs';
import { openMemory, memoryPath } from '../../scripts/local/memory-store.mjs';
import { callRecord } from '../../scripts/local/mcp.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-cursor-mem-'));
const home = join(temp, 'kp');
const repo = join(temp, 'shop');
const saved = {};
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

const record = async (id) => {
    const db = await openMemory(memoryPath(home));
    try {
        return getMemory(db, id);
    } finally {
        db.close();
    }
};
const say = (session, prompt) => memoryCommand({ agent: 'cursor', session, prompt, home });

before(() => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    mkdirSync(repo, { recursive: true });
    git('init', '-q');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start');
});

after(() => {
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    rmSync(temp, { recursive: true, force: true });
});

test('Cursor blockOutput stops the prompt the way beforeSubmitPrompt wants, and shows the message', () => {
    assert.deepEqual(blockOutput('cursor', 'keep 1 done.'), { continue: false, user_message: 'keep 1 done.' });
    // The other agents keep their own shape.
    assert.equal(blockOutput('claude-code', 'keep 1 done.').decision, 'block');
    assert.equal(blockOutput('codex', 'keep 1 done.').decision, 'block');
});

test('a record a Cursor agent proposes is tied to the conversation the hook noted, so the person\'s keep finds it', async () => {
    // The reply typed in the chat decides only after `keepplain memory chat on` (off by default since 27.11.2026).
    setChatConfirm(true, home);
    const convId = 'b1f2c3d4-1111-2222-3333-444455556666';
    // Cursor's beforeSubmitPrompt noted which conversation this workspace is in (marker) and wrote a transcript for it.
    const tx = join(temp, 'cursortx', `${convId}.jsonl`);
    mkdirSync(join(temp, 'cursortx'), { recursive: true });
    writeFileSync(tx, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } })}\n`);
    noteCursorEvent('prompt', { session_id: convId, cwd: repo, transcript_path: tx });
    assert.equal(currentCursorSession(repo)?.id, convId, 'the marker resolves to this conversation');

    // The agent calls remember with a session id it never really had (the race dropped the start line) but names its
    // client; the server ties the candidate to the noted conversation instead.
    const answer = await callRecord(home, 'remember', {
        session_id: 'the-wrong-id-the-agent-guessed', client: 'cursor_plugin',
        kind: 'procedure', text: 'Deploy only from the release branch.', quote: 'деплоим только из release', when: 'always',
    }, { cwd: repo });
    const made = JSON.parse(answer.content[0].text);
    const id = made.id;
    assert.equal((await record(id)).session_id, convId, 'the candidate is under the real conversation, not the guessed id');

    // keep under the wrong id does not decide it; under the conversation id (what the hook answers from) it does.
    assert.match((await say('the-wrong-id-the-agent-guessed', `keep ${id}`)).message, /was not proposed in this session/);
    assert.equal((await record(id)).status, 'candidate');
    const kept = await say(convId, `keep ${id}`);
    assert.match(kept.message, new RegExp(`keep ${id} done\\.`));
    assert.equal((await record(id)).status, 'active');
    assert.equal((await record(id)).confirmed_by, 'chat');
});
