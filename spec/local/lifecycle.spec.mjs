// The memory, stage M3 (docs/memory-plan.md on the site): applicability by disk, the "check" mark, replacements and
// conflicts in the inbox, forgetting by activity, pinning, and the written-line survival check. Every gate runs against
// a REAL git repository, real worktrees and the real working tree on disk — no mocks (the owner's rule: readiness is a
// scenario on real git/disk/sqlite, not green units). Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { projectOf } from '../../scripts/lib/git.mjs';
import { PrivacyScan } from '../../scripts/lib/privacy.mjs';
import { confirm, feed, getMemory, inbox, knowledge, promptFeed, remember, reviseMemory } from '../../scripts/local/memory-records.mjs';
import {
    applyChecks, captureMainBranch, clearCheck, expireCandidates, setPinned, STALE_SESSIONS, staleActive,
} from '../../scripts/local/memory-lifecycle.mjs';
import { markAt, observe, verdict } from '../../scripts/local/memory-marks.mjs';
import { memoryPath, openMemory, projectKeys } from '../../scripts/local/memory-store.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-life-'));
const home = join(temp, 'kp');
const saved = {};
const newScan = () => new PrivacyScan();
const DAY = 86_400_000;

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** A real git repository with a main branch and the given files committed. */
function mkRepo(files = {}) {
    const dir = mkdtempSync(join(temp, 'repo-'));
    execFileSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' });
    write(dir, files);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start');

    return dir;
}
function write(dir, files) {
    for (const [name, body] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, name)), { recursive: true });
        writeFileSync(join(dir, name), body);
    }
}

let db;
const propose = (proj, keys, args) => remember(db, { when: 'always', kind: 'fact', quote: 'так и есть', ...args }, { project: proj, keys, stacks: args.stack ? [args.stack] : [], newScan });
const keysOf = (proj) => projectKeys(db, proj);

before(async () => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    db = await openMemory(memoryPath(home));
});
after(() => {
    db?.close();
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    try {
        rmSync(temp, { recursive: true, force: true });
    } catch {
        // Windows keeps the file busy a moment after close; the next sweep takes the temp dir.
    }
});

test('gate: a depends_on file deleted on disk hides the record in that worktree and not another (by disk, not HEAD)', () => {
    const repo = mkRepo({ 'src/feature.js': 'export const FEATURE = 1;\n' });
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const m = propose(proj, keys, { session_id: 'app-del', text: 'The feature flag lives in src/feature.js and defaults to off.', anchors: [{ type: 'file', value: 'src/feature.js', role: 'depends_on' }] });
    confirm(db, m.id, { way: 'cli' });

    // The main working tree has the file: the record is given.
    assert.ok(feed(db, keys, { root: repo }).some((r) => r.id === m.id), 'fed where the file is on disk');

    // A second worktree, on its own branch, where the file is deleted on disk WITHOUT a commit: the HEAD sha is unchanged.
    const wt = join(temp, 'wt-del');
    git(repo, 'worktree', 'add', '-q', '-b', 'branchB', wt);
    const headBefore = git(wt, 'rev-parse', 'HEAD');
    unlinkSync(join(wt, 'src', 'feature.js'));
    assert.equal(git(wt, 'rev-parse', 'HEAD'), headBefore, 'an uncommitted delete does not move HEAD');

    assert.ok(!feed(db, keys, { root: wt }).some((r) => r.id === m.id), 'not given in the worktree where the file is gone from disk');
    assert.ok(feed(db, keys, { root: repo }).some((r) => r.id === m.id), 'still given in the worktree where the file is on disk');
    // Knowledge (search) applies the same disk test.
    assert.ok(!knowledge(db, keys, [], wt).some((r) => r.id === m.id), 'not in knowledge where the file is gone');
    assert.ok(knowledge(db, keys, [], repo).some((r) => r.id === m.id), 'in knowledge where the file is on disk');
});

