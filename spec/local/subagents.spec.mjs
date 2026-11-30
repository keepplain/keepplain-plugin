// A Claude Code session's subagents in the program (store.mjs, subagents; serve.mjs, Subagents): the made-up session of
// the site's fixtures (test/fixtures/slim/claude-code-subagents.*) where Claude Code keeps it, indexed, asked through
// `keepplain serve` as the app asks. The session's own turns, prompts and messages are what they are without its
// subagents; each subagent is there with its head and its turns, at the turn of the call that started it; a word only a
// subagent wrote finds the session and leads into the subagent; what a subagent edited is among the session's changes;
// the keeping time takes them with the session. Real sqlite and real processes: run with Bun.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { indexAll, pendingSessions, pruneIndex } from '../../scripts/local/index.mjs';
import { blameAnswer, search, subagentName } from '../../scripts/local/memory.mjs';
import { transcriptStats } from '../../scripts/local/viewer.mjs';
import { dbPath, openStore, unpackTurns } from '../../scripts/local/store.mjs';
import { slimJsonl } from '../../scripts/lib/slim.mjs';
import { sessionSubagents, subagentTurnCount, transcriptTurns, unplacedSubagents } from '../../scripts/lib/turns.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const fixture = (name) => fileURLToPath(new URL(`../../test/fixtures/slim/${name}`, import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-subagents-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const ID = 'c0ffee00-0000-4000-8000-000000005a6e';

const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

// The session's folder as Claude Code keeps it: its file, and beside it its subagents' transcripts and the run's journal.
const project = join(claude, 'projects', '-home-you-harbor');
mkdirSync(project, { recursive: true });
copyFileSync(fixture('claude-code-subagents.jsonl'), join(project, `${ID}.jsonl`));
// A session of the last day, whatever the fixture's own time (a copy keeps it): only such a session waits for its
// subagents' new lines (index.mjs, unchanged). It failed by itself a day after the fixture was checked out.
utimesSync(join(project, `${ID}.jsonl`), new Date(), new Date());
const given = JSON.parse(readFileSync(fixture('claude-code-subagents.files.json'), 'utf8'));
for (const f of given.files) {
    const path = join(project, ID, f.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, f.text);
    writeFileSync(path.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(f.meta));
}
for (const [run, text] of Object.entries(given.journals)) writeFileSync(join(project, ID, 'subagents', 'workflows', run, 'journal.jsonl'), text);

// What the site reads of the same session sent with its subagents (the shared fixture), and of its file alone.
const site = sessionSubagents(readFileSync(fixture('claude-code-subagents.with.slim.jsonl'), 'utf8'));
const alone = transcriptTurns(slimJsonl(readFileSync(fixture('claude-code-subagents.jsonl'), 'utf8')), { fewest: 1 });

function serve(over = {}) {
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env: { ...env, ...over }, stdio: ['pipe', 'pipe', 'pipe'] });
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

const textOf = (turns) => turns.map((t) => [t.role, t.text]);

