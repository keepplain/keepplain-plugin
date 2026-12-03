// What the plugin's git snapshots saw, in the local index and in Blame (index.mjs readTree, blame-edits.mjs; schema 21):
// a line an agent wrote by a command it ran, a line the person changed between the agent's turns, one change counted
// once when an edit of the agent's shows it too, what was read kept after the snapshots go, and a Cursor session's
// edits in its project. A real repository with snapshots taken by the plugin's own takeSnapshot; made-up Claude Code
// and Cursor sessions; real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { cursorSlug } from '../../scripts/lib/cursor.mjs';
import { takeSnapshot } from '../../scripts/lib/snapshots.mjs';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';
import { openTree } from '../../scripts/local/tree-store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-blame-snap-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const cursor = join(temp, 'cursor');
const repo = join(temp, 'shop');
const shop = join(temp, 'kassa');
// Another folder, another repository's: where session C works.
const site = join(temp, 'site');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CURSOR_CONFIG_DIR: cursor, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];
const snapshots = join(home, 'snapshots');

const H = 3_600_000;
const T0 = Date.parse('2026-11-20T09:00:00Z');
const A = 'c0ffee00-0000-4000-8000-0000000000a1';
const B = 'c0ffee00-0000-4000-8000-0000000000b2';
const CUR = 'cafe0000-0000-4000-8000-0000000000c3';
const C = 'c0ffee00-0000-4000-8000-0000000000c4';
const ASK_COMMAND = 'Raise the retry limit of the payment call everywhere it is set';
const ASK_EDIT = 'Now log the payment call with its amount before it goes out';
const ASK_NOTES = 'Keep a note of the payment limits in the notes file please';
const ASK_CHECK = 'Check the payment file once more before I send it out';
const ASK_THIRD = 'Look at the third file and tell me what it holds';
const ASK_SUB = 'Have a subagent set the two sub values to two';

const git = (args) => execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: new Date(T0).toISOString(), GIT_COMMITTER_DATE: new Date(T0).toISOString() }, stdio: ['ignore', 'pipe', 'ignore'],
}).toString().trim();
const file = (path) => join(repo, path);
const write = (path, lines) => writeFileSync(file(path), `${lines.join('\n')}\n`);
const snap = (kind, at, id = A) => assert.ok(takeSnapshot({ session_id: id, cwd: repo }, kind, { dir: snapshots, now: at, budgetMs: 60_000 }), `snapshot ${kind}`);

/**
 * A Claude Code session file of steps, each {at, prompt?, say?, call?: {name, input, result, toolUseResult?}}; with
 * subagent, that session's subagent's file of them (its folder's subagents/agent-<id>.jsonl).
 */
