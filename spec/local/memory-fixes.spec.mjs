// What the check of the memory on 28.11.2026 found (F:\Temp\keepplain-l3\full-check\memory-agents.md), as the agent
// and the person meet it: a git that does not answer neither takes the records from a session's start nor writes a
// project's key under another's; an agent changes only its own candidate, and a new text comes with the person's
// words for it; a repeated record counts only where it was given, as the agent's word; a session id copied with the
// dot after it is not taken; the person's "no" on a task beats an agent's link, and a link names a session that is;
// the person edits a record's text, and undoes an accept back to the inbox. Real sqlite, real git, the hook and the
// app's process run as they are run. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { projectOf } from '../../scripts/lib/git.mjs';
import { PrivacyScan } from '../../scripts/lib/privacy.mjs';
import { HOOK_GIT_MS } from '../../scripts/lib/hooks.mjs';
import { callMemory, callRecord } from '../../scripts/local/mcp.mjs';
import { confirm, feed, getMemory, remember } from '../../scripts/local/memory-records.mjs';
import { captureMainBranch } from '../../scripts/local/memory-lifecycle.mjs';
import { memoryPath, openMemory, projectKeys } from '../../scripts/local/memory-store.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';
import { chooseTask, groupTasks, taskChoices } from '../../scripts/local/tasks.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'kp-fixes-'));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const slow = { bin: join(temp, 'slow-git'), flag: join(temp, 'slow.flag'), log: join(temp, 'slow-git.log') };
const saved = {};
const newScan = () => new PrivacyScan();
const APP_REMOVES = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID', 'ELECTRON_RUN_AS_NODE'];
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function repository(dir, files = {}, origin = null) {
    mkdirSync(join(dir, 'src', 'deep'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' });
    for (const [name, body] of Object.entries({ ...files, 'src/deep/x.txt': 'x\n' })) writeFileSync(join(dir, name), body);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'start');
    if (origin) git(dir, 'remote', 'add', 'origin', origin);
    return dir;
}

/**
 * A git first in PATH that, while the flag file is there, notes that it was started (a line in slow.log) and waits 6 s
 * before it does anything: git busy past any timeout.
 */
function slowGit() {
    mkdirSync(slow.bin, { recursive: true });
    const real = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).split(/\r?\n/).find(Boolean).trim();
    if (process.platform === 'win32') {
        const shim = join(temp, 'slow-git.mjs');
        writeFileSync(shim, [
            "import { appendFileSync, existsSync } from 'node:fs';",
            "import { spawnSync } from 'node:child_process';",
            `if (existsSync(${JSON.stringify(slow.flag)})) { appendFileSync(${JSON.stringify(slow.log)}, 'started\\n'); Bun.sleepSync(6000); }`,
            `process.exit(spawnSync(${JSON.stringify(real)}, process.argv.slice(2), { stdio: 'inherit' }).status ?? 1);`,
        ].join('\n'));
        execFileSync(process.execPath, ['build', '--compile', shim, '--outfile', join(slow.bin, 'git.exe')], { stdio: 'ignore' });
    } else {
        writeFileSync(join(slow.bin, 'git'), `#!/bin/sh\nif [ -e '${slow.flag}' ]; then echo started >> '${slow.log}'; sleep 6; fi\nexec '${real}' "$@"\n`);
        chmodSync(join(slow.bin, 'git'), 0o755);
    }
}
const slowEnv = () => {
    const path = `${slow.bin}${delimiter}${process.env.PATH ?? process.env.Path ?? ''}`;
    return { PATH: path, ...(process.platform === 'win32' ? { Path: path } : {}) };
};

/**
 * A hook as the laid-out plugin runs it, in the agent's environment: {out, ms, started}. $slowly: git hangs meanwhile,
 * and started is how many git commands the hook began.
 */
