// Blame's Earlier versions (serve-blame.mjs blame.history, lib/blame-history.mjs; the protocol in serve.mjs's header):
// what a block of lines was before, version by version, each put to its edit by the rules of blame.edits. A real
// repository; made-up Claude Code sessions whose edits are the repository's changes; real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { indexAll } from '../../scripts/local/index.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-blame-history-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const repo = join(temp, 'shop');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

const H = 3_600_000;
const T0 = Date.parse('2026-10-01T09:00:00Z');
const A = 'c1a2e000-0000-4000-8000-00000000000a';
const B = 'c1a2e000-0000-4000-8000-00000000000b';
const ASK_RETRY = 'Payments fail sometimes: add a retry around the payment call';
const ASK_MORE = 'Three retries are too few: make it five';
const ASK_LOG = 'Log each retry of the payment call, and drop the null it returns';
const ASK_SEVEN = 'Seven retries after all, please';
const ASK_RATES = 'Write the table of rates, and fix the one near its end';
const ASK_NINETY_NINE = 'Rate 99 should be one';

const git = (args, at = T0) => execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() }, stdio: ['ignore', 'pipe', 'ignore'],
}).toString().trim();
const file = (path) => join(repo, path);
const linesOf = (path) => readFileSync(file(path), 'utf8').replace(/\n$/, '').split('\n');

/** Line $at (1-based) of $path made $with (none: removed), on disk; the Edit Claude Code reports, with 3 lines of context. */
function replace(path, at, with_) {
    const old = linesOf(path);
    const added = with_ === null ? [] : [with_];
    const now = [...old.slice(0, at - 1), ...added, ...old.slice(at)];
    writeFileSync(file(path), `${now.join('\n')}\n`);
    const from = Math.max(1, at - 3);
    const before = old.slice(from - 1, at - 1).map((l) => ` ${l}`);
    const behind = old.slice(at, at + 3).map((l) => ` ${l}`);

    return {
        name: 'Edit', input: { file_path: file(path), old_string: old[at - 1], new_string: with_ ?? '' }, result: `The file ${file(path)} has been updated successfully.`,
        toolUseResult: { filePath: file(path), structuredPatch: [{ oldStart: from, oldLines: before.length + 1 + behind.length, newStart: from, newLines: before.length + added.length + behind.length, lines: [...before, `-${old[at - 1]}`, ...added.map((l) => `+${l}`), ...behind] }] },
    };
}

/** $added after line $after of $path, on disk; the Edit Claude Code reports. */
function insert(path, after, added) {
    const old = linesOf(path);
    writeFileSync(file(path), `${[...old.slice(0, after), ...added, ...old.slice(after)].join('\n')}\n`);
    const from = Math.max(0, after - 3);
    const before = old.slice(from, after).map((l) => ` ${l}`);
    const behind = old.slice(after, after + 3).map((l) => ` ${l}`);

    return {
        name: 'Edit', input: { file_path: file(path), old_string: old[after - 1] ?? '', new_string: [old[after - 1] ?? '', ...added].join('\n') }, result: `The file ${file(path)} has been updated successfully.`,
        toolUseResult: { filePath: file(path), structuredPatch: [{ oldStart: from + 1, oldLines: before.length + behind.length, newStart: from + 1, newLines: before.length + added.length + behind.length, lines: [...before, ...added.map((l) => `+${l}`), ...behind] }] },
    };
}

/** A new file written whole, on disk; the Write Claude Code reports. */
function create(path, lines) {
    const content = `${lines.join('\n')}\n`;
    writeFileSync(file(path), content);
    return { name: 'Write', input: { file_path: file(path), content }, result: `File created successfully at: ${file(path)}`, toolUseResult: { type: 'create', filePath: file(path), content, structuredPatch: [], originalFile: null } };
}

/** A Claude Code session file: each step a prompt at its time, the agent's words, its edits. */
function session(id, steps) {
    const dir = join(claude, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [];
    let n = 0;
    for (const step of steps) {
        let t = step.at;
        const base = () => ({ sessionId: id, cwd: repo, uuid: `${id}-${n++}`, timestamp: new Date((t += 1000)).toISOString() });
        lines.push({ ...base(), type: 'user', message: { role: 'user', content: step.prompt } });
        lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: step.say }] } });
        for (const edit of step.edits) {
            const use = `${id}-tool-${n}`;
            lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: edit.name, input: edit.input }] } });
            lines.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: edit.result }] }, toolUseResult: edit.toolUseResult });
        }
    }
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

