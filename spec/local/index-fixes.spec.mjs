// What the full check of the program found (28.11.2026), as the person meets it: an update that changes the index's
// schema, a keeping time set while a run goes, a hook's session while a run holds the index, a search for an identifier
// with "_", a day of the statistics in the person's time zone. Real sqlite and real processes: run with Bun.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { setKeepDays } from '../../scripts/local/cli.mjs';
import { indexAll, indexState } from '../../scripts/local/index.mjs';
import { search } from '../../scripts/local/memory.mjs';
import { dbPath, openStore, SCHEMA, upgradeOf } from '../../scripts/local/store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-fixes-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const DAY = 86_400_000;

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function world(name) {
    const root = join(temp, name);
    const w = { root, home: join(root, 'kp'), claude: join(root, 'claude'), codex: join(root, 'codex'), app: join(root, 'app') };
    mkdirSync(w.app, { recursive: true });
    w.env = { ...process.env, KEEPPLAIN_HOME: w.home, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: w.codex, KEEPPLAIN_CLAUDE_APP_DIR: w.app, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
    for (const n of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete w.env[n];
    return w;
}

/** A Claude Code session of a prompt and an answer at $at (ms), its file last changed then. */
function session(w, id, at, prompt, answer = 'Done.') {
    const dir = join(w.claude, 'projects', '-home-you-heron');
    mkdirSync(dir, { recursive: true });
    const line = (n, type, text) => JSON.stringify({ type, uuid: `${id}-${n}`, sessionId: id, cwd: '/home/you/heron', timestamp: new Date(at + n * 1000).toISOString(), message: type === 'user' ? { role: 'user', content: text } : { role: 'assistant', content: [{ type: 'text', text }] } });
    const file = join(dir, `${id}.jsonl`);
    writeFileSync(file, `${line(0, 'user', prompt)}\n${line(1, 'assistant', answer)}\n`);
    utimesSync(file, new Date(at + 2000), new Date(at + 2000));
    return { agent: 'claude-code', id, path: file };
}

const kp = (w, args) => spawnSync(process.execPath, [KEEPPLAIN, ...args], { env: w.env, encoding: 'utf8' });

/** Runs $fn with the world's variables in this process (indexAll reads the agents' folders from them). */
async function using(w, fn) {
    const saved = Object.fromEntries(['KEEPPLAIN_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'KEEPPLAIN_CLAUDE_APP_DIR'].map((k) => [k, process.env[k]]));
    Object.assign(process.env, { KEEPPLAIN_HOME: w.home, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: w.codex, KEEPPLAIN_CLAUDE_APP_DIR: w.app });
    try {
        return await fn();
    } finally {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
}

const count = async (w) => {
    const { db } = await openStore(dbPath(w.home));
    try {
        return db.query('select count(*) as n from sessions').get().n;
    } finally {
        db.close();
    }
};

test('an update that changes the schema: the first hook empties the index and starts reading it all again, and says so', { timeout: 120_000 }, async () => {
    const w = world('upgrade');
    const now = Date.now();
    const ids = [1, 2, 3, 4].map(uuid);
    ids.forEach((id, i) => session(w, id, now - (10 - i) * 60_000, `Port the heron module, part ${i + 1}`));
    assert.equal(kp(w, ['index', '--json']).status, 0);
    assert.equal(await count(w), 4);
    // The index as an older version of the program left it.
    {
        const { Database } = await import('bun:sqlite');
        const db = new Database(dbPath(w.home));
        db.exec(`pragma user_version = ${SCHEMA - 1}`);
        db.close();
    }
    const status = JSON.parse(kp(w, ['index', 'status', '--json']).stdout);
    assert.deepEqual({ from: status.upgrade.from, to: status.upgrade.to, at: status.upgrade.at }, { from: SCHEMA - 1, to: SCHEMA, at: null });

    // A session ends: its hook reads it, which empties the index of the old schema, and starts the run that reads the rest.
    appendFileSync(join(w.claude, 'projects', '-home-you-heron', `${ids[3]}.jsonl`), `${JSON.stringify({ type: 'user', uuid: 'late', sessionId: ids[3], cwd: '/home/you/heron', timestamp: new Date().toISOString(), message: { role: 'user', content: 'And the egret part' } })}\n`);
    assert.equal(kp(w, ['index', `--session=${ids[3]}`, '--agent=claude-code', '--json']).status, 0);
    // The run started by itself: done, all of it read, the note gone.
    let st = null;
    for (let i = 0; i < 400 && !(st?.scope === 'all' && st.status === 'done'); i++) {
        await new Promise((r) => setTimeout(r, 100));
        st = indexState(w.home);
    }
    assert.equal(st?.status, 'done', JSON.stringify(st));
    assert.deepEqual(st.upgrade, { from: SCHEMA - 1, to: SCHEMA });
    // Its process lets go of the index.
    for (let i = 0; i < 100 && existsSync(join(w.home, 'local.lock')); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await count(w), 4);
    assert.equal(await upgradeOf(dbPath(w.home)), null);
    assert.equal(JSON.parse(kp(w, ['index', 'status', '--json']).stdout).upgrade, null);
});

test('the first search after an update that changed the schema never says nothing has the words: it finds them or says the index is being read', { timeout: 120_000 }, async () => {
    const w = world('search-after-update');
    const now = Date.now();
    [1, 2, 3].forEach((n) => session(w, uuid(30 + n), now - n * 60_000, `Tune the heron retry window, part ${n}`));
    assert.equal(kp(w, ['index', '--json']).status, 0);
    {
        const { Database } = await import('bun:sqlite');
        const db = new Database(dbPath(w.home));
        db.exec(`pragma user_version = ${SCHEMA - 1}`);
        db.close();
    }
    // The search that opens the old index empties it and starts the run that reads it again; that run may end while the
    // search is still going, which must not turn "not read yet" into "not there".
    const r = kp(w, ['search', 'heron retry window', '--json']);
    assert.equal(r.status, 0, r.stderr);
    const answer = JSON.parse(r.stdout);
    assert.ok(answer.status === 'found' || answer.index?.complete === false, `claims nothing was found of a complete index: ${r.stdout}`);
    // Once the run has ended, the same words are found.
    let st = null;
    for (let i = 0; i < 400 && !(st?.scope === 'all' && st.status === 'done'); i++) {
        await new Promise((r2) => setTimeout(r2, 100));
        st = indexState(w.home);
    }
    assert.equal(JSON.parse(kp(w, ['search', 'heron retry window', '--json']).stdout).status, 'found');
});

test('a keeping time set while a run goes is applied by that run, at its end', { timeout: 60_000 }, async () => {
    const w = world('keep');
    const now = Date.now();
    const old = [1, 2].map((n) => session(w, uuid(10 + n), now - 100 * DAY - n * 60_000, `Old work on the stork feed ${n}`));
    const fresh = [1, 2, 3].map((n) => session(w, uuid(20 + n), now - n * 60_000, `New work on the stork feed ${n}`));
    let set = false;
    await using(w, () => indexAll({
        home: w.home, onSession: () => {
            // The person sets 30 days in the app while the run goes (storage.keep answers busy).
            if (!set) setKeepDays(30, w.home);
            set = true;
        },
    }));
    const { db } = await openStore(dbPath(w.home));
    try {
        const kept = db.query('select id from sessions order by id').all().map((r) => r.id);
        assert.deepEqual(kept, fresh.map((s) => s.id).sort());
        assert.ok(old.every((s) => !kept.includes(s.id)));
    } finally {
        db.close();
    }
});

test('a session that ends while a run holds the index is read when that run ends, the hook answering at once', { timeout: 60_000 }, async () => {
    const w = world('busy');
    const now = Date.now();
    const s = session(w, uuid(31), now - 60_000, 'Plan the ibis importer');
    for (let n = 0; n < 5; n++) session(w, uuid(40 + n), now - (5 + n) * 60_000, `Other work ${n}`);
    await using(w, () => indexAll({ home: w.home }));
    // Every file changed since: a run reads them again, the newest (the ibis session) first.
    for (let n = 0; n < 5; n++) appendFileSync(join(w.claude, 'projects', '-home-you-heron', `${uuid(40 + n)}.jsonl`), '\n');
    appendFileSync(s.path, '\n');
    let hook = null;
    await using(w, () => indexAll({
        home: w.home, onSession: async (one) => {
            if (hook || one.id !== s.id) return;
            // The run read the ibis session; it goes on, and ends: its hook runs while this run holds the index.
            appendFileSync(s.path, `${JSON.stringify({ type: 'user', uuid: 'late-1', sessionId: s.id, cwd: '/home/you/heron', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Now add the spoonbill retries' } })}\n`);
            hook = await indexAll({ home: w.home, sessions: [s] });
        },
    }));
    assert.deepEqual(hook, { busy: true, queued: true });
    const { db } = await openStore(dbPath(w.home));
    try {
        const row = db.query('select prompts, source_size from sessions where id = ?').get(s.id);
        assert.equal(row.source_size, readFileSync(s.path).length);
        assert.equal(row.prompts, 2);
    } finally {
        db.close();
    }
    assert.equal(existsSync(join(w.home, 'index-queue.jsonl')), false);
});

test('a search for an identifier with "_" finds it, not its words apart', { timeout: 60_000 }, async () => {
    const w = world('underscore');
    const now = Date.now();
    session(w, uuid(51), now - 3 * 60_000, 'Why is tool_use_id empty in the export?', 'The tool_use_id is set after the call.');
    session(w, uuid(52), now - 2 * 60_000, 'Parse the <tool-use-id> tag of the old format', 'Parsed.');
    session(w, uuid(53), now - 60_000, 'Count the lines {"type":"tool_use","id":"t1"} in the log', 'Counted.');
    await using(w, () => indexAll({ home: w.home }));
    const { db } = await openStore(dbPath(w.home));
    try {
        const found = search(db, { query: 'tool_use_id', scope: 'all' }).tasks.flatMap((t) => t.matched_sessions.map((m) => m.session_id));
        assert.deepEqual(found, [uuid(51)]);
        // Its parts still find it, with the others.
        const parts = search(db, { query: 'tool', scope: 'all' }).tasks.flatMap((t) => t.matched_sessions.map((m) => m.session_id));
        assert.ok(parts.includes(uuid(51)) && parts.includes(uuid(52)));
    } finally {
        db.close();
    }
});

test('a session\'s subagents spend with it: once, in the hours they ran, told apart; not again in a continuation that copied them', { timeout: 120_000 }, async () => {
    const w = world('subagents');
    const H = 3_600_000;
    const t0 = Math.floor((Date.now() - 6 * H) / H) * H;
    const dir = join(w.claude, 'projects', '-home-you-heron');
    mkdirSync(dir, { recursive: true });
    const usage = (input, output) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
    const said = (sessionId, uuid, at, message, input, extra = {}) => ({ type: 'assistant', uuid, sessionId, cwd: '/home/you/heron', timestamp: new Date(at).toISOString(), message: { id: message, model: 'claude-sonnet-5-5', role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage: usage(input, 10) }, ...extra });
    const asked = (sessionId, uuid, at, text) => ({ type: 'user', uuid, sessionId, cwd: '/home/you/heron', timestamp: new Date(at).toISOString(), message: { role: 'user', content: text } });
    const write = (file, lines) => {
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    };
    const P = uuid(71);
    const C = uuid(72);
    // P: its own call (1000 tokens in), and two subagents at work an hour later, one of them a workflow's.
    const pLines = [asked(P, 'p1', t0, 'Survey the egret feeds'), said(P, 'p2', t0 + 60_000, 'msg-p', 1000)];
    write(join(dir, `${P}.jsonl`), pLines);
    const side = { isSidechain: true };
    write(join(dir, P, 'subagents', 'agent-a1.jsonl'), [asked(P, 's1', t0 + H, 'look'), said(P, 's2', t0 + H + 1000, 'msg-a1', 200, side), said(P, 's3', t0 + H + 2000, 'msg-a2', 300, side)]);
    write(join(dir, P, 'subagents', 'workflows', 'w1', 'agent-w1.jsonl'), [said(P, 'w1', t0 + H + 3000, 'msg-w1', 400, side)]);
    // C continues P (P's lines copied under C's id), and its subagents folder holds a copy of P's agent-a1 beside its own.
    write(join(dir, `${C}.jsonl`), [...pLines.map((l) => ({ ...l, sessionId: C })), asked(C, 'c1', t0 + 3 * H, 'Now the ibis feeds'), said(C, 'c2', t0 + 3 * H + 1000, 'msg-c', 2000)]);
    write(join(dir, C, 'subagents', 'agent-a1.jsonl'), [asked(P, 's1', t0 + H, 'look'), said(P, 's2', t0 + H + 1000, 'msg-a1', 200, side), said(P, 's3', t0 + H + 2000, 'msg-a2', 300, side)]);
    write(join(dir, C, 'subagents', 'agent-b1.jsonl'), [said(C, 'b1', t0 + 3 * H + 2000, 'msg-b1', 500, side)]);
    await using(w, () => indexAll({ home: w.home }));
    const held = async () => {
        const { db } = await openStore(dbPath(w.home));
        try {
            return db.query('select session, hour, subagent, sum(input) as input from usage group by session, hour, subagent order by session, hour, subagent').all();
        } finally {
            db.close();
        }
    };
    const expected = [
        { session: P, hour: t0, subagent: 0, input: 1000 }, { session: P, hour: t0 + H, subagent: 1, input: 900 },
        { session: C, hour: t0 + 3 * H, subagent: 0, input: 2000 }, { session: C, hour: t0 + 3 * H, subagent: 1, input: 500 },
    ];
    assert.deepEqual(await held(), expected);

    // The same read one session at a time, the continuation first, and counted again for a threshold (recountUsage).
    const w2 = world('subagents-hooks');
    rmSync(w2.root, { recursive: true, force: true });
    mkdirSync(w2.app, { recursive: true });
    const { cpSync } = await import('node:fs');
    cpSync(w.claude, w2.claude, { recursive: true });
    await using(w2, async () => {
        for (const id of [C, P]) await indexAll({ home: w2.home, sessions: [{ agent: 'claude-code', id, path: join(w2.claude, 'projects', '-home-you-heron', `${id}.jsonl`) }] });
    });
    const { db: db2 } = await openStore(dbPath(w2.home));
    try {
        const { recountUsage } = await import('../../scripts/local/index.mjs');
        const { priceTable } = await import('../../scripts/local/pricing.mjs');
        for (const id of [P, C]) await recountUsage(db2, db2.query('select id, agent, path, cwd from sessions where id = ?').get(id), priceTable(w2.home).models);
        const rows = db2.query('select session, hour, subagent, sum(input) as input from usage group by session, hour, subagent order by session, hour, subagent').all();
        assert.deepEqual(rows.map((r) => ({ ...r, session: r.session })), expected);
    } finally {
        db2.close();
    }

    // A subagent of P writes on after P was read, P's own file unchanged: the next run reads P again.
    appendFileSync(join(dir, P, 'subagents', 'agent-a1.jsonl'), `${JSON.stringify(said(P, 's4', t0 + H + 4000, 'msg-a3', 50, side))}\n`);
    const again = await using(w, () => indexAll({ home: w.home }));
    assert.equal(again.indexed, 1);
    assert.deepEqual((await held()).find((r) => r.session === P && r.subagent === 1).input, 950);

    // The app's figures: the whole, and the subagents' part of it, by model too; the session's head.
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { env: w.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (l) => {
        const m = JSON.parse(l);
        if (m.id != null) answers.get(m.id)?.(m);
    });
    let next = 1;
    const ask = (method, params) => new Promise((resolve) => {
        const id = next++;
        answers.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    try {
        const stats = (await ask('stats.usage', {})).result;
        // Inputs 1000 + 950 + 2000 + 500, outputs 10 a call (2 own, 5 of subagents).
        assert.equal(stats.total.tokens, 4450 + 70);
        assert.equal(stats.total.subagents.tokens, 1450 + 50);
        assert.ok(stats.total.subagents.usd > 0 && stats.total.subagents.usd < stats.total.usd);
        assert.equal(stats.models[0].subagents.tokens, 1500);
        const head = (await ask('sessions.get', { id: P })).result;
        assert.deepEqual([head.tokens, head.session.subagents], [{ total: 1950 + 50, subagents: 950 + 40 }, 2]);
    } finally {
        child.stdin.end();
        await once(child, 'exit');
    }
});

test('stats.usage: a day alone is that day in the time zone asked, not in UTC', { timeout: 60_000 }, async () => {
    const w = world('tz');
    session(w, uuid(61), Date.now() - 60_000, 'Plan the crane feed');
    assert.equal(kp(w, ['index', '--json']).status, 0);
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { env: w.env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    createInterface({ input: child.stdout }).on('line', (l) => {
        const m = JSON.parse(l);
        if (m.id != null) answers.get(m.id)?.(m);
    });
    let next = 1;
    const ask = (method, params) => new Promise((resolve) => {
        const id = next++;
        answers.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    try {
        const moscow = (await ask('stats.usage', { since: '2026-11-01', until: '2026-11-28', tz: 'Europe/Moscow' })).result.period;
        assert.deepEqual(moscow, { since: '2026-10-31T21:00:00.000Z', until: '2026-11-27T21:00:00.000Z', tz: 'Europe/Moscow' });
        // A time with its zone is taken as it is.
        assert.equal((await ask('stats.usage', { since: '2026-11-01T00:00:00Z', tz: 'Europe/Moscow' })).result.period.since, '2026-11-01T00:00:00.000Z');
        assert.equal((await ask('stats.usage', { since: '2026-02-30', tz: 'UTC' })).error.code, -32602);
    } finally {
        child.stdin.end();
        await once(child, 'exit');
    }
});

test('a conversation the Claude app went on with after compacting it: what the next session copied, its calls and subagents too, is counted once, in the session that made it', { timeout: 120_000 }, async () => {
    const w = world('compacted');
    const H = 3_600_000;
    const t0 = Math.floor((Date.now() - 8 * H) / H) * H;
    const dir = join(w.claude, 'projects', '-home-you-heron');
    mkdirSync(join(w.app, 'acct', 'org'), { recursive: true });
    const write = (file, lines) => {
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    };
    const line = (sessionId, uuid, at, type, extra = {}) => ({ type, uuid, sessionId, cwd: '/home/you/heron', timestamp: new Date(at).toISOString(), ...extra });
    const said = (sessionId, uuid, at, message, input, content = [{ type: 'text', text: 'ok' }]) => line(sessionId, uuid, at, 'assistant', { message: { id: message, model: 'claude-sonnet-5-5', role: 'assistant', content, usage: { input_tokens: input, output_tokens: 0 } } });
    const asked = (sessionId, uuid, at, content) => line(sessionId, uuid, at, 'user', { message: { role: 'user', content } });
    const call = (sessionId, uuid, at, message, input, tool) => said(sessionId, uuid, at, message, input, [{ type: 'tool_use', id: tool, name: 'Agent', input: { description: 'Map the feeds', prompt: 'Find them.' } }]);
    const result = (sessionId, uuid, at, tool, agentId) => line(sessionId, uuid, at, 'user', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: 'Done.' }] }, toolUseResult: { status: 'completed', agentId } });
    const subagent = (session, agentId, tool, at, message, input) => {
        const file = join(dir, session, 'subagents', `agent-${agentId}.jsonl`);
        write(file, [asked(session, `${agentId}-1`, at, 'Find them.'), { ...said(session, `${agentId}-2`, at + 1000, message, input), isSidechain: true }]);
        writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ toolUseId: tool, description: 'Map the feeds', agentType: 'Explore' }));
    };
    const [A, B] = [uuid(81), uuid(82)];
    // A: a call of its own, then an Agent call and its subagent.
    const a = [asked(A, 'a1', t0, 'Port the heron feeds'), said(A, 'a2', t0 + 1000, 'msg-a1', 1000), asked(A, 'a3', t0 + 2000, 'And the egret ones'), call(A, 'a4', t0 + 3000, 'msg-a2', 2000, 'toolu_a'), result(A, 'a5', t0 + 9000, 'toolu_a', 'aa1')];
    write(join(dir, `${A}.jsonl`), a);
    subagent(A, 'aa1', 'toolu_a', t0 + 4000, 'msg-sa', 300);
    // B: the app went on with it once its context was compacted: a title line, the summary, copies of A's last lines
    // (their uuids, B's session id), then its own call and its own subagent.
    write(join(dir, `${B}.jsonl`), [
        { type: 'custom-title', customTitle: 'Port the feeds', sessionId: B },
        line(B, 'b0', t0 + 2 * H, 'user', { isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation.' } }),
        ...a.slice(2).map((l) => ({ ...l, sessionId: B })),
        asked(B, 'b1', t0 + 2 * H + 1000, 'Now the ibis feeds'),
        call(B, 'b2', t0 + 2 * H + 2000, 'msg-b1', 4000, 'toolu_b'),
        result(B, 'b3', t0 + 2 * H + 9000, 'toolu_b', 'bb1'),
    ]);
    subagent(B, 'bb1', 'toolu_b', t0 + 2 * H + 3000, 'msg-sb', 500);
    writeFileSync(join(w.app, 'acct', 'org', 'local_0000c0de-0000-4000-8000-000000000081.json'), JSON.stringify({ sessionId: 'local_0000c0de-0000-4000-8000-000000000081', cliSessionId: B, priorCliSessionIds: [A], createdAt: t0, title: 'Port the feeds' }));

    // Read one at a time, the later one first; and all at once.
    for (const order of [[B, A], null]) {
        const home = join(w.root, order ? 'one-by-one' : 'all');
        const ww = { ...w, home };
        if (order) for (const id of order) await using(ww, () => indexAll({ home, sessions: [{ agent: 'claude-code', id, path: join(dir, `${id}.jsonl`) }] }));
        else await using(ww, () => indexAll({ home }));
        const { db } = await openStore(dbPath(home));
        try {
            const how = order ? 'one by one' : 'all';
            assert.deepEqual(db.query('select session, subagent, sum(input) as input from usage group by session, subagent order by session, subagent').all(),
                [{ session: A, subagent: 0, input: 3000 }, { session: A, subagent: 1, input: 300 }, { session: B, subagent: 0, input: 4000 }, { session: B, subagent: 1, input: 500 }], how);
            assert.equal(db.query('select continues from sessions where id = ?').get(B).continues, A, how);
            assert.deepEqual(db.query("select session, id from subagents where kind = 'subagent' order by session").all(), [{ session: A, id: 'aa1' }, { session: B, id: 'bb1' }], how);
            // The prompt it copied is A's: B has its own one.
            assert.deepEqual(db.query('select prompts from sessions where id in (?, ?) order by id').all(A, B).map((r) => r.prompts), [2, 1], how);
        } finally {
            db.close();
        }
    }
});

test('a workflow run the session before began and this one resumed stands at this one\'s resume, with the agents it ran', { timeout: 120_000 }, async () => {
    const w = world('resumed');
    const H = 3_600_000;
    const t0 = Math.floor((Date.now() - 8 * H) / H) * H;
    const dir = join(w.claude, 'projects', '-home-you-heron');
    const write = (file, lines) => {
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    };
    const line = (sessionId, uuid, at, type, extra = {}) => ({ type, uuid, sessionId, cwd: '/home/you/heron', timestamp: new Date(at).toISOString(), ...extra });
    const asked = (sessionId, uuid, at, content) => line(sessionId, uuid, at, 'user', { message: { role: 'user', content } });
    const workflow = (sessionId, uuid, at, tool, input) => line(sessionId, uuid, at, 'assistant', { message: { id: `msg-${uuid}`, model: 'claude-sonnet-5-5', role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'Workflow', input }], usage: { input_tokens: 10, output_tokens: 0 } } });
    const launched = (sessionId, uuid, at, tool, runId) => line(sessionId, uuid, at, 'user', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: `Workflow launched: ${runId}` }] }, toolUseResult: { status: 'async_launched', runId, workflowName: 'review' } });
    const RUN = 'wf_0000aaaa-111';
    const [A, B] = [uuid(91), uuid(92)];
    // A began the run; B, its continuation, copied A's lines and resumed the run, whose next agents ran in B's time.
    const a = [asked(A, 'a1', t0, 'Review the heron module'), workflow(A, 'a2', t0 + 1000, 'tw_a', { script: 'review()' }), launched(A, 'a3', t0 + 2000, 'tw_a', RUN)];
    write(join(dir, `${A}.jsonl`), a);
    write(join(dir, `${B}.jsonl`), [...a.map((l) => ({ ...l, sessionId: B })), asked(B, 'b1', t0 + H, 'Go on with the review'), workflow(B, 'b2', t0 + H + 1000, 'tw_b', { resumeFromRunId: RUN }), launched(B, 'b3', t0 + H + 2000, 'tw_b', RUN)]);
    const agent = join(dir, B, 'subagents', 'workflows', RUN, 'agent-ab0000000000000b1.jsonl');
    write(agent, [{ ...asked(B, 's1', t0 + H + 3000, 'Review part two.'), isSidechain: true }, { ...line(B, 's2', t0 + H + 4000, 'assistant', { message: { id: 'msg-s2', model: 'claude-sonnet-5-5', role: 'assistant', content: [{ type: 'text', text: 'Part two is fine.' }], usage: { input_tokens: 5, output_tokens: 0 } } }), isSidechain: true }]);
    writeFileSync(agent.replace(/\.jsonl$/, '.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', spawnDepth: 1 }));
    await using(w, () => indexAll({ home: w.home }));
    const { db } = await openStore(dbPath(w.home));
    try {
        assert.equal(db.query('select continues from sessions where id = ?').get(B).continues, A);
        const run = db.query("select cursor, head from subagents where session = ? and kind = 'workflow'").get(B);
        const turns = JSON.parse(new TextDecoder().decode(Bun.zstdDecompressSync(db.query('select data from turns where session = ?').get(B).data)));
        assert.equal(JSON.parse(run.head).unplaced, false);
        assert.equal(turns[run.cursor].run, RUN, 'its block stands at the answer of B\'s own resume');
        assert.equal(db.query("select cursor from subagents where session = ? and kind = 'subagent'").get(B).cursor, run.cursor);
    } finally {
        db.close();
    }
});
