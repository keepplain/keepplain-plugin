// The area of a record (memory-scope part 2, decided 03.12.2026): "always", the whole project, given at every start, or
// a part of it, {label, keywords, paths}, named at the start and given in full when the work reaches it. The agent must
// choose (remember refuses without when); the person alone changes it (serve memory.triggers, memory.accept with
// triggers, keepplain memory area), and the history keeps each change; search_my_work's knowledge gives a part's record
// only when the search is about it; a decision is not offered for the archive for want of use.
// Real sqlite, real git. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { projectOf } from '../../scripts/lib/git.mjs';
import { PrivacyScan } from '../../scripts/lib/privacy.mjs';
import { callRecord, RECORDS } from '../../scripts/local/mcp.mjs';
import { main as memoryMain } from '../../scripts/local/memory-cli.mjs';
import { memoryAtPrompt, memoryAtStart } from '../../scripts/local/memory-hooks.mjs';
import { staleActive } from '../../scripts/local/memory-lifecycle.mjs';
import { confirm, getMemory, ingestSiteRules, knowledge, POINTER_TOKENS, pointerLine, tokensOf } from '../../scripts/local/memory-records.mjs';
import { memoryPath, openMemory, projectKeys } from '../../scripts/local/memory-store.mjs';
import { search } from '../../scripts/local/memory.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-area-'));
const home = join(temp, 'kp');
const repo = join(temp, 'shop');
const saved = {};
const DAY = 86_400_000;
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** The Send screen of the fixture: one decision about one part of the project. */
const SEND = { label: 'Send screen', keywords: ['send', 'draft', 'отправка', 'черновик'], paths: ['resources/js/compose'] };

let db;
let project;
const keys = () => projectKeys(db, project);
/** remember as an agent's MCP server runs it in the repository: {isError, text, answer}. */
async function remember(args) {
    const r = await callRecord(home, 'remember', { kind: 'decision', reason: 'The person said so.', quote: 'так и решили', ...args }, { cwd: repo });
    return { isError: r.isError, text: r.content[0].text, answer: r.structuredContent };
}
/** A record in force with $when: proposed through MCP, confirmed in a terminal. */
async function inForce(session, text, when, kind = 'decision') {
    const made = await remember({ session_id: session, text, when, kind });
    assert.equal(made.isError, false, made.text);
    const done = confirm(db, made.answer.id, { way: 'cli' });
    assert.equal(done.ok, true, JSON.stringify(done));
    return made.answer.id;
}
async function printed(run) {
    const lines = [];
    const log = console.log;
    console.log = (line) => lines.push(String(line));
    try {
        await run();
    } finally {
        console.log = log;
    }
    return lines.join('\n');
}

before(async () => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    mkdirSync(join(repo, 'resources', 'js', 'compose'), { recursive: true });
    writeFileSync(join(repo, 'resources', 'js', 'compose', 'SpacePanel.vue'), '<template></template>\n');
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { stdio: 'ignore' });
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'start');
    project = projectOf(repo);
    db = await openMemory(memoryPath(home));
});
after(() => {
    db?.close();
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    try {
        rmSync(temp, { recursive: true, force: true });
    } catch {
        // Windows keeps the memory file busy a moment after close; the temp dir goes with the next sweep.
    }
});