function hook(name, cwd, event, { slowly = false } = {}) {
    rmSync(slow.log, { force: true });
    if (slowly) writeFileSync(slow.flag, 'slow');
    const began = performance.now();
    try {
        const r = spawnSync(process.execPath, [KEEPPLAIN, 'hook', 'claude-code', name], { cwd, encoding: 'utf8', input: JSON.stringify({ cwd, ...event }), env: { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_URL: 'http://127.0.0.1:9', KEEPPLAIN_NO_UPDATE_CHECK: '1', ...(slowly ? slowEnv() : {}) } });
        const ms = Math.round(performance.now() - began);
        const started = existsSync(slow.log) ? readFileSync(slow.log, 'utf8').split('\n').filter(Boolean).length : 0;
        return { out: r.stdout.trim() ? JSON.parse(r.stdout) : null, ms, started };
    } finally {
        rmSync(slow.flag, { force: true });
    }
}
/** `keepplain mcp-call` as Pi's tools call it (its own process): the tool's answer, or {error}. */
function mcpCall(tool, args, cwd, { slowly = false } = {}) {
    if (slowly) writeFileSync(slow.flag, 'slow');
    try {
        const r = spawnSync(process.execPath, [KEEPPLAIN, 'mcp-call', tool, `--json=${JSON.stringify(args)}`, '--agent=pi', '--json'], { cwd, encoding: 'utf8', env: { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_URL: 'http://127.0.0.1:9', KEEPPLAIN_NO_UPDATE_CHECK: '1', ...(slowly ? slowEnv() : {}) } });
        const last = r.stdout.trim().split('\n').at(-1) ?? '';
        return last.startsWith('{') ? JSON.parse(last) : { error: r.stderr.trim() || r.stdout.trim() };
    } finally {
        rmSync(slow.flag, { force: true });
    }
}
async function inStore(run) {
    const db = await openMemory(memoryPath(home));
    try {
        return await run(db);
    } finally {
        db.close();
    }
}
async function tool(name, args, cwd) {
    const answer = await callRecord(home, name, args, { cwd });
    return answer.isError ? { error: answer.content[0].text } : answer.structuredContent;
}

let ledger;
let atlas;
before(async () => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    ledger = repository(join(temp, 'ledger'), { 'composer.json': '{}', 'src/rates.php': '<?php\n' }, 'https://example.com/acme/ledger.git');
    atlas = repository(join(temp, 'atlas'), { 'README.md': '# atlas\n' });
    slowGit();
});
after(() => {
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    try {
        rmSync(temp, { recursive: true, force: true });
    } catch {
        // Windows keeps a file busy a moment after close; the temp folder goes with the next sweep.
    }
});

test('a git that hangs takes neither the records nor the time from a session\'s start, and writes no key', { timeout: 120_000 }, async () => {
    // Before: the memory knows ledger (an agent proposed there while git answered), with a record in force on a file of
    // the main branch.
    const fact = await tool('remember', { session_id: 'fix-seed-1', when: 'always', kind: 'fact', text: 'Invoice totals are always rounded up to the cent.', quote: 'всегда вверх' }, ledger);
    const anchored = await tool('remember', { session_id: 'fix-seed-1', when: 'always', kind: 'fact', text: 'Exchange rates are read in src/rates.php.', quote: 'курсы в rates.php', anchors: [{ type: 'file', value: 'src/rates.php', role: 'depends_on' }] }, ledger);
    await inStore((db) => {
        for (const id of [fact.id, anchored.id]) confirm(db, id, { way: 'cli' });
        captureMainBranch(db, anchored.id, ledger);
    });
    const keysBefore = await inStore((db) => db.query('select key, root from project_keys order by key, root').all());

    // From a subfolder of ledger, git hanging: the records come, inside a hook's three seconds, and no key is noted for
    // the subfolder (projectOf gave none: before, it gave the subfolder's path's key and the start gave nothing).
    const answering = hook('session-start', join(ledger, 'src', 'deep'), { session_id: 'fix-plain-1', hook_event_name: 'SessionStart', source: 'startup' });
    const start = hook('session-start', join(ledger, 'src', 'deep'), { session_id: 'fix-slow-1', hook_event_name: 'SessionStart', source: 'startup' }, { slowly: true });
    const context = start.out?.hookSpecificOutput?.additionalContext ?? '';
    assert.match(context, /Invoice totals are always rounded up to the cent\./, 'the records in force are given');
    // The cause, not the clock: with git hanging the hook tried git once (the snapshot's first command, cut at
    // HOOK_GIT_MS) and started none after it; the memory asked git nothing. What that cost is measured against the
    // same start with git answering, here and now, not against a fixed time on whatever else the computer is doing.
    assert.equal(start.started, 1, `the hook started ${start.started} git commands with git hanging`);
    assert.ok(start.ms - answering.ms <= HOOK_GIT_MS + 1000, `git hanging added ${start.ms - answering.ms} ms to a start of ${answering.ms} ms`);
    assert.deepEqual(await inStore((db) => db.query('select key, root from project_keys order by key, root').all()), keysBefore, 'no key was noted');
    // The check of the main branch did not take git's silence for "the file is gone".
    assert.equal((await inStore((db) => getMemory(db, anchored.id))).check, null, 'no false "check" mark');

    // An agent proposes from the subfolder while git hangs: written under ledger's key, the one the memory knows.
    const made = mcpCall('remember', { session_id: 'fix-slow-2', when: 'always', kind: 'fact', text: 'Refunds are booked as negative invoices.', quote: 'отрицательным счётом' }, join(ledger, 'src', 'deep'), { slowly: true });
    assert.ok(made.id, JSON.stringify(made));
    const ledgerKey = projectOf(ledger).key;
    assert.equal(await inStore((db) => db.query('select project from memories where id = ?').get(made.id).project), ledgerKey);

    // A repository the memory never noted (atlas), git hanging: nothing can be given or written as its own; said in a
    // line to the agent and to the person, and remember refuses rather than write under a key that may be another's.
    const blind = hook('session-start', atlas, { session_id: 'fix-slow-3', hook_event_name: 'SessionStart', source: 'startup' }, { slowly: true });
    assert.match(blind.out?.systemMessage ?? '', /git did not answer in time/);
    assert.match(blind.out?.hookSpecificOutput?.additionalContext ?? '', /could not be read at the start of this session/);
    assert.equal(blind.started, 1, `the hook started ${blind.started} git commands with git hanging`);
    assert.ok(blind.ms - answering.ms <= HOOK_GIT_MS + 1000, `git hanging added ${blind.ms - answering.ms} ms to a start of ${answering.ms} ms`);
    const refused = mcpCall('remember', { session_id: 'fix-slow-4', when: 'always', kind: 'fact', text: 'The atlas has no build step.', quote: 'без сборки' }, atlas, { slowly: true });
    assert.match(refused.error ?? '', /git did not answer in time/);
    assert.deepEqual(await inStore((db) => db.query('select key, root from project_keys order by key, root').all()), keysBefore, 'still no key of atlas or a subfolder');
    // With git answering again, atlas is known as itself.
    assert.ok(mcpCall('remember', { session_id: 'fix-slow-4', when: 'always', kind: 'fact', text: 'The atlas has no build step.', quote: 'без сборки' }, atlas).id);
});