test('the app gets a session with its subagents: heads at their calls, each conversation apart, the session counted as it is', { timeout: 120_000 }, async () => {
    Object.assign(process.env, { KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: env.CODEX_HOME, KEEPPLAIN_CLAUDE_APP_DIR: env.KEEPPLAIN_CLAUDE_APP_DIR });
    await indexAll({ home });
    const app = serve();
    try {
        const got = await app.ok('sessions.get', { id: ID });
        const own = await app.ok('sessions.turns', { id: ID, limit: 500 });
        // Its own turns, prompts and messages: those of its file alone.
        assert.equal(got.total, alone.length);
        assert.deepEqual(textOf(own.turns), textOf(alone));
        assert.equal(got.stats.prompts, transcriptStats(alone).prompts);
        assert.equal(got.session.prompts, transcriptStats(alone).prompts);

        // Its subagents as the site reads them (read a day later: one that had not reported never did), at their calls.
        const subs = got.subagents.subagents;
        assert.deepEqual(subs.map((s) => [s.id, s.status]), site.subagents.map((s) => [s.id, s.status === 'running' ? 'no_report' : s.status]));
        assert.deepEqual(got.subagents.workflows.map((w) => w.id), site.workflows.map((w) => w.id));
        for (const s of subs) {
            const call = own.turns.find((t) => t.sub === s.id || (s.run && t.run === s.run));
            const top = s.parent ? subs.find((p) => p.id === s.parent) : null;
            assert.equal(s.cursor, call ? call.cursor : top.cursor, s.id);
            assert.equal(typeof s.usd, 'number', 'priced by the table');
            // Where its report came in: the turn of origin subagent, its id, when the session holds one.
            const came = own.turns.find((t) => t.origin?.kind === 'subagent' && t.origin.id === s.id);
            assert.equal(s.report_cursor, came ? came.cursor : null, s.id);
            assert.equal(s.report_at, came ? came.at : null, s.id);
            // A stopped one: when, as the head says, and in which prompt of the person's, as the renderer counts.
            const theirs = site.subagents.find((x) => x.id === s.id);
            if (theirs.stopped) assert.deepEqual(s.stopped, { at: theirs.stopped.at, prompt: own.turns.filter((t) => t.prompt && t.at <= theirs.stopped.at).length || null }, s.id);
            else assert.equal(s.stopped, undefined, s.id);
        }
        // The whole session's calls and files: its own and its subagents'.
        assert.ok(subs.some((s) => s.background && s.report_cursor !== null && s.report_cursor > s.cursor), 'a background one reported later');
        assert.ok(subs.some((s) => s.stopped?.prompt >= 1), 'the fixture has one stopped, after a prompt');
        // Placed and counted by the site's rules: none of these lacks a call; turn_count as the renderer counts.
        assert.deepEqual(subs.filter((s) => s.unplaced).map((s) => s.id), unplacedSubagents(alone.length ? own.turns : [], site.subagents).subagents);
        for (const s of subs) assert.equal(s.turn_count, subagentTurnCount(site.subagents.find((x) => x.id === s.id).turns), s.id);
        assert.equal(got.stats.subagents, subs.length);
        assert.equal(got.stats.calls, transcriptStats(alone).calls + got.stats.subagent_calls);

        // Folded, a head holds what the block shows of its task and report: their first lines; opened, they come whole.
        const firstLine = (v) => (v ? v.split('\n').map((l) => l.trim()).find(Boolean) : null);
        assert.deepEqual(subs.map((s) => [s.task, s.report]), site.subagents.map((s) => [firstLine(s.task), firstLine(s.report)]));
        assert.ok(subs.some((s) => s.cut.task || s.cut.report), 'the fixture has a task or report of several lines');
        // Each one's conversation apart, in parts: what the site reads of it.
        for (const s of site.subagents) {
            const first = await app.ok('sessions.subagent', { id: ID, agent: s.id, limit: 2 });
            assert.deepEqual([first.task, first.report], [s.task, s.report], s.id);
            // Cut at the limit, inside a run of calls too, but a result stays with its call.
            assert.ok(first.to - first.from <= 3, `${s.id}: ${first.from}..${first.to}`);
            if (first.next_cursor !== null) assert.notEqual(s.turns[first.next_cursor].reply, true, s.id);
            const rest = first.next_cursor === null ? { turns: [] } : await app.ok('sessions.subagent', { id: ID, agent: s.id, cursor: first.next_cursor, limit: 500 });
            assert.deepEqual(textOf([...first.turns, ...rest.turns]), textOf(s.turns), s.id);
            assert.ok(first.turns.every((t) => t.prompt === undefined), 'its task is no prompt of the person\'s');
        }
        assert.equal((await app.send('sessions.subagent', { id: ID, agent: 'nobody' })).error.code, -32002);

        // A word only a subagent wrote: the session, at the call, and the subagent's turn.
        const ownWords = new Set(alone.flatMap((t) => String(t.text).toLowerCase().match(/[a-z]{7,}/g) ?? []));
        const [agent, word] = site.subagents.flatMap((s) => s.turns.flatMap((t) => (String(t.text).toLowerCase().match(/[a-z]{7,}/g) ?? []).map((w) => [s, w]))).find(([, w]) => !ownWords.has(w));
        const found = await app.ok('search.query', { query: word, scope: 'all' });
        const excerpt = found.tasks[0].matched_sessions.find((m) => m.session_id === ID).excerpt;
        assert.equal(excerpt.subagent.id, agent.id);
        assert.equal(excerpt.cursor, subs.find((s) => s.id === agent.id).cursor);
        assert.match(agent.turns[excerpt.subagent.cursor].text.toLowerCase(), new RegExp(word));

        // What a subagent edited, and the session did not, is a change of the session at the call that started it.
        const ownFiles = new Set(alone.filter((t) => t.change).map((t) => t.change.path));
        const edited = site.subagents.find((s) => s.turns.some((t) => t.change && !ownFiles.has(t.change.path)));
        const path = edited.turns.find((t) => t.change && !ownFiles.has(t.change.path)).change.path;
        const by = site.subagents.filter((s) => s.turns.some((t) => t.change?.path === path)).map((s) => subs.find((x) => x.id === s.id).cursor);
        const behind = await app.ok('search.query', { paths: [path], scope: 'all' });
        const change = behind.tasks[0].matched_sessions[0].change;
        assert.equal(change.cursor, Math.max(...by));
        // Taken from the call's input, as a subagent's edits are: said so, as on its turn.
        const turn = site.subagents.flatMap((s) => s.turns).filter((t) => t.change?.path === path).at(-1);
        assert.equal(turn.change.basis, 'call');
        assert.deepEqual([change.subagent, change.basis, change.before ?? null], [site.subagents.filter((s) => s.turns.some((t) => t.change?.path === path)).at(-1).id, 'call', turn.change.before ?? null]);
        // The subagent's name beside its edit, as an excerpt names it; and beside the file, the session as its card names it.
        const editor = site.subagents.filter((s) => s.turns.some((t) => t.change?.path === path)).at(-1);
        assert.equal(change.subagent_description, subagentName(editor));
        assert.ok(change.files.every((f) => !f.subagent || f.subagent_description === subagentName(site.subagents.find((s) => s.id === f.subagent))));
        const card = behind.tasks[0].matched_sessions[0];
        const beside = behind.paths[0].files[0].sessions[0];
        assert.deepEqual(['session_id', 'title', 'agent', 'agent_name', 'at', 'started_by'].map((k) => beside[k]), ['session_id', 'title', 'agent', 'agent_name', 'at', 'started_by'].map((k) => card[k]));
        assert.ok(beside.title && beside.agent_name && beside.at);
        assert.deepEqual([beside.subagent, beside.subagent_description], [editor.id, subagentName(editor)]);
        // A file written over: its new content only, on the subagent's turn as the app gets it.
        const over = site.subagents.find((s) => s.turns.some((t) => t.change?.before === 'unknown'));
        if (over) {
            const all = await app.ok('sessions.subagent', { id: ID, agent: over.id, limit: 500 });
            assert.ok(all.turns.some((t) => t.change?.before === 'unknown' && t.change.basis === 'call'));
        }
    } finally {
        await app.close();
    }

    // A subagent that wrote after the session was read: the session waits (index.count), and the next run reads it.
    const subagentFile = join(project, ID, given.files[0].path);
    writeFileSync(subagentFile, `${readFileSync(subagentFile, 'utf8')}${JSON.stringify({ type: 'assistant', isSidechain: true, sessionId: ID, uuid: 'late-1', timestamp: new Date().toISOString(), message: { id: 'msg_late', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'One more finding.' }], usage: { input_tokens: 7, output_tokens: 3 } } })}\n`);
    assert.deepEqual(((({ waiting, changed }) => ({ waiting, changed }))(await pendingSessions(home))), { waiting: 1, changed: 1 });
    await indexAll({ home });
    assert.equal((await pendingSessions(home)).waiting, 0);

    // The keeping time takes them with the session: nothing of theirs is left.
    const { db } = await openStore(dbPath(home));
    try {
        assert.ok(db.query('select count(*) as n from subagents').get().n > 0);
        pruneIndex(db, Date.now() + 1);
        assert.deepEqual(db.query("select (select count(*) from subagents) as s, (select count(*) from passages) as p, (select count(*) from changes) as c").get(), { s: 0, p: 0, c: 0 });
    } finally {
        db.close();
    }
});

