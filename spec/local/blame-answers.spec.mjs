// What Blame says of a line, from the findings of the full check of 30.11.2026 (step 9): the request of an edit the
// snapshots saw (not the prompt typed just after it), the person's change between sessions with no request, a line past
// a cut edit's kept diff not told as "the agent wrote something else here", Earlier versions that neither start from a
// bracket nor go through another place, a file changed since its blame, the edges of blame.file and blame --open, who
// "names the file" among the others at work, and the name of the session that sent a request. A real repository, the
// plugin's own snapshots, made-up Claude Code sessions, real sqlite. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { openBlame } from '../../scripts/lib/blame-open.mjs';
import { takeSnapshot } from '../../scripts/lib/snapshots.mjs';
import { indexAll } from '../../scripts/local/index.mjs';
import { dbPath, openStore } from '../../scripts/local/store.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-blame-answers-')));
const home = join(temp, 'kp');
const claude = join(temp, 'claude');
const repo = join(temp, 'shop');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_CLAUDE_APP_DIR: join(temp, 'app'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9' };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID']) delete env[name];

const H = 3_600_000;
const T0 = Date.parse('2026-11-20T09:00:00Z');
const A = 'aa000000-0000-4000-8000-0000000000a1';
const B = 'aa000000-0000-4000-8000-0000000000b2';
const C = 'aa000000-0000-4000-8000-0000000000c3';
const D = 'aa000000-0000-4000-8000-0000000000d4';
const E = 'aa000000-0000-4000-8000-0000000000e5';
const F = 'aa000000-0000-4000-8000-0000000000f6';
const G = 'aa000000-0000-4000-8000-0000000000a7';
const Q = 'aa000000-0000-4000-8000-0000000000a8';
const V = 'aa000000-0000-4000-8000-0000000000a9';
const W = 'aa000000-0000-4000-8000-0000000000b0';
const T = 'aa000000-0000-4000-8000-0000000000b1';
const R = 'aa000000-0000-4000-8000-0000000000b3';
const P = 'aa000000-0000-4000-8000-0000000000b4';
const ASK_TABLE = 'Write the table of values with its pairs';
const ASK_TWO = 'Make function a return two, and b twenty';
const ASK_SCRIPT = 'Count the hill monkeys with the troop script';
const ASK_NEXT = 'Now make the monkeys come back in pairs';
const ASK_OTHER = 'Look at the throne hill tiles and the hill import';
const ASK_FROM = 'Rename the label of the note to Done';
const TITLE_S = 'The lead session that plans the release';

const git = (args, at = T0) => execFileSync('git', ['-c', 'user.name=Olga', '-c', 'user.email=olga@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: new Date(at).toISOString(), GIT_COMMITTER_DATE: new Date(at).toISOString() }, stdio: ['ignore', 'pipe', 'ignore'],
}).toString().trim();
const file = (path) => join(repo, path);
const linesOf = (path) => readFileSync(file(path), 'utf8').replace(/\n$/, '').split('\n');
const write = (path, lines) => {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(file(path), `${lines.join('\n')}\n`);
};

