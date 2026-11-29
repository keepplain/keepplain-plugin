// The Blame screen's data (serve-blame.mjs, blame-edits.mjs; the protocol in serve.mjs's header): each line of a file
// with the agent's edit that wrote it and the person's request it answered, asked as the app asks (blame.file, then
// blame.edits). A real repository; made-up Claude Code sessions whose edits are the repository's changes; real sqlite.
// Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { indexAll } from '../../scripts/local/index.mjs';
import { hunksOf, placesOf } from '../../scripts/local/blame-edits.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-blame-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const repo = join(temp, 'shop');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

const H = 3_600_000;
const T0 = Date.parse('2026-10-01T09:00:00Z');
const A = 'b1a2e000-0000-4000-8000-00000000000a';
const B = 'b1a2e000-0000-4000-8000-00000000000b';
const LEAD = 'b1a2e000-0000-4000-8000-00000000000c';
const SIDE = 'b1a2e000-0000-4000-8000-00000000000d';
const LATE = 'b1a2e000-0000-4000-8000-00000000000e';

const git = (args, at = T0) => execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() }, stdio: ['ignore', 'pipe', 'ignore'],
}).toString().trim();
const file = (path) => join(repo, path);
const linesOf = (path) => readFileSync(file(path), 'utf8').replace(/\n$/, '').split('\n');

/** The file with $added put after its line $after (0: at the top), on disk; the edit Claude Code reports for it. */
function insert(path, after, added) {
    const old = linesOf(path);
    const now = [...old.slice(0, after), ...added, ...old.slice(after)];
    writeFileSync(file(path), `${now.join('\n')}\n`);
    // Three lines of context each side, as Claude Code's structuredPatch has them.
    const from = Math.max(0, after - 3);
    const before = old.slice(from, after).map((l) => ` ${l}`);
    const behind = old.slice(after, after + 3).map((l) => ` ${l}`);

    return {
        name: 'Edit', input: { file_path: file(path), old_string: old[after - 1] ?? '', new_string: [old[after - 1] ?? '', ...added].join('\n') },
        result: `The file ${file(path)} has been updated successfully.`,
        toolUseResult: { filePath: file(path), oldString: '', newString: added.join('\n'), originalFile: old.join('\n'), structuredPatch: [{ oldStart: from + 1, oldLines: before.length + behind.length, newStart: from + 1, newLines: before.length + added.length + behind.length, lines: [...before, ...added.map((l) => `+${l}`), ...behind] }] },
    };
}

/** A new file written whole, on disk; the Write Claude Code reports for it. */
function create(path, lines) {
    const content = `${lines.join('\n')}\n`;
    writeFileSync(file(path), content);

    return { name: 'Write', input: { file_path: file(path), content }, result: `File created successfully at: ${file(path)}`, toolUseResult: { type: 'create', filePath: file(path), content, structuredPatch: [], originalFile: null } };
}

/** $added at the end of $path, on disk; the edit as a subagent's reads, its hunk without context. */
function append(path, added) {
    const old = linesOf(path);
    writeFileSync(file(path), `${[...old, ...added].join('\n')}\n`);

    return {
        name: 'Edit', input: { file_path: file(path), old_string: '', new_string: added.join('\n') }, result: `The file ${file(path)} has been updated successfully.`,
        toolUseResult: { filePath: file(path), structuredPatch: [{ oldStart: old.length + 1, oldLines: 0, newStart: old.length + 1, newLines: added.length, lines: added.map((l) => `+${l}`) }] },
    };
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
        // A prompt, or a message another session sent (as Claude Code shows one).
        const asked = step.from ? `<cross-session-message from="${step.from.id}" from-name="${step.from.name}">\n${step.prompt}\n</cross-session-message>` : step.prompt;
        lines.push({ ...base(), type: 'user', message: { role: 'user', content: asked } });
        lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: step.say }] } });
        // A short prompt after it, too short to be a request.
        if (step.then) lines.push({ ...base(), type: 'user', message: { role: 'user', content: step.then } });
        for (const edit of step.edits) {
            const use = `${id}-tool-${n}`;
            lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: edit.name, input: edit.input }] } });
            lines.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: edit.result }] }, toolUseResult: edit.toolUseResult });
        }
    }
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