const RATES = Array.from({ length: 320 }, (_, i) => `export const rate${i} = ${i * 7};`);
// A file whose one line is there twice: the edit over the second, a step after the Write, removes a text found far off too.
const FLAGS = ['const mode = "fast";', 'export const a = 1;', 'export const b = 2;', 'export const c = 3;', 'export const d = 4;', 'export const e = 5;', 'const mode = "fast";', 'export const f = 6;', 'export const g = 7;'];

let app;
// Taken by each test: a hook of Bun's node:test has five seconds, and the index takes more.
const ready = (async () => {
    mkdirSync(repo, { recursive: true });
    git(['init', '-q', '-b', 'main']);
    writeFileSync(file('pay.ts'), ['// Payments.', 'export function pay(order) {', '  return order.total;', '}', ''].join('\n'));
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'Payments']);
    // A: an edit, then one over it, both before the commit by hand; and a table written whole, fixed past its cut.
    const retry = insert('pay.ts', 4, ['', 'const RETRIES = 3;', 'function retry(call) {', '  for (let i = 0; i < RETRIES; i++) call();', '  return null;', '}']);
    const five = replace('pay.ts', 6, 'const RETRIES = 5;');
    const rates = create('rates.ts', RATES);
    const fix = replace('rates.ts', 310, 'export const rate309 = 0;');
    const flags = create('flags.ts', FLAGS);
    const slow = replace('flags.ts', 7, 'const mode = "slow";');
    session(A, [
        { at: T0 + 1 * H, prompt: ASK_RETRY, say: 'A retry of three attempts around the call.', edits: [retry] },
        { at: T0 + 2 * H, prompt: ASK_MORE, say: 'Five, then.', edits: [five] },
        { at: T0 + 2.5 * H, prompt: ASK_RATES, say: 'The table, and the fix near its end.', edits: [rates, fix, flags, slow] },
    ]);
    git(['add', '-A'], T0 + 3 * H);
    git(['commit', '-q', '-m', 'Retries and rates'], T0 + 3 * H);
    // The file renamed, then B changes it and commits with its trailer, removing a line of the block.
    git(['mv', 'pay.ts', 'payments.ts'], T0 + 4 * H);
    git(['commit', '-q', '-m', 'Rename'], T0 + 4 * H);
    // Over a line of A's, which an older commit holds: that commit's version, not a step of B's.
    const loop = replace('payments.ts', 8, '  for (let i = 0; i < RETRIES; i += 1) call();');
    const log = insert('payments.ts', 8, ["    console.log('retry', i);"]);
    const drop = replace('payments.ts', 10, null);
    // B's change after its commit, not committed: seven.
    const seven = () => replace('payments.ts', 6, 'const RETRIES = 7;');
    session(B, [{ at: T0 + 5 * H, prompt: ASK_LOG, say: 'Logged, and the null gone.', edits: [loop, log, drop] }]);
    git(['add', '-A'], T0 + 6 * H);
    git(['commit', '-q', '-m', `Log the retries\n\nAgent-Session: ${B}`], T0 + 6 * H);
    // A again, later: a line of its table changed and committed under its trailer (the table an older commit's).
    const later = replace('rates.ts', 100, 'export const rate99 = 1;');
    session(A, [
        { at: T0 + 1 * H, prompt: ASK_RETRY, say: 'A retry of three attempts around the call.', edits: [retry] },
        { at: T0 + 2 * H, prompt: ASK_MORE, say: 'Five, then.', edits: [five] },
        { at: T0 + 2.5 * H, prompt: ASK_RATES, say: 'The table, and the fix near its end.', edits: [rates, fix, flags, slow] },
        { at: T0 + 6.5 * H, prompt: ASK_NINETY_NINE, say: 'Rate 99 is one now.', edits: [later] },
    ]);
    git(['commit', '-q', '-m', `Rate 99\n\nAgent-Session: ${A}`, '--', 'rates.ts'], T0 + 6.6 * H);
    const s7 = seven();
    const done = insert('payments.ts', linesOf('payments.ts').length, ['export const DONE = true;']);
    // B's session file again, with the change after the commit.
    session(B, [
        { at: T0 + 5 * H, prompt: ASK_LOG, say: 'Logged, and the null gone.', edits: [loop, log, drop] },
        { at: T0 + 7 * H, prompt: ASK_SEVEN, say: 'Seven.', edits: [s7, done] },
    ]);
    await indexAll({ home, env, now: T0 + 8 * H });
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
        send,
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