/** A Claude Code session file: steps of {at, prompt?, say?, calls?, raw?}; raw: a user line's own content. */
function session(id, steps) {
    const dir = join(claude, 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const lines = [];
    let n = 0;
    for (const step of steps) {
        const base = (dt = 0) => ({ sessionId: id, cwd: repo, uuid: `${id}-${n++}`, timestamp: new Date(step.at + dt).toISOString() });
        if (step.prompt) lines.push({ ...base(), type: 'user', message: { role: 'user', content: step.prompt } });
        if (step.say) lines.push({ ...base(1), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: step.say }] } });
        (step.calls ?? []).forEach((call, k) => {
            const use = `${id}-tool-${n}`;
            lines.push({ ...base(2 + k * 2), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: call.name, input: call.input }] } });
            lines.push({ ...base(3 + k * 2), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: call.result }] }, ...(call.toolUseResult ? { toolUseResult: call.toolUseResult } : {}) });
        });
    }
    writeFileSync(join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

/** An Edit Claude Code reports, of the hunk $patch (lines with their marks) from line $at, made on disk as $now. */
function edit(path, at, patch, now) {
    writeFileSync(file(path), `${now.join('\n')}\n`);
    const old = patch.filter((l) => !l.startsWith('+')).map((l) => l.slice(1));
    const made = patch.filter((l) => !l.startsWith('-')).map((l) => l.slice(1));
    return {
        name: 'Edit', input: { file_path: file(path), old_string: old.join('\n'), new_string: made.join('\n') }, result: `The file ${file(path)} has been updated successfully.`,
        toolUseResult: { filePath: file(path), structuredPatch: [{ oldStart: at, oldLines: old.length, newStart: at, newLines: made.length, lines: patch }] },
    };
}

/** A file written whole on disk; the Write Claude Code reports. */
function create(path, lines) {
    const content = `${lines.join('\n')}\n`;
    write(path, lines);
    return { name: 'Write', input: { file_path: file(path), content }, result: `File created successfully at: ${file(path)}`, toolUseResult: { type: 'create', filePath: file(path), content, structuredPatch: [], originalFile: null } };
}

// A table of 400 lines, its diff kept to 300: a pair of lines near its start is there again near its end, before
// another line. The line after the second pair is past the cut.
const TABLE = Array.from({ length: 400 }, (_, i) => `export const v${i} = ${i};`);
TABLE.splice(10, 3, 'const pair = [1, 2];', 'const pair2 = pair;', 'export const head = 0;');
TABLE.splice(360, 3, 'const pair = [1, 2];', 'const pair2 = pair;', 'export const tail = 0;');

let app;
const ready = (async () => {
    mkdirSync(repo, { recursive: true });
    git(['init', '-q', '-b', 'main']);
    write('ab.ts', ['function a() {', '  return 1;', '}', 'const gap = 0;', 'function b() {', '  return 0;', '}']);
    write('hill/server/hill.js', ['// Hill.', 'export const MONKEYS = 1;']);
    write('note.md', ['# Note', 'Label: open']);
    write('tee.ts', ['function u() {', '  return 0;', '}', 'export const t0 = 0;']);
    write('rep.ts', ['// rep']);
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'Start'], T0);

    // A: the table, written whole (its diff kept to 300 lines). B: b made ten, then a and b changed in one hunk.
    const table = create('table.ts', TABLE);
    const ten = edit('ab.ts', 5, [' const gap = 0;', ' function b() {', '-  return 0;', '+  return 10;', ' }'], ['function a() {', '  return 1;', '}', 'const gap = 0;', 'function b() {', '  return 10;', '}']);
    const both = edit('ab.ts', 1, [' function a() {', '-  return 1;', '+  return 2;', ' }', ' const gap = 0;', ' function b() {', '-  return 10;', '+  return 20;', ' }'],
        ['function a() {', '  return 2;', '}', 'const gap = 0;', 'function b() {', '  return 20;', '}']);
    // A then changes the line beside the first pair: the pair near the end, matched by the kept part, has beside it a
    // line the Write wrote past its cut, where the Write's kept part says "head".
    const headNow = [...TABLE];
    headNow[12] = 'export const head = 1;';
    const head = edit('table.ts', 13, ['-export const head = 0;', '+export const head = 1;'], headNow);
    session(A, [{ at: T0 + 0.5 * H, prompt: ASK_TABLE, calls: [table, head] }]);
    // B writes c, then writes it over whole: the commit's "}" of c is the second edit's; the first wrote what it removed.
    const c1 = create('brace.ts', ['function c() {', '  return 1;', '}']);
    const c2 = edit('brace.ts', 1, ['-function c() {', '-  return 1;', '-}', '+function c() {', '+  return 3;', '+}'], ['function c() {', '  return 3;', '}']);
    // B writes t, and the person takes its t2() out before the commit: beside the commit's "}" of t, B wrote "t2();".
    const t = edit('tee.ts', 4, [' export const t0 = 0;', '+function t() {', '+  return 6;', '+  t2();', '+}'], ['function u() {', '  return 0;', '}', 'export const t0 = 0;', 'function t() {', '  return 6;', '  t2();', '}']);
    // B writes x at the top of rep.ts; the person adds y far below, two of its lines as x's: B's run there is a repeat.
    const X = ['function x() {', '  event();', '  next();', '  added();', '}'];
    const x = edit('rep.ts', 1, [' // rep', ...X.map((l) => `+${l}`)], ['// rep', ...X]);
    session(B, [{ at: T0 + 0.6 * H, prompt: ASK_TWO, calls: [ten, both, c1, c2, t, x] }]);
    write('tee.ts', ['function u() {', '  return 0;', '}', 'export const t0 = 0;', 'function t() {', '  return 6;', '}']);
    // And changes x's added() at the top: there B did write something else (told), below it did not (not told).
    write('rep.ts', ['// rep', 'function x() {', '  event();', '  next();', '  added(1);', '}', ...Array.from({ length: 10 }, (_, i) => `const f${i} = ${i};`), 'function y() {', '  event();', '  next();', '  other();', '}']);
    git(['add', '-A'], T0 + 0.9 * H);
    git(['commit', '-q', '-m', 'Table and returns'], T0 + 0.9 * H);

    // C works with snapshots: a script it runs writes the hill (by a script given the file: unknown), its next prompt typed
    // 700 ms after the snapshot of the one before (the snapshot's time cut to the second). Then the person changes the
    // note between C's sessions: C stops, and starts again hours later.
    const snapshots = join(home, 'snapshots');
    const snap = (kind, at) => assert.ok(takeSnapshot({ session_id: C, cwd: repo }, kind, { dir: snapshots, now: at, budgetMs: 60_000 }), `snapshot ${kind}`);
    snap('start', T0 + 1 * H);
    snap('prompt', T0 + 1 * H + 1000);
    write('hill/server/hill.js', ['// Hill.', 'export const MONKEYS = 2;']);
    snap('prompt', T0 + 1.5 * H);
    snap('stop', T0 + 1.5 * H + 60_000);
    write('note.md', ['# Note', 'Label: done by hand']);
    snap('start', T0 + 5 * H);
    const script = { name: 'Bash', input: { command: 'python troop_server.py hill/server/hill.js' }, result: 'counted' };
    // Its first prompt after the start comes 20 s later: no prompt led to the change between the sessions all the same.
    session(C, [{ at: T0 + 1 * H + 1000, prompt: ASK_SCRIPT, calls: [script] }, { at: T0 + 1.5 * H + 700, prompt: ASK_NEXT, say: 'Pairs, then.' }, { at: T0 + 5 * H + 20_000, prompt: ASK_FROM, say: 'Done.' }]);
    // G: the person's change before a prompt snapshot whose prompt line came three minutes later (not the one it led to).
    const snapG = (kind, at) => assert.ok(takeSnapshot({ session_id: G, cwd: repo }, kind, { dir: snapshots, now: at, budgetMs: 60_000 }), `snapshot ${kind}`);
    snapG('start', T0 + 5.2 * H);
    snapG('stop', T0 + 5.2 * H + 30_000);
    write('late.md', ['Late, by hand.']);
    snapG('prompt', T0 + 5.3 * H);
    session(G, [{ at: T0 + 5.2 * H + 10_000, prompt: ASK_TABLE, say: 'Looked.' }, { at: T0 + 5.3 * H + 3 * 60_000, prompt: ASK_NEXT, say: 'Later.' }]);
    // D at work in C's first interval: its turns name a file whose name ends the same, and an import of another hill.js.
    session(D, [{ at: T0 + 1 * H + 5000, prompt: ASK_OTHER, say: 'The tiles are in src/throne-hill.js; it does import { area } from \'./hill.js\'.' }]);

    // E, titled by its first prompt, a reply to a quote (the Claude app's): its title is the person's words, not the
    // comment; F's request is E's message, its tag naming E by its id alone; F edits the note's title line.
    session(E, [{ at: T0 + 6 * H, prompt: `<!-- reply -->\n> Plan the release notes first\n\n${TITLE_S}`, say: 'Planned.' }]);
    const title = edit('note.md', 1, ['-# Note', '+# Note, renamed'], ['# Note, renamed', 'Label: done by hand']);
    session(F, [{ at: T0 + 6.5 * H, prompt: `<cross-session-message from="local_aa" from-session="${E}">${ASK_FROM}</cross-session-message>`, calls: [title] }]);

    // V works with snapshots and runs nothing; W, at work in V's interval, runs a Python script that writes io.md by its
    // path from W's folder (io.open(p, 'w')).
    const snapV = (kind, at) => assert.ok(takeSnapshot({ session_id: V, cwd: repo }, kind, { dir: snapshots, now: at, budgetMs: 60_000 }), `snapshot ${kind}`);
    snapV('start', T0 + 7.2 * H);
    snapV('prompt', T0 + 7.2 * H + 1000);
    write('io.md', ['By the script.']);
    snapV('stop', T0 + 7.5 * H);
    session(V, [{ at: T0 + 7.2 * H + 1000, prompt: ASK_TABLE, say: 'Looked at it.' }]);
    const py = { name: 'Bash', input: { command: "python - <<'EOF'\nimport io\np='io.md'\nio.open(p,'w',encoding='utf-8').write('By the script.\\n')\nEOF" }, result: '' };
    session(W, [{ at: T0 + 7.3 * H, prompt: ASK_SCRIPT, calls: [py] }]);
    // T edits a Go file indented with tabs; its Edit's structuredPatch has each tab of the indent as two spaces, as
    // Claude Code writes it.
    write('tabs.go', ['package main', 'func main() {', '\tx := 1', '\tprintln(x)', '}']);
    const tabbed = edit('tabs.go', 2, [' func main() {', '   x := 1', '   println(x)', '+  println(x + 1)', ' }'], ['package main', 'func main() {', '\tx := 1', '\tprintln(x)', '\tprintln(x + 1)', '}']);
    session(T, [{ at: T0 + 7.55 * H, prompt: ASK_TWO, calls: [tabbed] }]);
    // R writes a block; later it changes a line inside it and writes a block like it below: R's first edit's longest
    // run lies on the copy, whose lines the later edit holds.
    write('blocks.blade.php', ['<div>', 'head', '</div>']);
    const BLOCK = ['@foreach($rows as $row)', '<span class="n">', "{{ $row['m'] }}", '</span>', '@endforeach'];
    const first = edit('blocks.blade.php', 1, [' <div>', ' head', ...BLOCK.map((l) => `+${l}`), ' </div>'], ['<div>', 'head', ...BLOCK, '</div>']);
    const MARK = "{{ $row['m'] }} %";
    const changed = ['<div>', 'head', BLOCK[0], BLOCK[1], MARK, BLOCK[3], BLOCK[4], '</div>'];
    const inside = edit('blocks.blade.php', 4, [` ${BLOCK[1]}`, `-${BLOCK[2]}`, `+${MARK}`, ` ${BLOCK[3]}`], changed);
    const copy = edit('blocks.blade.php', 8, [' </div>', '+<div>', '+tail', ...BLOCK.map((l) => `+${l}`), '+</div>'], [...changed, '<div>', 'tail', ...BLOCK, '</div>']);
    session(R, [{ at: T0 + 7.6 * H, prompt: ASK_TABLE, calls: [first] }, { at: T0 + 7.7 * H, prompt: ASK_NEXT, calls: [inside, copy] }]);
    // P writes calc.py, then changes it by Python run from the shell: a heredoc that adds a line; a later one that
    // finds that line to add another after it; a script it writes and runs; and a heredoc that adds a common line.
    const calc = create('calc.py', ['def total(items, ledger):', '    return sum(items)']);
    const heredoc = (old, now) => ({ name: 'Bash', input: { command: `python - <<'EOF'\np='calc.py'\ns=open(p).read()\ns=s.replace('''${old}''', '''${now}''')\nopen(p,'w').write(s)\nEOF` }, result: '' });
    const RECORD = '    record_the_total(items, ledger)';
    const AUDIT = '    audit_the_ledger_now(ledger, items)';
    const EMIT = '    emit_report_for(ledger, items)';
    const added = heredoc('def total(items, ledger):', `def total(items, ledger):\n${RECORD}`);
    const after = heredoc(RECORD, `${RECORD}\n${AUDIT}`);
    const patcher = create('tools/patch_calc.py', ['import io', "p = 'calc.py'", "s = io.open(p).read()", `s = s.replace('${AUDIT}', '${AUDIT}\\n${EMIT}')`, "io.open(p, 'w').write(s)"]);
    const run = { name: 'Bash', input: { command: 'python tools/patch_calc.py' }, result: '' };
    const common = heredoc('    return sum(items)', '    return None\n    return sum(items)');
    write('calc.py', ['def total(items, ledger):', RECORD, AUDIT, EMIT, '    return None', '    return sum(items)']);
    session(P, [{ at: T0 + 7.8 * H, prompt: ASK_TWO, calls: [calc, added] }, { at: T0 + 7.85 * H, prompt: ASK_NEXT, calls: [after, patcher, run, common] }]);
    // Q stops; the person changes quiet.md; Q's next prompt comes eighteen hours later, as the snapshot of it is taken.
    const snapQ = (kind, at) => assert.ok(takeSnapshot({ session_id: Q, cwd: repo }, kind, { dir: snapshots, now: at, budgetMs: 60_000 }), `snapshot ${kind}`);
    snapQ('start', T0 + 8 * H);
    snapQ('stop', T0 + 8 * H + 30_000);
    write('quiet.md', ['Quiet, by hand.']);
    snapQ('prompt', T0 + 26 * H);
    session(Q, [{ at: T0 + 8 * H + 10_000, prompt: ASK_TABLE, say: 'Looked.' }, { at: T0 + 26 * H + 500, prompt: ASK_NEXT, say: 'Next.' }]);

    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'local.json'), JSON.stringify({ enabled: true }));
    await indexAll({ home, env, now: T0 + 27 * H });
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

