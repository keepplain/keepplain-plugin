// Observations on a session's turns and the verdict drawn from them, stage M1 (docs/memory-plan.md, section 4). Pure
// functions on constructed turns, git and disk observations against a real repository, and the end-to-end: mark_turn,
// the fields in search_my_work, the work-memory card in get_task_context. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { PrivacyScan } from '../../scripts/lib/privacy.mjs';
import { projectOf } from '../../scripts/lib/git.mjs';
import { main as indexMain } from '../../scripts/local/cli.mjs';
import { agentMarks, behaviouralMarks, diskObservations, gitObservations, observe, responsesOf, verdict } from '../../scripts/local/memory-marks.mjs';
import { markTurn, noteOpened, remember, confirm } from '../../scripts/local/memory-records.mjs';
import { memoryPath, openMemory, projectKeys } from '../../scripts/local/memory-store.mjs';
import { context, search } from '../../scripts/local/memory.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-marks-'));
const home = join(temp, 'kp');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const newScan = () => new PrivacyScan();
const saved = {};

/** A turn as lib/turns.mjs makes them. */
const user = (text, flags = []) => ({ role: 'user', text, at: null, flags });
const say = (text) => ({ role: 'assistant', text, at: null, flags: [] });
const edit = (path) => ({ role: 'tool', text: `${path}: update`, at: null, flags: [], change: { path, op: 'update' } });
const commit = (sha) => ({ role: 'tool', text: `commit ${sha.slice(0, 7)}`, at: null, flags: [], commit: { sha, by: 'agent' } });
const shell = (cmd) => ({ role: 'tool', text: `bash ${JSON.stringify({ command: cmd })}`, at: null, flags: [], call: 'bash' });

before(() => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
});
after(() => {
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    try {
        rmSync(temp, { recursive: true, force: true });
    } catch {
        // Windows keeps a handle on the index for a moment; the folder is a temp one.
    }
});

test('a response is interrupted when the person\'s next message is the interruption, not before', () => {
    const turns = [
        user('do the thing'),
        say('working on it'), edit('a.js'),
        user('[Request interrupted by user]', ['interrupted']),
        user('actually do this instead'),
        say('done'),
    ];
    const responses = responsesOf(turns);
    assert.equal(responses.length, 2);
    const marks = behaviouralMarks(responses);
    // The flag moved off the user marker onto the response it interrupted.
    assert.equal(marks[0].interrupted, true);
    assert.equal(marks[1].interrupted, false);
});

test('undone: work thrown away right after; a plain next turn is not undone', () => {
    const byGit = responsesOf([
        user('add the feature'), say('added'), edit('a.js'),
        user('no, drop that'), say('reverting'), shell('git checkout -- a.js'),
    ]);
    assert.equal(behaviouralMarks(byGit)[0].undone, true, 'a git checkout of the file undoes it');

    const byWord = responsesOf([
        user('add it'), say('added'), edit('a.js'),
        user('откати это'), say('ok'),
    ]);
    assert.equal(behaviouralMarks(byWord)[0].undone, true, 'the person asking to undo, in their first words');

    const kept = responsesOf([
        user('add it'), say('added'), edit('a.js'),
        user('great, now add tests'), say('adding'), edit('a.test.js'),
    ]);
    assert.equal(behaviouralMarks(kept)[0].undone, false, 'ordinary continuation is not undone');
});

test('redone: the same file edited again next response; a different file is not', () => {
    const redone = responsesOf([
        user('fix it'), say('fixed'), edit('a.js'),
        user('still broken'), say('fixing again'), edit('a.js'),
    ]);
    assert.equal(behaviouralMarks(redone)[0].redone, true);

    const not = responsesOf([
        user('fix a'), say('fixed'), edit('a.js'),
        user('now fix b'), say('fixed'), edit('b.js'),
    ]);
    assert.equal(behaviouralMarks(not)[0].redone, false);
});