const RETRY = ['', 'const RETRIES = 3;', 'function retry(call) {', '  for (let i = 0; i < RETRIES; i++) call();', '  return null;', '}'];
const REFUND = ['', 'function logRefund(amount) {', "  console.log('refund', amount);", '  return null;', '}'];
const BIG = Array.from({ length: 320 }, (_, i) => `export const rate${i} = ${i * 7};`);
const FEES = Array.from({ length: 320 }, (_, i) => `FEES.push(${i * 3});`);
const ASK_RETRY = 'Payments fail sometimes: add a retry around the payment call';
const ASK_REFUND = 'Log every refund we send to the bank, with its amount';
const ASK_TIMEOUT = 'Give the payment call a timeout and a limit on its retries';
const ASK_NOTES = 'Write the release notes for the payment retries';

let app;
before(async () => {
    mkdirSync(repo, { recursive: true });
    git(['init', '-q', '-b', 'main']);
    writeFileSync(file('pay.ts'), ['// Payments.', 'export function pay(order) {', '  return order.total;', '}', ''].join('\n'));
    writeFileSync(file('fees.ts'), ['// Fees.', 'export const FEES = [];', ''].join('\n'));
    writeFileSync(file('tax.ts'), ['// Tax.', '', 'export const TAX = 0;', ''].join('\n'));
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'Payments']);
    // One session, two requests, an edit of the file for each; a big table written whole. Committed by hand after it.
    const retry = insert('pay.ts', 4, RETRY);
    const refund = insert('pay.ts', 10, REFUND);
    session(A, [
        { at: T0 + 1 * H, prompt: ASK_RETRY, say: 'I will wrap the call in a retry of three attempts.', edits: [retry] },
        { at: T0 + 2 * H, prompt: ASK_REFUND, say: 'Adding a refund log beside the payment call, and the rates table.', then: 'go on', edits: [refund, create('rates.ts', BIG), insert('fees.ts', 2, FEES), append('tax.ts', ['', 'export function tax(x) {', '  return x * 0.2;', '}'])] },
    ]);
    git(['add', '-A'], T0 + 3 * H);
    git(['commit', '-q', '-m', 'Retries, refunds and rates'], T0 + 3 * H);
    // A side session writes a file; the session that ran it commits it, with its own trailer.
    session(SIDE, [{ at: T0 + 3.4 * H, prompt: ASK_NOTES, from: { id: 'local_lead00', name: 'Release lead' }, say: 'The notes, one line a change.', edits: [create('notes.md', ['# Release notes', '- Payments retry three times.', '- Refunds are logged.'])] }]);
    session(LEAD, [{ at: T0 + 3.3 * H, prompt: 'Run a side session for the release notes and commit them', say: 'Started it; committing its notes.', edits: [] }]);
    git(['add', '-A'], T0 + 3.5 * H);
    git(['commit', '-q', '-m', `Release notes

Agent-Session: ${LEAD}`], T0 + 3.5 * H);
    // A commit whose trailer names a session the index has not read yet (its file comes after the run below).
    writeFileSync(file('late.ts'), 'export const LATE = true;\n');
    git(['add', '-A'], T0 + 3.6 * H);
    git(['commit', '-q', '-m', `Late flag\n\nAgent-Session: ${LATE}`], T0 + 3.6 * H);
    // The person changes the tax function's name after that commit: the hunk's first added line is a blank one, at two
    // places alike now, and its second is not in the file any more.
    writeFileSync(file('tax.ts'), readFileSync(file('tax.ts'), 'utf8').replace('export function tax(x) {', 'export function tax(amount) {'));
    // Another session after the commit, not committed; then the person changes one of its lines by hand.
    const timeout = insert('pay.ts', 1, ['const TIMEOUT_MS = 5000;', 'const LIMIT = 3;']);
    session(B, [{ at: T0 + 4 * H, prompt: ASK_TIMEOUT, say: 'Two constants at the top: the timeout and the retry limit.', edits: [timeout] }]);
    writeFileSync(file('pay.ts'), readFileSync(file('pay.ts'), 'utf8').replace('const LIMIT = 3;', 'const LIMIT = 4;'));

    const run = await indexAll({ home, env, now: T0 + 5 * H });
    assert.equal(run.failed ?? 0, 0, JSON.stringify(run));
    session(LATE, [{ at: T0 + 3.55 * H, prompt: 'Add a flag for the late payments please', say: 'Added.', edits: [] }]);
    app = serve();
});
after(async () => {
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

/** A file's blame as the screen gets it: the first step's lines with the second's, and the edits. */
async function blame(path) {
    const first = await app.ok('blame.file', { file: file(path) });
    const second = await app.ok('blame.edits', { ticket: first.ticket });
    const lines = first.lines.map((l, i) => ({ ...l, ...second.lines[i] }));
    const at = (text) => lines.find((l) => l.text === text);
    const edit = (l) => (l?.edit ? second.edits[l.edit] : null);

    return { first, second, lines, at, edit };
}

test('a line goes to its own edit when one session edited the file for two requests', { timeout: 120_000 }, async () => {
    const b = await blame('pay.ts');
    const retry = b.edit(b.at('const RETRIES = 3;'));
    const refund = b.edit(b.at("  console.log('refund', amount);"));
    assert.equal(retry.session, A);
    assert.equal(refund.session, A);
    assert.notEqual(retry.key, refund.key, 'two edits, not the session at its last one');
    assert.deepEqual([retry.request.text, retry.request.prompt, retry.said], [ASK_RETRY, 1, 'I will wrap the call in a retry of three attempts.']);
    assert.deepEqual([refund.request.text, refund.request.prompt, refund.prompts], [ASK_REFUND, 2, 3]);
    // When the person asked, and the short prompt after it ("go on", no request of its own).
    assert.equal(retry.request.at, new Date(T0 + 1 * H + 1000).toISOString());
    assert.deepEqual(refund.then, { cursor: refund.then.cursor, prompt: 3, text: 'go on', at: new Date(T0 + 2 * H + 3000).toISOString() });
    // The commit was made by hand: its sessions are those whose agent edited the file since the commit before.
    assert.equal(retry.found_by, 'edits_before');
    const sha = b.at('const RETRIES = 3;').commit;
    assert.equal(b.second.commits[sha].sessions[0].id, A);
    assert.equal(b.second.commits[sha].sessions[0].request.text, ASK_REFUND, 'the commit\'s session with its request');
    // The piece of the diff at this place, where it is in the file now.
    const hunk = retry.hunks[b.at('const RETRIES = 3;').hunk];
    assert.ok(hunk.lines.includes('+const RETRIES = 3;'));
    assert.equal(hunk.at, Math.min(...b.lines.filter((l) => l.edit === retry.key).map((l) => l.n)));
});

test('a commit its trailer puts to a session that edited nothing: its lines go to the edit that wrote them in its time', { timeout: 120_000 }, async () => {
    const b = await blame('notes.md');
    const line = b.at('- Refunds are logged.');
    assert.equal(b.second.commits[line.commit].sessions[0].id, LEAD, 'the commit is the session its trailer names');
    const edit = b.edit(line);
    assert.deepEqual([edit.session, edit.found_by, edit.request.text], [SIDE, 'edits_before', ASK_NOTES]);
    // Its request is the message of the session that ran it: who sent it.
    assert.deepEqual([edit.request.from, edit.request.by, edit.request.by_id], ['session', 'Release lead', 'local_lead00']);
});

test('a hunk says where it is in the file by its first line that is at one place, and where each of its lines is', { timeout: 120_000 }, async () => {
    const b = await blame('tax.ts');
    const line = b.at('  return x * 0.2;');
    const hunk = b.edit(line).hunks[line.hunk];
    // Its first line, a blank one, is at two places alike; its second the person renamed: neither says where it is.
    assert.deepEqual(hunk.places, [null, null, line.n, line.n + 1]);
    assert.equal(hunk.at, line.n);
});

test('a commit whose trailer names a session the index has not read yet: not read yet, not gone', { timeout: 120_000 }, async () => {
    const b = await blame('late.ts');
    assert.deepEqual([b.lines[0].edit, b.lines[0].none], [null, 'not_indexed_yet']);
    assert.equal(b.second.indexing, null, 'no index run going on');
});

test('a line an edit wrote at several places alike is put to it only near where its hunk lies; a blank line never so', () => {
    // A file of 45 lines: "  return null;" at the top and near the end, a blank line at both too; the hunk wrote its
    // own "  return null;" and a blank line by "const B = 2;", the line between them changed since.
    const text = ['', '  return null;', ...Array.from({ length: 38 }, (_, i) => `const x${i} = ${i};`), 'const B = 2;', 'const C = 3;', '  return null;', '', 'const D = 4;', ''];
    const at = new Map();
    text.forEach((t, i) => (at.get(t) ?? at.set(t, []).get(t)).push(i));
    const { claims } = placesOf(hunksOf(['@@ @@', '+const B = 2;', '+const Z = 9;', '+  return null;', '+', '+const E = 5;', '+'].join('\n')), text, at);
    // "const B = 2;" is at one place: the hunk lies at line 40. Its "  return null;" there, not at line 1.
    assert.equal(claims.get(40)?.several, false);
    assert.equal(claims.get(42)?.several, false);
    assert.equal(claims.get(1), undefined);
    // Its blank line: not the one at the top; the one after its "return null;", in one run with it, is.
    assert.equal(claims.get(0), undefined);
    assert.equal(claims.get(43)?.several, false);
    // Its last blank line, after a line of its the file no longer has: at the top, after line 43, or at the end alike: none.
    assert.equal(claims.get(45), undefined);
});

test('a line both edits wrote, "return null;", stays with the edit that wrote it there', { timeout: 120_000 }, async () => {
    const b = await blame('pay.ts');
    const nulls = b.lines.filter((l) => l.text === '  return null;');
    assert.equal(nulls.length, 2);
    // The first is retry()'s: the later edit wrote the same text, at another place.
    assert.deepEqual(nulls.map((l) => b.edit(l).request.text), [ASK_RETRY, ASK_REFUND]);
    assert.deepEqual(nulls.map((l) => l.match), ['text', 'text']);
    const closing = b.lines.filter((l) => l.text === '}' && l.n > 6);
    assert.deepEqual(closing.map((l) => b.edit(l)?.request.text), [ASK_RETRY, ASK_REFUND]);
});

test('a line an agent wrote and nobody committed has its edit, from a session of this working tree', { timeout: 120_000 }, async () => {
    const b = await blame('pay.ts');
    const line = b.at('const TIMEOUT_MS = 5000;');
    assert.equal(line.commit, '0'.repeat(40));
    const edit = b.edit(line);
    assert.equal(edit.session, B);
    assert.equal(edit.found_by, 'after_last_commit');
    assert.equal(edit.request.text, ASK_TIMEOUT);
});

test('a line changed after the agent says no agent edit wrote it, and what the agent wrote there', { timeout: 120_000 }, async () => {
    const b = await blame('pay.ts');
    const line = b.at('const LIMIT = 4;');
    assert.equal(line.edit, null);
    assert.equal(line.none, 'not_in_edits');
    assert.equal(line.last.wrote, 'const LIMIT = 3;');
    assert.equal(b.second.edits[line.last.edit].session, B);
    // A line of a commit older than the project's first session here: written before KeepPlain kept anything of it.
    assert.equal(b.at('// Payments.').none, 'before_index');
    assert.equal(b.second.kept_since, new Date(T0 + 1 * H + 1000).toISOString());
});

test('a diff kept only in part: its lines bound as far as it goes, the rest to the edit that made the file, not checked', { timeout: 120_000 }, async () => {
    const b = await blame('rates.ts');
    const edit = b.edit(b.at('export const rate5 = 35;'));
    assert.equal(edit.truncated, true);
    assert.equal(edit.op, 'add');
    const beyond = b.at('export const rate310 = 2170;');
    assert.deepEqual({ edit: beyond.edit, match: beyond.match }, { edit: edit.key, match: 'past_cut' });
    assert.equal(b.at('export const rate5 = 35;').match, 'text');
    assert.equal(edit.additions, 320, 'the counts are the whole diff\'s');
    // An edit of a file that was there: its lines past the cut are not put to it.
    const fees = await blame('fees.ts');
    const kept = fees.edit(fees.at('FEES.push(30);'));
    assert.equal(kept.truncated, true);
    const after = fees.at('FEES.push(900);');
    assert.deepEqual({ edit: after.edit, none: after.none, last: after.last?.edit }, { edit: null, none: 'cut', last: kept.key });
});

test('the files agents changed lately, and the files of a session, with the lines they added', { timeout: 120_000 }, async () => {
    const recent = await app.ok('changes.recent', { limit: 10 });
    assert.deepEqual(recent.files.map((f) => f.path), ['pay.ts', 'notes.md', 'tax.ts', 'fees.ts', 'rates.ts']);
    const pay = recent.files[0];
    assert.deepEqual([pay.edits, pay.additions, pay.deletions, pay.uncommitted, pay.sessions.map((s) => s.id)], [3, RETRY.length + REFUND.length + 2, 0, true, [B, A]]);
    assert.equal(recent.files[4].uncommitted, false);
    const files = await app.ok('sessions.files', { id: A });
    assert.deepEqual(files.files.map((f) => [f.path, f.edits, f.additions]), [['pay.ts', 2, RETRY.length + REFUND.length], ['rates.ts', 1, 320], ['fees.ts', 1, 320], ['tax.ts', 1, 4]]);
    assert.equal(files.files[0].file, file('pay.ts'));
});
