// What a send puts of the git snapshots into a session (local/tree-lines.mjs, treeChangeLines): from tree.db, one
// source with the index, so a session sent after its snapshots went still goes with its working tree's changes, in the
// form the site reads (lib/snapshots.mjs, gitChangeLines). A real repository with snapshots taken by the plugin's own
// takeSnapshot; a sandbox's home. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { gitChangeLines, takeSnapshot } from '../../scripts/lib/snapshots.mjs';
import { treeChangeLines } from '../../scripts/local/tree-lines.mjs';
import { clearFacts, forgetTree, openTree, treePath } from '../../scripts/local/tree-store.mjs';

const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-send-tree-')));
const repo = join(temp, 'shop');
const homes = (name) => {
    const home = join(temp, name);
    mkdirSync(home, { recursive: true });
    return home;
};
const snapshots = join(temp, 'snapshots');
const H = 3_600_000;
const T0 = Date.parse('2026-11-20T09:00:00Z');
const A = 'd0ffee00-0000-4000-8000-0000000000a1';
const git = (args, at = T0) => execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() }, stdio: ['ignore', 'pipe', 'ignore'],
}).toString().trim();
const write = (path, lines) => writeFileSync(join(repo, path), `${lines.join('\n')}\n`);
const snap = (kind, at) => assert.ok(takeSnapshot({ session_id: A, cwd: repo }, kind, { dir: snapshots, now: at, budgetMs: 60_000 }), `snapshot ${kind}`);

mkdirSync(repo, { recursive: true });
git(['init', '-q', '-b', 'main']);
write('pay.ts', ['// Payments.', 'export const LIMIT = 3;']);
git(['add', '-A']);
git(['commit', '-q', '-m', 'Payments']);
snap('start', T0 + 1 * H);
snap('prompt', T0 + 1 * H + 1000);
// The agent's work, up to the stop.
write('pay.ts', ['// Payments.', 'export const LIMIT = 4;']);
snap('stop', T0 + 1.5 * H);
// The person's edit before the next prompt, and a commit of it all: a change and a commit in one interval.
write('notes.md', ['# Notes', 'Limit is four.']);
git(['add', '-A'], T0 + 1.7 * H);
git(['commit', '-q', '-m', 'Limit four'], T0 + 1.7 * H);
snap('prompt', T0 + 2 * H);
// A commit alone, the tree the same: an interval with no files.
git(['commit', '-q', '--allow-empty', '-m', 'Release 1'], T0 + 2.2 * H);
snap('stop', T0 + 2.5 * H);
// The agent's times: one line in the first interval, none in the second (the person's).
const times = [T0 + 1.2 * H];
after(() => rmSync(temp, { recursive: true, force: true }));

/** The fields a line has, a change's in their order. */
const shape = (lines) => lines.map((l) => ({ ...l, changes: l.changes.map((c) => Object.entries(c)) }));

test('from tree.db, the lines the snapshots give: the same intervals, who, changes in their form, and commits', async () => {
    const home = homes('same');
    const now = await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots });
    const old = gitChangeLines(A, times, snapshots);
    assert.equal(old.length, 3, JSON.stringify(old.map((l) => [l.by, l.changes.length, l.commits.length])));
    assert.deepEqual(shape(now.lines), shape(old));
    // A commit alone is a line of its own; the person's edit and its commit, one.
    assert.deepEqual(now.lines.map((l) => [l.by, l.changes.map((c) => c.path), l.commits.map((c) => c.subject)]), [['agent', ['pay.ts'], []], ['human', ['notes.md'], ['Limit four']], ['agent', [], ['Release 1']]]);
    assert.ok(existsSync(treePath(home)));
    // The agent still at work before that prompt (an answer it did not stop): the interval its, as the snapshots say.
    const busy = [...times, T0 + 1.8 * H];
    const both = await treeChangeLines([A], busy, { home, indexOn: true, dir: snapshots });
    assert.deepEqual(both.lines.map((l) => l.by), gitChangeLines(A, busy, snapshots).map((l) => l.by));
    assert.equal(both.lines[1].by, 'agent');
});

