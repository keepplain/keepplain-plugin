// What the plugin's git snapshots saw, in the local index and in Blame (index.mjs readTree, blame-edits.mjs; schema 21):
// a line an agent wrote by a command it ran, a line the person changed between the agent's turns, one change counted
// once when an edit of the agent's shows it too, what was read kept after the snapshots go, and a Cursor session's
// edits in its project. A real repository with snapshots taken by the plugin's own takeSnapshot; made-up Claude Code
// and Cursor sessions; real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { cursorSlug } from '../../scripts/lib/cursor.mjs';
import { takeSnapshot } from '../../scripts/lib/snapshots.mjs';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-blame-snap-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const cursor = join(temp, 'cursor');
const repo = join(temp, 'shop');
const shop = join(temp, 'kassa');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CURSOR_CONFIG_DIR: cursor, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];
const snapshots = join(home, 'snapshots');

const H = 3_600_000;
const T0 = Date.parse('2026-11-20T09:00:00Z');
const A = 'c0ffee00-0000-4000-8000-0000000000a1';
const B = 'c0ffee00-0000-4000-8000-0000000000b2';
const CUR = 'cafe0000-0000-4000-8000-0000000000c3';
const ASK_COMMAND = 'Raise the retry limit of the payment call everywhere it is set';
const ASK_EDIT = 'Now log the payment call with its amount before it goes out';
const ASK_NOTES = 'Keep a note of the payment limits in the notes file please';
const ASK_CHECK = 'Check the payment file once more before I send it out';

const git = (args) => execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: new Date(T0).toISOString(), GIT_COMMITTER_DATE: new Date(T0).toISOString() }, stdio: ['ignore', 'pipe', 'ignore'],
}).toString().trim();
const file = (path) => join(repo, path);
const write = (path, lines) => writeFileSync(file(path), `${lines.join('\n')}\n`);
const snap = (kind, at, id = A) => assert.ok(takeSnapshot({ session_id: id, cwd: repo }, kind, { dir: snapshots, now: at, budgetMs: 60_000 }), `snapshot ${kind}`);

/** A Claude Code session file of steps, each {at, prompt?, say?, call?: {name, input, result, toolUseResult?}}. */
function session(id, steps) {
    const dir = join(claude, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [];
    let n = 0;
    for (const step of steps) {
        const base = () => ({ sessionId: id, cwd: repo, uuid: `${id}-${n++}`, timestamp: new Date(step.at + n).toISOString() });
        if (step.prompt) lines.push({ ...base(), type: 'user', message: { role: 'user', content: step.prompt } });
        if (step.say) lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: step.say }] } });
        if (step.call) {
            const use = `${id}-tool-${n}`;
            lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: step.call.name, input: step.call.input }] } });
            lines.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: step.call.result }] }, ...(step.call.toolUseResult ? { toolUseResult: step.call.toolUseResult } : {}) });
        }
    }
    const path = join(dir, `${id}.jsonl`);
    writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

    return path;
}

/** The Edit Claude Code reports for replacing line $at (1-based) of $path with $lines, made on disk. */
function edit(path, at, lines) {
    const old = readFileSync(file(path), 'utf8').replace(/\n$/, '').split('\n');
    const now = [...old.slice(0, at - 1), ...lines, ...old.slice(at)];
    writeFileSync(file(path), `${now.join('\n')}\n`);

    return {
        name: 'Edit', input: { file_path: file(path), old_string: old[at - 1], new_string: lines.join('\n') }, result: `The file ${file(path)} has been updated successfully.`,
        toolUseResult: { filePath: file(path), structuredPatch: [{ oldStart: at, oldLines: 1, newStart: at, newLines: lines.length, lines: [`-${old[at - 1]}`, ...lines.map((l) => `+${l}`)] }] },
    };
}