test('gate: a depends_on file that was in the main branch and vanished from it flags the record for "check"', () => {
    const repo = mkRepo({ 'src/anchor.js': 'export const ANCHOR = 1;\n' });
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const m = propose(proj, keys, { session_id: 'app-chk', text: 'The retry budget is configured in src/anchor.js.', anchors: [{ type: 'file', value: 'src/anchor.js', role: 'depends_on' }] });
    confirm(db, m.id, { way: 'cli' });
    // Confirmed while the file is in the main branch → in_main_branch is true.
    captureMainBranch(db, m.id, repo);
    assert.equal(getMemory(db, m.id).anchors[0].in_main_branch, true, 'the anchor was in the main branch at confirm');

    // The file is removed from the main branch, but the current worktree (a feature branch) still has it on disk: this
    // is the "check" case, distinct from applicability (the file is still on disk here, so applicability does not hide it).
    git(repo, 'checkout', '-q', '-b', 'feature');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'rm', '-q', 'src/anchor.js');
    git(repo, 'commit', '-q', '-m', 'drop anchor on main');
    git(repo, 'checkout', '-q', 'feature');

    const result = applyChecks(db, keys, [], repo);
    assert.deepEqual(result.flagged, [m.id], 'the record is flagged');
    const read = getMemory(db, m.id);
    assert.ok(read.check && /gone from it now/.test(read.check.reason), 'the check mark carries its reason');
    // A flagged record is not given, and only the person clears the mark.
    assert.ok(!feed(db, keys, { root: repo }).some((r) => r.id === m.id), 'a flagged record is not fed');
    assert.ok(inbox(db, keys, []).flagged.some((r) => r.id === m.id), 'it waits in the inbox');
    assert.equal(clearCheck(db, m.id).ok, true);
    assert.equal(getMemory(db, m.id).check, null, 'cleared');
    assert.ok(feed(db, keys, { root: repo }).some((r) => r.id === m.id), 'given again once cleared');
});

test('gate: a depends_on file that only ever lived on a feature branch never flags "check"', () => {
    const repo = mkRepo({ 'README.md': 'start\n' });
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    // A new file added only on a feature branch (never in main).
    git(repo, 'checkout', '-q', '-b', 'feature');
    write(repo, { 'src/newthing.js': 'export const NEW = 1;\n' });
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'add newthing on feature');

    const m = propose(proj, keys, { session_id: 'app-feat', text: 'The new thing is set up in src/newthing.js.', anchors: [{ type: 'file', value: 'src/newthing.js', role: 'depends_on' }] });
    confirm(db, m.id, { way: 'cli' });
    captureMainBranch(db, m.id, repo);
    // Not in the main branch at confirm → in_main_branch is false.
    assert.equal(getMemory(db, m.id).anchors[0].in_main_branch, false, 'a feature-branch file was not in the main branch');

    // Even removing it from the feature branch flags nothing: it was never in main.
    git(repo, 'rm', '-q', 'src/newthing.js');
    git(repo, 'commit', '-q', '-m', 'drop newthing');
    assert.deepEqual(applyChecks(db, keys, [], repo).flagged, [], 'no check flag for a file that was never in main');
    assert.equal(getMemory(db, m.id).check, null);
});

test('no real main branch (no origin, no main/master): the check mark is never set, applicability still works', () => {
    // A repository whose only branch is a feature branch: there is no main branch to judge against.
    const dir = mkdtempSync(join(temp, 'repo-'));
    execFileSync('git', ['init', '-q', '-b', 'work', dir], { stdio: 'ignore' });
    write(dir, { 'src/thing.js': 'export const THING = 1;\n' });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start');
    const proj = projectOf(dir);
    const keys = keysOf(proj);
    const m = propose(proj, keys, { session_id: 'app-nomain', text: 'The thing is set up in src/thing.js.', anchors: [{ type: 'file', value: 'src/thing.js', role: 'depends_on' }] });
    confirm(db, m.id, { way: 'cli' });
    captureMainBranch(db, m.id, dir);
    // No main branch → in_main_branch was left unknown (not recorded).
    assert.equal(getMemory(db, m.id).anchors[0].in_main_branch, undefined, 'no main branch means in_main_branch is unknown');

    // An uncommitted delete on this feature branch must NOT raise a "check" (that would collapse into applicability).
    unlinkSync(join(dir, 'src', 'thing.js'));
    assert.deepEqual(applyChecks(db, keys, [], dir).flagged, [], 'no check mark without a main branch');
    assert.equal(getMemory(db, m.id).check, null, 'still no check mark');
    // Applicability by disk still hides it where the file is gone.
    assert.ok(!feed(db, keys, { root: dir }).some((r) => r.id === m.id), 'applicability still hides the record on disk');
});