test('the snapshots gone (after 14 days): the same lines, from what tree.db kept', async () => {
    const home = homes('gone');
    const live = await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots });
    const away = `${snapshots}.away`;
    renameSync(snapshots, away);
    try {
        const later = await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots });
        assert.deepEqual(later.lines, live.lines);
        assert.deepEqual(later.from, ['tree']);
    } finally {
        renameSync(away, snapshots);
    }
});

test('the index off: tree.db not written, the snapshots read as before; with them gone, what tree.db already had', async () => {
    const off = homes('off');
    const got = await treeChangeLines([A], times, { home: off, indexOn: false, dir: snapshots });
    assert.equal(existsSync(treePath(off)), false, 'not written');
    assert.deepEqual(got.lines, gitChangeLines(A, times, snapshots));
    // Kept while it was on, read with the index off once the snapshots are gone.
    const was = homes('was-on');
    const on = await treeChangeLines([A], times, { home: was, indexOn: true, dir: snapshots });
    const away = `${snapshots}.away`;
    renameSync(snapshots, away);
    try {
        assert.deepEqual((await treeChangeLines([A], times, { home: was, indexOn: false, dir: snapshots })).lines, on.lines);
    } finally {
        renameSync(away, snapshots);
    }
});

test('an interval written before commits were kept: sent without them, not with none made up; read again while the snapshots are there, they are filled in', async () => {
    const home = homes('old');
    await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots });
    // As schema 2 wrote it: commits not known.
    const tree = await openTree(home);
    tree.exec('update intervals set commits = null');
    tree.close();
    const away = `${snapshots}.away`;
    renameSync(snapshots, away);
    let without;
    try {
        without = (await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots })).lines;
    } finally {
        renameSync(away, snapshots);
    }
    // The commit alone cannot be told (it was not kept before); the others go without the commits key.
    assert.deepEqual(without.map((l) => [l.by, l.changes.length, 'commits' in l]), [['agent', 1, false], ['human', 1, false]]);
    const filled = (await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots })).lines;
    assert.deepEqual(filled.map((l) => l.commits.length), [0, 1, 1]);
});

test('what the person cleared, or the keeping time took: nothing of it goes, nothing empty, no failure', async () => {
    const home = homes('cleared');
    await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots });
    const away = `${snapshots}.away`;
    renameSync(snapshots, away);
    try {
        const tree = await openTree(home);
        clearFacts(tree);
        tree.close();
        assert.deepEqual((await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots })).lines, []);
        const pruned = homes('pruned');
        renameSync(away, snapshots);
        await treeChangeLines([A], times, { home: pruned, indexOn: true, dir: snapshots });
        renameSync(snapshots, away);
        const t2 = await openTree(pruned);
        forgetTree(t2, [A]);
        t2.close();
        assert.deepEqual((await treeChangeLines([A], times, { home: pruned, indexOn: true, dir: snapshots })).lines, []);
    } finally {
        if (existsSync(away)) renameSync(away, snapshots);
    }
});

test('a clear holds with the snapshots still there: nothing of it goes, read again or not; what they saw after it (the session went on) goes', { timeout: 120_000 }, async () => {
    const home = homes('held');
    const all = (await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots })).lines;
    assert.equal(all.length, 3);
    // Cleared after the second interval's end and before the third's: the third was seen after the clear.
    let tree = await openTree(home);
    clearFacts(tree, T0 + 2.1 * H);
    tree.close();
    const after = (await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots })).lines;
    assert.deepEqual(after, all.slice(2), 'only what came after the clear');
    // The index off reads the snapshots themselves: the same.
    assert.deepEqual((await treeChangeLines([A], times, { home, indexOn: false, dir: snapshots })).lines, all.slice(2));
    // Cleared after all of it: nothing goes, though the snapshots are there.
    tree = await openTree(home);
    clearFacts(tree, T0 + 3 * H);
    tree.close();
    assert.deepEqual((await treeChangeLines([A], times, { home, indexOn: true, dir: snapshots })).lines, []);
    assert.deepEqual((await treeChangeLines([A], times, { home, indexOn: false, dir: snapshots })).lines, []);
});