let app;
let pathA;
// Taken by each test: a hook of Bun's node:test has five seconds, and the snapshots and the index take more.
const ready = (async () => {
    mkdirSync(repo, { recursive: true });
    git(['init', '-q', '-b', 'main']);
    write('pay.ts', ['// Payments.', 'const LIMIT = 3;', 'const RETRIES = 3;', 'export function pay(order) {', '  return order.total;', '}']);
    write('other.ts', ['// Other.', 'export const OTHER = 1;']);
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'Payments']);

    snap('start', T0 + 1 * H - 60_000);
    // Prompt 1: the agent changes the file by a command, no edit of its shows it.
    snap('prompt', T0 + 1 * H);
    write('pay.ts', ['// Payments.', 'const LIMIT = 3;', 'const RETRIES = 5;', 'export function pay(order) {', '  return order.total;', '}']);
    // Session B, in the same working tree, from before A's stop: its agent changes another file by a command.
    snap('start', T0 + 1 * H + 50_000, B);
    snap('prompt', T0 + 1 * H + 60_000, B);
    snap('stop', T0 + 1 * H + 120_000);
    // Between the stop and prompt 2: the person changes a line, and B's command the other file.
    write('pay.ts', ['// Payments.', 'const LIMIT = 4;', 'const RETRIES = 5;', 'export function pay(order) {', '  return order.total;', '}']);
    write('other.ts', ['// Other.', 'export const OTHER = 2;']);
    snap('stop', T0 + 1.75 * H, B);
    // Prompt 2: an edit of the agent's, which the snapshot sees too.
    snap('prompt', T0 + 2 * H);
    const log = edit('pay.ts', 5, ["  console.log('pay', order.total);", '  return order.total;']);
    snap('stop', T0 + 2 * H + 120_000);
    // Between that stop and prompt 3, no other session at work: the person alone changes the first line.
    write('pay.ts', ['// Payments, checked.', ...readFileSync(file('pay.ts'), 'utf8').replace(/\n$/, '').split('\n').slice(1)]);
    snap('prompt', T0 + 2.5 * H);
    // After the last snapshot, a line nobody's snapshot or edit saw.
    write('pay.ts', [...readFileSync(file('pay.ts'), 'utf8').replace(/\n$/, '').split('\n'), '// reviewed']);

    pathA = session(A, [
        { at: T0 + 1 * H + 1000, prompt: ASK_COMMAND, say: 'Raising RETRIES with sed.' },
        { at: T0 + 1 * H + 2000, call: { name: 'Bash', input: { command: "sed -i 's/RETRIES = 3/RETRIES = 5/' pay.ts" }, result: '' } },
        { at: T0 + 1 * H + 3000, say: 'Done.' },
        { at: T0 + 2 * H + 1000, prompt: ASK_EDIT, say: 'Logging before the call.' },
        { at: T0 + 2 * H + 2000, call: log },
        // A command that names the file in the same interval: the snapshot's change is still the edit's, once.
        { at: T0 + 2 * H + 2500, call: { name: 'Bash', input: { command: 'node --check pay.ts' }, result: '' } },
        { at: T0 + 2 * H + 3000, say: 'Done.' },
        { at: T0 + 2.5 * H + 1000, prompt: ASK_CHECK, say: 'Looks right.' },
    ]);
    session(B, [
        { at: T0 + 1 * H + 61_000, prompt: ASK_NOTES, say: 'Bumping OTHER.' },
        { at: T0 + 1.5 * H, call: { name: 'Bash', input: { command: "sed -i 's/OTHER = 1/OTHER = 2/' other.ts" }, result: '' } },
        { at: T0 + 1.5 * H + 1000, say: 'Done.' },
    ]);

    // A Cursor session: the shared fixture, its project's paths made this computer's folder, its transcripts under the
    // folder name Cursor gives that folder, and no hooks.
    mkdirSync(shop, { recursive: true });
    // A repository, as a project is (a folder outside git in the temporary folder is no project, for any agent).
    execFileSync('git', ['init', '-q', shop], { stdio: 'ignore' });
    const fixture = readFileSync(fileURLToPath(new URL('../../test/fixtures/slim/cursor.jsonl', import.meta.url)), 'utf8');
    const transcripts = join(cursor, 'projects', cursorSlug(shop), 'agent-transcripts', CUR);
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(join(transcripts, `${CUR}.jsonl`), fixture.replaceAll('/home/you/shop', JSON.stringify(shop.replace(/\\/g, '/')).slice(1, -1)));

    await indexAll({ home, env, now: T0 + 3 * H });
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

async function blame(path) {
    const first = await app.ok('blame.file', { file: file(path) });
    const second = await app.ok('blame.edits', { ticket: first.ticket });
    const lines = first.lines.map((l, i) => ({ ...l, ...second.lines[i] }));

    return { lines, at: (text) => lines.find((l) => l.text === text), edits: second.edits };
}