test('verdict: agent_marked and commit_reverted are rejected always; interrupted combinations are not until gated', () => {
    assert.ok(verdict({ agent_marked: true, agent_note: 'Redis not needed' }).rejected);
    assert.equal(verdict({ agent_marked: true, agent_note: 'Redis not needed' }).rejected.note, 'Redis not needed');
    assert.ok(verdict({ commit_reverted: true }).rejected);
    // The behavioural combinations enter the verdict only when the precision gate has let them (plan, section 4).
    assert.equal(verdict({ interrupted: true, undone: true }).rejected, undefined);
    assert.equal(verdict({ interrupted: true, redone: true }).rejected, undefined);
    assert.ok(verdict({ interrupted: true, undone: true }, { gated: new Set(['interrupted+undone']) }).rejected);
    // superseded and the unreachable note.
    assert.deepEqual(verdict({ file_deleted: true }).superseded, { reason: 'file deleted' });
    assert.equal(verdict({ commit_unreachable: true }).rejected, undefined);
    assert.match(verdict({ commit_unreachable: true }).note, /not reachable/);
    assert.equal(verdict({ commit_unreachable: true, file_deleted: true }).note, undefined, 'a real verdict drops the note');
});

test('git observations against a real repository: a reverted commit, and one made unreachable', () => {
    const repo = join(temp, 'repo');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q');
    git(repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start');
    writeFileSync(join(repo, 'f.txt'), 'one\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-q', '-m', 'add f');
    const sha = git(repo, 'rev-parse', 'HEAD');
    // Revert it: a commit reachable from HEAD says "This reverts commit <sha>".
    git(repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'revert', '--no-edit', sha);
    const reverted = gitObservations([sha], repo);
    assert.deepEqual(reverted.reverted, [sha]);

    // A commit dropped by a hard reset: it still exists but is no ancestor of HEAD.
    writeFileSync(join(repo, 'g.txt'), 'two\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-q', '-m', 'add g');
    const dropped = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'reset', '-q', '--hard', 'HEAD~1');
    const after = gitObservations([dropped], repo);
    assert.deepEqual(after.unreachable, [dropped]);
    assert.deepEqual(after.reverted, []);
});