/** A file's blame with its edits: the line with $text and the edit (or the change seen) behind it. */
async function blame(path, text) {
    const b = await app.ok('blame.file', { file: file(path) });
    const e = await app.ok('blame.edits', { ticket: b.ticket });
    const i = b.lines.findIndex((l) => l.text === text);
    assert.ok(i >= 0, `${text} in ${path}`);
    const line = e.lines[i];
    return { b, e, line, edit: e.edits[line.edit ?? line.hand] ?? null };
}

test('what the snapshots saw the agent do: the request is the prompt before its work, not the one typed just after the interval', { timeout: 120_000 }, async () => {
    await ready;
    const { edit: seen } = await blame('hill/server/hill.js', 'export const MONKEYS = 2;');
    assert.deepEqual([seen?.session, seen?.basis, seen?.request?.text], [C, 'snapshot', ASK_SCRIPT]);
    // A script given the file's path: it may write it, not known.
    assert.equal(seen?.command?.writes, 'unknown');
});

test('the person\'s change between two sessions of it, or before a prompt that came minutes later: no request', { timeout: 120_000 }, async () => {
    await ready;
    const { line, edit: hand } = await blame('note.md', 'Label: done by hand');
    assert.ok(['by_hand', 'between_turns'].includes(line.none), JSON.stringify(line));
    assert.deepEqual([hand?.session, hand?.by, hand?.request], [C, 'person', null]);
    const late = await blame('late.md', 'Late, by hand.');
    assert.deepEqual([late.edit?.session, late.edit?.by, late.edit?.request], [G, 'person', null]);
    // Made at some time in eighteen hours of quiet: the prompt that ended them is not why.
    const quiet = await blame('quiet.md', 'Quiet, by hand.');
    assert.deepEqual([quiet.edit?.session, quiet.edit?.by, quiet.edit?.request], [Q, 'person', null]);
    // Not kept by the index; and an index that kept the prompt as its request (read before the change) is not told it.
    const { db } = await openStore(dbPath(home));
    try {
        assert.equal(db.query("select request_cursor from tree_changes where path = 'quiet.md'").get().request_cursor, null);
        db.query("update tree_changes set request_cursor = 0, request = ? where path = 'quiet.md'").run(ASK_NEXT);
    } finally {
        db.close();
    }
    assert.equal((await blame('quiet.md', 'Quiet, by hand.')).edit?.request, null);
});

