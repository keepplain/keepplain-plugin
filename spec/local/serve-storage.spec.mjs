// `keepplain serve --stdio` for the app's Storage settings and Statistics screen (serve-storage.mjs; the protocol in
// serve.mjs's header), and what the Memory screen found missing: "Clear" removes KeepPlain's copies only, never the
// agents' files nor the memory; a session gone for its age is not read back while the keeping time stays; the agents'
// links to tasks outlive every emptying of the index; a record comes back out of the archive; the person's decisions are
// refused from an agent's shell. The process runs as the app starts it; the sessions are Claude Code's files laid out as
// Claude Code keeps them, in real git repositories. Real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { callRecord } from '../../scripts/local/mcp.mjs';
import { attach } from '../../scripts/local/memory.mjs';
import { confirm, getMemory } from '../../scripts/local/memory-records.mjs';
import { memoryPath, openMemory } from '../../scripts/local/memory-store.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';
import { PRICES } from '../../scripts/lib/prices.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-serve-storage-'));
after(() => rmSync(temp, { recursive: true, force: true }));

/** What the app removes from its environment before it starts the program (keepplain-desktop, src/main/cli.mjs). */
const APP_REMOVES = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID', 'ELECTRON_RUN_AS_NODE'];
const DAY = 86_400_000;
const NOW = Date.now();
/** The site as the server finds it in the tests: an address nothing answers at (the server asks it for its price table). */
const NO_SITE = 'http://127.0.0.1:9';

function repository(dir, files = {}) {
    mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' });
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '-A'], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start'], { stdio: 'ignore' });

    return dir;
}

function world(name) {
    const root = join(temp, name);

    return { root, home: join(root, 'kp'), claude: join(root, 'claude') };
}

/**
 * A Claude Code session file: each step a prompt and the agent's answer, with the usage Claude Code writes on it ($model,
 * $usage at $at). An answer in two blocks is two lines of one message id, as Claude Code writes it. $mtime: when the file
 * last changed.
 */
function claudeSession(w, id, { cwd, steps, mtime = null }) {
    const dir = join(w.claude, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [];
    let n = 0;
    for (const s of steps) {
        const at = (k) => new Date(s.at + k * 1000).toISOString();
        lines.push({ sessionId: id, cwd, uuid: `${id}-${n++}`, timestamp: at(0), type: 'user', message: { role: 'user', content: s.prompt } });
        const message = (content) => ({ id: `${id}-m${n}`, role: 'assistant', model: s.model ?? 'claude-opus-5-5', content, usage: s.usage ?? { input_tokens: 10, output_tokens: 5 } });
        const m = message([{ type: 'text', text: s.say ?? 'Done.' }]);
        lines.push({ sessionId: id, cwd, uuid: `${id}-${n++}`, timestamp: at(1), type: 'assistant', message: m });
        if (s.twoBlocks) lines.push({ sessionId: id, cwd, uuid: `${id}-${n++}`, timestamp: at(2), type: 'assistant', message: { ...m, content: [{ type: 'text', text: 'And more.' }] } });
    }
    const file = join(dir, `${id}.jsonl`);
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    if (mtime) utimesSync(file, new Date(mtime), new Date(mtime));

    return file;
}

/** `keepplain serve --stdio` as the app starts it; with $agent, as an agent's shell would. */
function start(w, { agent = null, site = NO_SITE } = {}) {
    const env = { ...process.env, KEEPPLAIN_HOME: w.home, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: join(w.root, 'codex'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: site };
    for (const name of APP_REMOVES) delete env[name];
    Object.assign(env, agent ?? {});
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    const notes = [];
    const waiters = [];
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) return answers.get(m.id)?.(m);
        notes.push(m);
        for (const wt of [...waiters]) if (wt.test(m)) waiters.splice(waiters.indexOf(wt), 1) && wt.resolve(m);
    });
    let next = 1;

    return {
        notes,
        send: (method, params) => new Promise((resolve) => {
            const id = next++;
            answers.set(id, resolve);
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
        }),
        note: (method, test = () => true, since = 0) => {
            const had = notes.slice(since).find((m) => m.method === method && test(m));
            return had ? Promise.resolve(had) : new Promise((resolve) => waiters.push({ test: (m) => m.method === method && test(m), resolve }));
        },
        close: async () => {
            child.stdin.end();
            await once(child, 'exit');
        },
    };
}
async function ok(app, method, params) {
    const answer = await app.send(method, params);
    assert.equal(answer.error, undefined, `${method}: ${JSON.stringify(answer.error)}`);

    return answer.result;
}
async function indexRun(app) {
    const since = app.notes.length;
    const started = await ok(app, 'index.run');
    assert.equal(started.started, true);

    return (await app.note('index.finished', (m) => m.params.run.pid === started.run.pid, since)).params.run;
}
async function tool(home, name, args, cwd) {
    const answer = await callRecord(home, name, args, { cwd });
    assert.equal(answer.isError, false, answer.content[0].text);

    return answer.structuredContent;
}
async function beside(file, open, run) {
    const db = await open(file);
    try {
        return await run(db);
    } finally {
        db.close();
    }
}
const memoryBeside = (home, run) => beside(memoryPath(home), (f) => openMemory(f), run);
const indexBeside = (home, run) => beside(dbPath(home), async (f) => (await openStore(f)).db, run);
const fileState = (path) => {
    const st = statSync(path);
    return { size: st.size, mtime: st.mtimeMs };
};
const taskOf = async (app, id) => (await ok(app, 'sessions.list')).sessions.find((s) => s.id === id);