function session(id, steps, cwd = repo, { subagent = null } = {}) {
    const dir = subagent ? join(claude, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), id, 'subagents') : join(claude, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [];
    let n = 0;
    for (const step of steps) {
        const base = () => ({ sessionId: id, cwd, uuid: `${subagent ?? id}-${n++}`, timestamp: new Date(step.at + n).toISOString(), ...(subagent ? { isSidechain: true, agentId: subagent } : {}) });
        if (step.prompt) lines.push({ ...base(), type: 'user', message: { role: 'user', content: step.prompt } });
        if (step.say) lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: step.say }] } });
        if (step.call) {
            const use = `${id}-tool-${n}`;
            lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: step.call.name, input: step.call.input }] } });
            lines.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: step.call.result }] }, ...(step.call.toolUseResult ? { toolUseResult: step.call.toolUseResult } : {}) });
        }
    }
    const path = join(dir, subagent ? `agent-${subagent}.jsonl` : `${id}.jsonl`);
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
    write('sync.ts', ['// Synced.', 'export const SYNCED = 1;']);
    write('extra.ts', ['// Extra.', 'export const EXTRA = 1;']);
    write('third.ts', ['// Third.', 'export const THIRD = 1;']);
    write('sub.ts', ['// Sub.', 'export const SUB = 1;']);
    write('subcmd.ts', ['// Subcmd.', 'export const SUBCMD = 1;']);
    write('hand.ts', ['// Hand.', 'export const HAND = 1;']);
    write('py.ts', ['// Py.', 'export const PY = 1;']);
    mkdirSync(file('lib'), { recursive: true });
    write('twin.ts', ['// Twin.', 'export const TWIN = 1;']);
    write('lib/twin.ts', ['// Lib twin.', 'export const LIB_TWIN = 1;']);
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'Payments']);

    // A line before any snapshot: in the commit by hand below, and in no interval.
    write('hand.ts', ['// Hand.', '// before the snapshots', 'export const HAND = 1;']);
    snap('start', T0 + 1 * H - 60_000);
    // Prompt 1: the agent changes the file by a command, no edit of its shows it.
    snap('prompt', T0 + 1 * H);
    write('pay.ts', ['// Payments.', 'const LIMIT = 3;', 'const RETRIES = 5;', 'export function pay(order) {', '  return order.total;', '}']);
    write('hand.ts', ['// Hand.', '// before the snapshots', 'export const HAND = 2;']);
    write('py.ts', ['// Py.', 'export const PY = 2;']);
    // Two files of one name; the script writes the one in lib/, from there.
    write('twin.ts', ['// Twin.', 'export const TWIN = 2;']);
    write('lib/twin.ts', ['// Lib twin.', 'export const LIB_TWIN = 2;']);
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
    snap('stop', T0 + 2.5 * H + 60_000);
    // Between that stop and prompt 4, session C of another folder is at work: a sync of its writes one file into this
    // working tree, naming no file of it; a sed of its writes another by its path.
    write('sync.ts', ['// Synced.', 'export const SYNCED = 2;']);
    write('extra.ts', ['// Extra.', 'export const EXTRA = 2;']);
    // And the person's line in another file, C at work.
    write('hand.ts', ['// Hand.', '// before the snapshots', 'export const HAND = 2;', 'export const BY_PERSON = 1;']);
    // And a file of its own, longer than a diff is kept: its lines past the cut are nobody's for sure.
    write('big.ts', Array.from({ length: 400 }, (_, k) => `export const BIG_${k + 1} = ${k + 1};`));
    write('loose.ts', Array.from({ length: 400 }, (_, k) => `export const LOOSE_${k + 1} = ${k + 1};`));
    snap('prompt', T0 + 2.75 * H);
    // Prompt 4: A's agent only reads a file while C's sync writes it.
    write('third.ts', ['// Third.', 'export const THIRD = 2;']);
    snap('stop', T0 + 2.8 * H);
    // Prompt 5: A's subagent edits one file and writes another by a command; the snapshots see both.
    snap('prompt', T0 + 2.82 * H);
    const subEdit = edit('sub.ts', 2, ['export const SUB = 2;']);
    write('subcmd.ts', ['// Subcmd.', 'export const SUBCMD = 2;']);
    snap('stop', T0 + 2.86 * H);
    // A commit by hand of that file, naming no session: its lines are found in what the snapshots saw in its window.
    const at = new Date(T0 + 2.87 * H).toISOString();
    git(['add', 'big.ts', 'loose.ts']);
    execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `Loose values\n\nAgent-Session: ${A}`, '--', 'loose.ts', 'extra.ts'], { cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, stdio: 'ignore' });
    execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Hand values', '--', 'hand.ts', 'big.ts'], { cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }, stdio: 'ignore' });
    // After the last snapshot, a line nobody's snapshot or edit saw.
    write('pay.ts', [...readFileSync(file('pay.ts'), 'utf8').replace(/\n$/, '').split('\n'), '// reviewed']);

    pathA = session(A, [
        { at: T0 + 1 * H + 1000, prompt: ASK_COMMAND, say: 'Raising RETRIES with sed.' },
        { at: T0 + 1 * H + 2000, call: { name: 'Bash', input: { command: "sed -i 's/RETRIES = 3/RETRIES = 5/' pay.ts" }, result: '' } },
        { at: T0 + 1 * H + 2500, call: { name: 'Bash', input: { command: "sed -i 's/HAND = 1/HAND = 2/' hand.ts" }, result: '' } },
        // A Python script from a heredoc after a cd, writing the file by a variable with more arguments.
        { at: T0 + 1 * H + 2800, call: { name: 'Bash', input: { command: "cd lib && node - <<'EOF'\nconst fs = require('fs');\nconst s = fs.readFileSync('twin.ts', 'utf8');\nfs.writeFileSync('twin.ts', s.replace('= 1', '= 2'));\nEOF" }, result: '' } },
        { at: T0 + 1 * H + 2700, call: { name: 'Bash', input: { command: `cd ${repo.replace(/\\/g, '/')}; python - <<'EOF'\np='py.ts'\ns=open(p,encoding='utf-8').read()\nopen(p,'w',encoding='utf-8',newline='').write(s.replace('PY = 1','PY = 2'))\nEOF` }, result: '' } },
        { at: T0 + 1 * H + 3000, say: 'Done.' },
        { at: T0 + 2 * H + 1000, prompt: ASK_EDIT, say: 'Logging before the call.' },
        { at: T0 + 2 * H + 2000, call: log },
        // A command that writes the file in the same interval: the snapshot's change is still the edit's, once.
        { at: T0 + 2 * H + 2500, call: { name: 'Bash', input: { command: 'npx prettier --write pay.ts' }, result: '' } },
        { at: T0 + 2 * H + 3000, say: 'Done.' },
        { at: T0 + 2.5 * H + 1000, prompt: ASK_CHECK, say: 'Looks right.' },
        { at: T0 + 2.75 * H + 1000, prompt: ASK_THIRD, say: 'Reading it first.' },
        { at: T0 + 2.76 * H, call: { name: 'Bash', input: { command: 'cat third.ts' }, result: 'export const THIRD = 1;' } },
        { at: T0 + 2.82 * H + 1000, prompt: ASK_SUB, say: 'A subagent will do it.' },
        { at: T0 + 2.82 * H + 2000, call: { name: 'Agent', input: { description: 'Bump the sub values', prompt: 'Set SUB and SUBCMD to 2', subagent_type: 'general-purpose' }, result: 'Both are 2 now.' } },
        { at: T0 + 2.85 * H, say: 'Done.' },
    ]);
    // The subagent: its edit of one file, its command that writes the other.
    session(A, [
        { at: T0 + 2.82 * H + 3000, prompt: 'Set SUB and SUBCMD to 2' },
        { at: T0 + 2.83 * H, call: subEdit },
        { at: T0 + 2.84 * H, call: { name: 'Bash', input: { command: "sed -i 's/SUBCMD = 1/SUBCMD = 2/' subcmd.ts" }, result: '' } },
        { at: T0 + 2.845 * H, say: 'Both are 2 now.' },
    ], repo, { subagent: 'a5ub0000000000001' });
    session(C, [
        { at: T0 + 2.6 * H, prompt: 'Sync the shared files into the payments repository', say: 'Running the sync.' },
        { at: T0 + 2.6 * H + 1000, call: { name: 'Bash', input: { command: 'npm run sync' }, result: 'synced' } },
        { at: T0 + 2.6 * H + 2000, call: { name: 'Bash', input: { command: `sed -i 's/EXTRA = 1/EXTRA = 2/' ${file('extra.ts').replace(/\\/g, '/')}` }, result: '' } },
        // A file of the same name in a folder of its own: not this working tree's.
        { at: T0 + 2.6 * H + 3000, call: { name: 'Bash', input: { command: "cd notes && sed -i 's/SYNCED = 1/SYNCED = 2/' sync.ts" }, result: '' } },
        { at: T0 + 2.77 * H, call: { name: 'Bash', input: { command: 'npm run sync' }, result: 'synced' } },
        // Two that name A's third file by its path and do not write it: a formatter that only checks, and a sed whose
        // expression names it while it writes a file of its own.
        { at: T0 + 2.78 * H, call: { name: 'Bash', input: { command: `./vendor/bin/pint --test ${file('third.ts').replace(/\\/g, '/')}` }, result: 'PASS' } },
        { at: T0 + 2.78 * H + 1000, call: { name: 'Bash', input: { command: `sed -i 's#${file('third.ts').replace(/\\/g, '/')}#third.js#' notes.md` }, result: '' } },
        // And three more: a note whose quoted text holds a ; and a >, a script that reads it and writes another file,
        // and a script put into a file of its own and not run.
        { at: T0 + 2.78 * H + 2000, call: { name: 'Bash', input: { command: `echo "checked; > ${file('third.ts').replace(/\\/g, '/')} is fine" >> notes.md` }, result: '' } },
        { at: T0 + 2.78 * H + 3000, call: { name: 'Bash', input: { command: `python - <<'EOF'\nsrc = open('${file('third.ts').replace(/\\/g, '/')}').read()\nopen('notes.html', 'w').write(src)\nEOF` }, result: '' } },
        { at: T0 + 2.78 * H + 4000, call: { name: 'Bash', input: { command: `cat > later.mjs <<'EOF'\nimport { writeFileSync } from 'node:fs';\nwriteFileSync('${file('third.ts').replace(/\\/g, '/')}', '');\nEOF` }, result: '' } },
    ], site);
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
    const notes = [];
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
        else notes.push({ ...m, at: Date.now() });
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
        /** The first notification $method since $since that $fits, waited for (a minute at most). */
        note: async (method, fits, since) => {
            for (let i = 0; i < 600; i++) {
                const found = notes.find((m) => m.method === method && m.at >= since && fits(m));
                if (found) return found;
                await new Promise((r) => setTimeout(r, 100));
            }
            throw new Error(`no ${method} in a minute`);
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

test('a command writes the file its path names from the folder it runs in, a cd in it moving that folder; not another of the same name', { timeout: 120_000 }, async () => {
    await ready;
    // cd lib, then a script writing twin.ts from there: lib/twin.ts, A's.
    const lib = await blame('lib/twin.ts');
    const e = lib.edits[lib.at('export const LIB_TWIN = 2;').edit];
    assert.deepEqual([e?.session, e?.basis, e?.command?.writes], [A, 'snapshot', 'writes']);
    // The twin at the root, changed in the same interval while B was at work: not A's command's, who changed it not known.
    const root = (await blame('twin.ts')).at('export const TWIN = 2;');
    assert.deepEqual([root.edit, root.none], [null, 'during_turns']);
});

test('the folder a call starts in: a cd of the call before carries (or not: both told), the file then by its path from there', async () => {
    const { commandFolders, commandWrites } = await import('../../scripts/local/changes.mjs');
    const call = (command) => ({ role: 'tool', call: 'Bash', text: `Bash ${JSON.stringify({ command })}` });
    const script = "python - <<'EOF'\np='twin.ts'\nopen(p,'w').write('x')\nEOF";
    const turns = [call('cd lib'), call(script)];
    const root = repo.replace(/\\/g, '/');
    const folders = commandFolders(turns, root);
    assert.deepEqual(folders.get(1), [`${root}/lib`, root]);
    assert.equal(commandWrites(script, { file: `${root}/lib/twin.ts`, cwd: folders.get(1) }), 'writes');
    // Not a file of that name in another folder.
    assert.equal(commandWrites(script, { file: `${root}/sub/twin.ts`, cwd: folders.get(1) }), null);
    // A redirection between two quoted texts: the text between them is not quoted (it was taken for a quoted text with
    // a blank, and the redirection with it).
    assert.equal(commandWrites("printf 'x' > twin.ts 'y'", { file: `${root}/twin.ts`, cwd: root }), 'writes');
    // The session's text has the home folder as ~ (the privacy scan; on a Windows runner the temporary folder is in it):
    // a cd there moves the folder, and the file's path from there names it. ~ann is somebody else's home: not this file.
    const mine = `${homedir().replace(/\\/g, '/')}/kp-no-such-folder/shop/py.ts`;
    const py = "python - <<'EOF'\np='py.ts'\nopen(p,'w').write('x')\nEOF";
    assert.equal(commandWrites(`cd ~/kp-no-such-folder/shop; ${py}`, { file: mine, cwd: [root] }), 'writes');
    assert.equal(commandWrites("sed -i 's/1/2/' ~/kp-no-such-folder/shop/py.ts", { file: mine, cwd: [root] }), 'writes');
    assert.equal(commandWrites("sed -i 's/1/2/' ~ann/kp-no-such-folder/shop/py.ts", { file: mine, cwd: [root] }), null);
    assert.equal(commandWrites(`cd ~ann/kp-no-such-folder/shop; ${py}`, { file: mine, cwd: [root] }), null);
});

test('a line the agent wrote by a command it ran: its session, its request, the command, from the snapshots', { timeout: 120_000 }, async () => {
    await ready;
    const b = await blame('pay.ts');
    const line = b.at('const RETRIES = 5;');
    const e = b.edits[line.edit];
    assert.deepEqual([e.session, e.basis, e.by, e.request.text], [A, 'snapshot', 'agent', ASK_COMMAND]);
    assert.match(e.command.text, /sed -i/);
    // The command as it was typed, and what its text says of the file.
    assert.deepEqual([e.command.command, e.command.writes], ["sed -i 's/RETRIES = 3/RETRIES = 5/' pay.ts", 'writes']);
    // A script after a cd (cd there; python - <<EOF) that writes it: the agent's too, though B was at work then.
    const py = await blame('py.ts');
    const p = py.edits[py.at('export const PY = 2;').edit];
    assert.deepEqual([p?.session, p?.basis, p?.command?.writes], [A, 'snapshot', 'writes']);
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

test('a session of another folder at work between the agent\'s turns: never "by hand"; its command that writes a file by its path is who wrote that file', { timeout: 120_000 }, async () => {
    await ready;
    // C's sync wrote it, naming no file: by hand or by one of those at work, C named among them.
    const sync = await blame('sync.ts');
    const line = sync.at('export const SYNCED = 2;');
    assert.deepEqual([line.edit, line.none], [null, 'between_turns']);
    assert.deepEqual(sync.edits[line.hand].others.map((o) => o.id), [C]);
    // C's sed wrote this one by its path: C's work, as A's snapshots saw it.
    const extra = await blame('extra.ts');
    const e = extra.edits[extra.at('export const EXTRA = 2;').edit];
    assert.deepEqual([e?.session, e?.basis, e?.seen_in, e?.command?.writes], [C, 'snapshot', A, 'writes']);
    // Committed under A's trailer, C not named by the commit: C found by what A's snapshots saw.
    assert.equal(e.found_by, 'snapshots_before');
});

test('an agent\'s command that only reads the file while another session is at work: who changed it is not known, and it is not among the agent\'s changes', { timeout: 120_000 }, async () => {
    await ready;
    const b = await blame('third.ts');
    const line = b.at('export const THIRD = 2;');
    // Nor C's: its commands that name the file by its path only check it or write another.
    assert.deepEqual([line.edit, line.none], [null, 'during_turns']);
    // Its command names the file and only reads it.
    assert.deepEqual([b.edits[line.hand].command?.command, b.edits[line.hand].command?.writes], ['cat third.ts', 'names']);
    assert.deepEqual(b.edits[line.hand].others.map((o) => o.id), [C]);
    const files = await app.ok('sessions.files', { id: A });
    assert.equal(files.files.find((f) => f.path === 'third.ts'), undefined);
});

test('a subagent at work in the interval: its edit wins over the snapshot, and what the snapshot saw names it', { timeout: 120_000 }, async () => {
    await ready;
    // Its edit, as the session's own edits do: not the snapshot's change.
    const sub = await blame('sub.ts');
    const e = sub.edits[sub.at('export const SUB = 2;').edit];
    assert.deepEqual([e?.session, e?.basis ?? null, e?.subagent?.id], [A, null, 'a5ub0000000000001']);
    // Its command's file: from the snapshot, the agent's (the subagent is the agent at work), its command the subagent's,
    // and the subagents at work in the interval named.
    const cmd = await blame('subcmd.ts');
    const c = cmd.edits[cmd.at('export const SUBCMD = 2;').edit];
    assert.deepEqual([c?.session, c?.basis, c?.by, c?.command?.subagent?.id, c?.command?.writes], [A, 'snapshot', 'agent', 'a5ub0000000000001', 'writes']);
    assert.deepEqual(c.subagents.map((s) => s.id), ['a5ub0000000000001']);
    // Among the session's files, by a command, though no call of the session's is known to have started the subagent.
    const files = await app.ok('sessions.files', { id: A });
    assert.equal(files.files.find((f) => f.path === 'subcmd.ts')?.by_command, true);
});

test('a commit by hand naming no session: its lines from what the snapshots saw in its window, found so and said so, judged as any other', { timeout: 120_000 }, async () => {
    await ready;
    const b = await blame('hand.ts');
    // The agent's command wrote it: its edit from the snapshots, found by them, not by an edit of the agent's.
    const e = b.edits[b.at('export const HAND = 2;').edit];
    assert.deepEqual([e?.session, e?.basis, e?.found_by, e?.command?.writes], [A, 'snapshot', 'snapshots_before', 'writes']);
    // The person's line, C at work then: not by hand, and found so too.
    const person = b.at('export const BY_PERSON = 1;');
    assert.deepEqual([person.edit, person.none, b.edits[person.hand]?.found_by], [null, 'between_turns', 'snapshots_before']);
    assert.deepEqual(b.edits[person.hand].others.map((o) => o.id), [C]);
    // A line no interval holds: as without them.
    assert.equal(b.at('// before the snapshots').none, 'no_session');
    // A file the person made then: its lines in the kept diff not known whose (C at work), those past the cut not
    // taken for the person's (by hand) as the rest of the diff's.
    const big = await blame('big.ts');
    assert.equal(big.at('export const BIG_1 = 1;').none, 'between_turns');
    // Past the cut of that interval's diff: cut, naming the interval (when the file changed, whose snapshots saw it),
    // the line put to nobody.
    const past = big.at('export const BIG_390 = 390;');
    assert.deepEqual([past.edit, past.none, big.edits[past.last?.edit]?.between?.from, big.edits[past.last?.edit]?.found_by], [null, 'cut', new Date(Math.floor((T0 + 2.5 * H + 60_000) / 1000) * 1000).toISOString(), 'snapshots_before']);
});

test('a file the person made while another session was at work, its diff cut: its lines past the cut not taken for the person\'s', { timeout: 120_000 }, async () => {
    await ready;
    // A commit whose trailer names A: A's intervals are its edits, the person's among them. The kept lines: not known
    // whose (C at work); those past the cut: cut, not by hand as the rest of the diff would make them.
    const loose = await blame('loose.ts');
    assert.equal(loose.at('export const LOOSE_1 = 1;').none, 'between_turns');
    assert.equal(loose.at('export const LOOSE_390 = 390;').none, 'cut');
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
    appendFileSync(pathA, `${JSON.stringify({ sessionId: A, cwd: repo, uuid: `${A}-late`, timestamp: new Date(T0 + 2.9 * H).toISOString(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Anything else?' }] } })}\n`);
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

/** What Blame says of each line of the files the snapshots saw change, to compare one reading with another. */
async function verdicts() {
    const out = {};
    for (const path of ['pay.ts', 'other.ts', 'sync.ts', 'extra.ts', 'third.ts']) {
        const b = await blame(path);
        out[path] = b.lines.map((l) => {
            const e = b.edits[l.edit ?? l.hand];
            return [l.text, l.edit ? 'edit' : l.none, e?.session ?? null, e?.basis ?? null, e?.by ?? null];
        });
    }
    return out;
}

const treeCounts = async () => {
    const tree = await openTree(home, { readonly: true });
    try {
        return { intervals: tree.query('select count(*) as n from intervals').get().n, files: tree.query('select count(*) as n from files').get().n };
    } finally {
        tree.close();
    }
};

test('what the snapshots saw cleared by the person: said apart from no snapshots, held through a rebuild; back only by storage.restore, from snapshots still there', { timeout: 180_000 }, async () => {
    await ready;
    // The store as it is, put back at the end for the tests after this one.
    const keep = `${join(home, 'tree.db')}.keep`;
    const t = await openTree(home);
    t.query('pragma wal_checkpoint(truncate)').get();
    t.close();
    copyFileSync(join(home, 'tree.db'), keep);
    try {
        const was = await blame('pay.ts');
        assert.equal(was.at('// reviewed').snapshots, true);
        const other = (await blame('other.ts'));
        assert.equal(other.edits[other.at('export const OTHER = 2;').edit]?.basis, 'snapshot');
        const before = (await verdicts())['other.ts'];
        // What the Storage screen says before the clear: how many Bring back would return after it (snapshotted).
        const would = (await app.ok('storage.usage')).parts.worktree.snapshotted;
        assert.ok(would > 0);
        const cleared = await app.ok('storage.clear', { parts: ['worktree'] });
        assert.ok(cleared.usage.parts.worktree.cleared > 0, 'its sessions kept, as cleared');
        assert.deepEqual([cleared.usage.parts.worktree.restorable, cleared.usage.parts.worktree.snapshotted], [would, 0], 'as many to bring back as were said');
        assert.equal(cleared.usage.parts.worktree.intervals, 0);
        // A had snapshots: what they saw is cleared, not "none".
        assert.equal((await blame('pay.ts')).at('// reviewed').snapshots, 'cleared');
        // Not committed, no edit since the last commit: the working tree's sessions' snapshots cleared too.
        const third = (await blame('third.ts')).at('export const THIRD = 2;');
        assert.deepEqual([third.none, third.snapshots], ['uncommitted', 'cleared']);
        // A commit no session made: the snapshots of its window cleared, said beside no_session.
        const hand = (await blame('hand.ts')).at('export const HAND = 2;');
        assert.deepEqual([hand.none, hand.snapshots], ['no_session', 'cleared']);
        // A rebuild of the index reads both again: the clear holds, also for B, whose snapshots are still there.
        await indexAll({ home, env, now: T0 + 3 * H, rebuild: true });
        assert.equal((await blame('pay.ts')).at('// reviewed').snapshots, 'cleared', 'its snapshots gone: still cleared');
        const held = await blame('other.ts');
        assert.notEqual(held.edits[held.at('export const OTHER = 2;').edit]?.basis, 'snapshot', 'B not back by a reading');
        assert.deepEqual(((({ cleared: c, restorable }) => ({ c, restorable }))((await app.ok('storage.usage')).parts.worktree)), { c: 2, restorable: 1 });
        // Brought back at the person's asking: B from its snapshots, A not (gone), counted; the index reads B again.
        const since = Date.now();
        const restored = (await app.ok('storage.restore', { parts: ['worktree'] })).restored[0];
        assert.deepEqual([restored.sessions, restored.gone, restored.intervals > 0], [1, 1, true]);
        await app.note('index.finished', (m) => m.params.run.pid === restored.run.pid, since);
        assert.deepEqual((await verdicts())['other.ts'], before, 'what B saw, line by line as before the clear');
        assert.deepEqual(((({ cleared: c, restorable }) => ({ c, restorable }))((await app.ok('storage.usage')).parts.worktree)), { c: 1, restorable: 0 });
    } finally {
        for (const x of ['', '-wal', '-shm']) rmSync(join(home, `tree.db${x}`), { force: true });
        renameSync(keep, join(home, 'tree.db'));
        await indexAll({ home, env, now: T0 + 3 * H, rebuild: true });
    }
});

test('what the snapshots saw outlives the index: Blame says the same after a rebuild and after a new schema, the snapshots gone, and the facts are written once', { timeout: 180_000 }, async () => {
    await ready;
    const before = await verdicts();
    const facts = await treeCounts();
    assert.ok(facts.files > 0);
    // Every snapshot gone (they go after 14 days).
    rmSync(snapshots, { recursive: true, force: true });
    await indexAll({ home, env, now: T0 + 3 * H, rebuild: true });
    assert.deepEqual(await verdicts(), before, 'a rebuild in place');
    assert.deepEqual(await treeCounts(), facts, 'nothing written twice');
    // An index of another schema: emptied at its next opening and read again.
    const { db } = await openStore(dbPath(home));
    db.exec('pragma user_version = 21');
    db.close();
    await indexAll({ home, env, now: T0 + 3 * H });
    assert.deepEqual(await verdicts(), before, 'a new schema');
    assert.deepEqual(await treeCounts(), facts, 'what the old index held carried once');
    // An index of schema 21 as the program before kept it, with no store beside it: its tree_changes carried into the
    // store before it is emptied, the one copy of what the snapshots saw.
    for (const x of ['', '-wal', '-shm']) rmSync(join(home, `tree.db${x}`), { force: true });
    const old = (await openStore(dbPath(home))).db;
    old.exec('pragma user_version = 21');
    old.close();
    await indexAll({ home, env, now: T0 + 3 * H });
    assert.deepEqual(await verdicts(), before, 'from schema 21, no store yet');
});

test('who changed what the snapshots saw is worked out again at each reading, from the facts and the session\'s file', { timeout: 180_000 }, async () => {
    await ready;
    // The agent's call found in the session's file between the stop of prompt 2 and prompt 3: that interval is the agent's.
    appendFileSync(pathA, `${JSON.stringify({ sessionId: A, cwd: repo, uuid: `${A}-late-call`, timestamp: new Date(T0 + 2.2 * H).toISOString(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'late', name: 'Bash', input: { command: "sed -i 's/Payments./Payments, checked./' pay.ts" } }] } })}\n`);
    await indexAll({ home, env, now: T0 + 3 * H });
    const b = await blame('pay.ts');
    const e = b.edits[b.at('// Payments, checked.').edit];
    assert.deepEqual([e?.session, e?.by, e?.command?.writes], [A, 'agent', 'writes'], 'no longer by hand');
});

test('the keeping time takes a session\'s facts with it', { timeout: 180_000 }, async () => {
    await ready;
    const { setKeepDays } = await import('../../scripts/local/cli.mjs');
    const { pruneOld } = await import('../../scripts/local/index.mjs');
    setKeepDays(30, home);
    await pruneOld({ home, now: Date.now() + 40 * 86_400_000 });
    assert.deepEqual(await treeCounts(), { intervals: 0, files: 0 });
});