test('a line of a tab-indented file an edit wrote: bound to it, though Claude Code\'s diff has its tabs as spaces', { timeout: 120_000 }, async () => {
    await ready;
    const { line, edit: wrote } = await blame('tabs.go', '\tprintln(x + 1)');
    assert.deepEqual([wrote?.session, line.match], [T, 'text'], JSON.stringify(line));
});

test('a block an edit wrote, its longest run lying on a block like it a later edit wrote: still that edit\'s, at several places', { timeout: 120_000 }, async () => {
    await ready;
    const b = await app.ok('blame.file', { file: file('blocks.blade.php') });
    const e = await app.ok('blame.edits', { ticket: b.ticket });
    const at = (n) => ({ session: e.edits[e.lines[n - 1].edit]?.session ?? null, match: e.lines[n - 1].match ?? null, none: e.lines[n - 1].none ?? null });
    // The first block (lines 3, 4): R's first edit; the copy (11, 12): its later one.
    assert.deepEqual([at(3), at(4)].map((x) => [x.session, x.match]), [[R, 'repeated'], [R, 'repeated']], JSON.stringify(e.lines.slice(0, 8)));
    assert.equal(e.edits[e.lines[2].edit].cursor < e.edits[e.lines[10].edit].cursor, true);
    assert.deepEqual([at(11).session, at(11).match], [R, 'text']);
});