test('Clear takes KeepPlain\'s copies only: never the agents\' files nor the memory; the agents\' links outlive it and a change of schema; the person\'s alone to do', { timeout: 120_000 }, async () => {
    const w = world('clear');
    const shop = repository(join(w.root, 'shop'));
    const first = claudeSession(w, 'first', { cwd: shop, steps: [{ prompt: 'Set up the mail queue', at: NOW - 2 * DAY }] });
    claudeSession(w, 'second', { cwd: shop, steps: [{ prompt: 'Write the landing page copy', at: NOW - DAY }] });
    const gone = claudeSession(w, 'gone', { cwd: shop, steps: [{ prompt: 'Try the old billing API', at: NOW - 3 * DAY }] });
    const made = await tool(w.home, 'remember', { session_id: 'first', when: 'always', kind: 'fact', text: 'Mail goes through the queue, never sent directly.', quote: 'только через очередь', client: 'claude_plugin' }, shop);
    await memoryBeside(w.home, (db) => confirm(db, made.id, { way: 'cli' }));
    mkdirSync(join(w.home, 'snapshots'), { recursive: true });
    writeFileSync(join(w.home, 'snapshots', 'first.json'), '[]');
    mkdirSync(join(w.home, 'readers', 'copilot'), { recursive: true });
    writeFileSync(join(w.home, 'readers', 'copilot', 'copilot-session-1.jsonl'), '{"v":1}\n');

    const app = start(w);
    const agent = start(w, { agent: { CLAUDECODE: '1' } });
    try {
        assert.equal((await indexRun(app)).indexed, 3);
        // An agent attaches "second" to the task of "first": nothing in the agents' files says so.
        const task = (await taskOf(app, 'first')).task.id;
        await indexBeside(w.home, (db) => assert.equal(attach(db, { task_id: task, client: 'claude_plugin', session_id: 'second' }).attached, true));
        // Claude Code removes an old session's file: the index's copy is the only one now.
        rmSync(gone);

        const usage = await ok(app, 'storage.usage');
        assert.deepEqual([usage.parts.index.sessions, usage.parts.index.gone], [3, 1], 'what a clear would lose for good is told before');
        assert.deepEqual(usage.parts.index.agents.map((a) => [a.agent, a.sessions]), [['claude-code', 3]]);
        assert.equal(usage.parts.index.projects[0].project.name, 'shop');
        assert.equal(usage.parts.memory.records, 1);
        assert.deepEqual([usage.parts.snapshots.files, usage.parts.snapshots.agents[0]?.agent], [1, 'claude-code']);
        assert.deepEqual([usage.parts.readers.files, usage.parts.readers.agents[0]?.agent, usage.parts.readers.not_indexed.files], [1, 'copilot', 1]);
        assert.equal(usage.total, Object.values(usage.parts).reduce((n, p) => n + p.bytes, 0));

        // The person's alone: refused from an agent's shell, which still reads.
        for (const [method, params] of [['storage.clear', { parts: ['index'] }], ['storage.keep', { days: 30 }]]) {
            assert.equal((await agent.send(method, params)).error?.code, -32001, `${method} from an agent's shell`);
        }
        assert.equal((await ok(agent, 'storage.keep')).days, null);
        assert.equal((await app.send('storage.clear', { parts: ['memory'] })).error?.code, -32602, 'the memory is never cleared');

        const agentFile = fileState(first);
        const memoryBefore = await memoryBeside(w.home, (db) => JSON.stringify(getMemory(db, made.id)));
        const cleared = await ok(app, 'storage.clear', { parts: ['index', 'snapshots', 'readers'] });
        assert.deepEqual(cleared.cleared.map((c) => c.part), ['index', 'snapshots', 'readers']);
        assert.deepEqual([cleared.usage.parts.index.sessions, cleared.usage.parts.snapshots.files, cleared.usage.parts.readers.files], [0, 0, 0]);
        assert.ok(cleared.usage.parts.index.bytes < usage.parts.index.bytes, 'the space is given back');
        assert.deepEqual(fileState(first), agentFile, "the agent's own file is as it was");
        assert.equal(await memoryBeside(w.home, (db) => JSON.stringify(getMemory(db, made.id))), memoryBefore, 'the memory is as it was');

        // The next run reads back what the agents keep; the link is still there; the session whose file went does not return.
        assert.equal((await indexRun(app)).indexed, 2);
        assert.deepEqual(await taskOf(app, 'gone'), undefined);
        assert.deepEqual([(await taskOf(app, 'second')).task.id, (await taskOf(app, 'second')).task_link], [task, 'agent']);

        // An index of an older schema is built again; the agents' links are carried over.
        await indexBeside(w.home, (db) => db.exec('pragma user_version = 3'));
        assert.equal((await indexRun(app)).indexed, 2);
        assert.deepEqual([(await taskOf(app, 'second')).task.id, (await taskOf(app, 'second')).task_link], [task, 'agent']);
    } finally {
        await app.close();
        await agent.close();
    }
});