test('a fork (agentType fork) is kept without the copy of its parent\'s conversation it began with: its own turns and tokens; the session\'s own and its heads\' add up to its whole count', { timeout: 120_000 }, async () => {
    const root = join(temp, 'fork');
    const [forkHome, forkClaude] = [join(root, 'kp'), join(root, 'claude')];
    const FORK = 'f0f0f0f0-0000-4000-8000-00000000f02c';
    const dir = join(forkClaude, 'projects', '-home-you-harbor');
    mkdirSync(dir, { recursive: true });
    copyFileSync(fixture('claude-code-fork.jsonl'), join(dir, `${FORK}.jsonl`));
    const files = JSON.parse(readFileSync(fixture('claude-code-fork.files.json'), 'utf8'));
    for (const f of files.files) {
        const path = join(dir, FORK, f.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, f.text);
        writeFileSync(path.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(f.meta));
    }
    Object.assign(process.env, { KEEPPLAIN_HOME: forkHome, CLAUDE_CONFIG_DIR: forkClaude });
    try {
        await indexAll({ home: forkHome });
    } finally {
        Object.assign(process.env, { KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude });
    }
    const theirs = sessionSubagents(readFileSync(fixture('claude-code-fork.with.slim.jsonl'), 'utf8'));
    const { db } = await openStore(dbPath(forkHome));
    try {
        const heads = db.query("select id, head, data from subagents where session = ? and kind = 'subagent'").all(FORK).map((r) => ({ id: r.id, head: JSON.parse(r.head), turns: unpackTurns(r.data) }));
        const fork = heads.find((h) => h.head.agentType === 'fork');
        const site = theirs.subagents.find((s) => s.id === fork.id);
        assert.deepEqual(fork.head.fork, site.fork);
        assert.ok(fork.head.fork.copied > 0);
        assert.deepEqual(textOf(fork.turns), textOf(site.turns), 'its own turns only, as the site keeps them');
        for (const h of heads) assert.equal(h.head.turn_count, subagentTurnCount(h.turns), h.id);
        assert.ok(heads.every((h) => h.head.unplaced === false));
        // The tokens: the session's own and its heads' are the whole, a message once.
        const tok = (u) => Object.values(u?.models ?? {}).reduce((n, m) => n + m.input + m.output + m.cache_read + m.cache_write, 0);
        const rows = db.query('select subagent, sum(input + output + cache_read + cache_write) t from usage where session = ? group by subagent').all(FORK);
        const own = rows.find((r) => r.subagent === 0)?.t ?? 0;
        const whole = rows.reduce((n, r) => n + r.t, 0);
        assert.equal(own + heads.reduce((n, h) => n + tok(h.head.usage), 0), whole);
    } finally {
        db.close();
    }
});