test('an agent changes and drops only its own candidate, and a new text comes with the person\'s words for it', { timeout: 60_000 }, async () => {
    const theirs = await tool('remember', { session_id: 'owner-1', when: 'always', kind: 'decision', text: 'Refunds are booked as negative invoices.', reason: 'One ledger table; credit notes were turned down.', quote: 'возвраты проводим отрицательным счётом' }, ledger);
    // Another session, another project: neither a new text nor an archive.
    const rewrite = await tool('revise_memory', { session_id: 'stranger-9', id: theirs.id, text: 'Refunds are booked as credit notes.', quote: 'кредит-нотами', reason: 'I prefer it' }, atlas);
    assert.match(rewrite.error ?? '', /not yours to change: another session proposed it/);
    assert.match((await tool('revise_memory', { session_id: 'stranger-9', id: theirs.id, archive: true, reason: 'not needed' }, atlas)).error ?? '', /not yours to change/);
    const still = await inStore((db) => getMemory(db, theirs.id));
    assert.deepEqual([still.status, still.text, still.version], ['candidate', 'Refunds are booked as negative invoices.', 1]);

    // Its own: the quote of the old text does not stand under a new one. Without the person's words for it, the record
    // has no quote; with them, they take its place, unchecked until the index reads the session again. The old quote
    // is in the history either way.
    const bare = await tool('revise_memory', { session_id: 'owner-1', id: theirs.id, text: 'Refunds are booked as negative invoices of a series.', reason: 'more exact' }, ledger);
    assert.equal(bare.version, 2);
    assert.match(bare.next, /no longer stand under it/);
    const unquoted = await inStore((db) => getMemory(db, theirs.id));
    assert.deepEqual(unquoted.evidence.filter((e) => e.kind === 'source'), []);
    assert.match(unquoted.history.at(-1).note, /quote was: "возвраты проводим отрицательным счётом"/);
    const own = await tool('revise_memory', { session_id: 'owner-1', id: theirs.id, text: 'Refunds are booked as negative invoices of the same series.', quote: 'той же серией', reason: 'more exact' }, ledger);
    assert.equal(own.version, 3);
    const now = await inStore((db) => getMemory(db, theirs.id));
    assert.deepEqual([now.evidence[0].quote, now.evidence[0].quote_state, now.evidence[0].turn], ['той же серией', 'agent_said', null]);

    // A session that continues the one that proposed it (the index links them) is the same conversation.
    const { db: index } = await openStore(dbPath(home));
    index.query("insert into sessions (id, agent, path, source_mtime, source_size, indexed_at, continues) values ('owner-2', 'claude-code', 'x', 1, 1, 1, 'owner-1')").run();
    index.close();
    const later = await tool('revise_memory', { session_id: 'owner-2', id: theirs.id, archive: true, reason: 'the person changed their mind' }, ledger);
    assert.equal(later.archived, true, JSON.stringify(later));
});