test('the keeping time set while a run is starting is that run\'s: one storage.pruned, by_run, after it, with what it took out', { timeout: 120_000 }, async () => {
    const w = world('keep-starting');
    const shop = repository(join(w.root, 'shop'));
    claudeSession(w, 'old', { cwd: shop, steps: [{ prompt: 'Rotate the keys', at: NOW - 120 * DAY }], mtime: NOW - 120 * DAY });
    claudeSession(w, 'fresh', { cwd: shop, steps: [{ prompt: 'Add the health check', at: NOW - DAY }] });
    const app = start(w);
    try {
        assert.equal((await indexRun(app)).indexed, 2);
        const since = app.notes.length;
        const started = await ok(app, 'index.run');
        assert.equal(started.run.status, 'starting');
        assert.equal((await ok(app, 'storage.keep', { days: 90 })).pruning, true);
        const finished = await app.note('index.finished', (m) => m.params.run.pid === started.run.pid, since);
        const pruned = await app.note('storage.pruned', () => true, since);
        assert.deepEqual([pruned.params.by_run, pruned.params.removed, finished.params.run.removed], [true, 1, 1]);
        assert.ok(app.notes.indexOf(pruned) > app.notes.indexOf(finished), 'after the run, not before it');
        await new Promise((r) => setTimeout(r, 1500));
        assert.equal(app.notes.slice(since).filter((m) => m.method === 'storage.pruned').length, 1, 'once, and no "removed 0" of a race');
        assert.equal((await ok(app, 'index.status')).sessions, 1);
    } finally {
        await app.close();
    }
});

test('the keeping time: an older session goes from the index and is not read back while it stays; the memory keeps its records and quotes', { timeout: 120_000 }, async () => {
    const w = world('keep');
    const shop = repository(join(w.root, 'shop'));
    const quote = 'деплой только через тег';
    const old = claudeSession(w, 'old', { cwd: shop, steps: [{ prompt: `Мы решили: ${quote}`, at: NOW - 120 * DAY }], mtime: NOW - 120 * DAY });
    claudeSession(w, 'fresh', { cwd: shop, steps: [{ prompt: 'Add the health check', at: NOW - DAY }] });
    const made = await tool(w.home, 'remember', { session_id: 'old', when: 'always', kind: 'decision', text: 'Deploys go out only from a tag.', reason: 'A branch deploy broke production once.', quote, client: 'claude_plugin' }, shop);
    await memoryBeside(w.home, (db) => confirm(db, made.id, { way: 'cli' }));
    const oldFile = fileState(old);

    let app = start(w);
    try {
        assert.equal((await indexRun(app)).indexed, 2);
        const keep = await ok(app, 'storage.keep');
        assert.equal(keep.days, null, 'everything, by default');
        assert.deepEqual(keep.choices.map((c) => [c.days, c.sessions]), [[null, 0], [30, 1], [90, 1], [365, 0]], 'what each choice would take, before choosing');

        const since = app.notes.length;
        const set = await ok(app, 'storage.keep', { days: 90 });
        assert.equal(set.days, 90);
        assert.equal((await app.note('storage.pruned', () => true, since)).params.removed, 1);
        assert.equal((await ok(app, 'index.status')).sessions, 1);
        // Not read back by the next run while the time stays.
        const again = await indexRun(app);
        assert.deepEqual([again.indexed, (await ok(app, 'index.status')).sessions], [0, 1]);
        assert.deepEqual(fileState(old), oldFile, "the agent's file is left as it is");
        // The memory keeps the record and the person's words it came from.
        const record = await ok(app, 'memory.get', { id: made.id });
        assert.deepEqual([record.status, record.evidence[0].quote], ['active', quote]);

        // Everything again: the session is read back, its file being there.
        await ok(app, 'storage.keep', { days: null });
        assert.equal((await indexRun(app)).indexed, 1);
        assert.equal((await ok(app, 'index.status')).sessions, 2);
    } finally {
        await app.close();
    }

    // The time applied when the app starts.
    writeFileSync(join(w.home, 'local.json'), JSON.stringify({ keep_days: 30 }));
    app = start(w);
    try {
        assert.equal((await app.note('storage.pruned')).params.removed, 1);
        assert.equal((await ok(app, 'index.status')).sessions, 1);
    } finally {
        await app.close();
    }
});