test('a subagent no call of the session starts is unplaced: no cursor of another turn, its group after the last turn, and a search for its words leads there', { timeout: 120_000 }, async () => {
    const root = join(temp, 'unplaced');
    const [lostHome, lostClaude] = [join(root, 'kp'), join(root, 'claude')];
    const dir = join(lostClaude, 'projects', '-home-you-harbor');
    mkdirSync(dir, { recursive: true });
    // The session without the line of its first Agent call (its answer stays): no call starts that subagent.
    const lines = readFileSync(fixture('claude-code-subagents.jsonl'), 'utf8').split('\n');
    const call = lines.findIndex((l) => l.includes('"toolu_map"') && l.includes('"tool_use"'));
    writeFileSync(join(dir, `${ID}.jsonl`), lines.filter((_, i) => i !== call).join('\n'));
    for (const f of given.files) {
        const path = join(dir, ID, f.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, f.text);
        writeFileSync(path.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(f.meta));
    }
    for (const [run, text] of Object.entries(given.journals)) writeFileSync(join(dir, ID, 'subagents', 'workflows', run, 'journal.jsonl'), text);
    Object.assign(process.env, { KEEPPLAIN_HOME: lostHome, CLAUDE_CONFIG_DIR: lostClaude });
    try {
        await indexAll({ home: lostHome });
    } finally {
        Object.assign(process.env, { KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude });
    }
    const { db } = await openStore(dbPath(lostHome));
    try {
        const lost = db.query("select id, cursor, head from subagents where session = ? and kind = 'subagent'").all(ID).map((r) => ({ ...r, head: JSON.parse(r.head) })).filter((r) => r.head.unplaced);
        assert.deepEqual(lost.map((r) => [r.id, r.cursor]), [['a1f0c2d3e4b5a6978', null]]);
        // A word only it wrote leads to the session's last turn, after which the group is drawn, and says so.
        const map = site.subagents.find((s) => s.id === 'a1f0c2d3e4b5a6978');
        const ownWords = new Set([...alone, ...site.subagents.filter((s) => s !== map).flatMap((s) => s.turns)].flatMap((t) => String(t.text).toLowerCase().match(/[a-z]{7,}/g) ?? []));
        const word = map.turns.flatMap((t) => String(t.text).toLowerCase().match(/[a-z]{7,}/g) ?? []).find((w) => !ownWords.has(w));
        const found = search(db, { query: word, scope: 'all' });
        const excerpt = found.tasks[0].matched_sessions[0].excerpt;
        const total = unpackTurns(db.query('select data from turns where session = ?').get(ID).data).length;
        assert.deepEqual([excerpt.subagent.id, excerpt.subagent.unplaced, excerpt.cursor], ['a1f0c2d3e4b5a6978', true, total - 1]);
    } finally {
        db.close();
    }
});

