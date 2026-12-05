// Which session started which (scripts/local/children.mjs): a session another one started is drawn under it in the app's
// list (serve.mjs: StartedBy, sessions.list {tree}), whatever order the index read them in. The Claude app's records of
// its conversations are laid out as the app keeps them (claude-code-sessions/<account>/<org>/local_<id>.json), the
// sessions as Claude Code and Codex keep them. Real sqlite: run with Bun.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { linkSessions } from '../../scripts/local/children.mjs';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath, openStore, unpackTurns } from '../../scripts/local/store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-children-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const H = 3_600_000;
const T0 = Date.now() - 20 * H;
const at = (minutes) => new Date(T0 + minutes * 60_000).toISOString();

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const local = (n) => `local_10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const S = { p: uuid(1), c1: uuid(2), c1b: uuid(3), c2: uuid(4), g: uuid(5), f: uuid(6), o: uuid(7) };
const L = { p: local(1), c1: local(2), c2: local(4), g: local(5), f: local(6), o: local(7), gone: local(9) };
const PROPOSAL = 'task_9f3e1a22';

function world(name) {
    const root = join(temp, name);
    const w = { root, home: join(root, 'kp'), claude: join(root, 'claude'), codex: join(root, 'codex'), app: join(root, 'app') };
    mkdirSync(join(w.app, 'acct', 'org'), { recursive: true });
    return w;
}

/** The environment a run sees: this world's agents and the Claude app's records, nothing of the computer's. */
function using(w, fn) {
    const names = { KEEPPLAIN_HOME: w.home, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: w.codex, KEEPPLAIN_CLAUDE_APP_DIR: w.app };
    const saved = Object.fromEntries(Object.keys(names).map((k) => [k, process.env[k]]));
    Object.assign(process.env, names);
    return Promise.resolve(fn()).finally(() => {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });
}

/** A Claude Code session file: $lines are [kind, minute, ...]. */
function claude(w, id, cwd, lines, { copied = [] } = {}) {
    const dir = join(w.claude, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    let n = 0;
    const base = (minute, uid) => ({ sessionId: id, cwd, uuid: uid ?? `${id}-${n++}`, timestamp: at(minute), entrypoint: 'claude-desktop' });
    const out = copied.map((l) => ({ ...l, sessionId: id }));
    for (const [kind, minute, a, b] of lines) {
        if (kind === 'user') out.push({ ...base(minute), type: 'user', message: { role: 'user', content: a } });
        if (kind === 'say') out.push({ ...base(minute), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: a }] } });
        if (kind === 'start') {
            // A start_session call of the Claude app's, and its result naming what it started ($b).
            const tool = `${id}-tool-${n}`;
            out.push({ ...base(minute), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'mcp__ccd_session__start_session', input: { title: a } }] } });
            out.push({ ...base(minute), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: [{ type: 'text', text: b }] }] } });
        }
    }
    const file = join(dir, `${id}.jsonl`);
    writeFileSync(file, out.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const last = lines.at(-1)[1];
    utimesSync(file, new Date(T0 + (last + 1) * 60_000), new Date(T0 + (last + 1) * 60_000));
    return { file, lines: out, dir };
}

/** The Claude app's record of conversation $id: its Claude Code sessions, and the one that started it. */
function record(w, id, { cli, prior = [], from = null, created }) {
    writeFileSync(join(w.app, 'acct', 'org', `${id}.json`), JSON.stringify({
        sessionId: id, cliSessionId: cli, ...(prior.length ? { priorCliSessionIds: prior } : {}), createdAt: T0 + created * 60_000, title: 'a conversation', ...(from ? { spawnedFrom: from } : {}),
    }));
}

const BRIEF = 'Background (from the session that started this one):\nThe kestrelpack importer needs docs.\n\nTask:\nWrite the kestrelpack docs.';

/**
 * The orchestrating conversation P started C1 at once and proposed C2 (the person started it later, from the proposal);
 * C2 started G. C1 was continued later in the app (C1b, a second Claude Code session of its conversation the record does
 * not name yet). F is a fork the person made of P: not a start. O was started by a conversation none of whose sessions
 * this computer has.
 */
function family(w) {
    const p = claude(w, S.p, '/home/you/kestrel', [
        ['user', 0, 'Plan the kestrelpack release'],
        ['start', 1, 'Kestrelpack docs', `Started session "Kestrelpack docs" (session_id: ${L.c1}, name: docs). It runs on its own.`],
        ['start', 2, 'Kestrelpack tests', `Proposed. task_id: ${PROPOSAL}. The person starts it from the card.`],
        ['say', 3, 'Docs started, tests proposed.'],
    ]);
    // Two subagents ran in P: their transcripts beside its file.
    mkdirSync(join(p.dir, S.p, 'subagents'), { recursive: true });
    for (const a of ['agent-a1', 'agent-a2']) writeFileSync(join(p.dir, S.p, 'subagents', `${a}.jsonl`), `${JSON.stringify({ type: 'user', isSidechain: true, sessionId: S.p, message: { role: 'user', content: 'look around' } })}\n`);
    const c1 = claude(w, S.c1, '/home/you/kestrel-docs', [['user', 10, BRIEF], ['say', 11, 'Docs written.']]);
    claude(w, S.c1b, '/home/you/kestrel-docs', [['user', 40, 'Add a page on the wombatcache'], ['say', 41, 'Page added.']], { copied: c1.lines });
    claude(w, S.c2, '/home/you/kestrel', [
        ['user', 20, BRIEF.replace('docs', 'tests')],
        ['start', 21, 'Kestrelpack fixtures', `Started session "Kestrelpack fixtures" (session_id: ${L.g}, name: fixtures).`],
        ['say', 22, 'Fixtures started.'],
    ]);
    claude(w, S.g, '/home/you/kestrel', [['user', 30, BRIEF.replace('docs', 'fixtures')], ['say', 31, 'Fixtures made.']]);
    claude(w, S.f, '/home/you/kestrel', [['user', 50, 'Try the other release order'], ['say', 51, 'Tried.']]);
    claude(w, S.o, '/home/you/kestrel', [['user', 60, BRIEF.replace('docs', 'changelog')], ['say', 61, 'Changelog written.']]);
    record(w, L.p, { cli: S.p, created: 0 });
    record(w, L.c1, { cli: S.c1, created: 9, from: { sessionId: L.p, taskId: 'task_00000001', sideSession: true, name: 'docs' } });
    record(w, L.c2, { cli: S.c2, created: 19, from: { sessionId: L.p, taskId: PROPOSAL, sideSession: true, name: 'tests' } });
    record(w, L.g, { cli: S.g, created: 29, from: { sessionId: L.c2, taskId: 'task_00000003', sideSession: true, name: 'fixtures' } });
    record(w, L.f, { cli: S.f, created: 49, from: { sessionId: L.p, taskId: 'task_00000004', sideSession: true, userFork: true, name: 'fork' } });
    record(w, L.o, { cli: S.o, created: 59, from: { sessionId: L.gone, taskId: 'task_00000005', sideSession: true, name: 'changelog' } });
}

const one = (w, id) => ({ agent: 'claude-code', id, path: join(w.claude, 'projects', (id === S.c1 || id === S.c1b ? '/home/you/kestrel-docs' : '/home/you/kestrel').replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`) });