test('statistics: tokens by kind, day, model and agent as the site counts them; a model without a price has no cost', { timeout: 120_000 }, async () => {
    const w = world('stats');
    const shop = repository(join(w.root, 'shop'));
    const day1 = Date.parse('2026-11-20T10:00:00Z');
    const day2 = Date.parse('2026-11-21T15:30:00Z');
    // As Claude Code writes it: with the speed of the call (else its cost notes fast_unknown: Opus 5.5 has a fast price).
    const opus = { input_tokens: 1000, cache_creation_input_tokens: 200, cache_read_input_tokens: 5000, output_tokens: 300, speed: 'standard' };
    claudeSession(w, 'spent', {
        cwd: shop, steps: [
            // One answer in two blocks: one message, counted once.
            { prompt: 'Plan the migration', at: day1, usage: opus, twoBlocks: true },
            { prompt: 'Write it', at: day2, usage: opus },
            { prompt: 'Ask the other model', at: day2 + 60_000, model: 'mystery-model-1', usage: { input_tokens: 70, output_tokens: 30 } },
        ],
    });
    const app = start(w);
    try {
        await indexRun(app);
        const all = await ok(app, 'stats.usage', { tz: 'UTC' });
        assert.deepEqual([all.total.input, all.total.cache_write, all.total.cache_read, all.total.output], [2070, 400, 10000, 630]);
        assert.equal(all.total.tokens, 13100);
        assert.equal(all.total.unpriced, 100, 'the tokens of a model without a price');
        // Opus 5.5 at the program's own table (input 4, cache read 0.2, output 20, five minutes of cache 5 dollars a
        // million): a write Claude Code gave no lifetime is at five minutes, and the figure says so.
        // 2 × (1000 × 4 + 200 × 5 + 5000 × 0.2 + 300 × 20) / 1e6.
        assert.equal(all.total.usd, 0.024);
        assert.deepEqual(all.total.notes, ['cache_ttl_unknown']);
        assert.deepEqual([all.prices.from, all.prices.version], ['built_in', PRICES.version], 'which table, told');
        assert.deepEqual(all.days.map((d) => [d.date, d.tokens]), [['2026-11-20', 6500], ['2026-11-21', 6600]]);
        const mystery = all.models.find((m) => m.model === 'mystery-model-1');
        assert.deepEqual([mystery.usd, mystery.price, mystery.tokens], [null, null, 100], 'unknown, not guessed');
        const opus = all.models.find((m) => m.model === 'claude-opus-5-5');
        assert.deepEqual([opus.name, opus.price], ['Opus 5.5', PRICES.models['claude-opus-5-5']], 'its prices whole');
        assert.deepEqual(all.agents.map((a) => [a.agent, a.tokens]), [['claude-code', 13100]]);
        assert.equal(all.projects[0].project.name, 'shop');
        // The period and its days in the person's time zone.
        const one = await ok(app, 'stats.usage', { since: '2026-11-21', until: '2026-11-22', tz: 'UTC' });
        assert.deepEqual([one.total.tokens, one.days.length], [6600, 1]);
        assert.equal((await ok(app, 'stats.usage', { since: '2026-11-21T00:00:00Z', tz: 'Pacific/Honolulu' })).days[0].date, '2026-11-21', 'an hour is its day in the zone asked');
        assert.equal((await app.send('stats.usage', { tz: 'Mars/Olympus' })).error.code, -32602);
    } finally {
        await app.close();
    }
});