test('gate: a rename git tracks moves the anchor instead of flagging "check"', () => {
    const repo = mkRepo({ 'src/old.js': 'export const VALUE = 42;\nexport const OTHER = 7;\n' });
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const m = propose(proj, keys, { session_id: 'app-ren', text: 'The value is defined in src/old.js.', anchors: [{ type: 'file', value: 'src/old.js', role: 'depends_on' }] });
    confirm(db, m.id, { way: 'cli' });
    captureMainBranch(db, m.id, repo);

    // git moves the file on the main branch: a rename, not a delete.
    git(repo, 'mv', 'src/old.js', 'src/new.js');
    git(repo, 'commit', '-q', '-m', 'rename old to new');

    const result = applyChecks(db, keys, [], repo);
    assert.deepEqual(result.flagged, [], 'a tracked rename does not flag');
    assert.ok(result.moved.some((x) => x.from === 'src/old.js' && x.to === 'src/new.js'), 'the anchor is moved');
    assert.equal(getMemory(db, m.id).anchors[0].value, 'src/new.js', 'the anchor now points at the new path');
    assert.equal(getMemory(db, m.id).check, null, 'no check mark');
});

test('gate: revise_memory on a record in force does not stop it being fed (principle 9)', () => {
    const repo = mkRepo({ 'app.js': 'x\n' });
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const m = propose(proj, keys, { session_id: 'app-rev', text: 'Emails are sent through the queue in this project.' });
    confirm(db, m.id, { way: 'cli' });
    assert.ok(feed(db, keys, { root: repo }).some((r) => r.id === m.id), 'fed before the revise');

    // A replacement proposal: a candidate appears, the record in force is untouched and still fed.
    const asRepl = reviseMemory(db, { session_id: 'app-rev', id: m.id, text: 'Emails are sent synchronously now.', reason: 'queue removed' }, { newScan });
    assert.equal(asRepl.replaces, m.id);
    assert.equal(getMemory(db, m.id).status, 'active');
    assert.ok(feed(db, keys, { root: repo }).some((r) => r.id === m.id), 'still fed after a replacement is proposed');

    // An archive request: still nothing changes, the record keeps being fed while the person has not decided.
    reviseMemory(db, { session_id: 'app-rev', id: m.id, archive: true, reason: 'no longer true' }, { newScan });
    assert.equal(getMemory(db, m.id).status, 'active');
    assert.ok(feed(db, keys, { root: repo }).some((r) => r.id === m.id), 'still fed after an archive is requested');
    // The inbox shows both the replacement (paired with the record it would replace) and the archive request.
    const box = inbox(db, keys, []);
    const pair = box.candidates.find((c) => c.replaces === m.id);
    assert.ok(pair && pair.replaces_record && pair.replaces_record.id === m.id, 'the replacement is paired with its target');
    assert.ok(box.archive_requests.some((r) => r.id === m.id), 'the archive request is in the inbox');
});

