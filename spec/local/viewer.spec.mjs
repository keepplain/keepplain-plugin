// The Session screen draws the turns `keepplain serve` gives with the site's own viewer (resources/js/lib/transcriptHtml.ts):
// its anchors kt-p-<n>, its "n of N" and its head. What serve says about the prompts (sessions.get: their list, numbers
// and count; sessions.turns: each prompt's number) must be what that code makes of the same turns, for sessions with
// stops (interrupted) and versions an edit went back on (rewound). The site's file itself is the judge, read from its
// checkout beside this one (KEEPPLAIN_SITE_DIR to point elsewhere): Bun runs TypeScript as it is. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { excerpt, turnsOf } from '../../scripts/local/memory.mjs';
import { responsesOf } from '../../scripts/local/memory-marks.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const KEEPPLAIN = join(ROOT, 'scripts/keepplain.mjs');
const SITE_VIEWER = join(resolve(process.env.KEEPPLAIN_SITE_DIR ?? join(ROOT, '..', 'coders.talk')), 'resources/js/lib/transcriptHtml.ts');
const site = existsSync(SITE_VIEWER) ? await import(pathToFileURL(SITE_VIEWER).href) : null;
const skip = site ? false : `the site's viewer is not checked out at ${SITE_VIEWER} (KEEPPLAIN_SITE_DIR)`;

const temp = mkdtempSync(join(tmpdir(), 'kp-viewer-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const T0 = Date.parse('2026-10-01T09:00:00Z');
const STOP = '[Request interrupted by user]';

/**
 * A Claude Code session file. $lines: [kind, text, fields of the line?] in order, kind user, say (the agent's answer),
 * read or write (a call and its result, text the file); 10 seconds apart, as a person types. $copied: lines of an
 * earlier session at its start, as an edit of a sent message in the Claude app starts the next session (their
 * sessionId is that one's).
 */
function claudeFile(config, id, cwd, lines, { copied = [], at = T0 } = {}) {
    const dir = join(config, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    let [t, n] = [at, 0];
    const base = () => ({ sessionId: id, cwd, uuid: `${id}-${n++}`, timestamp: new Date((t += 10_000)).toISOString() });
    const out = [...copied];
    for (const [kind, text, extra = {}] of lines) {
        if (kind === 'user') out.push({ ...base(), type: 'user', ...extra, message: { role: 'user', content: text } });
        else if (kind === 'say') out.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
        else if (kind === 'write') {
            // A file written: Claude Code puts what was done beside the call's result (toolUseResult).
            const [use, file, content] = [`${id}-tool-${n}`, join(cwd, text), `the content of ${text}\n`];
            out.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: 'Write', input: { file_path: file, content } }] } });
            out.push({
                ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: `File created successfully at: ${file}` }] },
                toolUseResult: { type: 'create', filePath: file, content, structuredPatch: [], originalFile: null },
            });
        } else {
            const use = `${id}-tool-${n}`;
            out.push({ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: 'Read', input: { file_path: join(cwd, text) } }] } });
            out.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: `the lines of ${text}` }] } });
        }
    }
    writeFileSync(join(dir, `${id}.jsonl`), out.map((l) => JSON.stringify(l)).join('\n') + '\n');

    return out;
}