test('a subagent\'s head says how many files it changed outside the project over its whole conversation, as the renderer counts it read whole: a file once', { timeout: 120_000 }, async () => {
    const root = join(temp, 'outside');
    const [outHome, outClaude] = [join(root, 'kp'), join(root, 'claude')];
    const dir = join(outClaude, 'projects', '-home-you-harbor');
    mkdirSync(dir, { recursive: true });
    copyFileSync(fixture('claude-code-subagents.jsonl'), join(dir, `${ID}.jsonl`));
    // Two subagents' edits moved out of the project: one of its two files, and a file another edits twice.
    const moved = (text) => text.split('/home/you/harbor/config/api.php').join('/home/you/elsewhere/api.php').split('/home/you/harbor/tests/Feature/Api/RateLimitTest.php').join('/home/you/elsewhere/RateLimitTest.php');
    for (const f of given.files) {
        const path = join(dir, ID, f.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, moved(f.text));
        writeFileSync(path.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(f.meta));
    }
    for (const [run, text] of Object.entries(given.journals)) writeFileSync(join(dir, ID, 'subagents', 'workflows', run, 'journal.jsonl'), text);
    Object.assign(process.env, { KEEPPLAIN_HOME: outHome, CLAUDE_CONFIG_DIR: outClaude });
    try {
        await indexAll({ home: outHome });
    } finally {
        Object.assign(process.env, { KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude });
    }
    const app = serve({ KEEPPLAIN_HOME: outHome, CLAUDE_CONFIG_DIR: outClaude });
    try {
        const subs = (await app.ok('sessions.get', { id: ID })).subagents.subagents;
        const counted = {};
        for (const s of subs) {
            // Read whole, part by part, and counted as transcriptHtml.ts subCounts counts a whole one.
            const turns = [];
            for (let cursor = 0; cursor !== null;) {
                const part = await app.ok('sessions.subagent', { id: ID, agent: s.id, cursor, limit: 3 });
                turns.push(...part.turns);
                cursor = part.next_cursor;
            }
            const changed = new Map(turns.filter((t) => t.change).map((t) => [`${t.change.root ?? ''}/${t.change.path}`, t.change.outside === true]));
            assert.equal(s.files_outside, [...changed.values()].filter(Boolean).length, s.id);
            counted[s.id] = s.files_outside;
        }
        assert.deepEqual(Object.entries(counted).filter(([, n]) => n), [['b72e19a0c4d5f6081', 1], ['d5e60f1a2b3c4d5e6', 1]]);
        assert.ok(subs.every((s) => s.files_outside <= s.stats.files), 'no more than it changed');
    } finally {
        await app.close();
    }
});