/** What the index holds of the links: {session: [parent, kind, root, the started turn's text names the child]}, and P's subagents. */
async function links(w) {
    const { db } = await openStore(dbPath(w.home));
    try {
        const rows = db.query('select id, parent, parent_kind, parent_cursor, root, subagents from sessions order by id').all();
        const turns = new Map();
        const out = {};
        for (const r of rows) {
            let names = null;
            if (r.parent && r.parent_cursor !== null) {
                if (!turns.has(r.parent)) turns.set(r.parent, unpackTurns(db.query('select data from turns where session = ?').get(r.parent).data));
                // What the start's result names: the child's conversation, or the proposal it was started from.
                const named = { [S.c1]: L.c1, [S.c1b]: L.c1, [S.c2]: PROPOSAL, [S.g]: L.g }[r.id];
                names = String(turns.get(r.parent)[r.parent_cursor]?.text ?? '').includes(named);
            }
            out[r.id] = [r.parent, r.parent_kind, r.root, names];
        }
        return { links: out, subagents: Object.fromEntries(rows.map((r) => [r.id, r.subagents])) };
    } finally {
        db.close();
    }
}

const EXPECTED = {
    [S.p]: [null, null, S.p, null],
    [S.c1]: [S.p, 'session', S.p, true],
    [S.c1b]: [S.p, 'session', S.p, true],
    [S.c2]: [S.p, 'session', S.p, true],
    [S.g]: [S.c2, 'session', S.p, true],
    [S.f]: [null, null, S.f, null],
    [S.o]: [null, 'session', S.o, null],
};

