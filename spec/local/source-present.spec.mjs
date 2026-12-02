// Whether the agent still has a session's file, for "continue it in its agent" (sessions.get's session.source_present):
// asked at the answer, the path not given. And the conversation of the agent's app it opens in (app_conversation: the
// Claude app's local_…) or where a Codex thread was begun (started_in). Made-up sessions in a made-up Claude Code, Claude
// app, Codex and Pi; real sqlite. Run with Bun.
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
const ids = ['HERE', 'GONE', 'FOLDER', 'TWIN', 'CODEX', 'ZST', 'ARCHIVED', 'CODEX_GONE', 'PI', 'PI_GONE', 'CURSOR', 'READER',
    'EARLIER', 'LATER', 'REMOVED', 'MOVED_ON', 'TWO', 'UNREAD', 'CODEX_CLI', 'CODEX_EXEC', 'CODEX_IDE', 'CODEX_ODD',
    'CONT_OLD', 'CONT_NEW', 'CONT_TWO', 'CHAIN1', 'CHAIN2', 'FORKED'];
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

const appDir = join(temp, 'app', 'account', 'org');
const LOCAL = Object.fromEntries(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'].map((x, k) => [x, `local_7373e000-0000-4000-8000-${String(k + 1).padStart(12, '0')}`]));
/** A record of the Claude app's conversation $local: its Claude Code session $cli, the earlier ones $prior. */
const record = (local, cli, prior = []) => {
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, `${local}.json`), JSON.stringify({ sessionId: local, cliSessionId: cli, ...(prior.length ? { priorCliSessionIds: prior } : {}), createdAt: T0, cwd: work, title: 'x' }));
};
/** A rollout's first line, as Codex writes it: its thread's id and who began it. */
const meta = (id, originator) => `${JSON.stringify({ timestamp: new Date(T0).toISOString(), type: 'session_meta', payload: { id, cwd: work, originator, source: 'vscode' } })}\n`;

const put = (path, text = '{}\n') => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    return path;
};

let app;
const ready = (async () => {
    mkdirSync(work, { recursive: true });
    for (const id of Object.values(ID)) session(id);
    // The Claude app's conversations: one session; an earlier one (a rewind, a resume) and the later; one the app removes
    // after the index read it; one that names another session since; two naming the same; one the index never read.
    record(LOCAL.A, ID.HERE);
    record(LOCAL.B, ID.LATER, [ID.EARLIER]);
    record(LOCAL.C, ID.REMOVED);
    record(LOCAL.D, ID.MOVED_ON);
    record(LOCAL.E, ID.TWO);
    record(LOCAL.F, 'aaaaaaaa-0000-4000-8000-000000000000', [ID.TWO]);
    // A record that names the id of a session of another agent (the Cursor one below): the Claude app has no such one.
    record(LOCAL.H, ID.CURSOR);
    record(LOCAL.I, ID.CONT_NEW);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    await indexAll({ home, env });
    rmSync(join(appDir, `${LOCAL.C}.json`));
    record(LOCAL.D, 'bbbbbbbb-0000-4000-8000-000000000000');
    record(LOCAL.G, ID.UNREAD);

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
        CODEX: ['codex', put(rollout(ID.CODEX), meta(ID.CODEX, 'Codex Desktop'))],
        CODEX_CLI: ['codex', put(rollout(ID.CODEX_CLI), meta(ID.CODEX_CLI, 'codex_cli_rs'))],
        CODEX_EXEC: ['codex', put(rollout(ID.CODEX_EXEC), meta(ID.CODEX_EXEC, 'codex_exec'))],
        CODEX_IDE: ['codex', put(rollout(ID.CODEX_IDE), meta(ID.CODEX_IDE, 'codex_vscode'))],
        CODEX_ODD: ['codex', put(rollout(ID.CODEX_ODD), meta(ID.CODEX_ODD, 'some_other_client'))],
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
    // What continues what, as the index finds it by the lines copied: CONT_NEW (its conversation I) continues CONT_OLD;
    // CONT_TWO is continued by HERE (A) and LATER (B); CHAIN1 by CHAIN2, which no conversation names, and that by
    // EARLIER (B); FORKED only by a fork, LATER's.
    const link = db.query('update sessions set continues = ?, fork_of = ? where id = ?');
    link.run(ID.CONT_OLD, null, ID.CONT_NEW);
    link.run(ID.CONT_TWO, null, ID.HERE);
    link.run(ID.CONT_TWO, ID.FORKED, ID.LATER);
    link.run(ID.CHAIN1, null, ID.CHAIN2);
    link.run(ID.CHAIN2, null, ID.EARLIER);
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
        EARLIER: true, LATER: true, REMOVED: true, MOVED_ON: true, TWO: true, UNREAD: true,
        CODEX_CLI: true, CODEX_EXEC: true, CODEX_IDE: true, CODEX_ODD: true,
        CONT_OLD: true, CONT_NEW: true, CONT_TWO: true, CHAIN1: true, CHAIN2: true, FORKED: true,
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

test('the Claude app\'s conversation a session opens in, and where a Codex thread was begun: ids from the records, checked now', { timeout: 120_000 }, async () => {
    await ready;
    const got = {};
    for (const name of ids) {
        const { session } = await app.ok('sessions.get', { id: ID[name] });
        got[name] = [session.app_conversation, session.started_in];
    }
    const want = Object.fromEntries(ids.map((name) => [name, [null, null]]));
    Object.assign(want, {
        // Its conversation; an earlier session of a conversation (a rewind, a resume in the app) and its latest.
        HERE: [LOCAL.A, null], EARLIER: [LOCAL.B, null], LATER: [LOCAL.B, null],
        // REMOVED, MOVED_ON, TWO, UNREAD stay null: the app removed the conversation, it names another session now, two
        // name it, the index never read it; no guess. GONE, FOLDER, TWIN were begun in a terminal: no conversation.
        // A Codex thread's id is the session's: where it was begun, by its rollout's originator; another originator, a
        // file without one (the .zst and the archived one here hold '{}'), none there: not known.
        CODEX: [null, 'app'], CODEX_CLI: [null, 'cli'], CODEX_EXEC: [null, 'exec'], CODEX_IDE: [null, 'ide'],
        // Named by none: the conversation of the session that continues it, through those none names; two conversations
        // that way, or a fork only: null.
        CONT_NEW: [LOCAL.I, null], CONT_OLD: [LOCAL.I, null], CHAIN2: [LOCAL.B, null], CHAIN1: [LOCAL.B, null],
    });
    assert.deepEqual(got, want);
    // The app's folders are not named.
    const text = JSON.stringify(await app.ok('sessions.get', { id: ID.HERE }));
    assert.ok(!text.includes(`${LOCAL.A}.json`) && !text.includes('account'), text.slice(0, 300));
});