test('the Memory screen: a record back out of the archive, a taken-back confirmation told from a rejection, the agent named, a stack record, and a change made elsewhere told', { timeout: 120_000 }, async () => {
    const w = world('memory');
    const shop = repository(join(w.root, 'shop'), { 'composer.json': JSON.stringify({ require: { 'laravel/framework': '^11' } }) });
    const remember = (session, text, client) => tool(w.home, 'remember', { session_id: session, when: 'always', kind: 'fact', text, quote: 'так и есть', client }, shop);
    const rejected = await remember('shop-1', 'Queues run on Redis.', 'codex_plugin');
    const taken = await remember('shop-2', 'The admin lives under /backstage.', 'claude_plugin');
    const asked = await remember('shop-3', 'Assets are built with Mix.', 'claude_plugin');
    await memoryBeside(w.home, (db) => confirm(db, asked.id, { way: 'cli' }));
    await tool(w.home, 'revise_memory', { session_id: 'shop-4', id: asked.id, archive: true, reason: 'Vite builds them now.', client: 'claude_plugin' }, shop);

    const app = start(w);
    const agent = start(w, { agent: { CODEX_THREAD_ID: 'thread-1' } });
    try {
        const box = await ok(app, 'memory.inbox');
        assert.deepEqual([box.archive_requests[0].request.agent, box.archive_requests[0].request.agent_name], ['claude-code', 'Claude Code']);
        const history = (await ok(app, 'memory.get', { id: rejected.id })).history;
        assert.deepEqual([history[0].event, history[0].agent, history[0].agent_name], ['proposed', 'codex', 'Codex']);

        // Rejected, then taken out of the archive: waiting again, as the app's step.
        const r = await ok(app, 'memory.reject', { id: rejected.id, version: 1 });
        assert.equal(r.record.archive_reason, 'rejected');
        assert.equal((await agent.send('memory.restore', { id: rejected.id })).error?.code, -32001, 'the person\'s alone');
        const back = await ok(app, 'memory.restore', { id: rejected.id });
        assert.deepEqual([back.record.status, back.record.archive_reason], ['candidate', null]);
        const step = (await ok(app, 'memory.get', { id: rejected.id })).history.at(-1);
        assert.deepEqual([step.event, step.by, step.way], ['unarchived', 'person', 'app']);
        assert.equal((await app.send('memory.restore', { id: rejected.id })).error?.code, -32004, 'only a record in the archive');

        // A confirmation taken back is not a rejection; restored, it is in force again.
        await ok(app, 'memory.accept', { id: taken.id, version: 1 });
        assert.equal((await ok(app, 'memory.takeBack', { id: taken.id })).record.archive_reason, 'taken_back');
        assert.equal((await ok(app, 'memory.restore', { id: taken.id })).record.status, 'active');

        // The project's stacks, and a record of the person's for one of them.
        const project = (await ok(app, 'memory.projects')).projects.find((p) => p.name === 'shop');
        assert.ok(project.stacks.includes('laravel'), JSON.stringify(project.stacks));
        const own = await ok(app, 'memory.add', { kind: 'procedure', scope: 'stack', stack: 'laravel', text: 'Run migrations with --force only in the deploy hook.' });
        assert.deepEqual([own.record.scope, own.record.stack, own.record.status], ['stack', 'laravel', 'active']);
        assert.ok((await ok(app, 'memory.list', { project: project.key })).records.some((m) => m.id === own.record.id), 'given to the project on that stack');

        // An agent proposes beside the app: the app is told, with the counts.
        const since = app.notes.length;
        const waiting = (await ok(app, 'memory.counts')).waiting;
        await remember('shop-5', 'Mail is sent through the queue.', 'claude_plugin');
        const changed = await app.note('memory.changed', () => true, since);
        assert.equal(changed.params.counts.waiting, waiting + 1);
    } finally {
        await app.close();
        await agent.close();
    }
});

test('the hello names every method of the storage and statistics', { timeout: 30_000 }, async () => {
    const w = world('hello');
    mkdirSync(w.home, { recursive: true });
    const app = start(w);
    try {
        const hello = await ok(app, 'serve.hello');
        for (const m of ['storage.usage', 'storage.clear', 'storage.keep', 'stats.usage', 'stats.prices', 'memory.restore']) assert.ok(hello.methods.includes(m), m);
        assert.equal((await app.send('stats.usage')).error.code, -32005, 'no index yet');
        assert.equal((await ok(app, 'storage.usage')).parts.index.sessions, 0);
        assert.ok(!existsSync(dbPath(w.home)), 'reading the storage makes no index');
    } finally {
        await app.close();
    }
});