/** `keepplain serve --stdio` as the app starts it. */
function serve(w) {
    // KEEPPLAIN_URL: nothing answers there; the server asks the site for its price table, and a test asks nothing of it.
    const env = { ...process.env, KEEPPLAIN_HOME: w.home, CLAUDE_CONFIG_DIR: w.claude, CODEX_HOME: join(w.root, 'codex'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID']) delete env[name];
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map();
    const notes = [];
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
        else notes.push(m);
    });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    let next = 1;
    const send = (method, params) => new Promise((done) => {
        const id = next++;
        answers.set(id, done);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

    return {
        notes,
        ok: async (method, params = {}) => {
            const a = await send(method, params);
            assert.equal(a.error, undefined, `${method}: ${JSON.stringify(a.error)} ${stderr}`);
            return a.result;
        },
        close: async () => {
            child.stdin.end();
            const [code] = await once(child, 'exit');
            assert.equal(code, 0, stderr);
        },
    };
}

/** An index run from the app, to its end. */
async function indexed(app) {
    const started = await app.ok('index.run');
    for (let i = 0; i < 600 && !app.notes.some((m) => m.method === 'index.finished' && m.params.run.pid === started.run.pid); i++) await Bun.sleep(100);
    const end = app.notes.find((m) => m.method === 'index.finished');
    assert.equal(end?.params.run.status, 'done', JSON.stringify(end));
}

/**
 * The session as the app draws it: its turns from sessions.turns in parts of $limit, each part drawn by the site's
 * renderTurns with the prompts and the messages from other sessions above it (counted by the site's isPrompt and
 * isMessage). What the site makes of it: the anchors in order (kt-p-<n> a prompt's, kt-m-<n> a message's) with the
 * cursor of the turn each is on and the number serve gave that turn, its head's numbers and title, its list of prompts
 * (each item's anchor and, for a message, whose it says it is).
 */
async function drawn(app, id, limit) {
    const turns = [];
    const anchors = [];
    let parts = 0;
    let all = '';
    for (let cursor = 0; cursor !== null; parts++) {
        const part = await app.ok('sessions.turns', { id, cursor, limit });
        assert.equal(part.from, turns.length, 'the parts follow each other');
        const [before, beforeMessages] = [turns.filter(site.isPrompt).length, turns.filter(site.isMessage).length];
        const html = site.renderTurns(part.turns, { agent: 'Claude Code', prompts: 0, before, beforeMessages });
        all += html;
        // Each anchor is on the part's next prompt or message, as the site sees them.
        const [own, sent] = [part.turns.filter(site.isPrompt), part.turns.filter(site.isMessage)];
        const found = [...html.matchAll(/id="kt-([pm])-(\d+)"/g)];
        assert.equal(found.length, own.length + sent.length);
        let [p, m] = [0, 0];
        for (const [, kind, n] of found) {
            const turn = kind === 'p' ? own[p++] : sent[m++];
            anchors.push({ anchor: `kt-${kind}-${n}`, cursor: turn.cursor, serve: kind === 'p' ? turn.prompt ?? null : turn.message ?? null, n: Number(n) });
        }
        turns.push(...part.turns);
        cursor = part.next_cursor;
    }
    // The list of prompts and the title, as renderTranscript makes them of the whole session.
    const listed = turns.filter((t) => site.isPrompt(t) || site.isMessage(t));
    const toc = [...site.renderTranscriptToc(listed.map((t) => (site.isPrompt(t) ? t.text : { text: t.text, ...(t.origin?.name ? { from: t.origin.name } : {}) })))
        .matchAll(/<li[^>]*><a href="#(kt-[pm]-\d+)">(?:<span><span class="kt-from">([^<]*)<\/span>)?/g)].map((m) => ({ anchor: m[1], from: m[2] ?? null }));
    const title = /<h2>([^<]*)<\/h2>/.exec(site.renderTranscript(turns, { name: `${id}.jsonl`, agent: 'Claude Code', redacted: 0, paths: 0 }))[1];

    return { turns, anchors, stats: site.transcriptStats(turns), toc, title, parts, html: all };
}

/** serve against the site on one session: the list, the numbers and the count. */
async function agrees(app, id, limit) {
    const head = await app.ok('sessions.get', { id });
    const view = await drawn(app, id, limit);
    const anchor = (p) => (p.kind === 'message' ? `kt-m-${p.m}` : `kt-p-${p.n}`);
    assert.ok(view.parts > 1, 'drawn in more than one part');
    assert.equal(view.turns.length, head.total);
    assert.deepEqual(head.prompts.map((p) => [anchor(p), p.cursor]), view.anchors.map((a) => [a.anchor, a.cursor]), "sessions.get's list is the site's anchors: kt-p-<n> and kt-m-<m> on the turn at cursor");
    assert.deepEqual(view.anchors.map((a) => a.serve), view.anchors.map((a) => a.n), "each turn's number from sessions.turns (prompt, message) is its anchor's");
    assert.equal(view.turns.filter((t) => t.prompt !== undefined || t.message !== undefined).length, view.anchors.length, 'no other turn has a number');
    assert.deepEqual([head.stats.prompts, head.stats.messages], [view.stats.prompts, view.stats.messages], "the counts are the head's");
    assert.deepEqual(
        [head.stats.replies, head.stats.calls, head.stats.files, head.stats.started_at, head.stats.ended_at],
        [view.stats.replies, view.stats.calls, view.stats.files, new Date(view.stats.startedAt).toISOString(), new Date(view.stats.endedAt).toISOString()],
        "the rest of the head's numbers too",
    );
    if (view.toc.length) {
        assert.deepEqual(view.toc, head.prompts.map((p) => ({ anchor: anchor(p), from: p.kind === 'message' ? (p.from ? `Session · ${p.from}` : 'Session') : null })), "the site's list of prompts: the same items, numbers and senders");
    }
    // The session in the lists is titled as the site's head is, and counts what it counts.
    const item = (await app.ok('sessions.list', { limit: 500 })).sessions.find((s) => s.id === id);
    if (item.title_from !== 'agent') assert.equal(item.title, view.title, "the list's title is the site's head's");
    assert.deepEqual([item.prompts, item.messages], [view.stats.prompts, view.stats.messages]);

    return { head, view, item };
}

test('the prompts serve numbers are the ones the site\'s viewer anchors; an edit in the Claude app shows the version it went back on', { skip, timeout: 120_000 }, async () => {
    const root = join(temp, 'w');
    const w = { root, home: join(root, 'kp'), claude: join(root, 'claude') };
    const shop = join(root, 'shop');
    mkdirSync(shop, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', shop], { stdio: 'ignore' });

    // Stops: one before any prompt (the session's own lines start with it), one after an answer, one in a tool run.
    claudeFile(w.claude, 'stops', shop, [
        ['user', STOP],
        ['user', 'Add the cart page'], ['read', 'cart.php'], ['read', 'layout.php'], ['say', 'The cart page is there.'],
        ['user', 'Make it responsive'], ['say', 'Starting with the'],
        ['user', STOP],
        ['user', 'Only the mobile layout'], ['read', 'mobile.css'], ['user', '[Request interrupted by user for tool use]'],
        ['user', 'Go on with mobile.css'], ['read', 'mobile.css'], ['say', 'Done.'],
        ['user', 'Now the checkout'], ['say', 'The checkout is there.'],
    ]);
    edit(w, shop);

    const app = serve(w);
    try {
        await indexed(app);
        const stops = await agrees(app, 'stops', 3);
        assert.deepEqual(stops.head.prompts.map((p) => p.text), ['Add the cart page', 'Make it responsive', 'Only the mobile layout', 'Go on with mobile.css', 'Now the checkout']);
        assert.equal(stops.view.turns.filter((t) => t.flags.includes('interrupted')).length, 3, 'the stops are in the turns, drawn as stops');
        const list = await app.ok('sessions.list');
        assert.equal(list.sessions.find((s) => s.id === 'stops').title, 'Add the cart page', "titled by its first prompt, as the site's head is, not by the stop before it");
        await edited(app);
    } finally {
        await app.close();
    }
    await toldToAgents(w);
});

test('an edit is read the same when the earlier session\'s file was written to last, and is read after the later one', { skip, timeout: 120_000 }, async () => {
    const root = join(temp, 'late');
    const w = { root, home: join(root, 'kp'), claude: join(root, 'claude') };
    const shop = join(root, 'shop');
    mkdirSync(shop, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', shop], { stdio: 'ignore' });
    const { before, after } = edit(w, shop);
    // The Claude app writes a title into the earlier conversation's file later on: its file is the newer of the two, and
    // the first build, which goes from the oldest file, reads the later session first.
    appendFileSync(before, `${JSON.stringify({ type: 'custom-title', customTitle: 'README', sessionId: 'before-edit' })}\n`);
    utimesSync(after, new Date(T0 + 7_200_000), new Date(T0 + 7_200_000));
    utimesSync(before, new Date(T0 + 9_000_000), new Date(T0 + 9_000_000));

    const app = serve(w);
    try {
        await indexed(app);
        await edited(app);
    } finally {
        await app.close();
    }
    await toldToAgents(w);
});

test('user turns the person did not write: serve lists the messages of other sessions as the site does, and numbers only the person\'s prompts', { skip, timeout: 120_000 }, async () => {
    const root = join(temp, 'origins');
    const w = { root, home: join(root, 'kp'), claude: join(root, 'claude') };
    const shop = join(root, 'shop');
    mkdirSync(shop, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', shop], { stdio: 'ignore' });
    const NOTE = '\n\nThis came from another Claude session — not typed by your user, but very likely working on their behalf.';
    // A session the person works in, which other sessions write to, a subagent reports to, the app tells of events.
    claudeFile(w.claude, 'worker', shop, [
        ['user', 'Fix the cart totals'], ['read', 'cart.php'], ['say', 'Looking.'],
        ['user', `Another Claude session sent a message:\n<cross-session-message from="local_aa11" from-name="Tax review">\nAlso check the tax rounding\n</cross-session-message>${NOTE}`],
        ['read', 'tax.php'],
        ['user', '<agent-message from="agent-7">\n[Subagent hand-back] Your subagent finished. The report follows:\n  Found two rounding bugs in tax.php\n</agent-message>', { isMeta: true }],
        ['say', 'The subagent found two bugs.'],
        ['user', '<side-sessions-event>\nThe session "Tax review" finished its turn.\n</side-sessions-event>'],
        ['user', 'Here is the error from production:\n<pasted_content id="p1">\nERROR totals mismatch on order 42\nat Cart::total\n</pasted_content id="p1">\nwhat causes it?'],
        ['say', 'A float sum.'], ['read', 'Cart.php'],
        ['user', `Another Claude session sent a message:\n<cross-session-message from="local_bb22" from-name="Release">\nShip before noon\n</cross-session-message>\n<cross-session-message from="uds:\\\\.\\pipe\\x" from-session="s-9">\nAnd tag it\n</cross-session-message>${NOTE}`],
        ['user', STOP],
        // The person typed a tag themself: Claude Code says so (turnOrigin), and it is their prompt.
        ['user', '<cross-session-message from="me">this is what the tag looks like</cross-session-message>', { turnOrigin: 'human' }],
        ['say', 'Noted.'],
        ['user', '<scheduled-task name="nightly-check">\nRun the nightly check\n</scheduled-task>'], ['read', 'cron.php'],
        ['user', 'Ship it'], ['say', 'Shipped.'],
    ]);
    // A session another one started and ran: the person wrote nothing in it.
    claudeFile(w.claude, 'runner', shop, [
        ['user', 'Background (from the session that started this one):\nRefactor the invoice mailer'], ['read', 'Mailer.php'], ['say', 'Refactored.'],
        ['user', `Another Claude session sent a message:\n<cross-session-message from="local_cc33" from-name="Lead">\nAdd a test too\n</cross-session-message>${NOTE}`], ['read', 'MailerTest.php'], ['say', 'Added.'],
        ['user', `Another Claude session sent a message:\n<cross-session-message from="local_cc33" from-name="Lead">\nThanks, done\n</cross-session-message>${NOTE}`], ['say', 'Bye.'],
    ], { at: T0 + 86_400_000 });
    // A scheduled task's run: no prompt, no message.
    claudeFile(w.claude, 'nightly', shop, [
        ['user', '<scheduled-task name="nightly-check">\nRun the nightly check\n</scheduled-task>'], ['read', 'cron.php'], ['say', 'All green.'], ['read', 'log.txt'], ['say', 'Still green.'],
    ], { at: T0 + 2 * 86_400_000 });

    const app = serve(w);
    try {
        await indexed(app);
        const worker = await agrees(app, 'worker', 3);
        assert.deepEqual(worker.head.prompts.map((p) => [p.kind, p.text, p.from ?? null]), [
            ['prompt', 'Fix the cart totals', null], ['message', 'Also check the tax rounding', 'Tax review'], ['prompt', 'Here is the error from production:', null],
            ['message', 'Ship before noon', 'Release'], ['message', 'And tag it', null],
            ['prompt', '<cross-session-message from="me">this is what the tag looks like</cross-session-message>', null], ['prompt', 'Ship it', null],
        ]);
        const kinds = worker.view.turns.filter((t) => t.origin).map((t) => t.origin.kind);
        assert.deepEqual(kinds, ['session', 'subagent', 'app', 'session', 'session', 'scheduled'], 'every turn someone else wrote comes with whose it is');
        const pasted = worker.view.turns.find((t) => t.pasted);
        assert.deepEqual(pasted.pasted, [[1, 3]]);
        assert.equal(pasted.text.split('\n').slice(1, 3).join('\n'), 'ERROR totals mismatch on order 42\nat Cart::total', 'the pasted lines as the person pasted them');
        // Drawn as the site draws them: the messages under whose they are, the rest folded aside, the paste folded in.
        for (const [drawnAs, n] of [['kt-turn kt-peer"', 3], ['kt-aside kt-sub"', 1], ['kt-aside kt-event"', 1], ['kt-aside kt-sched"', 1], ['class="kt-paste"', 1], ['Session · Tax review', 1]]) {
            assert.equal(worker.view.html.split(drawnAs).length - 1, n, drawnAs);
        }
        assert.deepEqual([worker.item.title_from, worker.item.prompts, worker.item.messages], ['prompt', 4, 3]);

        const runner = await agrees(app, 'runner', 2);
        assert.deepEqual([runner.head.stats.prompts, runner.head.stats.messages], [0, 3]);
        assert.deepEqual([runner.item.title, runner.item.title_from], ['Refactor the invoice mailer', 'message'], 'a session another ran is titled by the first message it was sent');
        const nightly = await agrees(app, 'nightly', 2);
        assert.deepEqual([nightly.item.title, nightly.item.title_from, nightly.head.prompts], ['Scheduled run · nightly-check', 'scheduled', []]);
    } finally {
        await app.close();
    }

    // An agent reading the session sees whose each user turn is; the memory reads only the person's words as theirs.
    const { db } = await openStore(dbPath(w.home), { readonly: true });
    try {
        const read = excerpt(db, 'worker', { cursor: 0, limit: 10 });
        const message = read.turns.find((t) => t.text === 'Also check the tax rounding');
        assert.deepEqual([message.role, message.from], ['user', { kind: 'session', name: 'Tax review' }]);
        assert.equal(read.turns.find((t) => t.text.startsWith('Found two rounding bugs')).from.kind, 'subagent');
        assert.ok(read.turns.filter((t) => t.role === 'user' && !t.from).every((t) => !/tax rounding|rounding bugs/.test(t.text)));
        const turns = turnsOf(db, 'worker');
        const next = responsesOf(turns).map((r) => r.nextUserText).filter(Boolean);
        assert.ok(next.length && next.every((t) => !/tax rounding|rounding bugs|finished its turn|Ship before noon|nightly check|ERROR totals/.test(t)), 'no message of another, nor a paste, is what the person said next');
    } finally {
        db.close();
    }
});

/**
 * An edit of a sent message in the Claude app: the next session starts with a copy of the lines before it. What came
 * after them in the earlier session is the version the edit went back on: a file written, a stop, a prompt. The files.
 */
function edit(w, shop) {
    const first = claudeFile(w.claude, 'before-edit', shop, [
        ['user', 'Write the README'], ['say', 'Written.'],
        ['user', 'Add a section on deploys'], ['write', 'DEPLOY.md'], ['read', 'deploy.sh'], ['say', 'Added a plain section on rsync.'],
        ['user', STOP], ['user', 'Use rsync over ssh'], ['say', 'Changed to rsync over ssh.'],
    ]);
    claudeFile(w.claude, 'after-edit', shop, [
        ['user', 'Add a section on deploys with Docker'], ['read', 'Dockerfile'], ['say', 'Added, with Docker.'],
        ['user', STOP], ['user', 'And one on backups'], ['say', 'Added.'],
    ], { copied: first.slice(0, 2), at: EDITED });
    const dir = join(w.claude, 'projects', shop.replace(/[^A-Za-z0-9]/g, '-'));

    return { before: join(dir, 'before-edit.jsonl'), after: join(dir, 'after-edit.jsonl') };
}
const EDITED = T0 + 3_600_000;

/** Both sessions of the edit as serve gives them, against the site's viewer. */
async function edited(app) {
    {
        const earlier = await agrees(app, 'before-edit', 2);
        assert.deepEqual(earlier.head.prompts.map((p) => p.text), ['Write the README', 'Add a section on deploys', 'Use rsync over ssh']);
        assert.equal(earlier.head.stats.files, 1);
        const edited = await agrees(app, 'after-edit', 2);
        assert.equal(edited.head.session.continues, 'before-edit');
        assert.deepEqual(edited.head.prompts.map((p) => p.text), ['Add a section on deploys with Docker', 'And one on backups'], 'the version edited away has no number');
        // The version edited away comes first, drawn as the site draws it: the prompts greyed, the stop a stop.
        const old = edited.view.turns.filter((t) => t.rewound);
        assert.deepEqual(edited.view.turns.slice(0, old.length), old, 'the version edited away comes before the edited message');
        assert.equal(old[0].text, 'Add a section on deploys');
        assert.ok(old.some((t) => t.change?.path === 'DEPLOY.md') && old.some((t) => t.flags.includes('interrupted')), 'all of it: the file written, the stop');
        assert.equal(edited.view.html.split('<article class="kt-turn kt-user kt-old">').length - 1, 2, 'its two prompts are drawn edited away, with no anchor');
        assert.ok(edited.view.html.includes('earlier version, edited away'));
        assert.equal(edited.view.html.split('Stopped by the user.').length - 1, 2);
        // It is the earlier session's: not counted here, not searched here.
        assert.equal(edited.head.stats.files, 0, 'the file the version edited away wrote is the earlier session\'s');
        assert.ok(Date.parse(edited.head.stats.started_at) > EDITED && Date.parse(edited.head.session.started_at) > EDITED, 'its time is its own');
        const words = await app.ok('search.query', { query: 'rsync' });
        assert.deepEqual(words.tasks.flatMap((t) => t.matched_sessions.map((m) => m.session_id)), ['before-edit'], 'its words find the session they were written in');
        const why = await app.ok('search.query', { paths: ['DEPLOY.md'] });
        assert.deepEqual(why.tasks.flatMap((t) => t.matched_sessions.map((m) => m.session_id)), ['before-edit']);
    }
}

/** An agent reading the later session is told which turns were edited away; the memory looks at its own responses. */
async function toldToAgents(w) {
    const { db } = await openStore(dbPath(w.home), { readonly: true });
    try {
        const read = excerpt(db, 'after-edit', { cursor: 0, limit: 10 });
        assert.ok(read.turns.length > 1 && read.turns.every((t, i) => Boolean(t.edited_away) === Boolean(turnsOf(db, 'after-edit')[i].rewound)));
        assert.equal(read.turns[0].edited_away, true);
        // The memory's marks look at the session's own responses only.
        const turns = turnsOf(db, 'after-edit');
        const own = turns.findIndex((t) => !t.rewound);
        assert.ok(own > 0 && responsesOf(turns).length > 0 && responsesOf(turns).every((r) => r.start > own), 'no response of the version edited away');
        assert.ok(!turnsOf(db, 'before-edit').some((t) => t.rewound), 'the earlier session is as it was written');
    } finally {
        db.close();
    }
}