test('a line the agent wrote by a command it ran: its session, its request, the command, from the snapshots', { timeout: 120_000 }, async () => {
    await ready;
    const b = await blame('pay.ts');
    const line = b.at('const RETRIES = 5;');
    const e = b.edits[line.edit];
    assert.deepEqual([e.session, e.basis, e.by, e.request.text], [A, 'snapshot', 'agent', ASK_COMMAND]);
    assert.match(e.command.text, /sed -i/);
    const files = await app.ok('sessions.files', { id: A });
    assert.deepEqual(files.files.find((f) => f.path === 'pay.ts').by_command, true);
});

test('a change an edit of the agent\'s shows and the snapshot sees too: counted once, its lines the edit\'s', { timeout: 120_000 }, async () => {
    await ready;
    const b = await blame('pay.ts');
    const e = b.edits[b.at("  console.log('pay', order.total);").edit];
    assert.deepEqual([e.session, e.basis ?? null, e.request.text], [A, null, ASK_EDIT]);
    const files = await app.ok('sessions.files', { id: A });
    // The command of prompt 1 and the edit of prompt 2: two, not three.
    assert.equal(files.files.find((f) => f.path === 'pay.ts').edits, 2);
    const recent = await app.ok('changes.recent', { limit: 10 });
    assert.equal(recent.files.find((f) => f.path === 'pay.ts').edits, 2);
});

test('a line the person changed between the agent\'s turns: by hand, after its stop, before the prompt it led to', { timeout: 120_000 }, async () => {
    await ready;
    const b = await blame('pay.ts');
    // After the stop of prompt 2, nobody else at work: by hand, before prompt 3 it led to.
    const line = b.at('// Payments, checked.');
    assert.deepEqual([line.edit, line.none], [null, 'by_hand']);
    const hand = b.edits[line.hand];
    assert.deepEqual([hand.session, hand.by, hand.request.text], [A, 'person', ASK_CHECK]);
    // After the stop of prompt 1, session B was at work in the same working tree: by hand or by B, not known.
    const busy = b.at('const LIMIT = 4;');
    assert.deepEqual([busy.edit, busy.none, b.edits[busy.hand]?.by], [null, 'between_turns', 'person']);
    // A session running beside it in the same working tree changed another file by a command meanwhile: its agent's,
    // though A's snapshots saw it change between A's turns too. Its interval holds A's person's line as well, but its
    // command does not name that file.
    const other = await blame('other.ts');
    const o = other.at('export const OTHER = 2;');
    assert.deepEqual([other.edits[o.edit]?.session, other.edits[o.edit]?.basis], [B, 'snapshot']);
});

test('no line of the snapshots: said apart from no snapshots at all', { timeout: 120_000 }, async () => {
    await ready;
    const b = await blame('pay.ts');
    const line = b.at('// reviewed');
    assert.equal(line.edit, null);
    assert.equal(line.snapshots, true, 'the session had snapshots, and none of them holds it');
});

test('what was read of the snapshots stays when they are gone and the session is read again', { timeout: 120_000 }, async () => {
    await ready;
    rmSync(join(snapshots, `${A}.json`), { force: true });
    appendFileSync(pathA, `${JSON.stringify({ sessionId: A, cwd: repo, uuid: `${A}-late`, timestamp: new Date(T0 + 2 * H + 200_000).toISOString(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Anything else?' }] } })}\n`);
    await indexAll({ home, env, now: T0 + 3 * H });
    const { db } = await openStore(dbPath(home), { readonly: true });
    assert.equal(db.query('select turns from sessions where id = ?').get(A).turns > 6, true, 'read again');
    db.close();
    const b = await blame('pay.ts');
    assert.equal(b.edits[b.at('const RETRIES = 5;').edit]?.basis, 'snapshot');
    assert.equal(b.at('// Payments, checked.').none, 'by_hand');
});

test('a Cursor session without hooks: its folder from its transcripts\' folder, its edits in its project', { timeout: 120_000 }, async () => {
    await ready;
    const { db } = await openStore(dbPath(home), { readonly: true });
    const s = db.query('select cwd, project from sessions where id = ?').get(CUR);
    const changes = db.query("select value from changes where session = ? and kind = 'file' order by value").all(CUR).map((r) => r.value);
    db.close();
    assert.equal(s.cwd, shop);
    assert.ok(s.project);
    assert.ok(changes.includes('routes/api.php') && changes.includes('tests/LoginThrottleTest.php'), JSON.stringify(changes));
});