test('lines a shell command\'s Python wrote: that command\'s, not checked; the first that holds the text; a script it ran; not a common line', { timeout: 120_000 }, async () => {
    await ready;
    const b = await app.ok('blame.file', { file: file('calc.py') });
    const e = await app.ok('blame.edits', { ticket: b.ticket });
    const of = (text) => {
        const i = b.lines.findIndex((l) => l.text === text);
        return { line: e.lines[i], edit: e.edits[e.lines[i].edit] ?? null };
    };
    const record = of('    record_the_total(items, ledger)');
    assert.deepEqual([record.line.match, record.edit?.basis, record.edit?.session, record.edit?.command?.writes], ['script', 'command', P, 'writes']);
    // The heredoc that put it there, not the later one that found it to add after it.
    assert.ok(!record.edit.command.command.includes('audit_the_ledger_now'), record.edit.command.command);
    const audit = of('    audit_the_ledger_now(ledger, items)');
    assert.deepEqual([audit.line.match, audit.edit?.command?.command.includes('audit_the_ledger_now')], ['script', true]);
    // A script it wrote and then ran: that run, and the turn that wrote the script.
    const emit = of('    emit_report_for(ledger, items)');
    assert.deepEqual([emit.line.match, emit.edit?.command?.command, typeof emit.edit?.command?.script], ['script', 'python tools/patch_calc.py', 'number']);
    // "return None": written in many places, not put to a command by its text.
    assert.equal(of('    return None').line.none, 'not_in_edits');
});