/** The file's blame (both steps) and the history of the block of the lines with these texts (the first to the last). */
async function history(path, first, last = first, more = {}) {
    const blame = await app.ok('blame.file', { file: file(path) });
    const edits = await app.ok('blame.edits', { ticket: blame.ticket });
    const n = (text, after = 0) => blame.lines.find((l) => l.text === text && l.n >= after).n;
    const from = n(first);
    const h = await app.ok('blame.history', { ticket: blame.ticket, from, to: n(last, from), ...more });
    return { blame, edits, h, n };
}
const sessionOf = (v, l) => v.edits[l.edit ?? l.hand]?.session;

test('two edits of the agent at one place before one commit: two versions, in the order of their turns, each its own diff', { timeout: 120_000 }, async () => {
    await ready;
    // The line B's change made seven, before it five, before that A's three.
    const { h } = await history('payments.ts', 'const RETRIES = 7;');
    const kinds = h.versions.map((v) => [v.kind, v.commit?.subject ?? null, v.step ? `${v.step.n}/${v.step.of}` : null]);
    assert.deepEqual(kinds, [['uncommitted', null, null], ['step', 'Retries and rates', '2/2'], ['step', 'Retries and rates', '1/2']]);
    const [now, five, three] = h.versions;
    assert.deepEqual(now.diff.hunks[0].lines, ['-const RETRIES = 5;', '+const RETRIES = 7;']);
    assert.equal(sessionOf(now, now.lines[0]), B);
    // Five: A's second edit, its own hunk; three: A's first, which the second wrote over.
    assert.deepEqual([five.edits[five.edit].session, five.edits[five.edit].request.text], [A, ASK_MORE]);
    assert.ok(five.diff.hunks[0].lines.includes('-const RETRIES = 3;') && five.diff.hunks[0].lines.includes('+const RETRIES = 5;'));
    assert.deepEqual([three.edits[three.edit].session, three.edits[three.edit].request.text], [A, ASK_RETRY]);
    assert.ok(three.diff.hunks[0].lines.includes('+const RETRIES = 3;'));
    // The commit's own hunk, git's, beside its steps.
    assert.deepEqual(five.commit.diff.hunks[0].lines, ['+const RETRIES = 5;']);
});

test('every hunk with its numbers, and the part of it at the block asked about: a step\'s larger hunk shows the place, not its start', { timeout: 120_000 }, async () => {
    await ready;
    const { h } = await history('payments.ts', 'const RETRIES = 7;');
    const [now, five, three] = h.versions;
    const focused = (hunk) => hunk.lines.slice(hunk.focus.from, hunk.focus.to + 1);
    // Each hunk of each version alike, git's, the commit's beside a step, the change not committed: numbers as git's.
    for (const hunk of h.versions.flatMap((v) => [...(v.diff?.hunks ?? []), ...(v.commit?.diff?.hunks ?? [])])) {
        for (const k of ['old_start', 'old_count', 'new_start', 'new_count']) assert.ok(Number.isInteger(hunk[k]), `${k} of ${JSON.stringify(hunk)}`);
        assert.deepEqual([hunk.lines.filter((l) => !l.startsWith('+')).length, hunk.lines.filter((l) => !l.startsWith('-')).length], [hunk.old_count, hunk.new_count]);
    }
    // A step's numbers are where its lines were: five's new side is the file as the commit has it, from new_start.
    const hunk = five.diff.hunks[0];
    const then = git(['show', `${five.commit.sha}:pay.ts`]).split('\n');
    assert.deepEqual(hunk.lines.filter((l) => !l.startsWith('-')).map((l) => l.slice(1)), then.slice(hunk.new_start - 1, hunk.new_start - 1 + hunk.new_count));
    // Git's hunk and the change not committed are the block alone: all of them.
    assert.deepEqual(focused(now.diff.hunks[0]), now.diff.hunks[0].lines);
    assert.deepEqual(focused(five.commit.diff.hunks[0]), ['+const RETRIES = 5;']);
    // The step's hunk is larger than the block (three lines about it): its part is the block's line, with what it replaced.
    assert.ok(hunk.lines.length > 2);
    assert.deepEqual(focused(hunk), ['-const RETRIES = 3;', '+const RETRIES = 5;']);
    // The step written over (no line of the commit its): the line the later step removed, in the whole retry it added.
    assert.deepEqual(three.lines, []);
    assert.ok(three.diff.hunks[0].lines.length > 6);
    assert.deepEqual(focused(three.diff.hunks[0]), ['+const RETRIES = 3;']);
    // A block of three lines, the step holding one of them: the others its hunk shows beside it are the place too, and
    // none of the lines past the block.
    const wide = (await history('payments.ts', '', 'function retry(call) {')).h.versions.find((v) => v.kind === 'step' && v.lines.some((l) => l.text === 'const RETRIES = 5;'));
    assert.deepEqual(focused(wide.diff.hunks[0]), [' ', '-const RETRIES = 3;', '+const RETRIES = 5;', ' function retry(call) {']);
    // A step that holds lines of the block and was written over too: its place is where it holds them, not where the
    // text the later step removed is found again far off (the first line of the Write).
    const mode = (await history('flags.ts', 'export const e = 5;', 'export const f = 6;')).h.versions;
    const [over, write] = mode;
    assert.deepEqual(mode.map((v) => [v.kind, v.step ? `${v.step.n}/${v.step.of}` : null]), [['step', '2/2'], ['step', '1/2']]);
    assert.deepEqual(focused(over.diff.hunks[0]), [' export const e = 5;', '-const mode = "fast";', '+const mode = "slow";', ' export const f = 6;']);
    assert.deepEqual(focused(write.diff.hunks[0]), ['+export const e = 5;', '+const mode = "fast";', '+export const f = 6;']);
});

