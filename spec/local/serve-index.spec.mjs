// `keepplain serve --stdio` over the local index (serve-index.mjs; the protocol in serve.mjs's header): the screens Search,
// Session and Tasks and the onboarding's first indexing. The process runs as the app starts it (the agents' variables
// removed) and starts the index run itself; the sessions are Claude Code's files laid out as Claude Code keeps them, in
// real git repositories. Real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-serve-index-'));
after(() => rmSync(temp, { recursive: true, force: true }));

/** What the app removes from its environment before it starts the program (keepplain-desktop, src/main/cli.mjs). */
const APP_REMOVES = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID', 'ELECTRON_RUN_AS_NODE'];
// A token of GitHub's shape, made here so no file holds one.
const SECRET = `ghp_${'Zx9'.repeat(12)}`;
const H = 3_600_000;
const T0 = Date.parse('2026-10-01T09:00:00Z');

/** A real repository. */
function repository(dir) {
    mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' });
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'start'], { stdio: 'ignore' });

    return dir;
}

/**
 * A Claude Code session file of $steps: each a prompt, the files the agent writes, the files it reads (calls with their
 * results), and its answer. $title: the name the Claude app gave it.
 */
function claudeSession(config, id, { cwd, at, title = null, steps }) {
    const dir = join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [];
    let [t, n] = [at, 0];
    const base = () => ({ sessionId: id, cwd, uuid: `${id}-${n++}`, timestamp: new Date((t += 1000)).toISOString() });
    const call = (name, input, result, toolUseResult = undefined) => {
        const use = `${id}-tool-${n}`;
        lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name, input }] } });
        lines.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: result }] }, ...(toolUseResult ? { toolUseResult } : {}) });
    };
    if (title) lines.push({ type: 'custom-title', customTitle: title, sessionId: id });
    for (const step of steps) {
        lines.push({ ...base(), type: 'user', message: { role: 'user', content: step.prompt } });
        // A file written: Claude Code puts what was done beside the call's result (toolUseResult), as the fixtures have it.
        for (const file of step.writes ?? []) {
            const content = `the content of ${file}\n`;
            call('Write', { file_path: join(cwd, file), content }, `File created successfully at: ${join(cwd, file)}`, { type: 'create', filePath: join(cwd, file), content, structuredPatch: [], originalFile: null });
        }
        for (const file of step.reads ?? []) call('Read', { file_path: join(cwd, file) }, `line 1 of ${file}\nline 2 of ${file}`);
        lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: step.say ?? 'Done.' }] } });
    }
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/** `keepplain serve --stdio` as the app starts it, over $world's folders; with $agent, as an agent's shell would. */
function start(world, { agent = null } = {}) {
    // KEEPPLAIN_URL: nothing answers there; the server asks the site for its price table, and a test asks nothing of it.
    const env = { ...process.env, KEEPPLAIN_HOME: world.home, CLAUDE_CONFIG_DIR: world.claude, CODEX_HOME: join(world.root, 'codex'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
    for (const name of APP_REMOVES) delete env[name];
    Object.assign(env, agent ?? {});
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    const notes = [];
    const waiters = [];
    const lines = [];
    createInterface({ input: child.stdout }).on('line', (line) => {
        lines.push(line);
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) {
            answers.get(m.id)?.(m);
            return;
        }
        notes.push(m);
        for (const w of [...waiters]) if (w.test(m)) waiters.splice(waiters.indexOf(w), 1) && w.resolve(m);
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    let next = 1;

    return {
        lines, notes,
        send: (method, params) => new Promise((resolve) => {
            const id = next++;
            answers.set(id, resolve);
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })}\n`);
        }),
        /** The first notification $method, from the $since-th on, that $test accepts. */
        note: (method, test = () => true, since = 0) => {
            const had = notes.slice(since).find((m) => m.method === method && test(m));
            return had ? Promise.resolve(had) : new Promise((resolve) => waiters.push({ test: (m) => m.method === method && test(m), resolve }));
        },
        stderr: () => stderr,
        close: async () => {
            child.stdin.end();
            const [code] = await once(child, 'exit');
            return code;
        },
    };
}
async function ok(client, method, params) {
    const answer = await client.send(method, params);
    assert.equal(answer.error, undefined, `${method}: ${JSON.stringify(answer.error)}`);

    return answer.result;
}
/** An index run started from the app, to its end: {started, finished}. */
async function indexRun(app, params = {}) {
    const since = app.notes.length;
    const started = await ok(app, 'index.run', params);
    assert.equal(started.started, true, JSON.stringify(started));
    const finished = await app.note('index.finished', (m) => m.params.run.pid === started.run.pid, since);

    return { started, finished: finished.params.run };
}

function world(name) {
    const root = join(temp, name);

    return { root, home: join(root, 'kp'), claude: join(root, 'claude') };
}

test('search as the person types, the list of sessions, and a long session in parts, with no secret anywhere', { timeout: 120_000 }, async () => {
    const w = world('search');
    const shop = repository(join(w.root, 'shop'));
    // A long session: 300 prompts, each followed by a run of six tool turns (three calls and their results).
    claudeSession(w.claude, 'long', {
        cwd: shop, at: T0, title: `Package mirror with ${SECRET}`,
        steps: Array.from({ length: 300 }, (_, i) => ({
            prompt: i === 7 ? `Use the token ${SECRET} for the mirror` : `Step ${i + 1}: configure the package mirror`,
            reads: ['composer.json', 'auth.json', 'deploy.sh'], say: `Mirror step ${i + 1} done.`,
        })),
    });
    claudeSession(w.claude, 'mail', {
        cwd: shop, at: T0 + 30 * 24 * H,
        steps: [
            { prompt: 'Настрой отправку почты через Cloudflare', writes: ['mail/worker.js'] },
            { prompt: 'Выпустили сертификаты для домена почты, проверь их', reads: ['mail/certs.txt'], say: 'Сертификаты на месте.' },
        ],
    });
    const app = start(w);
    try {
        const { finished } = await indexRun(app);
        assert.equal(finished.status, 'done');
        assert.equal(finished.indexed, 2);

        // Search: another form of the word, Russian, and the turn it is in.
        const found = await ok(app, 'search.query', { query: 'сертификат' });
        assert.equal(found.status, 'found');
        const hit = found.tasks[0].matched_sessions[0];
        assert.equal(hit.session_id, 'mail');
        assert.equal(found.tasks[0].project.name, 'shop');
        const there = await ok(app, 'sessions.turns', { id: 'mail', cursor: hit.excerpt.cursor, limit: 1 });
        assert.match(there.turns.find((t) => t.cursor === hit.excerpt.cursor).text.toLowerCase(), /сертификат/, 'the excerpt names the turn the words are in');
        // As the person types: every prefix is answered, in its own time.
        for (const prefix of ['m', 'mi', 'mir', 'mirr', 'mirro', 'mirror']) {
            const typed = await ok(app, 'search.query', { query: prefix, project: found.tasks[0].project.key });
            assert.equal(typeof typed.ms, 'number');
        }
        assert.equal((await ok(app, 'search.query', { query: 'mirror' })).tasks[0].matched_sessions[0].session_id, 'long');
        assert.equal((await app.send('search.query', { query: 'x', project: 'no-such-project' })).error.code, -32602);

        // The list: every session, newest first, titled by the agent or by the first prompt.
        const list = await ok(app, 'sessions.list');
        assert.deepEqual([list.total, list.sessions.map((s) => s.id)], [2, ['mail', 'long']]);
        assert.equal(list.sessions[0].title_from, 'prompt');
        assert.equal(list.sessions[0].title, 'Настрой отправку почты через Cloudflare');
        assert.equal(list.sessions[1].title_from, 'agent');
        assert.match(list.sessions[1].title, /^Package mirror with \[REDACTED:/, "the agent's name for a session is checked for secrets like its text");
        assert.deepEqual((await ok(app, 'sessions.list', { since: '2026-10-15' })).sessions.map((s) => s.id), ['mail']);
        assert.equal((await ok(app, 'sessions.list', { agent: 'codex' })).total, 0);

        // One session: its head, then its turns in parts, never all at once and never cutting a run of tool turns.
        const head = await ok(app, 'sessions.get', { id: 'long' });
        assert.equal(head.stats.prompts, 300);
        assert.equal(head.prompts.length, 300);
        assert.equal(head.prompts[1].text, 'Step 2: configure the package mirror');
        assert.ok(head.redacted.values >= 2, 'the viewer can say how many values were replaced');
        const all = [];
        const parts = [];
        for (let cursor = 0; cursor !== null;) {
            const part = await ok(app, 'sessions.turns', { id: 'long', cursor, limit: 50 });
            assert.equal(part.from, cursor);
            parts.push(part);
            all.push(...part.turns);
            cursor = part.next_cursor;
        }
        assert.equal(all.length, head.total);
        assert.deepEqual(all.map((t) => t.cursor), [...Array(head.total).keys()], 'the parts hold every turn once, in order');
        assert.ok(parts.length > 1 && parts.every((p) => p.turns.length < head.total), 'no part is the whole session');
        for (const p of parts.slice(1)) assert.ok(!(all[p.from - 1].role === 'tool' && all[p.from].role === 'tool'), `the part at ${p.from} starts after a run of tool turns, not inside one`);
        assert.deepEqual(all.filter((t) => t.prompt).map((t) => t.prompt), Array.from({ length: 300 }, (_, i) => i + 1), "the prompts' numbers run on across parts");
        assert.ok(all.some((t) => t.call === 'Read') && all.some((t) => t.reply), 'turns as the viewer reads them: calls and their results');
        const last = parts.at(-1);
        const above = await ok(app, 'sessions.turns', { id: 'long', before: last.from, limit: 10 });
        assert.equal(above.to, last.from, 'before gives the part right above');
        // A cursor inside a run of tool turns is moved back to the run's start.
        const inside = all.findIndex((t, i) => i > 0 && t.role === 'tool' && all[i - 1].role === 'tool');
        assert.ok((await ok(app, 'sessions.turns', { id: 'long', cursor: inside, limit: 5 })).from < inside);
        assert.equal((await app.send('sessions.get', { id: 'nope' })).error.code, -32002);

        assert.ok(!app.lines.some((line) => line.includes(SECRET)), 'no answer holds the secret');
    } finally {
        assert.equal(await app.close(), 0, app.stderr());
    }
});

test('a doubtful task is the person\'s: their answer moves the session, outlives a rebuild, and can be taken back', { timeout: 120_000 }, async () => {
    const w = world('doubts');
    const blog = repository(join(w.root, 'blog'));
    // Two files of four in common, an hour apart: between the grouping's thresholds.
    claudeSession(w.claude, 'b1', { cwd: blog, at: T0, steps: [{ prompt: 'Add the comments form', writes: ['a.php', 'b.php', 'c.php'] }] });
    claudeSession(w.claude, 'b2', { cwd: blog, at: T0 + H, steps: [{ prompt: 'Comments need a captcha', writes: ['a.php', 'b.php', 'd.php'] }] });
    const app = start(w);
    const agent = start(w, { agent: { CLAUDECODE: '1' } });
    try {
        await indexRun(app);
        const doubts = await ok(app, 'tasks.doubts');
        assert.equal(doubts.total, 1);
        const [doubt] = doubts.doubts;
        assert.deepEqual([doubt.session.id, doubt.task.id, doubt.candidate.id], ['b2', 't-b2', 't-b1']);
        assert.ok(doubt.score >= 0.3 && doubt.score < 0.6, String(doubt.score));
        assert.deepEqual(doubt.candidate.recent.map((s) => s.id), ['b1']);

        // An agent's shell reads the doubts, and cannot answer them.
        assert.equal((await ok(agent, 'tasks.doubts')).total, 1);
        assert.equal((await agent.send('tasks.decide', { session: 'b2', task: 't-b1', same: true })).error.code, -32001);
        assert.equal((await app.send('tasks.decide', { session: 'b2', task: 't-b2', same: true })).error.data.why, 'not_asked');

        const yes = await ok(app, 'tasks.decide', { session: 'b2', task: 't-b1', same: true });
        assert.deepEqual([yes.session.task.id, yes.session.task_link, yes.regrouped, yes.task.sessions], ['t-b1', 'person', true, 2]);
        assert.equal((await ok(app, 'tasks.doubts')).total, 0);
        assert.deepEqual((await ok(app, 'tasks.get', { id: 't-b1' })).sessions.map((s) => s.id).sort(), ['b1', 'b2']);

        // The index built again from the agents' files: the person's answer is not in them, and stays.
        const { finished } = await indexRun(app, { rebuild: true });
        assert.deepEqual([finished.status, finished.rebuild, finished.indexed], ['done', true, 2]);
        const again = (await ok(app, 'sessions.list', { task: 't-b1' })).sessions.find((s) => s.id === 'b2');
        assert.equal(again?.task_link, 'person');

        // Taken back: the session is its own task again, and the same question is not asked again.
        const no = await ok(app, 'tasks.decide', { session: 'b2', task: 't-b1', same: false });
        assert.equal(no.session.task.id, 't-b2');
        assert.equal(no.session.doubt, null);
        await indexRun(app, { rebuild: true });
        assert.equal((await ok(app, 'tasks.doubts')).total, 0);
        assert.equal((await ok(app, 'tasks.list')).total, 2);
    } finally {
        await agent.close();
        assert.equal(await app.close(), 0, app.stderr());
    }
});

test('the person takes their answer back: all is as before they answered, after a rebuild too; nothing to take back is said so', { timeout: 120_000 }, async () => {
    const w = world('withdraw');
    const blog = repository(join(w.root, 'blog'));
    claudeSession(w.claude, 'w1', { cwd: blog, at: T0, steps: [{ prompt: 'Add the comments form', writes: ['a.php', 'b.php', 'c.php'] }] });
    claudeSession(w.claude, 'w2', { cwd: blog, at: T0 + H, steps: [{ prompt: 'Comments need a captcha', writes: ['a.php', 'b.php', 'd.php'] }] });
    const app = start(w);
    const agent = start(w, { agent: { CLAUDECODE: '1' } });
    // What the Tasks screen shows of the doubt: the list, both tasks with their doubts and counts, the status's count.
    const seen = async () => {
        const tasks = {};
        for (const t of (await ok(app, 'tasks.list')).tasks) {
            const got = await ok(app, 'tasks.get', { id: t.id });
            tasks[t.id] = { doubts: t.doubts, sessions: got.sessions.map((s) => [s.id, s.task_link]), asked: got.doubts.map((d) => [d.session.id, d.candidate?.id]) };
        }
        return { doubts: (await ok(app, 'tasks.doubts')).doubts.map((d) => [d.session.id, d.task?.id, d.candidate?.id, d.score]), tasks, status: (await ok(app, 'index.status')).doubts };
    };
    try {
        await indexRun(app);
        const before = await seen();
        assert.equal(before.doubts.length, 1, JSON.stringify(before));
        const [[session, , candidate]] = before.doubts;

        assert.equal((await app.send('tasks.withdraw', { session, task: candidate })).error.data.why, 'not_answered', 'nothing to take back');
        for (const same of [true, false]) {
            await ok(app, 'tasks.decide', { session, task: candidate, same });
            assert.notDeepEqual(await seen(), before, `the answer ${same} changed the grouping`);
            assert.equal((await agent.send('tasks.withdraw', { session, task: candidate })).error.code, -32001, "an agent's shell cannot take it back");
            const back = await ok(app, 'tasks.withdraw', { session, task: candidate });
            assert.equal(back.regrouped, true);
            assert.deepEqual(await seen(), before, `the answer ${same} taken back`);
            assert.equal((await app.send('tasks.withdraw', { session, task: candidate })).error.data.why, 'not_answered', 'taken back once');
        }

        // Taken back, then the index built again: the answer does not come back.
        await ok(app, 'tasks.decide', { session, task: candidate, same: true });
        await ok(app, 'tasks.withdraw', { session, task: candidate });
        const { finished } = await indexRun(app, { rebuild: true });
        assert.deepEqual([finished.status, finished.rebuild], ['done', true]);
        assert.deepEqual(await seen(), before);
    } finally {
        await agent.close();
        assert.equal(await app.close(), 0, app.stderr());
    }
});

test('on a computer where nothing ran yet: switched on, counted, built from the app while it answers, read again for nothing', { timeout: 120_000 }, async () => {
    // The terminal's switch makes KeepPlain's folder when it is not there yet.
    const fresh = join(temp, 'never', 'kp');
    const cli = spawnSync(process.execPath, [KEEPPLAIN, 'index', 'on', '--json'], { encoding: 'utf8', env: { ...process.env, KEEPPLAIN_HOME: fresh, KEEPPLAIN_NO_UPDATE_CHECK: '1' } });
    assert.equal(cli.status, 0, cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout.trim().split('\n').pop()), { enabled: true });

    const w = world('first');
    const shop = repository(join(w.root, 'shop'));
    claudeSession(w.claude, 'only', { cwd: shop, at: T0, steps: [{ prompt: 'Write the README', writes: ['README.md'] }] });
    const app = start(w);
    const agent = start(w, { agent: { CODEX_THREAD_ID: 'thread-1' } });
    try {
        const status = await ok(app, 'index.status');
        assert.deepEqual([status.built, status.enabled, status.sessions, status.run, status.waiting], [false, false, 0, null, null]);
        assert.equal((await app.send('sessions.list')).error.code, -32005, 'no index yet: said so, not an empty list');
        assert.equal(existsSync(w.home), false);

        assert.equal((await agent.send('index.enable', { on: true })).error.code, -32001);
        assert.deepEqual(await ok(app, 'index.enable', { on: true }), { enabled: true });
        assert.equal((await app.note('index.refreshed')).params.ok, true);
        assert.equal((await ok(app, 'index.status')).enabled, true);

        assert.deepEqual(await ok(app, 'index.count'), { started: true });
        const counted = (await app.note('index.counted')).params.count;
        assert.deepEqual([counted.found, counted.indexed, counted.waiting, counted.new], [1, 0, 1, 1]);
        assert.equal((await ok(app, 'index.status')).waiting.waiting, 1);

        // The run answers at once and goes on in a process of its own; the server answers meanwhile.
        const since = app.notes.length;
        const run = await ok(app, 'index.run');
        assert.deepEqual([run.started, run.run.status], [true, 'starting']);
        const meanwhile = await ok(app, 'index.status');
        assert.ok(['starting', 'listing', 'running', 'done'].includes(meanwhile.run.status), meanwhile.run.status);
        const finished = (await app.note('index.finished', (m) => m.params.run.pid === run.run.pid, since)).params.run;
        assert.deepEqual([finished.status, finished.total, finished.indexed, finished.failed], ['done', 1, 1, 0]);
        const after = await ok(app, 'index.status');
        assert.deepEqual([after.built, after.sessions, after.tasks, after.waiting], [true, 1, 1, null], 'what was counted before the run is not what waits after it');
        assert.equal((await ok(app, 'sessions.list')).sessions[0].id, 'only');

        const { finished: twice } = await indexRun(app);
        assert.deepEqual([twice.total, twice.indexed], [1, 0], 'nothing changed: nothing read again');
    } finally {
        await agent.close();
        assert.equal(await app.close(), 0, app.stderr());
    }
});