test('a change seen by one session\'s snapshots, made by another\'s script that writes the file by its path from its folder: that command writes it', { timeout: 120_000 }, async () => {
    await ready;
    const { edit: seen } = await blame('io.md', 'By the script.');
    assert.deepEqual([seen?.session, seen?.seen_in, seen?.command?.writes], [W, V, 'writes']);
});

test('a line past what is kept of the edit that wrote the file: not "the agent wrote something else here", though its kept part matches near it', { timeout: 120_000 }, async () => {
    await ready;
    const { line } = await blame('table.ts', 'export const tail = 0;');
    assert.ok(line.match === 'past_cut' || line.none === 'cut', JSON.stringify(line));
    assert.equal(line.last?.wrote, undefined);
    // A run of an edit that is there by a repeat alone says nothing of its neighbours.
    assert.equal((await blame('rep.ts', '  other();')).line.last?.wrote, undefined);
    assert.equal((await blame('rep.ts', '  added(1);')).line.last?.wrote, '  added();');
    // A bracket: never "the agent wrote X, the file has }".
    const tee = await app.ok('blame.file', { file: file('tee.ts') });
    const teeEdits = await app.ok('blame.edits', { ticket: tee.ticket });
    const brace = { line: teeEdits.lines[7 - 1], e: teeEdits };
    assert.equal(brace.line.last?.wrote, undefined, JSON.stringify(brace.line));
});