test('a session another one started is under it, whatever order the index read them in', { timeout: 120_000 }, async () => {
    const orders = {
        // The first build reads the oldest file first; then one session at a time, as the agents' hooks do, children
        // before their parents and parents before their children.
        all: null,
        children_first: [S.o, S.f, S.g, S.c1b, S.c2, S.c1, S.p],
        parents_first: [S.p, S.f, S.c1, S.c2, S.g, S.c1b, S.o],
    };
    const got = {};
    for (const [name, order] of Object.entries(orders)) {
        const w = world(`order-${name}`);
        family(w);
        await using(w, async () => {
            if (!order) assert.equal((await indexAll({ home: w.home })).indexed, 7);
            else for (const id of order) assert.equal((await indexAll({ home: w.home, sessions: [one(w, id)] })).indexed, 1, id);
        });
        got[name] = await links(w);
    }
    for (const [name, held] of Object.entries(got)) {
        assert.deepEqual(held.links, EXPECTED, name);
        assert.equal(held.subagents[S.p], 2, `${name}: P's subagents are counted on it, not made sessions`);
    }
    // A run of everything after the hooks' runs changes nothing.
    const w = world('order-again');
    family(w);
    await using(w, async () => {
        for (const id of orders.children_first) await indexAll({ home: w.home, sessions: [one(w, id)] });
        await indexAll({ home: w.home });
    });
    assert.deepEqual((await links(w)).links, EXPECTED);
});

test('Codex: a subagent thread is under the thread it reviewed for; one whose thread is not here says it was started', { timeout: 60_000 }, async () => {
    const w = world('codex');
    const day = join(w.codex, 'sessions', ...at(0).slice(0, 10).split('-'));
    mkdirSync(day, { recursive: true });
    const thread = (id, meta, text) => {
        const file = join(day, `rollout-${at(0).slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`);
        const say = (role, t) => ({ timestamp: at(1), type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: t }] } });
        writeFileSync(file, [{ timestamp: at(0), type: 'session_meta', payload: { id, cwd: '/home/you/kestrel', ...meta } }, say('user', text), say('assistant', 'Done.')].map((l) => JSON.stringify(l)).join('\n') + '\n');
        return { agent: 'codex', id, path: file };
    };
    const parent = '01a1f81b-0000-7000-8000-000000000001';
    const review = thread('01a1f81b-0000-7000-8000-000000000002', { parent_thread_id: parent, source: { subagent: { other: 'guardian' } }, thread_source: 'guardian_review' }, 'Assess the planned action');
    const lone = thread('01a1f81b-0000-7000-8000-000000000003', { parent_thread_id: '01a1f81b-0000-7000-8000-0000000000ff', source: { subagent: { other: 'guardian' } } }, 'Assess another action');
    const main = thread(parent, {}, 'Rename the ferretlog module');
    await using(w, async () => {
        for (const s of [review, lone, main]) await indexAll({ home: w.home, sessions: [s] });
    });
    const { db } = await openStore(dbPath(w.home));
    try {
        const row = (id) => db.query('select parent, parent_kind, root from sessions where id = ?').get(id);
        assert.deepEqual(row(review.id), { parent, parent_kind: 'subagent', root: parent });
        assert.deepEqual(row(lone.id), { parent: null, parent_kind: 'subagent', root: lone.id });
        assert.deepEqual(row(parent), { parent: null, parent_kind: null, root: parent });
        // The review is part of its thread's task, not a task of its own; the lone one, whose thread is not here, has its own.
        const task = (id) => db.query('select task, task_link from sessions where id = ?').get(id);
        assert.deepEqual(task(review.id), { task: task(parent).task, task_link: 'subagent' });
        assert.notEqual(task(lone.id).task, task(parent).task);
    } finally {
        db.close();
    }
});