test('through a rename: the versions before it under the name the file had, the rename itself no version', { timeout: 120_000 }, async () => {
    await ready;
    const { h } = await history('payments.ts', "    console.log('retry', i);", '}');
    const commits = h.versions.filter((v) => v.commit).map((v) => [v.commit.subject, v.commit.path]);
    assert.deepEqual([...new Set(commits.map(([s, p]) => `${s} ${p}`))], ['Log the retries payments.ts', 'Retries and rates pay.ts']);
    // B's commit removed a line of the block: in its diff.
    const b = h.versions.find((v) => v.commit?.subject === 'Log the retries');
    assert.ok(b.diff.hunks[0].lines.includes('-  return null;'));
    assert.equal(sessionOf(b, b.lines.find((l) => l.text.includes('console.log'))), B);
});

test('an edit over a line an older commit holds: a version of its own commit, not a step with the older edit', { timeout: 120_000 }, async () => {
    await ready;
    const { h } = await history('payments.ts', '  for (let i = 0; i < RETRIES; i += 1) call();');
    // B's commit one version (its edit alone in its time); A's, one too: one edit of A's wrote that line.
    assert.deepEqual(h.versions.map((v) => [v.kind, v.commit?.subject]), [['commit', 'Log the retries'], ['commit', 'Retries and rates']]);
    assert.equal(sessionOf(h.versions[0], h.versions[0].lines[0]), B);
});

test('the commit\'s own session changing what it wrote before the commit before: that older commit\'s version, not a step of this one', { timeout: 120_000 }, async () => {
    await ready;
    // Asked at once after blame.file, no blame.edits (nothing of rates.ts is not committed): the sessions found all the same.
    const blame = await app.ok('blame.file', { file: file('rates.ts') });
    const at = blame.lines.find((l) => l.text === 'export const rate99 = 1;').n;
    const h = await app.ok('blame.history', { ticket: blame.ticket, from: at, to: at });
    assert.deepEqual(h.versions.map((v) => [v.kind, v.commit?.subject]), [['commit', 'Rate 99'], ['commit', 'Retries and rates']]);
    assert.deepEqual([h.versions[0].commit.sessions[0]?.id, h.versions[0].edits[h.versions[0].lines[0].edit]?.request.text], [A, ASK_NINETY_NINE]);
});

test('each version put to its edit as blame.edits puts a line: the newest commit\'s lines as its answer has them', { timeout: 120_000 }, async () => {
    await ready;
    const { edits, h, n } = await history('payments.ts', "    console.log('retry', i);");
    const v = h.versions.find((x) => x.commit?.subject === 'Log the retries');
    const line = v.lines.find((l) => l.text.includes('console.log'));
    const now = edits.lines.find((l) => l.n === n("    console.log('retry', i);"));
    const [a, b] = [v.edits[line.edit], edits.edits[now.edit]];
    assert.deepEqual([a.session, a.cursor, a.request.text, line.match], [b.session, b.cursor, b.request.text, now.match]);
});