test('Earlier versions: no steps from a bracket alone, and none through another place of the same hunk', { timeout: 120_000 }, async () => {
    await ready;
    const ask = async (text, path = 'ab.ts') => {
        const b = await app.ok('blame.file', { file: file(path) });
        const n = b.lines.find((l) => l.text === text).n;
        return (await app.ok('blame.history', { ticket: b.ticket, from: n, to: n })).versions;
    };
    // a's "return 2": B's one hunk changed b too, whose "return 10" B's earlier edit wrote: not a step of this place.
    assert.deepEqual((await ask('  return 2;')).map((v) => v.kind), ['commit', 'commit']);
    // b's "return 20": B wrote ten, then twenty there: two steps.
    const twenty = await ask('  return 20;');
    assert.deepEqual(twenty.map((v) => [v.kind, v.step?.n ?? null]), [['step', 2], ['step', 1], ['commit', null]]);
    // The time the steps go by, told: the later step's not before the earlier's.
    assert.ok(twenty[0].step.began_at && twenty[1].step.began_at && twenty[0].step.began_at >= twenty[1].step.began_at, JSON.stringify(twenty.map((v) => v.step)));
    // c's "}", which the commit added: no chain from a bracket (its "return 3" has its two steps).
    assert.deepEqual((await ask('}', 'brace.ts')).map((v) => v.kind), ['commit']);
    assert.deepEqual((await ask('  return 3;', 'brace.ts')).map((v) => v.kind), ['step', 'step']);
});

test('the file changed since its blame: blame.edits says so, blame.history refuses with its own code', { timeout: 120_000 }, async () => {
    await ready;
    const b = await app.ok('blame.file', { file: file('ab.ts') });
    assert.equal((await app.ok('blame.edits', { ticket: b.ticket })).changed, false);
    const kept = readFileSync(file('ab.ts'), 'utf8');
    appendFileSync(file('ab.ts'), 'const added = 1;\n');
    try {
        assert.equal((await app.ok('blame.edits', { ticket: b.ticket })).changed, true);
        const h = await app.send('blame.history', { ticket: b.ticket, from: 1, to: 2 });
        assert.deepEqual([h.error?.code, h.error?.data?.why], [-32007, 'changed']);
    } finally {
        writeFileSync(file('ab.ts'), kept);
    }
});

