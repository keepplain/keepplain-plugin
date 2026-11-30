// Which repository and which place on the disk an edit belongs to (lib/places.mjs, lib/paths.mjs; schema 23), and what
// Blame may say while the index has not read the sessions through: an edit in a repository inside the session's folder
// and in a worktree under .claude/worktrees is found by Blame and listed where it is; a session that ran through a
// junction is of the working tree it reached; a file git does not track is blamed, its lines put to the agent's
// edits; an index cleared or not yet read says not_read_yet, never no_session. Real repositories, made-up Claude Code
// sessions, real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { projectOf } from '../../scripts/lib/git.mjs';
import { placeNested } from '../../scripts/lib/places.mjs';
import { takeSnapshot } from '../../scripts/lib/snapshots.mjs';
import { indexAll } from '../../scripts/local/index.mjs';
import { clearIndex, dbPath, openStore } from '../../scripts/local/store.mjs';
import { openTree } from '../../scripts/local/tree-store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-blame-places-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

// A folder of several repositories (not one itself), one of them shop; a repository with a worktree of its own inside
// it; a repository a session reached through a junction (alias).
const office = join(temp, 'office');
const shop = join(office, 'shop');
const main = join(temp, 'main');
const tree = join(main, '.claude', 'worktrees', 'wt');
const real = join(temp, 'engine');
const alias = join(temp, 'alias');
// A folder added to B's session (Claude Code's /add-dir), in no repository: an agent's notes.
const notesDir = join(temp, 'notes');

const H = 3_600_000;
const T0 = Date.parse('2026-11-20T09:00:00Z');
const A = 'beef0000-0000-4000-8000-0000000000a1';
const B = 'beef0000-0000-4000-8000-0000000000b2';
const C = 'beef0000-0000-4000-8000-0000000000c3';
const D = 'beef0000-0000-4000-8000-0000000000d4';
const ASK_SHOP = 'Raise the payment limit of the shop to four';
const ASK_TREE = 'Name the worktree feature and add the new helper file';
const ASK_RUN = 'Make the engine run loop count its ticks';
const ASK_Y = 'Rename the y helper of the app folder';
const ASK_HEAD = 'Say in the first line that this is the shop';