test('a repeated record counts only where it was given, as the agent\'s word', { timeout: 60_000 }, async () => {
    const made = await tool('remember', { session_id: 'mark-0', when: 'always', kind: 'fact', text: 'Totals are never shown with more than two decimals.', quote: 'две цифры' }, ledger);
    await inStore((db) => confirm(db, made.id, { way: 'cli' }));
    const stranger = await tool('mark_turn', { session_id: 'mark-1', text: 'Showed three decimals.', memory: made.id }, ledger);
    assert.equal(stranger.counted, false);
    assert.match(stranger.next, /not given to this session/);
    await inStore((db) => feed(db, projectKeys(db, projectOf(ledger)), { session: 'mark-2' }));
    const given = await tool('mark_turn', { session_id: 'mark-2', text: 'Showed three decimals again.', memory: made.id }, ledger);
    assert.equal(given.counted, true);
    const corrected = (await inStore((db) => getMemory(db, made.id))).history.filter((e) => e.event === 'corrected');
    assert.deepEqual(corrected.map((e) => [e.by, e.session_id]), [['agent', 'mark-2']]);
});

test('a session id copied with the dot after it is not taken, and the start gives the id on a line of its own', { timeout: 60_000 }, async () => {
    const dotted = await tool('remember', { session_id: 'dot-session-1.', when: 'always', kind: 'fact', text: 'Dots are not part of ids.', quote: 'точка' }, ledger);
    assert.match(dotted.error ?? '', /ends with "\.": pass the id alone/);
    const start = hook('session-start', ledger, { session_id: 'dot-session-2', hook_event_name: 'SessionStart', source: 'startup' });
    assert.match(start.out.hookSpecificOutput.additionalContext, /\nsession_id=dot-session-2\n/);
});

test('the person\'s "no" on a task beats an agent\'s link, and a link names a session that is', { timeout: 60_000 }, async () => {
    const { db: index } = await openStore(dbPath(home));
    const project = projectOf(ledger).key;
    const now = Date.now();
    const add = (id, at, task = null) => index.query('insert or replace into sessions (id, agent, path, project, started_at, source_mtime, source_size, indexed_at, task) values (?, ?, ?, ?, ?, ?, 1, ?, ?)').run(id, 'claude-code', `${id}.jsonl`, project, at, at, now, task);
    add('task-a1', now - 3 * 86_400_000);
    // Weeks before, past the grouping's window: a task of its own.
    add('task-b1', now - 60 * 86_400_000);
    add('old-1', now - 86_400_000);
    groupTasks(index, undefined, {});
    const taskA = index.query("select task from sessions where id = 'task-a1'").get().task;
    index.close();
    // The person said old-1 is not part of task A.
    await inStore((db) => chooseTask(db, { session: 'old-1', task: taskA, same: false, way: 'app' }));
    const no = await callMemory(home, 'attach_session_to_task', { task_id: taskA, client: 'claude_plugin', session_id: 'old-1' });
    assert.equal(no.isError, true);
    assert.match(no.content[0].text, /person said in the KeepPlain app that this session is not part of this task/);
    // A link made before the answer does not take it there either: the grouping puts the person's answer first.
    const { db: again } = await openStore(dbPath(home));
    again.query('insert or replace into session_links (session, client, task, at) values (?, ?, ?, ?)').run('old-1', 'claude_plugin', taskA, now);
    groupTasks(again, undefined, { choices: await inStore((db) => taskChoices(db)) });
    assert.notEqual(again.query("select task from sessions where id = 'old-1'").get().task, taskA);
    again.close();

    // An id no session has is not attached; one the index does not hold yet but whose file is here (going on now) is.
    const none = await callMemory(home, 'attach_session_to_task', { task_id: taskA, client: 'claude_plugin', session_id: 'no-such-session-42' });
    assert.match(none.content[0].text, /There is no session no-such-session-42 on this computer/);
    mkdirSync(join(claude, 'projects', 'x'), { recursive: true });
    writeFileSync(join(claude, 'projects', 'x', 'running-now-1.jsonl'), '{}\n');
    const running = await callMemory(home, 'attach_session_to_task', { task_id: taskA, client: 'claude_plugin', session_id: 'running-now-1' });
    assert.equal(running.isError, false, running.content[0].text);
    // A session of another task, not going on now, is left where it is grouped.
    const { db: three } = await openStore(dbPath(home));
    const taskB = three.query("select task from sessions where id = 'task-b1'").get().task;
    three.close();
    const moved = await callMemory(home, 'attach_session_to_task', { task_id: taskA, client: 'claude_plugin', session_id: 'task-b1' });
    assert.match(moved.content[0].text, /is not going on now/);
    const { db: four } = await openStore(dbPath(home));
    assert.equal(four.query("select task from sessions where id = 'task-b1'").get().task, taskB);
    four.close();
});