test('blame.file on its edges: past the end, too many lines at once, a binary file, a Git Bash path, this computer\'s own share', { timeout: 120_000 }, async () => {
    await ready;
    const past = await app.send('blame.file', { file: file('ab.ts'), from: 50, to: 60 });
    assert.deepEqual([past.error?.code, past.error?.data?.lines], [-32602, 7]);
    assert.equal((await app.send('blame.file', { file: file('ab.ts'), from: 1, to: 10_001 })).error?.code, -32602);
    // Its first line there, its last past the end: more than a part may hold, the last is what is past, not "too many
    // lines"; within what a part holds, the lines up to the end (as git gives them).
    const tail = await app.send('blame.file', { file: file('ab.ts'), from: 1, to: 999_999 });
    assert.deepEqual([tail.error?.code, tail.error?.data?.lines, /^to is past the file's end/.test(tail.error?.message ?? '')], [-32602, 7, true], JSON.stringify(tail.error));
    assert.deepEqual((await app.ok('blame.file', { file: file('ab.ts'), from: 2, to: 60 })).lines.map((l) => l.n), [2, 3, 4, 5, 6, 7]);
    writeFileSync(file('blob.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
    const blob = await app.send('blame.file', { file: file('blob.bin') });
    assert.deepEqual([blob.error?.code, blob.error?.data?.why], [-32006, 'binary']);
    // Outside git and not there: not there.
    assert.equal((await app.send('blame.file', { file: join(temp, 'nowhere', 'x.ts') })).error?.data?.why, 'not_found');
    if (process.platform === 'win32') {
        const bash = file('ab.ts').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/');
        assert.equal((await app.ok('blame.file', { file: bash })).lines.length, 7);
        const share = file('ab.ts').replace(/^([A-Za-z]):/, (_, d) => `\\\\localhost\\${d}$`);
        assert.equal((await app.ok('blame.file', { file: share })).lines.length, 7);
    }
});

test('blame --open: a line past the end, "C:5", this computer\'s share and Git Bash\'s /tmp as their Windows paths', { timeout: 120_000 }, async () => {
    await ready;
    await assert.rejects(openBlame(`${file('ab.ts')}:999999`, { print: true }), (e) => e.kind === 'past_end');
    // A drive and a number: not there, said as given (not "C:\C:").
    await assert.rejects(openBlame('C:5', { print: true, cwd: repo }), (e) => e.kind === 'not_found' && !/C:[\\/]C:/i.test(e.message));
    if (process.platform === 'win32') {
        const share = file('ab.ts').replace(/^([A-Za-z]):/, (_, d) => `\\\\localhost\\${d}$`);
        assert.equal((await openBlame(`${share}:2`, { print: true })).file.toLowerCase(), file('ab.ts').toLowerCase());
        const viaTmp = `/tmp/${relative(realpathSync.native(tmpdir()), file('ab.ts')).replace(/\\/g, '/')}`;
        assert.equal((await openBlame(`${viaTmp}:2`, { print: true })).file.toLowerCase(), file('ab.ts').toLowerCase());
    }
});

test('who else was at work names the file by its folder and name: not by a name a longer one ends with, nor another file of that name', { timeout: 120_000 }, async () => {
    await ready;
    const { edit: seen } = await blame('hill/server/hill.js', 'export const MONKEYS = 2;');
    const others = (await app.ok('blame.edits', { ticket: (await app.ok('blame.file', { file: file('hill/server/hill.js') })).ticket })).edits;
    const d = Object.values(others).flatMap((x) => x.others ?? []).find((o) => o.id === D) ?? null;
    // D was at work then (listed); its words name src/throne-hill.js and ./hill.js, never server/hill.js.
    assert.ok(d, JSON.stringify(Object.values(others).map((x) => x.others)));
    assert.notEqual(d.names, 'path');
    assert.equal(seen?.session, C);
});

test('a request another session sent, its tag naming it by its id alone: the sending session\'s title from the index', { timeout: 120_000 }, async () => {
    await ready;
    const { edit: renamed } = await blame('note.md', '# Note, renamed');
    assert.deepEqual([renamed?.session, renamed?.request?.from, renamed?.request?.by_session, renamed?.request?.by], [F, 'session', E, TITLE_S]);
});