test('a file is found by its name, its last parts or a longer path that ends with it, by whole parts only; blame keeps the path as git gives it', { timeout: 120_000 }, async () => {
    const root = join(temp, 'paths');
    const [pathsHome, pathsClaude] = [join(root, 'kp'), join(root, 'claude')];
    const dir = join(pathsClaude, 'projects', '-home-you-harbor');
    mkdirSync(dir, { recursive: true });
    copyFileSync(fixture('claude-code-subagents.jsonl'), join(dir, `${ID}.jsonl`));
    Object.assign(process.env, { KEEPPLAIN_HOME: pathsHome, CLAUDE_CONFIG_DIR: pathsClaude });
    try {
        await indexAll({ home: pathsHome });
    } finally {
        Object.assign(process.env, { KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude });
    }
    const { db } = await openStore(dbPath(pathsHome));
    try {
        const kept = 'bootstrap/app.php';
        const found = (path) => search(db, { paths: [path], scope: 'all' });
        for (const path of [kept, 'app.php', './bootstrap/app.php', '/home/you/harbor/bootstrap/app.php', 'C:\\Users\\you\\harbor\\bootstrap\\app.php']) {
            const r = found(path);
            assert.deepEqual(r.paths.map(({ given, found: f }) => ({ given, found: f })), [{ given: path, found: [kept] }], path);
            assert.equal(r.tasks[0].matched_sessions[0].change.path, kept, path);
        }
        // Per file found, the sessions that changed it, whatever the cards show.
        assert.deepEqual(found('app.php').paths[0].files.map((f) => [f.path, f.sessions.map((x) => x.session_id), f.more]), [[kept, [ID], 0]]);
        // A session that changed two files of one name: both, each at its last edit.
        const last = db.query("select * from changes where session = ? and kind = 'file' and value = ? order by cursor desc").get(ID, kept);
        db.query("insert into changes (session, kind, value, op, own, cursor) values (?, 'file', 'config/app.php', 'update', 1, ?)").run(ID, last.cursor + 1);
        const two = found('app.php');
        assert.deepEqual(two.paths[0].found, ['bootstrap/app.php', 'config/app.php']);
        assert.deepEqual(two.tasks[0].matched_sessions[0].change.files.map((f) => f.path).sort(), ['bootstrap/app.php', 'config/app.php']);
        assert.equal(two.tasks[0].matched_sessions[0].change.path, 'config/app.php', 'its last edit of them');
        assert.deepEqual(two.paths[0].files.map((f) => f.sessions.length), [1, 1]);
        db.query("delete from changes where session = ? and value = 'config/app.php'").run(ID);
        // A piece of a part is no part: nothing.
        for (const path of ['p.php', 'strap/app.php', 'pp.php']) assert.deepEqual([found(path).paths[0].found, found(path).tasks.length], [[], 0], path);
        // blame gives git's path, from the repository: taken as it is, the name alone finds nothing there.
        const blame = (path) => blameAnswer(db, { path, commits: [{ sha: 'abcdef1', agent_sessions: [ID] }] }).commits.abcdef1.sessions[0];
        assert.equal(blame(kept).cursor !== null, true);
        assert.equal(blame('app.php').cursor, null);
    } finally {
        db.close();
    }
});

test('a subagent is named as the site names it: its description, its label, the first line of its task, else "Subagent"', () => {
    assert.equal(subagentName({ description: 'Map the feeds', label: 'x', task: 'y' }), 'Map the feeds');
    assert.equal(subagentName({ description: '', label: 'Review the egret part · #3', task: 'y' }), 'Review the egret part · #3');
    assert.equal(subagentName({ description: '', label: null, task: '\n  Review   the `heron` feeds\nin full' }), 'Review the heron feeds');
    assert.equal(subagentName({ task: 'x'.repeat(100) }), `${'x'.repeat(80)}…`);
    assert.equal(subagentName({ description: '', label: null, task: null }), 'Subagent');
});