test('disk observation: a changed file gone from the tree is file_deleted, a renamed one is not', () => {
    const repo = join(temp, 'disk');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q');
    for (const name of ['keep.txt', 'gone.txt', 'old.txt']) writeFileSync(join(repo, name), `${name}\n`);
    git(repo, 'add', '.');
    git(repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-q', '-m', 'files');
    // Rename old.txt to new.txt, and delete gone.txt from the tree.
    git(repo, 'mv', 'old.txt', 'new.txt');
    git(repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-q', '-m', 'rename');
    unlinkSync(join(repo, 'gone.txt'));
    const obs = diskObservations(['keep.txt', 'gone.txt', 'old.txt'], repo);
    assert.deepEqual(obs.deleted, ['gone.txt'], 'only the file truly gone; the renamed one moved, the kept one stays');
});

test('mark_turn writes agent_marked and, with a record, the corrected event; it binds to the right response', async () => {
    const repo = join(temp, 'proj');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q');
    git(repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start');
    const project = projectOf(repo);
    const db = await openMemory(memoryPath(home));
    try {
        const keys = projectKeys(db, project);
        const made = remember(db, { session_id: 'markS1', when: 'always', kind: 'procedure', text: 'Do not add Redis; the queue is enough.', quote: 'не добавляй Redis' }, { project, keys, newScan });
        confirm(db, made.id, { way: 'cli' });
        // The session was given the record (it opened it): what the person then repeats is what the memory gave.
        noteOpened(db, made.id, { session: 'markS1' });

        const bad = markTurn(db, { session_id: 'markS1', text: 'Added Redis though it was recorded not to', memory: made.id });
        assert.equal(bad.marked, true);
        assert.match(bad.next, new RegExp(`#${made.id}`));
        // The observation is stored; the corrected event is on the record.
        assert.equal(db.query("select count(*) as n from turn_marks where session = 'markS1'").get().n, 1);
        assert.equal(db.query("select note from memory_events where memory = ? and event = 'corrected'").get(made.id).note, 'Added Redis though it was recorded not to');
        // Idempotent at the same moment and text.
        markTurn(db, { session_id: 'markS1', text: 'Added Redis though it was recorded not to', memory: made.id });
        assert.equal(db.query("select count(*) as n from turn_marks where session = 'markS1'").get().n, 1, 'the same mark is not doubled');
        assert.match(markTurn(db, { session_id: 'markS1', text: '' }).error, /what was wrong/);
        assert.match(markTurn(db, { session_id: 'markS1', text: 'x', memory: 99999 }).error, /no record #99999/);

        // agentMarks binds the mark to the response before the one it was made in: the mark is made while the correction
        // is handled (after that answer's first turn, before its last), also when a subagent's report cut the answer in
        // two, and the turn the person rejected is the one before their words.
        const marked = db.query("select at from turn_marks where session = 'markS1'").get().at;
        const turns = [user('build it'), say('v0'), user('go on'), say('v1'), edit('a.js'), user('wrong'), say('v2'), { ...user('the report'), origin: { kind: 'subagent', id: 'a1' } }, say('v2, after the report'), edit('a.js'), user('thanks'), say('v3')];
        const times = [-900, -800, -700, -600, -500, -400, -300, -200, -100, 300_000, 400_000, 500_000];
        const responses = responsesOf(turns.map((t, i) => ({ ...t, at: marked + times[i] })));
        assert.deepEqual(responses.map((r) => [r.start, r.end, r.asked]), [[1, 1, true], [3, 4, true], [6, 6, true], [8, 9, false], [11, 11, true]]);
        assert.deepEqual(agentMarks(db, 'markS1', responses).map((m) => [m.start, m.end]), [[3, 4]], 'the rejected turn, not the one before it nor a piece of the answer');
        // A mark in the first response is on that response; in a session without times the mark is taken as made in its last one.
        assert.deepEqual(agentMarks(db, 'markS1', responses.slice(0, 1)).map((m) => [m.start, m.end]), [[1, 1]]);
        assert.deepEqual(agentMarks(db, 'markS1', responses.slice(0, 2).map((r) => ({ ...r, from: null, at: null }))).map((m) => [m.start, m.end]), [[1, 1]]);
    } finally {
        db.close();
    }
});

test('search_my_work lowers a rejected excerpt and brings the verdict with it; the card is built without a model', { timeout: 60_000 }, async () => {
    const repo = join(temp, 'shop');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q');
    git(repo, '-c', 'user.email=t@e', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start');
    const project = projectOf(repo);
    // A session that proposes Redis for the cache, which the agent then marks wrong.
    const dir = join(temp, 'claude', 'projects', '-shop');
    mkdirSync(dir, { recursive: true });
    const lines = [
        { type: 'user', uuid: 'u1', sessionId: 'work1', cwd: repo, timestamp: '2026-09-03T10:00:00.000Z', message: { role: 'user', content: 'Speed up the product cache' } },
        { type: 'assistant', uuid: 'a1', sessionId: 'work1', cwd: repo, timestamp: '2026-09-03T10:01:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'I will add Redis as the cache for products.' }] } },
        { type: 'user', uuid: 'u2', sessionId: 'work1', cwd: repo, timestamp: '2026-09-03T10:02:00.000Z', message: { role: 'user', content: 'and the API is finished, thanks' } },
        { type: 'assistant', uuid: 'a2', sessionId: 'work1', cwd: repo, timestamp: '2026-09-03T10:03:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'All done, the cache is live.' }] } },
    ];
    writeFileSync(join(dir, 'work1.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    utimesSync(join(dir, 'work1.jsonl'), new Date('2026-09-03T10:59:00Z'), new Date('2026-09-03T10:59:00Z'));
    const quiet = async (run) => {
        const log = console.log;
        console.log = () => {};
        try {
            return await run();
        } finally {
            console.log = log;
        }
    };
    await quiet(() => indexMain([], { json: true, home }));

    // The agent marks its Redis turn wrong.
    const mem = await openMemory(memoryPath(home));
    // Marked right after the Redis response, before the next one — as the agent marks its own just-made turn.
    markTurn(mem, { session_id: 'work1', text: 'Redis was not needed; the queue covers it' }, { now: Date.parse('2026-09-03T10:01:30Z') });
    mem.close();

    const index = (await openStore(dbPath(home))).db;
    const memory = await openMemory(memoryPath(home), { readonly: true });
    try {
        const answer = search(index, { query: 'Redis cache products', scope: 'all' }, { memory, cwd: repo });
        assert.equal(answer.status, 'found');
        const session = answer.tasks[0].matched_sessions.find((m) => m.session_id === 'work1');
        assert.ok(session.rejected, 'the Redis excerpt comes with a rejected verdict');
        assert.match(session.rejected.note, /not needed/);
        assert.equal(session.by ?? session.rejected.by, 'agent');

        // The work-memory card: the person's request, the agent's claim, each marked by origin; no model.
        const ctx = context(index, index.query("select task from sessions where id = 'work1'").get().task, { memory });
        assert.ok(ctx.card, 'a card is returned');
        assert.ok(ctx.card.person_asked.some((p) => p.what === 'goal' && /cache/i.test(p.text)));
        assert.match(ctx.card.agent_claims.stopped_at, /done/i);
    } finally {
        index.close();
        memory.close();
    }
});