test('gate: forgetting by activity offers a triggered record but never one without triggers', async () => {
    const repo = mkRepo({ 'svc.js': 'x\n' });
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const T0 = Date.UTC(2026, 0, 1);
    // One record with triggers, one without, both confirmed long ago (confirmed_at set to T0).
    // Two distinct trigger concepts (migration, database): under the M4 gate an agent's record needs two matched
    // triggers, so the prompt below ("database migration") is a real match, not a one-word one.
    const triggered = propose(proj, keys, { session_id: 'stale-trig', kind: 'procedure', text: 'Run database migrations only through the deploy hook.', when: { label: 'Migrations', keywords: ['migration', 'database'] } });
    const plain = propose(proj, keys, { session_id: 'stale-plain', text: 'This project deploys on Fridays.' });
    confirm(db, triggered.id, { way: 'cli' });
    confirm(db, plain.id, { way: 'cli' });
    db.query('update memories set confirmed_at = ? where id in (?, ?)').run(T0, triggered.id, plain.id);

    // A real index with enough sessions of this project after T0.
    const idxHome = join(temp, 'idx-stale');
    const idx = (await openStore(dbPath(idxHome))).db;
    const insert = idx.query('insert into sessions (id, agent, path, cwd, project, started_at, ended_at, source_mtime, source_size, indexed_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (let i = 0; i <= STALE_SESSIONS + 1; i++) insert.run(`s-${i}`, 'claude-code', `p-${i}`, repo, proj.key, T0 + DAY, T0 + DAY, T0 + DAY, 0, T0 + DAY);
    try {
        const now = T0 + 40 * DAY;
        const stale = staleActive(db, idx, { keys, stacks: [], now });
        assert.ok(stale.some((s) => s.id === triggered.id), 'the triggered record that never matched is offered');
        assert.ok(!stale.some((s) => s.id === plain.id), 'a record without triggers is never offered by activity');
        assert.ok(stale.find((s) => s.id === triggered.id).sessions >= STALE_SESSIONS, 'the offer counts the sessions of the area');

        // A match resets the clock: once it is matched, it is no longer stale.
        promptFeed(db, { keys, stacks: [], prompt: 'how do I run a database migration', session: 'later', root: repo, now: now - DAY });
        assert.ok(!staleActive(db, idx, { keys, stacks: [], now }).some((s) => s.id === triggered.id), 'a recent match keeps it');

        // A pinned stale record is not offered either.
        const pinnedRec = propose(proj, keys, { session_id: 'stale-pin', kind: 'procedure', text: 'Restart the worker after a config change.', when: { label: 'Worker', keywords: ['worker'] } });
        confirm(db, pinnedRec.id, { way: 'cli' });
        db.query('update memories set confirmed_at = ? where id = ?').run(T0, pinnedRec.id);
        assert.ok(staleActive(db, idx, { keys, stacks: [], now }).some((s) => s.id === pinnedRec.id), 'stale before pinning');
        setPinned(db, pinnedRec.id, true);
        assert.ok(!staleActive(db, idx, { keys, stacks: [], now }).some((s) => s.id === pinnedRec.id), 'a pinned record is not offered');
    } finally {
        idx.close();
    }
});

test('an undecided candidate expires to the archive after thirty days', () => {
    const repo = mkRepo({ 'q.js': 'x\n' });
    const proj = projectOf(repo);
    const keys = keysOf(proj);
    const T0 = Date.UTC(2026, 0, 1);
    const cand = propose(proj, keys, { session_id: 'exp-1', text: 'A candidate nobody decided about this project.' });
    db.query('update memories set created_at = ? where id = ?').run(T0, cand.id);
    db.query('update memory_evidence set at = ? where memory = ?').run(T0, cand.id);
    // Not yet: a day short of the cutoff.
    assert.deepEqual(expireCandidates(db, { now: T0 + 29 * DAY }), []);
    assert.equal(getMemory(db, cand.id).status, 'candidate');
    // Past thirty days with no new link: archived.
    const expired = expireCandidates(db, { now: T0 + 31 * DAY });
    assert.ok(expired.some((e) => e.id === cand.id));
    assert.equal(getMemory(db, cand.id).status, 'archived');
    assert.equal(getMemory(db, cand.id).archive_reason, 'expired');
});

test('line survival: a response whose added lines are gone from the working tree is superseded', () => {
    const repo = mkRepo({ 'src/util.js': 'export function uniqueHelperName() { return 42; }\n' });
    const line = 'export function uniqueHelperName() { return 42; }';
    const turns = [
        { role: 'user', text: 'add a helper', at: 1000 },
        { role: 'assistant', text: 'done', at: 1100 },
        { role: 'tool', at: 1200, text: `--- a/src/util.js\n+++ b/src/util.js\n@@ -0,0 +1 @@\n+${line}\n`, change: { path: 'src/util.js', op: 'add', additions: 1, deletions: 0 } },
    ];
    // The line is still in the working tree → no supersede.
    let marks = observe(turns, { cwd: repo }).marks;
    assert.equal(markAt(marks, 2).lines_gone, false, 'the line is present');
    assert.equal(verdict(markAt(marks, 2)).superseded, undefined);

    // The file is rewritten, the line gone (file still present) → lines rewritten, superseded.
    writeFileSync(join(repo, 'src', 'util.js'), 'export function somethingElse() { return 0; }\n');
    marks = observe(turns, { cwd: repo }).marks;
    assert.equal(markAt(marks, 2).lines_gone, true, 'the added line is gone');
    assert.deepEqual(verdict(markAt(marks, 2)).superseded, { reason: 'lines rewritten' });
});

test('line survival: a git-sourced or withheld change is not covered, so it never supersedes', () => {
    const repo = mkRepo({ 'gen.js': 'nothing of the session here\n' });
    const line = 'export function uniqueThingThatIsGone() { return 1; }';
    // A change the plugin's git snapshot saw (source git): carries a note, not a diff — no added lines to track.
    const gitSourced = [
        { role: 'user', text: 'edit it', at: 1000 },
        { role: 'tool', at: 1200, text: 'gen.js: update', change: { path: 'gen.js', op: 'update', source: 'git', by: 'agent' } },
    ];
    assert.equal(markAt(observe(gitSourced, { cwd: repo }).marks, 1).lines_gone, false, 'a git-sourced change is not line-checked');

    // A withheld (generated/sensitive) change: no diff text either, though a diff-looking note is present.
    const withheld = [
        { role: 'user', text: 'edit it', at: 1000 },
        { role: 'tool', at: 1200, text: `+${line}`, change: { path: 'gen.js', op: 'update', withheld: 'generated' } },
    ];
    assert.equal(markAt(observe(withheld, { cwd: repo }).marks, 1).lines_gone, false, 'a withheld change is not line-checked');
});