test('Claude Code: a session another one ran as a program is under it, as its own file says; a resumed one is not', { timeout: 60_000 }, async () => {
    const w = world('ran');
    const [lead, ran, resumed] = [uuid(41), uuid(42), uuid(43)];
    const cwd = '/home/you/kestrel';
    const made = [
        [lead, claude(w, lead, cwd, [['user', 0, 'Check the ferretlog module in a run of its own'], ['say', 5, 'Ran it.']]), null],
        // claude -p from the lead's shell: its file names the session that ran it. No scratchpad, no sdk entrypoint.
        [ran, claude(w, ran, cwd, [['user', 1, 'Read ferretlog.py and list its entry points'], ['say', 2, 'Three.']]), { id: lead, via: 'subprocess', started: ran }],
        // A line of the same type that names a continuation says nothing of who ran it.
        [resumed, claude(w, resumed, cwd, [['user', 3, 'Go on with the rename'], ['say', 4, 'Done.']]), { id: lead, via: 'resume' }],
    ];
    for (const [id, session, from] of made) {
        if (from) writeFileSync(session.file, [{ type: 'derived-from', v: 1, sessionId: id, sessions: [{ type: 'claude_code_session', ...from }] }, ...session.lines].map((l) => JSON.stringify(l)).join('\n') + '\n');
    }
    await using(w, async () => {
        // The one that was run first: the link does not depend on the order.
        for (const [id, session] of [made[1], made[2], made[0]]) await indexAll({ home: w.home, sessions: [{ agent: 'claude-code', id, path: session.file }] });
    });
    const { db } = await openStore(dbPath(w.home));
    try {
        const row = (id) => db.query('select parent, parent_kind, root, launcher_kind from sessions where id = ?').get(id);
        assert.deepEqual(row(ran), { parent: lead, parent_kind: 'program', root: lead, launcher_kind: 'program' });
        assert.deepEqual(row(resumed), { parent: null, parent_kind: null, root: resumed, launcher_kind: null });
        assert.deepEqual(row(lead), { parent: null, parent_kind: null, root: lead, launcher_kind: null });
    } finally {
        db.close();
    }
});

test('records that would make a session its own ancestor: one link of the cycle is cut, the tree has a top', async () => {
    const file = join(temp, 'cycle.db');
    const { db } = await openStore(file);
    try {
        const add = db.query("insert into sessions (id, agent, path, source_mtime, source_size, indexed_at, started_at, launcher, launcher_kind) values (?, 'codex', ?, 0, 0, 0, ?, ?, 'subagent')");
        add.run('a', 'a', 1, 'b');
        add.run('b', 'b', 2, 'a');
        add.run('c', 'c', 3, 'b');
        const made = linkSessions(db);
        assert.equal(made.cut, 1);
        const rows = Object.fromEntries(db.query('select id, parent, root from sessions').all().map((r) => [r.id, [r.parent, r.root]]));
        // b began last of the two: it loses its link; a and c are under it.
        assert.deepEqual(rows, { a: ['b', 'b'], b: [null, 'b'], c: ['b', 'b'] });
    } finally {
        db.close();
    }
});

