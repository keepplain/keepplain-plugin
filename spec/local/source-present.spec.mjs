// Whether the agent still has a session's file, for "continue it in its agent" (sessions.get's session.source_present):
// asked at the answer, the path not given. Made-up sessions in a made-up Claude Code, Codex and Pi; real sqlite. Run
// with Bun.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { Database } from 'bun:sqlite';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath } from '../../scripts/local/store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-source-present-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const codex = join(temp, 'codex');
const pi = join(temp, 'pi');
const work = join(temp, 'work');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, PI_CODING_AGENT_SESSION_DIR: pi, CURSOR_CONFIG_DIR: join(temp, 'cursor'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_FILE']) delete env[name];

const T0 = Date.now() - 24 * 3_600_000;
const ids = ['HERE', 'GONE', 'FOLDER', 'TWIN', 'CODEX', 'ZST', 'ARCHIVED', 'CODEX_GONE', 'PI', 'PI_GONE', 'CURSOR', 'READER'];
const ID = Object.fromEntries(ids.map((name, k) => [name, `7272e000-0000-4000-8000-${String(k + 1).padStart(12, '0')}`]));
const project = (folder) => join(claude, 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));
const fileOf = (id) => join(project(work), `${id}.jsonl`);

/** A Claude Code session of one prompt and its answer, in $folder's project. */
function session(id, folder = work) {
    mkdirSync(project(folder), { recursive: true });
    const base = (n) => ({ sessionId: id, cwd: folder, uuid: `${id}-${n}`, timestamp: new Date(T0 + n * 1000).toISOString() });
    writeFileSync(join(project(folder), `${id}.jsonl`), [
        { ...base(0), type: 'user', message: { role: 'user', content: `Work on ${id}` } },
        { ...base(1), type: 'assistant', message: { id: `${id}-m`, role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done.' }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
}

const put = (path, text = '{}\n') => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    return path;
};

let app;
const ready = (async () => {
    mkdirSync(work, { recursive: true });
    for (const id of Object.values(ID)) session(id);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    await indexAll({ home, env });

    // What became of each file since the index read it.
    rmSync(fileOf(ID.GONE));
    rmSync(fileOf(ID.FOLDER));
    mkdirSync(fileOf(ID.FOLDER));
    // Its copy in another project folder, a worktree's, is left.
    session(ID.TWIN, join(temp, 'worktree'));
    rmSync(fileOf(ID.TWIN));
    // Sessions of the other agents, as the index would hold them: their rows, the agent's file where it keeps it.
    const rollout = (id, folder = join(codex, 'sessions', '2026', '12', '01'), ext = '.jsonl') => join(folder, `rollout-2026-12-01T10-00-00-${id}${ext}`);
    const piFile = (id) => join(pi, '--work--', `2026-12-01T10-00-00-000Z_${id}.jsonl`);
    const rows = {
        CODEX: ['codex', put(rollout(ID.CODEX))],
        // Compressed by Codex after the index read it: the .zst only.
        ZST: ['codex', rollout(ID.ZST)],
        ARCHIVED: ['codex', rollout(ID.ARCHIVED)],
        CODEX_GONE: ['codex', rollout(ID.CODEX_GONE)],
        PI: ['pi', put(piFile(ID.PI))],
        PI_GONE: ['pi', piFile(ID.PI_GONE)],
        CURSOR: ['cursor', put(join(temp, 'cursor', 'projects', 'work', 'agent-transcripts', ID.CURSOR, `${ID.CURSOR}.jsonl`))],
        READER: ['gemini-cli', put(join(home, 'readers', 'gemini-cli', `${ID.READER}.jsonl`))],
    };
    put(rollout(ID.ZST, undefined, '.jsonl.zst'));
    put(rollout(ID.ARCHIVED, join(codex, 'archived_sessions')));
    const db = new Database(dbPath(home));
    for (const [name, [agent, path]] of Object.entries(rows)) {
        db.query('update sessions set agent = ?, path = ? where id = ?').run(agent, path, ID[name]);
        rmSync(fileOf(ID[name]));
    }
    db.close();

    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
    });
    let next = 1;
    app = {
        ok: (method, params = {}) => new Promise((resolve, reject) => {
            const id = next++;
            answers.set(id, (m) => (m.error ? reject(new Error(`${method}: ${JSON.stringify(m.error)}`)) : resolve(m.result)));
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        }),
        close: async () => {
            child.stdin.end();
            await once(child, 'exit');
        },
    };
})();
after(async () => {
    await ready.catch(() => {});
    await app?.close();
    rmSync(temp, { recursive: true, force: true });
});

test('whether the agent still has the session\'s file: true, false, or null where the program cannot tell', { timeout: 120_000 }, async () => {
    await ready;
    const answer = async (name) => (await app.ok('sessions.get', { id: ID[name] })).session.source_present;
    const got = {};
    for (const name of ids) got[name] = await answer(name);
    assert.deepEqual(got, {
        // Claude Code: the file there; removed (cleanupPeriodDays); a folder in its place; gone here, its copy in another
        // project folder left.
        HERE: true, GONE: false, FOLDER: false, TWIN: true,
        // Codex: the rollout; compressed since; only in archived_sessions, not known; gone.
        CODEX: true, ZST: true, ARCHIVED: null, CODEX_GONE: false,
        // Pi: the file; gone.
        PI: true, PI_GONE: false,
        // The agent goes on from its own store; the index's file is the program's copy.
        CURSOR: null, READER: null,
    });
});

test('asked at the answer: a file that comes back is there again, and the path is not given', { timeout: 120_000 }, async () => {
    await ready;
    const twin = join(project(join(temp, 'worktree')), `${ID.TWIN}.jsonl`);
    renameSync(twin, `${twin}.away`);
    const away = await app.ok('sessions.get', { id: ID.TWIN });
    renameSync(`${twin}.away`, twin);
    const back = await app.ok('sessions.get', { id: ID.TWIN });
    assert.deepEqual([away.session.source_present, back.session.source_present], [false, true]);
    // The answer names no file of the agent's.
    const text = JSON.stringify(await app.ok('sessions.get', { id: ID.HERE }));
    assert.ok(!text.includes(`${ID.HERE}.jsonl`) && !text.includes(claude.replace(/\\/g, '\\\\')), text.slice(0, 300));
});