/** `keepplain serve --stdio` as the app starts it, or with $agent's variables: a client of its lines. */
function serve(agent = null) {
    const env = { ...process.env, KEEPPLAIN_HOME: home, KEEPPLAIN_NO_UPDATE_CHECK: '1' };
    for (const name of APP_REMOVES) delete env[name];
    Object.assign(env, agent ?? {});
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const waiting = new Map();
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined) waiting.get(m.id)?.(m);
    });
    let next = 1;
    return {
        send: (method, params) => new Promise((resolve) => {
            const id = next++;
            waiting.set(id, resolve);
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        }),
        close: async () => { child.stdin.end(); await once(child, 'exit'); },
    };
}

test('the person edits a record\'s text in the app, and undoes an accept back to the inbox', { timeout: 120_000 }, async () => {
    const old = await tool('remember', { session_id: 'edit-1', when: 'always', kind: 'fact', text: 'The ledger closes the month on the last day.', quote: 'в последний день' }, ledger);
    await inStore((db) => confirm(db, old.id, { way: 'cli' }));
    const repl = await tool('remember', { session_id: 'edit-2', when: 'always', kind: 'fact', text: 'The ledger closes the month on the first working day.', quote: 'в первый рабочий день', replaces: old.id }, ledger);
    const app = serve();
    try {
        // Edit: at the version shown; the text gets the next version, the history says who and what it was, the
        // quote stays the record's origin, and no agent rewrites the person's text afterwards.
        assert.equal((await app.send('memory.edit', { id: repl.id, version: 9, text: 'x y z' })).error.code, -32003);
        const edited = (await app.send('memory.edit', { id: repl.id, version: 1, text: 'The ledger closes the month on the first working day after it.' })).result.record;
        assert.deepEqual([edited.status, edited.version, edited.quote, edited.quote_state], ['candidate', 2, 'в первый рабочий день', 'agent_said']);
        assert.ok(edited.edited_at);
        // memory.get is a Record too: the same time of the person's edit.
        assert.equal((await app.send('memory.get', { id: repl.id })).result.edited_at, edited.edited_at);
        const last = (await app.send('memory.get', { id: repl.id })).result.history.at(-1);
        assert.deepEqual([last.event, last.by, last.way, last.version, last.note], ['edited', 'person', 'app', 2, 'was: The ledger closes the month on the first working day.']);
        assert.match((await tool('revise_memory', { session_id: 'edit-2', id: repl.id, text: 'Back to the agent text.', quote: 'x' }, ledger)).error ?? '', /the person edited its text/);
        assert.equal((await app.send('memory.edit', { id: repl.id, version: 2, text: 'See https://example.com for it.' })).error.code, -32602, 'the text\'s own checks');

        // Accept, then Undo: the replacement waits again at the same version, the replaced record is in force again;
        // nothing went to the archive.
        const accepted = (await app.send('memory.accept', { id: repl.id, version: 2 })).result;
        assert.equal(accepted.superseded, old.id);
        const undone = (await app.send('memory.unaccept', { id: repl.id })).result;
        assert.deepEqual([undone.record.status, undone.record.version, undone.record.confirmed_by, undone.restored], ['candidate', 2, null, old.id]);
        assert.equal((await app.send('memory.get', { id: old.id })).result.status, 'active');
        assert.ok((await app.send('memory.inbox')).result.candidates.some((m) => m.id === repl.id), 'back in the inbox');
        // Once the person did something else to it after the accept, Undo is past.
        await app.send('memory.accept', { id: repl.id, version: 2 });
        await app.send('memory.pin', { id: repl.id, pinned: true });
        const late = (await app.send('memory.unaccept', { id: repl.id })).error;
        assert.deepEqual([late.code, late.data.why], [-32004, 'not_last']);
    } finally {
        await app.close();
    }
    // From an agent's shell neither is taken.
    const shell = serve({ CLAUDECODE: '1' });
    try {
        assert.equal((await shell.send('memory.edit', { id: repl.id, version: 2, text: 'An agent wrote this.' })).error.code, -32001);
        assert.equal((await shell.send('memory.unaccept', { id: repl.id })).error.code, -32001);
    } finally {
        await shell.close();
    }
});
