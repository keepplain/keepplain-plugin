// A run that could not write sessions (a full disk, the index held by another program): the index is not read through
// until a run reads them, whatever run it was, and says how many and why (store.mjs, runEnded, indexStateOf); Blame
// says not_read_yet where it would say there is no session; a run of everything whose end could not be written leaves
// the index stopped; the app is told the run's end and the sessions that wait from the index itself when the run's state
// file has not got them. The failures are made by triggers in the index (SQLite's own words for a full disk and a lock).
// Real repository, made-up Claude Code sessions, real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { takeSnapshot } from '../../scripts/lib/snapshots.mjs';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-index-failures-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

const shop = join(temp, 'shop');
const file = join(shop, 'app', 'pay.ts');
const H = 3_600_000;
const T0 = Date.parse('2026-11-20T09:00:00Z');
const A = 'cafe0000-0000-4000-8000-0000000000a1';
const B = 'cafe0000-0000-4000-8000-0000000000b2';
const C = 'cafe0000-0000-4000-8000-0000000000c3';
const FULL = 'database or disk is full';
const LOCKED = 'database is locked';

const git = (cwd, args, at = T0) => execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd, env: { ...process.env, GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() }, stdio: ['ignore', 'pipe', 'ignore'],
}).toString().trim();
const write = (path, lines) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${lines.join('\n')}\n`);
};
const sessionFile = (id) => join(claude, 'projects', shop.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);

/** A Claude Code session in the shop: a prompt at $at, and its calls. */
function session(id, at, prompt, calls) {
    mkdirSync(dirname(sessionFile(id)), { recursive: true });
    const lines = [];
    let n = 0;
    const base = () => ({ sessionId: id, cwd: shop, uuid: `${id}-${n++}`, timestamp: new Date(at + n).toISOString() });
    lines.push({ ...base(), type: 'user', message: { role: 'user', content: prompt } });
    lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] } });
    for (const call of calls) {
        const use = `${id}-tool-${n}`;
        lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: call.name, input: call.input }] } });
        lines.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: call.result }] }, toolUseResult: call.toolUseResult });
    }
    writeFileSync(sessionFile(id), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/** Line $at of the file made $line on disk; the Edit Claude Code reports. */
function edit(at, line) {
    const old = readFileSync(file, 'utf8').replace(/\n$/, '').split('\n');
    writeFileSync(file, `${[...old.slice(0, at - 1), line, ...old.slice(at)].join('\n')}\n`);
    return {
        name: 'Edit', input: { file_path: file, old_string: old[at - 1], new_string: line }, result: `The file ${file} has been updated successfully.`,
        toolUseResult: { filePath: file, structuredPatch: [{ oldStart: at, oldLines: 1, newStart: at, newLines: 1, lines: [`-${old[at - 1]}`, `+${line}`] }] },
    };
}

/** Runs $sql on the index (a trigger made or dropped). */
async function onIndex(sql) {
    const { db } = await openStore(dbPath(home));
    try {
        db.exec(sql);
    } finally {
        db.close();
    }
}
/** A session the index cannot write: its row refused with SQLite's $words. */
const refuse = (id, words) => onIndex(`create trigger "refuse-${id}" before insert on sessions when new.id = '${id}' begin select raise(abort, '${words}'); end;`);
const allow = (id) => onIndex(`drop trigger "refuse-${id}"`);

let app;
const ready = (async () => {
    write(file, ['// Payments.', 'export const LIMIT = 3;', 'export const FEE = 1;']);
    git(shop, ['init', '-q', '-b', 'main']);
    git(shop, ['add', '-A']);
    git(shop, ['commit', '-q', '-m', 'Shop'], T0);
    // A raises the limit, the person commits it; the index reads A.
    session(A, T0 + 1 * H, 'Raise the payment limit to four', [edit(2, 'export const LIMIT = 4;')]);
    git(shop, ['commit', '-q', '-am', 'Limit four'], T0 + 1.5 * H);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    await indexAll({ home, env, now: T0 + 2 * H });
    // Then B raises the fee and C writes a note, neither committed; the index cannot write B (the disk is full) nor C
    // (another program held it).
    session(B, T0 + 3 * H, 'Raise the fee to two', [edit(3, 'export const FEE = 2;')]);
    const note = join(shop, 'NOTES.md');
    write(note, ['# Notes']);
    session(C, T0 + 3.5 * H, 'Start a notes file', [{ name: 'Write', input: { file_path: note, content: '# Notes\n' }, result: `File created successfully at: ${note}`, toolUseResult: { type: 'create', filePath: note, content: '# Notes\n', structuredPatch: [], originalFile: null } }]);
    await refuse(B, FULL);
    await refuse(C, LOCKED);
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

/** The file's lines by their text: {none, session} of each (the session of its edit). */
async function blame() {
    const b = await app.ok('blame.file', { file });
    const e = await app.ok('blame.edits', { ticket: b.ticket });
    const lines = Object.fromEntries(b.lines.map((l, i) => [l.text, { none: e.lines[i].none ?? null, session: e.lines[i].edit ? e.edits[e.lines[i].edit].session : null }]));

    return { lines, index: e.index };
}

/** An index run the app starts (index.run), to its index.finished: {run, index}. */
async function appRun() {
    const since = Date.now();
    const started = await app.ok('index.run');
    return (await app.note('index.finished', (m) => m.params.run.pid === started.run.pid, since)).params;
}

const NONE = { sessions: 0, disk_full: 0, locked: 0, other: 0 };

test('a run that could not write sessions: the index is not read through, by how many and why; Blame does not say there was no session', { timeout: 120_000 }, async () => {
    await ready;
    const run = await indexAll({ home, env, now: T0 + 4 * H });
    assert.deepEqual([run.failed, run.failures], [2, { disk_full: 1, locked: 1, other: 0 }]);
    const status = await app.ok('index.status');
    assert.deepEqual(status.run.failures, { disk_full: 1, locked: 1, other: 0 });
    assert.deepEqual(status.index, { complete: false, why: 'failed', sessions: 1, failed: { ...NONE, sessions: 2, disk_full: 1, locked: 1 } });
    // B's line, not read: not_read_yet, not "not committed, by nobody"; A's edit, read, still told.
    const { lines, index } = await blame();
    assert.deepEqual(index, status.index);
    assert.deepEqual(lines['export const FEE = 2;'], { none: 'not_read_yet', session: null });
    assert.deepEqual(lines['export const LIMIT = 4;'], { none: null, session: A });
});

test('read again: a hook\'s run of one of them takes it off; the app\'s run that reads the rest makes the index whole, and index.finished says so', { timeout: 120_000 }, async () => {
    await ready;
    await allow(C);
    await indexAll({ home, env, now: T0 + 5 * H, sessions: [{ agent: 'claude-code', id: C, path: sessionFile(C) }] });
    assert.deepEqual((await app.ok('index.status')).index.failed, { ...NONE, sessions: 1, disk_full: 1 });
    assert.equal((await blame()).lines['export const FEE = 2;'].none, 'not_read_yet');
    await allow(B);
    const end = await appRun();
    assert.deepEqual([end.run.status, end.run.failed, end.index], ['done', 0, { complete: true, why: null, sessions: 3, failed: null }]);
    assert.deepEqual((await blame()).lines['export const FEE = 2;'], { none: null, session: B });
});

test('a run of everything whose end could not be written: the index stopped, Blame not_read_yet, until a run gets to its end', { timeout: 120_000 }, async () => {
    await ready;
    await onIndex(`create trigger "stuck" before delete on index_meta when old.key = 'reading' begin select raise(abort, '${FULL}'); end;`);
    execFileSync(process.execPath, [KEEPPLAIN, 'index', '--json'], { env, stdio: 'ignore' });
    const status = await app.ok('index.status');
    assert.deepEqual([status.index.complete, status.index.why], [false, 'stopped']);
    // The first line, committed before any session: not before_index while the index is not known to be read through.
    assert.equal((await blame()).lines['// Payments.'].none, 'not_read_yet');
    await onIndex('drop trigger "stuck"');
    await indexAll({ home, env, now: T0 + 6 * H });
    assert.deepEqual((await app.ok('index.status')).index, { complete: true, why: null, sessions: 3, failed: null });
    assert.equal((await blame()).lines['// Payments.'].none, 'before_index');
});

test('another program that holds the index\'s write lock for moments while a run reads sessions: the run waits for it, no session fails', { timeout: 120_000 }, async () => {
    await ready;
    // Sessions to read: a prompt and an answer each.
    const ids = Array.from({ length: 6 }, (_, k) => `cafe0000-0000-4000-8000-00000000010${k}`);
    // With what their snapshots saw change, so each reading writes the snapshots' facts too (tree.db).
    const notes = join(shop, 'TICKS.md');
    ids.forEach((id, k) => {
        const at = T0 + (7 + k) * H;
        const snap = (kind, when) => assert.ok(takeSnapshot({ session_id: id, cwd: shop }, kind, { dir: join(home, 'snapshots'), now: when, budgetMs: 60_000 }), `snapshot ${kind}`);
        snap('start', at - 1000);
        write(notes, [`Tick ${k}.`]);
        snap('stop', at + 60_000);
        session(id, at, `Look at the fee once more, ${k}`, []);
    });
    // The neighbours: the write lock of the index, and of the snapshots' facts, taken most of the time, each in its own
    // rhythm (an instant of a reader that checks the journal's header, a hook's run, the app's grouping, many times over).
    const hold = (file, held, free) => spawn(process.execPath, ['-e', `
        const { Database } = require('bun:sqlite');
        const db = new Database(${JSON.stringify(file)});
        db.exec('pragma busy_timeout = 5000');
        const until = Date.now() + 20000;
        let said = false;
        while (Date.now() < until) {
            db.exec('begin immediate');
            if (!said) { console.log('holding'); said = true; }
            Bun.sleepSync(${held});
            db.exec('commit');
            Bun.sleepSync(${free});
        }`], { stdio: ['ignore', 'pipe', 'inherit'] });
    const holders = [hold(dbPath(home), 200, 50), hold(join(home, 'tree.db'), 130, 70)];
    try {
        await Promise.all(holders.map((h) => new Promise((resolve) => createInterface({ input: h.stdout }).once('line', resolve))));
        const run = await indexAll({ home, env, now: T0 + 14 * H, sessions: ids.map((id) => ({ agent: 'claude-code', id, path: sessionFile(id) })) });
        assert.deepEqual([run.indexed, run.failed, run.failures], [6, 0, { disk_full: 0, locked: 0, other: 0 }]);
    } finally {
        for (const h of holders) {
            h.kill();
            await once(h, 'exit');
        }
    }
});

test('the run\'s state file not written: index.finished tells the run\'s end and what waits from the index', { timeout: 120_000 }, async () => {
    await ready;
    // B's file changed again, and its row refused once more: one session waits.
    session(B, T0 + 3 * H, 'Raise the fee to two, and say so', [edit(3, 'export const FEE = 2; // two')]);
    await refuse(B, FULL);
    // The state file a folder: no run's state can be written into it.
    const state = join(home, 'index-state.json');
    rmSync(state, { force: true });
    mkdirSync(state);
    try {
        const end = await appRun();
        assert.deepEqual([end.run.status, end.run.failed, end.run.failures], ['done', 1, { disk_full: 1, locked: 0, other: 0 }]);
        assert.deepEqual(end.index.failed, { ...NONE, sessions: 1, disk_full: 1 });
    } finally {
        rmSync(state, { recursive: true, force: true });
        await allow(B);
    }
});