const git = (cwd, args, at = T0) => execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd, env: { ...process.env, GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() }, stdio: ['ignore', 'pipe', 'ignore'],
}).toString().trim();
const write = (path, lines) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${lines.join('\n')}\n`);
};

/** A Claude Code session file: each step a prompt at its time, the agent's words, its calls. */
function session(id, cwd, steps) {
    const dir = join(claude, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [];
    let n = 0;
    for (const step of steps) {
        const base = () => ({ sessionId: id, cwd, uuid: `${id}-${n++}`, timestamp: new Date(step.at + n).toISOString() });
        if (step.added) lines.push({ ...base(), type: 'attachment', attachment: { type: 'environment', snapshot: { workingDirectory: cwd, additionalWorkingDirectories: step.added } } });
        lines.push({ ...base(), type: 'user', message: { role: 'user', content: step.prompt } });
        lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] } });
        for (const call of step.calls ?? []) {
            const use = `${id}-tool-${n}`;
            lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: call.name, input: call.input }] } });
            lines.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: call.result }] }, ...(call.toolUseResult ? { toolUseResult: call.toolUseResult } : {}) });
        }
    }
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/** Line $at of $file made $line on disk; the Edit Claude Code reports, the file by the path $spelt. */
function edit(file, at, line, spelt = file) {
    const old = readFileSync(file, 'utf8').replace(/\n$/, '').split('\n');
    writeFileSync(file, `${[...old.slice(0, at - 1), line, ...old.slice(at)].join('\n')}\n`);
    return {
        name: 'Edit', input: { file_path: spelt, old_string: old[at - 1], new_string: line }, result: `The file ${spelt} has been updated successfully.`,
        toolUseResult: { filePath: spelt, structuredPatch: [{ oldStart: at, oldLines: 1, newStart: at, newLines: 1, lines: [`-${old[at - 1]}`, `+${line}`] }] },
    };
}

/** A file written whole on disk; the Write Claude Code reports. */
function create(file, lines) {
    const content = `${lines.join('\n')}\n`;
    write(file, lines);
    return { name: 'Write', input: { file_path: file, content }, result: `File created successfully at: ${file}`, toolUseResult: { type: 'create', filePath: file, content, structuredPatch: [], originalFile: null } };
}

let app;
const ready = (async () => {
    // The shop, a repository of its own in the office folder: A edits it from the office, the person commits by hand.
    write(join(shop, 'app', 'pay.ts'), ['// Payments.', 'export const LIMIT = 3;']);
    write(join(shop, 'app', 'tax.ts'), ['// Tax.', 'export const TAX = 0;']);
    git(shop, ['init', '-q', '-b', 'main']);
    git(shop, ['add', '-A']);
    git(shop, ['commit', '-q', '-m', 'Shop'], T0);
    const four = edit(join(shop, 'app', 'pay.ts'), 2, 'export const LIMIT = 4;');
    // And a note in the office folder itself, in no repository.
    const notes = create(join(office, 'notes.md'), ['# Notes', 'Limit is four.']);
    git(shop, ['commit', '-q', '-am', 'Limit four'], T0 + 1.5 * H);
    // After the commit, A's edit of another file there, not committed: found by the shop's project alone (no commit
    // of that file is A's).
    const head = edit(join(shop, 'app', 'tax.ts'), 1, '// Tax, the shop.');
    session(A, office, [{ at: T0 + 1 * H, prompt: ASK_SHOP, calls: [four, notes] }, { at: T0 + 1.6 * H, prompt: ASK_HEAD, calls: [head] }]);

    // The main repository and its worktree under .claude/worktrees: B, in the main folder, edits the worktree's file
    // and writes a new one there, not added; the person commits the edit in the worktree.
    write(join(main, 'app', 'x.ts'), ['// X.', 'export const NAME = "x";']);
    write(join(main, 'app', 'y.ts'), ['// Y.', 'export const Y = "y";']);
    write(join(main, '.gitignore'), ['.claude/', '*.local']);
    git(main, ['init', '-q', '-b', 'main']);
    git(main, ['add', '-A']);
    git(main, ['commit', '-q', '-m', 'Main'], T0);
    git(main, ['worktree', 'add', '-q', '-b', 'wt', tree]);
    const named = edit(join(tree, 'app', 'x.ts'), 2, 'export const NAME = "wt";');
    const helper = create(join(main, 'app', 'helper.ts'), ['// Helper, new.', 'export const HELP = true;']);
    const local = create(join(main, 'app', 'keys.local'), ['MODE=dev']);
    const plan = create(join(notesDir, 'plan.md'), ['# Plan', 'Name the worktree.']);
    session(B, main, [{ at: T0 + 2 * H, prompt: ASK_TREE, added: [notesDir], calls: [named, helper, local, plan] }]);
    git(tree, ['commit', '-q', '-am', 'Name it'], T0 + 2.5 * H);

    // The engine, reached through a junction: C runs in alias, git names its root by the real path. A command of C's
    // changes a line the snapshots see (the junction's root against git's), and an edit after the last commit.
    write(join(real, 'run.cpp'), ['// Run.', 'int ticks = 0;', 'void run() {}']);
    write(join(real, 'notes.txt'), ['Engine notes.']);
    git(real, ['init', '-q', '-b', 'main']);
    git(real, ['add', '-A']);
    git(real, ['commit', '-q', '-m', 'Engine'], T0);
    symlinkSync(real, alias, 'junction');
    const snap = (kind, at) => assert.ok(takeSnapshot({ session_id: C, cwd: alias }, kind, { dir: join(home, 'snapshots'), now: at, budgetMs: 60_000 }), `snapshot ${kind}`);
    snap('start', T0 + 3 * H - 60_000 + 250);
    snap('prompt', T0 + 3 * H + 250);
    write(join(real, 'run.cpp'), ['// Run.', 'int ticks = 0;', 'void run() { ticks++; }']);
    const count = edit(join(real, 'run.cpp'), 1, '// Run, counted.', join(alias, 'run.cpp'));
    const sed = { name: 'Bash', input: { command: "sed -i 's/void run() {}/void run() { ticks++; }/' run.cpp" }, result: '' };
    session(C, alias, [{ at: T0 + 3 * H + 1000, prompt: ASK_RUN, calls: [sed, count] }]);
    // D runs in a folder inside the main repository (app), and edits a file there, not committed.
    const why = edit(join(main, 'app', 'y.ts'), 2, 'export const Y = "why";');
    session(D, join(main, 'app'), [{ at: T0 + 3.5 * H, prompt: ASK_Y, calls: [why] }]);
    snap('stop', T0 + 3 * H + 120_000 + 250);
    // After C's stop, a line by hand in a file no edit touched, which no snapshot saw: C had snapshots of this tree.
    write(join(real, 'notes.txt'), ['Engine notes.', 'Ticks are counted.']);

    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    await indexAll({ home, env, now: T0 + 4 * H });
    app = serve();
})();
after(async () => {
    await ready.catch(() => {});
    await app?.close();
    rmSync(temp, { recursive: true, force: true });
});

function serve() {
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
    });
    let next = 1;
    const send = (method, params) => new Promise((resolve) => {
        const id = next++;
        answers.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    return {
        ok: async (method, params = {}) => {
            const a = await send(method, params);
            assert.equal(a.error, undefined, `${method}: ${JSON.stringify(a.error)}`);
            return a.result;
        },
        close: async () => {
            child.stdin.end();
            await once(child, 'exit');
        },
    };
}

/** A file's blame with its edits, and the line with $text. */
async function blame(file, text) {
    const b = await app.ok('blame.file', { file });
    const e = await app.ok('blame.edits', { ticket: b.ticket });
    const i = b.lines.findIndex((l) => l.text === text);
    assert.ok(i >= 0, `${text} in ${file}`);
    const line = e.lines[i];
    return { b, e, line, edit: line.edit ? e.edits[line.edit] : null };
}

test('an edit in a repository inside the session\'s folder: Blame finds it, and lists the file where it is, by that repository', { timeout: 120_000 }, async () => {
    await ready;
    const { line, edit: found, e } = await blame(join(shop, 'app', 'pay.ts'), 'export const LIMIT = 4;');
    assert.deepEqual([line.none ?? null, found?.session, found?.request?.text], [null, A, ASK_SHOP]);
    // Not committed: by the edit's own project, the session's folder being none of the shop's.
    const head = await blame(join(shop, 'app', 'tax.ts'), '// Tax, the shop.');
    assert.deepEqual([head.edit?.session, head.edit?.found_by, head.edit?.request?.text], [A, 'after_last_commit', ASK_HEAD]);
    // The index holds the shop's sessions since A, which ran in the folder around it: before_index is told by it.
    assert.ok(Math.abs(Date.parse(e.kept_since) - (T0 + 1 * H)) < 60_000, e.kept_since);
    const recent = await app.ok('changes.recent', {});
    const pay = recent.files.find((f) => f.path === 'app/pay.ts');
    assert.deepEqual([pay?.project.key, realpathSync.native(pay?.file ?? temp)], [projectOf(shop).key, realpathSync.native(join(shop, 'app', 'pay.ts'))]);
    // A project no session ran in, known by its files' edits: named by its folder.
    assert.equal(pay.project.name, 'shop');
    const files = await app.ok('sessions.files', { id: A });
    assert.deepEqual(files.files.filter((f) => f.path === 'app/pay.ts').map((f) => [f.path, f.file && realpathSync.native(f.file)]), [['app/pay.ts', realpathSync.native(join(shop, 'app', 'pay.ts'))]]);
});

test('an edit in a worktree under .claude/worktrees: its repository\'s, found by Blame of the worktree\'s file and listed in the worktree', { timeout: 120_000 }, async () => {
    await ready;
    const { edit: found } = await blame(join(tree, 'app', 'x.ts'), 'export const NAME = "wt";');
    assert.deepEqual([found?.session, found?.request?.text], [B, ASK_TREE]);
    const x = (await app.ok('changes.recent', {})).files.find((f) => f.path === 'app/x.ts');
    // In the worktree, where the edit is: the main folder's app/x.ts still says "x".
    assert.equal(realpathSync.native(x.file), realpathSync.native(join(tree, 'app', 'x.ts')));
    assert.equal(x.project.key, projectOf(main).key);
});

test('a session that ran through a junction: of the working tree git names by its real path, its edit after the commit and what its snapshots saw', { timeout: 120_000 }, async () => {
    await ready;
    const counted = await blame(join(real, 'run.cpp'), '// Run, counted.');
    assert.deepEqual([counted.line.none ?? null, counted.edit?.session, counted.edit?.found_by], [null, C, 'after_last_commit']);
    // The command's change, from the snapshots taken through the junction: its agent's, not "no snapshots".
    const ticked = await blame(join(real, 'run.cpp'), 'void run() { ticks++; }');
    assert.deepEqual([ticked.edit?.session, ticked.edit?.basis, ticked.edit?.command?.writes], [C, 'snapshot', 'writes']);
    // A line by hand after the stop: not committed, no edit, and the session of this tree had snapshots (not "none").
    const extra = await blame(join(real, 'notes.txt'), 'Ticks are counted.');
    assert.deepEqual([extra.line.none, extra.line.snapshots], ['uncommitted', true]);
    // The same through the junction's path.
    const via = await blame(join(alias, 'run.cpp'), '// Run, counted.');
    assert.equal(via.edit?.session, C);
});

test('a file in no git repository, in a folder added to the session: not among the files changed lately (Blame has nothing to tell of it), among the session\'s, marked', { timeout: 120_000 }, async () => {
    await ready;
    const recent = await app.ok('changes.recent', { limit: 200 });
    assert.equal(recent.files.find((f) => f.path.endsWith('plan.md')), undefined, JSON.stringify(recent.files.map((f) => f.path)));
    const files = (await app.ok('sessions.files', { id: B })).files;
    assert.deepEqual(files.filter((f) => f.path.endsWith('plan.md')).map((f) => [f.file && f.file.toLowerCase(), f.repository]), [[join(notesDir, 'plan.md').toLowerCase(), false]]);
    assert.ok(files.filter((f) => !f.path.endsWith('plan.md')).every((f) => f.repository === true), JSON.stringify(files));
});

test('a session in a folder inside its repository, and a file in no repository: by the repository\'s root, and where it was edited', { timeout: 120_000 }, async () => {
    await ready;
    const y = await blame(join(main, 'app', 'y.ts'), 'export const Y = "why";');
    assert.deepEqual([y.edit?.session, y.edit?.found_by], [D, 'after_last_commit']);
    const of = async (id) => (await app.ok('sessions.files', { id })).files.map((f) => [f.path, f.file && f.file.toLowerCase()]);
    assert.deepEqual(await of(D), [['app/y.ts', join(main, 'app', 'y.ts').toLowerCase()]]);
    // A file of no repository: by its path from the folder it was given from, where it is.
    assert.deepEqual((await of(A)).find(([p]) => p === 'notes.md'), ['notes.md', join(office, 'notes.md').toLowerCase()]);
    // Through a junction: where the file is, by its real path.
    assert.deepEqual(await of(C), [['run.cpp', join(real, 'run.cpp').toLowerCase()]]);
});

test('a file git does not track, new or ignored: every line not committed, put to the agent\'s edit; no past but the block itself', { timeout: 120_000 }, async () => {
    await ready;
    const fresh = await blame(join(main, 'app', 'helper.ts'), 'export const HELP = true;');
    assert.deepEqual([fresh.b.tracked, fresh.b.ignored, fresh.b.lines.every((l) => /^0+$/.test(l.commit))], [false, false, true]);
    assert.deepEqual([fresh.edit?.session, fresh.edit?.found_by], [B, 'after_last_commit']);
    const ignored = await blame(join(main, 'app', 'keys.local'), 'MODE=dev');
    assert.deepEqual([ignored.b.tracked, ignored.b.ignored], [false, true]);
    const h = await app.ok('blame.history', { ticket: fresh.b.ticket, from: 1, to: 2 });
    assert.deepEqual([h.head, h.versions.map((v) => v.kind), h.versions[0].diff.hunks[0].lines], [null, ['uncommitted'], ['+// Helper, new.', '+export const HELP = true;']]);
});

test('the send: a file of a repository inside the session\'s folder goes from that repository\'s root, with its name and key', () => {
    const line = { type: 'user', message: { content: [{ type: 'tool_result', change: { path: 'shop/app/pay.ts', op: 'update' } }, { type: 'tool_result', change: { path: 'notes.md', op: 'add' } }] } };
    placeNested(line, { cwd: office });
    const [inShop, own] = line.message.content.map((b) => b.change);
    assert.deepEqual(inShop, { path: 'app/pay.ts', op: 'update', root: 'shop', project: projectOf(shop).key });
    // A file of no repository inside the folder keeps its path from the folder.
    assert.deepEqual(own, { path: 'notes.md', op: 'add' });
});

test('an index cleared, or not read through: no line says no_session or by hand; the state says so; read again, the edit is back', { timeout: 120_000 }, async () => {
    await ready;
    const file = join(main, 'app', 'y.ts');
    const before = await blame(file, '// Y.');
    assert.deepEqual([before.e.index.complete, before.line.none], [true, 'before_index']);
    const { db } = await openStore(dbPath(home));
    clearIndex(db);
    db.close();
    const cleared = await blame(file, '// Y.');
    assert.deepEqual([cleared.e.index.complete, cleared.e.index.why, cleared.e.index.sessions], [false, 'cleared', 0]);
    assert.ok(cleared.e.lines.every((l) => l.none === 'not_read_yet'), JSON.stringify(cleared.e.lines));
    const h = await app.ok('blame.history', { ticket: cleared.b.ticket, from: 2, to: 2 });
    assert.ok(h.versions.every((v) => v.lines.every((l) => l.none === 'not_read_yet')) && h.index.complete === false);
    // One session read (a hook's run): not through yet.
    await indexAll({ home, env, now: T0 + 4 * H, sessions: [] });
    assert.equal((await blame(file, '// Y.')).e.index.complete, false);
    await indexAll({ home, env, now: T0 + 4 * H });
    const back = await blame(file, 'export const Y = "why";');
    assert.deepEqual([back.e.index.complete, back.edit?.session], [true, D]);
});

test('an index of an older schema carries what the snapshots saw in once, its times cut to the second; a store that has it twice is mended', { timeout: 120_000 }, async () => {
    await ready;
    const counts = async () => {
        const t = await openTree(home);
        try {
            return t.query('select (select count(*) from intervals) as i, (select count(*) from files) as f').get();
        } finally {
            t.close();
        }
    };
    const before = await counts();
    assert.ok(before.i > 0 && before.f > 0);
    const { db } = await openStore(dbPath(home));
    db.exec('pragma user_version = 22');
    db.close();
    await indexAll({ home, env, now: T0 + 4 * H });
    assert.deepEqual(await counts(), before, 'carried in once');
    assert.equal((await blame(join(real, 'run.cpp'), 'void run() { ticks++; }')).edit?.session, C);
    // A store of schema 3 that has an interval twice, as the carry before left it: the carried copy goes.
    const t = await openTree(home);
    const one = t.query('select * from intervals limit 1').get();
    t.query('insert into intervals (session, base, from_at, from_kind, to_at, to_kind, seen_at) values (?, ?, ?, ?, ?, ?, ?)').run(one.session, one.base, Math.floor(one.from_at / 1000) * 1000, null, Math.floor(one.to_at / 1000) * 1000, one.to_kind, 1);
    t.exec('pragma user_version = 3');
    t.close();
    assert.deepEqual(await counts(), before, 'mended');
});