test('remember: the agent must choose the area; "always" is the whole project, a part is kept with its name', { timeout: 60_000 }, async () => {
    const before = db.query('select count(*) as n from memories').get().n;
    // No when: refused, saying what each choice is for; nothing written.
    const none = await remember({ session_id: 'area-1', text: 'Drafts on the Send screen go to the team of the repository.' });
    assert.equal(none.isError, true);
    assert.match(none.text, /when is required: "always" or \{label, keywords, paths\}/);
    assert.match(none.text, /how to run the tests/);
    assert.match(none.text, /one screen, function or file is a part of the project/);
    assert.match(none.text, /in English and in the language the person writes in/);
    // A part without its name, or with neither words nor paths: refused too.
    assert.match((await remember({ session_id: 'area-1', text: 'Drafts on the Send screen go to the team.', when: { keywords: ['send', 'draft'] } })).text, /when\.label is the part's short name/);
    assert.match((await remember({ session_id: 'area-1', text: 'Drafts on the Send screen go to the team.', when: { label: 'Send screen' } })).text, /needs its words \(when\.keywords\) or its files or folders \(when\.paths\)/);
    assert.match((await remember({ session_id: 'area-1', text: 'Drafts on the Send screen go to the team.', when: 'sometimes' })).text, /when is "always" \(the whole project\) or \{label, keywords, paths\}/);
    assert.equal(db.query('select count(*) as n from memories').get().n, before, 'nothing was recorded');

    const always = await remember({ session_id: 'area-2', kind: 'procedure', text: 'Tests of this project run in Docker only.', when: 'always' });
    assert.equal(always.isError, false, always.text);
    assert.equal(getMemory(db, always.answer.id).triggers, null, 'the whole project: no triggers, as the records before it');
    const part = await remember({ session_id: 'area-3', text: 'Drafts on the Send screen go to the team of the repository.', when: { ...SEND, paths: ['resources\\js\\compose'] } });
    assert.equal(part.isError, false, part.text);
    assert.deepEqual(getMemory(db, part.answer.id).triggers, SEND, 'the name, words and paths kept, the path with forward slashes');

    // The tool says so to the agent: the schema takes "always" or the part, and the words go in both languages.
    const tool = RECORDS.find((t) => t.name === 'remember');
    assert.deepEqual(tool.inputSchema.properties.when.anyOf.map((s) => s.type), ['string', 'object']);
    assert.deepEqual(tool.inputSchema.properties.when.anyOf[0].enum, ['always']);
    assert.match(tool.description(false), /keywords the topic's words in English and in the language the person writes in/);
});

test('remember lists every record in force with its area, so a contradiction across parts is seen', { timeout: 60_000 }, async () => {
    const whole = await inForce('area-4', 'Answers in this project are in Russian.', 'always', 'preference');
    const send = await inForce('area-5', 'The Send screen keeps the draft until the person sends it.', SEND);
    const next = await remember({ session_id: 'area-6', text: 'Sign-in uses the device flow of the site.', when: { label: 'Sign-in', keywords: ['login', 'вход'] } });
    assert.equal(next.isError, false, next.text);
    const listed = new Map(next.answer.active_records.map((m) => [m.id, m.area]));
    assert.equal(listed.get(whole), 'always');
    assert.equal(listed.get(send), 'Send screen', 'a part\'s record is listed too, by its name');
    assert.match(next.answer.notice, /each with its area/);
});

test('start: the whole project as before, a part\'s records only named in one line; in full when the work reaches them', { timeout: 60_000 }, async () => {
    const send = db.query("select id from memories where text like 'The Send screen keeps%'").get().id;
    const started = await memoryAtStart({ agent: 'claude-code', session: 'area-start-1', cwd: repo, tools: true, home });
    assert.match(started.context, /Answers in this project are in Russian\./, 'the whole project\'s record in full');
    assert.ok(!started.context.includes('keeps the draft until'), 'a part\'s record is not given at the start');
    assert.match(started.context, new RegExp(`records about parts of this project, given in full when the work reaches them.*get_memory N reads one now: .*#${send} Send screen`));
    assert.equal(db.query("select count(*) as n from memory_feeds where session = 'area-start-1' and memory = ? and event = 'fed'").get(send).n, 0);

    const prompt = (session, text) => memoryAtPrompt({ agent: 'claude-code', session, cwd: repo, prompt: text, home });
    // One word of the topic is not enough: a common word must not bring it.
    assert.equal(await prompt('area-start-2', 'send me the logs'), null);
    // Two of its words, in the person's language.
    assert.match(await prompt('area-start-3', 'почему черновик не уходит на отправку?'), /keeps the draft until/);
    // One path of the area named in the prompt is enough, and a folder covers the files under it.
    assert.match(await prompt('area-start-4', 'look at resources/js/compose/SpacePanel.vue'), /keeps the draft until/);
    assert.match(await prompt('area-start-5', 'F:\\shop\\resources\\js\\compose\\SpacePanel.vue падает'), /keeps the draft until/);
    // A path that only begins with the folder's name is another place.
    assert.equal(await prompt('area-start-6', 'see resources/js/composer.js'), null);
});

test('the pointer line stays within about 150 tokens, the parts used last first, the rest counted', { timeout: 60_000 }, async () => {
    const ids = [];
    for (let i = 0; i < 30; i++) {
        const made = db.query(`insert into memories (kind, scope, project, text, triggers, status, source, text_key, version, confirmed_version, confirmed_by, confirmed_at, created_at, updated_at)
            values ('fact', 'project', ?, ?, ?, 'active', 'person', ?, 1, 1, 'cli', ?, ?, ?) returning id`)
            .get(project.key, `Part ${i} works its own way.`, JSON.stringify({ label: `Screen number ${i} of the shop`, keywords: [`word${i}`], paths: [] }), `part-${i}`, 1000 + i, 1000 + i, 1000 + i);
        ids.push(made.id);
    }
    // The oldest part matched a prompt lately: it comes first.
    db.query("insert into memory_feeds (session, memory, version, event, at) values ('area-ptr', ?, 1, 'matched', ?)").run(ids[0], Date.now());
    const line = pointerLine(db, keys());
    assert.ok(tokensOf(line) <= POINTER_TOKENS, `${tokensOf(line)} tokens: ${line}`);
    assert.match(line, new RegExp(`now: #${ids[0]} Screen number 0 of the shop · `), line);
    const all = db.query("select count(*) as n from memories where status = 'active' and triggers is not null and source != 'site'").get().n;
    const named = line.match(/#\d+ /g).length;
    assert.ok(named < all, 'not all of them fit');
    assert.ok(line.endsWith(` · and ${all - named} more.`), `what did not fit is counted: ${line}`);
    db.query('delete from memory_feeds where session = ?').run('area-ptr');
    db.query(`delete from memories where text like 'Part % works its own way.'`).run();
});

test('search_my_work knowledge: a part\'s record only when the query or the paths are about it', { timeout: 60_000 }, async () => {
    const send = db.query("select id from memories where text like 'The Send screen keeps%'").get().id;
    const whole = db.query("select id from memories where text = 'Answers in this project are in Russian.'").get().id;
    const ids = (about) => knowledge(db, keys(), [], repo, about).map((m) => m.id);
    assert.ok(ids({ query: 'deploy settings' }).includes(whole), 'the whole project always');
    assert.ok(!ids({ query: 'deploy settings' }).includes(send));
    assert.ok(ids({ query: 'черновик' }).includes(send), 'one word of the area is enough: a search is asked on purpose');
    assert.ok(ids({ query: 'screen' }).includes(send), 'the name counts as its words');
    assert.ok(ids({ query: '', paths: ['resources/js/compose/SpacePanel.vue'] }).includes(send), 'a path of the search under its folder');
    assert.ok(!ids({ query: '', paths: ['resources/js/composer.js'] }).includes(send));

    // As search_my_work runs it: the query and the paths reach the section.
    const index = (await openStore(dbPath(home))).db;
    try {
        const section = (args) => (search(index, { scope: 'all', ...args }, { memory: db, cwd: repo }).knowledge ?? []).map((m) => m.id);
        assert.ok(section({ query: 'deploy settings' }).includes(whole));
        assert.ok(!section({ query: 'deploy settings' }).includes(send));
        assert.ok(section({ query: 'где черновик' }).includes(send));
        assert.ok(section({ paths: ['resources/js/compose/SpacePanel.vue'] }).includes(send));
    } finally {
        index.close();
    }
});

test('a decision is not offered for the archive for want of use; another record of a part still is', { timeout: 60_000 }, async () => {
    const old = Date.now() - 60 * DAY;
    const fact = await inForce('area-7', 'The compose panel is a Vue component.', { label: 'Compose panel', keywords: ['compose', 'panel'] }, 'fact');
    const send = db.query("select id from memories where text like 'The Send screen keeps%'").get().id;
    db.query('update memories set confirmed_at = ? where id in (?, ?)').run(old, fact, send);
    // Neither matched nor opened since: by activity both have earned the offer, and only the kind tells them apart.
    db.query("delete from memory_feeds where memory in (?, ?) and event in ('matched', 'opened')").run(fact, send);
    // An index where the project had many sessions since.
    const index = (await openStore(dbPath(join(temp, 'idx-stale')))).db;
    try {
        const insert = index.query('insert into sessions (id, agent, path, cwd, project, started_at, ended_at, source_mtime, source_size, indexed_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (let i = 0; i < 12; i++) {
            const at = Date.now() - (i + 1) * DAY;
            insert.run(`old-${i}`, 'claude-code', `p-${i}`, repo, project.key, at, at, at, 0, at);
        }
        const stale = staleActive(db, index, { keys: keys() }).map((s) => s.id);
        assert.ok(stale.includes(fact), 'a fact of a part left unused is offered');
        assert.ok(!stale.includes(send), 'a decision is not');
    } finally {
        index.close();
    }
});

/** `keepplain serve --stdio` as the app starts it, or with $agent's variables as an agent's shell would. */
function start(agent = null) {
    const env = { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'CURSOR_AGENT', 'CURSOR_TRACE_ID']) delete env[name];
    Object.assign(env, agent ?? {});
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const waiting = [];
    createInterface({ input: child.stdout }).on('line', (line) => {
        const message = JSON.parse(line);
        if (message.id === undefined && message.method) return;
        waiting.shift()?.(message);
    });
    let next = 1;

    return {
        send: (method, params) => new Promise((resolve) => {
            waiting.push(resolve);
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: next++, method, params })}\n`);
        }),
        close: async () => {
            child.stdin.end();
            await once(child, 'exit');
        },
    };
}

test('serve: the person sets the area, alone, and narrows a candidate as they accept it; the history keeps each change', { timeout: 90_000 }, async () => {
    const send = db.query("select id from memories where text like 'The Send screen keeps%'").get().id;
    const app = start();
    try {
        const narrowed = (await app.send('memory.triggers', { id: send, triggers: null })).result;
        assert.equal(narrowed.record.triggers, null, 'widened to the whole project');
        const back = (await app.send('memory.triggers', { id: send, triggers: { label: 'Send screen', keywords: ['send', 'отправка'], paths: ['resources/js/compose/'] } })).result;
        assert.deepEqual(back.record.triggers, { label: 'Send screen', keywords: ['send', 'отправка'], paths: ['resources/js/compose/'] });
        const steps = (await app.send('memory.get', { id: send })).result.history.filter((e) => e.event === 'area');
        assert.deepEqual(steps.map((e) => [e.by, e.way]), [['person', 'app'], ['person', 'app']]);
        assert.match(steps[0].note, /^always; was: Send screen \(keywords: send, draft, отправка, черновик; paths: resources\/js\/compose\)$/);
        assert.match(steps[1].note, /^Send screen \(keywords: send, отправка; paths: resources\/js\/compose\/\); was: always$/);
        assert.equal((await app.send('memory.triggers', { id: send, triggers: back.record.triggers })).error.data.why, 'unchanged');
        assert.equal((await app.send('memory.triggers', { id: send, triggers: { keywords: ['send'] } })).error.code, -32602);
        assert.equal((await app.send('memory.triggers', { id: send, triggers: 'always' })).error.code, -32602, 'the contract: null or the part');
        assert.equal((await app.send('memory.triggers', { id: send })).error.code, -32602, 'triggers is named, null included');

        // The site's rules come with their area.
        ingestSiteRules(db, [{ id: 'site-area-1', version: 'v1', scope: 'stack', stack: 'php', line: 'Run composer audit before a release.', keywords: ['composer'] }]);
        const site = db.query("select id from memories where site_id = 'site-area-1'").get().id;
        assert.equal((await app.send('memory.triggers', { id: site, triggers: null })).error.data.why, 'site');

        // Accept with an area: narrowed and confirmed in one step; a text changed since changes neither.
        const candidate = await remember({ session_id: 'area-8', text: 'Drafts of the Send screen are saved every ten seconds.', when: 'always' });
        const stale = await app.send('memory.accept', { id: candidate.answer.id, version: 2, triggers: SEND });
        assert.equal(stale.error.code, -32003);
        assert.equal(getMemory(db, candidate.answer.id).triggers, null, 'not narrowed by an accept that was refused');
        const kept = (await app.send('memory.accept', { id: candidate.answer.id, version: 1, triggers: SEND })).result;
        assert.deepEqual([kept.record.status, kept.record.triggers], ['active', SEND]);
        assert.deepEqual(getMemory(db, candidate.answer.id).history.map((e) => e.event), ['proposed', 'area', 'confirmed']);
    } finally {
        await app.close();
    }
    // An agent's shell is refused: only the person changes the area.
    const shell = start({ CLAUDECODE: '1' });
    try {
        assert.equal((await shell.send('memory.triggers', { id: send, triggers: null })).error.code, -32001);
        assert.notEqual(getMemory(db, send).triggers, null);
    } finally {
        await shell.close();
    }
});

test('keepplain memory area: the person sets it in a terminal; an agent\'s pipe is refused', { timeout: 60_000 }, async () => {
    const id = db.query("select id from memories where text like 'The compose panel%'").get().id;
    const opts = { home, cwd: repo };
    await assert.rejects(memoryMain(['area', String(id), '--always'], { ...opts, interactive: false }), /in a terminal/);
    assert.notEqual(getMemory(db, id).triggers, null);
    const said = await printed(() => memoryMain(['area', String(id), '--always'], { ...opts, interactive: true, env: { CLAUDECODE: '1' } }));
    assert.match(said, /given to every session of its project/);
    assert.equal(getMemory(db, id).triggers, null);
    await printed(() => memoryMain(['area', String(id), '--label', 'Compose panel', '--keywords', 'compose, панель', '--paths', 'resources/js/compose'], { ...opts, interactive: true }));
    assert.deepEqual(getMemory(db, id).triggers, { label: 'Compose panel', keywords: ['compose', 'панель'], paths: ['resources/js/compose'] });
    const steps = getMemory(db, id).history.filter((e) => e.event === 'area');
    assert.deepEqual(steps.map((e) => [e.by, e.way]), [['person', 'cli'], ['person', 'cli']]);
    assert.match(steps[0].note, /; environment: CLAUDECODE$/);
    await assert.rejects(memoryMain(['area', String(id), '--keywords', 'compose'], { ...opts, interactive: true }), /--label is the part's short name/);
    await assert.rejects(memoryMain(['area', String(id), '--always', '--label', 'X'], { ...opts, interactive: true }), /Use: keepplain memory area/);
});