/** `keepplain serve --stdio` over $w, as the app starts it. */
function serve(w) {
    const env = { ...process.env, KEEPPLAIN_HOME: w.home, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: w.codex, KEEPPLAIN_CLAUDE_APP_DIR: w.app, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID']) delete env[name];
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

test('the app gets the sessions as trees in one answer: a child found under a parent the filters leave out, pages of whole trees', { timeout: 120_000 }, async () => {
    const w = world('serve');
    family(w);
    await using(w, () => indexAll({ home: w.home }));
    const app = serve(w);
    try {
        // Flat, as before, each session saying who started it and how many it started.
        const flat = await app.ok('sessions.list', {});
        const item = (id) => flat.sessions.find((s) => s.id === id);
        assert.equal(flat.total, 7);
        assert.deepEqual(item(S.c1).started_by, { kind: 'session', id: S.p, title: 'Plan the kestrelpack release', cursor: item(S.c1).started_by.cursor });
        assert.equal(typeof item(S.c1).started_by.cursor, 'number');
        assert.deepEqual(item(S.o).started_by, { kind: 'session', id: null, title: null, cursor: null });
        assert.equal(item(S.p).started_by, null);
        assert.deepEqual([item(S.p).children, item(S.c2).children, item(S.g).children, item(S.p).subagents], [3, 1, 0, 2]);

        // Trees: P with its three children and G under C2; F and O on their own. Newest first by their latest session.
        const trees = await app.ok('sessions.list', { tree: true });
        assert.equal(trees.total, 3);
        assert.equal(trees.found, 7);
        const shape = (t) => [t.id, t.matched, t.nested.map(shape)];
        assert.deepEqual(trees.sessions.map(shape), [
            [S.o, true, []], [S.f, true, []],
            [S.p, true, [[S.c1, true, []], [S.c2, true, [[S.g, true, []]]], [S.c1b, true, []]]],
        ]);
        // A page of one tree each: a tree is never cut.
        const pages = [];
        for (let offset = 0; offset < 3; offset++) pages.push((await app.ok('sessions.list', { tree: true, limit: 1, offset })).sessions.map(shape));
        assert.deepEqual(pages.flat(), trees.sessions.map(shape));

        // Since minute 25: only G, C1b, F and O are that recent. G comes under C2 and P, which the filter leaves out.
        const recent = await app.ok('sessions.list', { tree: true, since: at(25) });
        assert.equal(recent.found, 4);
        assert.deepEqual(recent.sessions.map(shape), [
            [S.o, true, []], [S.f, true, []],
            [S.p, false, [[S.c2, false, [[S.g, true, []]]], [S.c1b, true, []]]],
        ]);

        // The session's head: who started it, whom it started, from which of its turns.
        const head = await app.ok('sessions.get', { id: S.p });
        assert.equal(head.parent, null);
        assert.deepEqual(head.children.map((c) => c.id), [S.c1, S.c2, S.c1b]);
        const turns = await app.ok('sessions.turns', { id: S.p, limit: 500 });
        const turnAt = (cursor) => turns.turns.find((t) => t.cursor === cursor).text;
        assert.ok(turnAt(head.children[0].cursor).includes(L.c1), 'C1 was started at the turn whose result names it');
        assert.ok(turnAt(head.children[1].cursor).includes(PROPOSAL), 'C2 was started from the proposal of that turn');
        // Who goes on from a session: C1 is continued in C1b; P, which only started others, by nobody.
        assert.deepEqual((await app.ok('sessions.get', { id: S.c1 })).continued_by.map((c) => [c.id, c.how]), [[S.c1b, 'continues']]);
        assert.deepEqual(head.continued_by, []);
        const g = await app.ok('sessions.get', { id: S.g });
        assert.equal(g.parent.id, S.c2);
        assert.equal(g.session.started_by.id, S.c2);

        // A hit in a child says whose child it is.
        const found = await app.ok('search.query', { query: 'fixtures made' });
        const hit = found.tasks.flatMap((t) => t.matched_sessions).find((m) => m.session_id === S.g);
        assert.ok(hit, JSON.stringify(found));
        assert.equal(hit.started_by.id, S.c2);
    } finally {
        await app.close();
    }
});