test('a block with no past but its first commit, and one with no line in HEAD: one version each, no edit made up', { timeout: 120_000 }, async () => {
    await ready;
    // The first line, never changed: its commit, and no edit behind it, as blame.edits says of it (older than the index).
    const { h: first, edits, n } = await history('payments.ts', '// Payments.');
    const said = edits.lines.find((l) => l.n === n('// Payments.'));
    assert.deepEqual(first.versions.map((v) => [v.kind, v.commit?.subject, v.lines.map((l) => [l.edit, l.none])]), [['commit', 'Payments', [[null, said.none]]]]);
    assert.equal(first.next, null);
    // A line not committed yet, all new: no line in HEAD, its one version the change not committed, B's.
    const { h: fresh } = await history('payments.ts', 'export const DONE = true;');
    assert.deepEqual([fresh.head, fresh.versions.map((v) => v.kind), sessionOf(fresh.versions[0], fresh.versions[0].lines[0])], [null, ['uncommitted'], B]);
});

test('an edit whose diff is kept only in part: so said, its lines past the cut not checked', { timeout: 120_000 }, async () => {
    await ready;
    const { h } = await history('rates.ts', 'export const rate305 = 2135;', 'export const rate309 = 0;');
    const steps = h.versions.filter((v) => v.kind === 'step');
    assert.equal(steps.length, 2, JSON.stringify(h.versions.map((v) => v.kind)));
    const write = steps.find((v) => v.edits[v.edit].op === 'add');
    assert.equal(write.diff.truncated, true);
    // The fix's line, its own edit; the table's lines past the cut: the Write's, not checked.
    const fix = steps.find((v) => v !== write);
    // The table first, the fix over it: in the order of their turns.
    assert.deepEqual([fix.step.n, write.step.n], [2, 1]);
    assert.deepEqual(fix.lines.map((l) => l.text), ['export const rate309 = 0;']);
    assert.ok(write.lines.length > 0 && write.lines.every((l) => l.match === 'past_cut'));
    // The fix's part: the block's lines its hunk shows (305 is past its context), its line and what it replaced, not the
    // lines after the block; the table's, none: the block is past what is kept of it. A new file's numbers all the same,
    // from line 1.
    const fixHunk = fix.diff.hunks[0];
    assert.deepEqual(fixHunk.lines.slice(fixHunk.focus.from, fixHunk.focus.to + 1), [...RATES.slice(306, 309).map((l) => ` ${l}`), `-${RATES[309]}`, '+export const rate309 = 0;']);
    assert.ok(fixHunk.focus.to < fixHunk.lines.length - 1, 'the lines after the block are not its');
    assert.deepEqual([write.diff.hunks[0].focus, write.diff.hunks[0].old_start, write.diff.hunks[0].old_count, write.diff.hunks[0].new_start], [null, 0, 0, 1]);
});

test('a long past in pages: limit, then before as next gave it, to the end; no version twice', { timeout: 120_000 }, async () => {
    await ready;
    const blame = await app.ok('blame.file', { file: file('payments.ts') });
    const n = (text) => blame.lines.find((l) => l.text === text).n;
    const block = { ticket: blame.ticket, from: n('const RETRIES = 7;'), to: n("    console.log('retry', i);") };
    // Asked without blame.edits first: the same sessions.
    const whole = (await app.ok('blame.history', { ...block, limit: 50 })).versions;
    assert.equal(whole.find((v) => v.commit?.subject === 'Log the retries').commit.sessions[0]?.id, B);
    const all = whole.map((v) => v.key);
    const paged = [];
    let before;
    for (let page = 0; page < 10; page++) {
        const h = await app.ok('blame.history', { ...block, limit: 1, ...(before ? { before } : {}) });
        paged.push(...h.versions.map((v) => v.key));
        before = h.next;
        if (!before) break;
    }
    assert.ok(all.length >= 3, JSON.stringify(all));
    assert.deepEqual(paged, all);
    // A before not of this block.
    const wrong = await app.send('blame.history', { ...block, before: 'f'.repeat(40) });
    assert.equal(wrong.error?.code, -32602);
});
