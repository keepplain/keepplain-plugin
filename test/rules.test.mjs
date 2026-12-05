// Rules in every session (KeepPlain plan: personal rules, stage 37): the repository's stacks found from its
// manifests, the person's own and their team's rules asked in the background against a stand-in for the site's
// /api/v1/rules, and the SessionStart hook handing the last answer to the agent without going to the network.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { promisify } from 'node:util';
import { matchRules, terms } from '../scripts/lib/rule-match.mjs';
import { summary } from '../scripts/lib/rules.mjs';
import { detectStacks } from '../scripts/lib/stacks.mjs';
import { coders, hookCommand, waitFor } from './helpers.mjs';

const run = promisify(execFile);
const TOKEN = 'ct_member_token';
const TEXT = "## KeepPlain rules\nWhere coding agents went wrong before on this repository's stack.\n\n### Acme team: Laravel\n- Workers stop after a deploy — Call horizon:terminate.\n\n### Your rules: Laravel\n- Runs artisan on the host — Run it in the app container.\n\n### Your rules: Everywhere\n- Says it is done without running it — Run it first.\n";
// The start of a session gets the rules for every session; a stack's come with the prompts they matter for.
const START = '## KeepPlain rules\nWhere coding agents went wrong before, whatever the task.\n\n### Your rules: Everywhere\n- Says it is done without running it — Run it first.\n';
const MATCHED = [
    { id: 'r1', scope: 'team', stack: 'laravel', label: 'Laravel', from: 'Acme team', line: 'Workers stop after a deploy — Call horizon:terminate.', keywords: ['horizon', 'queue', 'очередь', 'deploy', 'деплой', 'worker', 'воркер'] },
    { id: 'r2', scope: 'personal', stack: 'laravel', label: 'Laravel', from: 'yours', line: 'Runs artisan on the host — Run it in the app container.', keywords: ['artisan', 'migration', 'миграция', 'container'] },
];

let answer = 'rules';
const requests = [];
const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    requests.push({ url: req.url, auth: req.headers.authorization ?? null, etag: req.headers['if-none-match'] ?? null });
    if (answer === 'fail') return res.writeHead(503).end();
    if (url.pathname !== '/api/v1/rules') return res.writeHead(404).end();
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401, { 'Content-Type': 'application/json' }).end('{}');
    if (req.headers['if-none-match'] === '"abc123abc123"' && answer === 'rules') return res.writeHead(304, { ETag: '"abc123abc123"' }).end();
    const body = answer === 'none' || answer === 'off'
        ? { hash: '', text: '', stacks: ['laravel'], team: null, sections: [], rules: 0, url: 'http://x/rules', off: answer === 'off' }
        : {
            hash: 'abc123abc123',
            text: START,
            full_text: TEXT,
            matched: MATCHED,
            // Since M2 the site also returns every rule with a stable id and a content version (SessionRules::records()).
            records: [
                { ...MATCHED[0], version: 'ver-r1', scope: 'team' },
                { ...MATCHED[1], version: 'ver-r2', scope: 'personal' },
                { id: 'r3', version: 'ver-r3', scope: 'everywhere', stack: '*', label: 'Everywhere', from: 'yours', line: 'Says it is done without running it — Run it first.', keywords: [] },
            ],
            stacks: url.searchParams.get('stacks').split(','),
            team: { slug: 'acme', name: 'Acme', applies: true },
            sections: [
                { scope: 'team', stack: 'laravel', label: 'Laravel', name: 'team-acme-laravel', hash: 'x', rules: 1, in_repository: false },
                { scope: 'personal', stack: 'laravel', label: 'Laravel', name: 'me-laravel', hash: 'y', rules: 1, in_repository: false },
                { scope: 'personal', stack: '*', label: 'Everywhere', name: 'me-everywhere', hash: 'z', rules: 1, in_repository: false },
            ],
            rules: 3,
            url: 'http://x/rules',
        };
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: `"${body.hash}"` }).end(JSON.stringify(body));
});

const home = mkdtempSync(join(tmpdir(), 'ct-rules-'));
let repo;
let env;
before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    env = { ...process.env, KEEPPLAIN_URL: `http://127.0.0.1:${server.address().port}`, KEEPPLAIN_HOME: join(home, 'ct'), CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_NO_BROWSER: '1' };
    for (const name of ['KEEPPLAIN_TOKEN', 'KEEPPLAIN_RULES', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[name];
});
after(() => server.close());
// A Laravel repository of the Acme organisation on GitHub, with a fresh state file.
beforeEach(() => {
    answer = 'rules';
    requests.length = 0;
    rmSync(join(home, 'ct', 'rules.json'), { force: true });
    repo = realpathSync(mkdtempSync(join(home, 'repo-')));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:Acme/shop.git'], { cwd: repo });
    writeFileSync(join(repo, 'composer.json'), JSON.stringify({ require: { 'laravel/framework': '^12.0' } }));
    mkdirSync(join(repo, 'app'));
});

const signedIn = { KEEPPLAIN_TOKEN: TOKEN };
const state = () => (existsSync(join(home, 'ct', 'rules.json')) ? JSON.parse(readFileSync(join(home, 'ct', 'rules.json'), 'utf8')) : { repos: {} });
const entry = () => Object.values(state().repos)[0];
// A fetch a hook started in the background is answered before the next test begins: its request is not the next
// test's (5.12.2026: a prompt starts one too, and on a slow machine it came in after the next test had begun).
afterEach(() => waitFor(() => Object.keys(state().pending ?? {}).length === 0));
const startHook = (extra = {}, [program, args] = hookCommand('session-start'), cwd = join(repo, 'app')) => new Promise((resolve, reject) => {
    const child = execFile(program, args, { env: { ...env, ...extra } }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    child.stdin.end(JSON.stringify({ session_id: '0b5e2c1a-7d4f-4e2b-9a3c-6f1d8e2b4a70', conversation_id: '0b5e2c1a-7d4f-4e2b-9a3c-6f1d8e2b4a70', cwd, workspace_roots: [cwd], hook_event_name: 'SessionStart', source: 'startup' }));
});
const cli = (args, extra = {}) => run(...coders(['rules', ...args]), { env: { ...env, ...extra }, cwd: join(repo, 'app') }).then(({ stdout }) => ({ ok: true, out: stdout }), (e) => ({ ok: false, out: e.stdout + e.stderr }));

test('the stacks of a repository: frameworks first, from its root and one folder down, nothing from dependencies', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-stacks-'));
    writeFileSync(join(dir, 'composer.json'), JSON.stringify({ require: { php: '^8.3', 'laravel/framework': '^12.0', 'inertiajs/inertia-laravel': '^2.0' } }));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ devDependencies: { vue: '^3.5', vite: '^7', tailwindcss: '^4', typescript: '^5' } }));
    writeFileSync(join(dir, 'compose.yaml'), 'services: {}\n');
    mkdirSync(join(dir, 'api'));
    writeFileSync(join(dir, 'api', 'requirements.txt'), 'fastapi==0.115\nuvicorn\n');
    mkdirSync(join(dir, 'node_modules', 'next'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'next', 'package.json'), JSON.stringify({ dependencies: { react: '19' } }));

    assert.deepEqual(detectStacks(dir), ['fastapi', 'laravel', 'inertia', 'vue', 'php', 'python', 'typescript', 'docker', 'tailwind', 'vite']);
    assert.deepEqual(detectStacks(mkdtempSync(join(tmpdir(), 'ct-empty-'))), []);
});

test('the rules are fetched in the background; since M2 the rule text is fed only through the memory store, and an agent without one is shown a pointer, never the text', async () => {
    // The first start has nothing yet: it asks in the background and says nothing.
    assert.equal(await startHook(signedIn), '');
    await waitFor(() => entry()?.hash === 'abc123abc123');
    const asked = new URL(requests[0].url, 'http://x');
    assert.equal(asked.pathname, '/api/v1/rules');
    assert.deepEqual(Object.fromEntries(asked.searchParams), { stacks: 'laravel,php', owner: 'acme' }, 'only the stacks and the GitHub owner leave the computer');
    assert.equal(requests[0].auth, `Bearer ${TOKEN}`);

    // Since M2 the fetched rule text is no longer fed to the session here (the owner's decision: not fed anywhere until
    // the person accepts it). `rules-fetch` writes the rules into the memory store as candidates, fed only once accepted,
    // through the memory — Bun's SQLite, covered in full-store.spec.mjs and the live run. This hook runs under Node, which
    // has no store, so the agent is shown one pointer line — a count, never the rule text — to install and accept them.
    const first = JSON.parse(await startHook(signedIn));
    assert.match(first.systemMessage, /you have 3 rules from the site\. Install the KeepPlain program and accept them/);
    assert.equal(first.hookSpecificOutput?.additionalContext, undefined, 'no rule text is fed');
    assert.ok(!JSON.stringify(first).includes('horizon') && !JSON.stringify(first).includes('Says it is done'), 'the pointer carries no rule text');
    // Codex the same pointer; Cursor gets no rule text either.
    const codex = JSON.parse(await startHook(signedIn, coders(['hook', 'codex', 'session-start'])));
    assert.match(codex.systemMessage, /you have 3 rules from the site/);
    assert.ok(!JSON.stringify(codex).includes('horizon'));
    const cursor = JSON.parse(await startHook(signedIn, coders(['hook', 'cursor', 'session-start'])));
    assert.ok(!cursor.additional_context.includes('horizon') && !cursor.additional_context.includes('Runs artisan'), 'Cursor gets no rule text');
    assert.match(cursor.additional_context, /client=cursor_plugin\nsession_id=0b5e2c1a-7d4f-4e2b-9a3c-6f1d8e2b4a70\n/, 'the attach line still goes, the id alone on its line');
    assert.equal(requests.length, 1, 'fetched a moment ago: no new ask');
});

const promptHook = (prompt, extra = {}, sessionId = '0b5e2c1a-7d4f-4e2b-9a3c-6f1d8e2b4a70', [program, args] = hookCommand('prompt')) => new Promise((resolve, reject) => {
    const child = execFile(program, args, { env: { ...env, ...extra } }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
    child.stdin.end(JSON.stringify({ session_id: sessionId, cwd: join(repo, 'app'), hook_event_name: 'UserPromptSubmit', prompt }));
});

test('since M2 a prompt gets its rules only through the memory store, so under Node a matching prompt adds nothing', async () => {
    await startHook(signedIn);
    await waitFor(() => entry()?.hash === 'abc123abc123');
    const before = requests.length;

    // A prompt that once added the stack's rule now adds nothing: a prompt's rules come from the memory store (the
    // triggered records a person accepted, matched the same way — covered under Bun in full-store.spec.mjs and the live
    // run), and this Node hook has no store. The matching of a triggered record to a prompt is unit-tested below.
    assert.equal(await promptHook('Поправь отступы у кнопки в шапке', signedIn), '');
    assert.equal(await promptHook('Почини воркеры очередей, после деплоя они опять остановились', signedIn), '');
    assert.equal(await promptHook('Now add a migration and run artisan migrate', signedIn), '');
    // Codex the same.
    assert.equal(await promptHook('Workers of the queue die after each deploy', signedIn, '2d7a4e3c-9f6b-4a4d-bc5e-8b3fa04d6c92', coders(['hook', 'codex', 'prompt'])), '');

    assert.equal(requests.length, before, 'the prompt never leaves the computer');
    // Off, or signed out: nothing either.
    assert.equal(await promptHook('Почини воркеры очередей', { ...signedIn, KEEPPLAIN_RULES: '0' }, '3e8b5f4d-0a7c-4b5e-8d6f-9c4a1b5e7da3'), '');
    assert.equal(await promptHook('Почини воркеры очередей', {}, '3e8b5f4d-0a7c-4b5e-8d6f-9c4a1b5e7da3'), '');
});

test('a question of where code came from sends the agent to the memory of its sessions, rules on or off', async () => {
    const said = JSON.parse(await promptHook('Откуда взялся BackfillDailyProductMetrics ?', { ...signedIn, KEEPPLAIN_RULES: '0' }, '4f9c6a5e-1b8d-4c6f-9e7a-0d5b2c6f8eb4'));
    assert.match(said.hookSpecificOutput.additionalContext, /^KeepPlain: this prompt asks where code came from/);
    assert.match(said.hookSpecificOutput.additionalContext, /search_my_work .* \/keepplain:resume skill/);
    assert.match(said.hookSpecificOutput.additionalContext, /search_my_work with project_key [0-9a-f]{64},/, "the repository's own key, not one the agent makes up");
    assert.match(said.hookSpecificOutput.additionalContext, /the commit with its Agent-Session trailer values and its subject/, 'the subject finds the commit\'s turn in a session that made several');
    assert.match(await promptHook('Who added the retry in this job?', signedIn, '4f9c6a5e-1b8d-4c6f-9e7a-0d5b2c6f8eb4', coders(['hook', 'codex', 'prompt'])), /\$keepplain:resume skill/);
    // Signed out the memory cannot be asked: nothing.
    assert.equal(await promptHook('Откуда взялся BackfillDailyProductMetrics ?', {}, '4f9c6a5e-1b8d-4c6f-9e7a-0d5b2c6f8eb4'), '');
});

test('words meet across forms and languages, and a weak match is no match', () => {
    assert.ok(terms('Очереди и воркеры').has('очере'));
    assert.ok(terms('очередь').has('очере'));
    assert.ok(terms('workers').has('worke') && terms('worker').has('worke'));
    assert.equal(terms('и в на the and 123').size, 0);
    const rules = MATCHED;
    assert.deepEqual(matchRules('почему падает очередь', rules).map((r) => r.id), ['r1'], 'one keyword is enough');
    assert.deepEqual(matchRules('the app container', rules).map((r) => r.id), ['r2']);
    assert.deepEqual(matchRules('the host', rules), [], 'one word of the rule itself is not');
    assert.deepEqual(matchRules('очередь', rules, new Set(['r1'])), [], 'given already');
});

test('an hour later it asks again with the version it has, and a change of the stacks asks at once', async () => {
    await startHook(signedIn);
    await waitFor(() => entry()?.hash);
    const old = state();
    for (const e of Object.values(old.repos)) e.checked_at = 0;
    writeFileSync(join(home, 'ct', 'rules.json'), JSON.stringify(old));

    await startHook(signedIn);
    await waitFor(() => entry()?.checked_at > 0);
    assert.equal(requests[1].etag, '"abc123abc123"');
    assert.equal(entry().full, TEXT, '304 keeps the text');

    // A package.json appears: new stacks, asked now, with no version (the answer is another one).
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ dependencies: { vue: '^3' } }));
    answer = 'none';
    await startHook(signedIn);
    await waitFor(() => requests.length === 3);
    await waitFor(() => entry()?.text === '');
    assert.equal(new URL(requests[2].url, 'http://x').searchParams.get('stacks'), 'laravel,vue,javascript,php');
    assert.equal(requests[2].etag, null);
    assert.equal(await startHook(signedIn), '', 'no rules: nothing for the agent');
});

test('a team block already in the repository is named, so the site leaves it out', async () => {
    mkdirSync(join(repo, '.keepplain'));
    writeFileSync(join(repo, '.keepplain', 'uses.json'), JSON.stringify([{ team: 'acme', stack: 'laravel', hash: 'a1a1', format: 'rule', agent: 'claude', path: 'CLAUDE.md' }]));
    await startHook(signedIn);
    const asked = () => requests.find((r) => r.url.startsWith('/api/v1/rules'));
    await waitFor(() => asked());
    assert.equal(new URL(asked().url, 'http://x').searchParams.get('have'), 'team-acme-laravel');
    // The team block's own check went too (team-rules.mjs): let both finish before the next test.
    await waitFor(() => requests.some((r) => r.url.startsWith('/t/')) && entry());
});

test('off on this computer, by the environment, or signed out: nothing asked, nothing added', async () => {
    // A team's block in the repository's files: its check is a question about rules too.
    mkdirSync(join(repo, '.keepplain'));
    writeFileSync(join(repo, '.keepplain', 'uses.json'), JSON.stringify([{ team: 'acme', stack: 'laravel', hash: 'a1a1', format: 'rule', agent: 'claude', path: 'CLAUDE.md' }]));
    // The words say what off does: the site is not asked at all; the rules accepted already stay (the memory has them),
    // and the team's block works as written, the person just not told of a change.
    const off = await cli(['off'], signedIn);
    assert.equal(off.ok, true);
    assert.match(off.out, /a session asks .* nothing about rules, and nothing new from it waits in the memory\. The rules you accepted already stay in force .* a team's block in a repository's files works as written; you are just not told when the team changes it/);
    // Never checked: due, so only the switch keeps the check from going.
    rmSync(join(home, 'ct', 'team-rules.json'), { force: true });
    assert.equal(await startHook(signedIn), '');
    assert.equal(await startHook({ ...signedIn, KEEPPLAIN_RULES: '0' }), '');
    assert.equal(await startHook(), '');
    // What an earlier check found is not said either: off, the person is not told of a change.
    writeFileSync(join(home, 'ct', 'team-rules.json'), JSON.stringify({ [`${env.KEEPPLAIN_URL}|acme|laravel`]: { hash: 'b2b2', changes: [], checked_at: Date.now() } }));
    assert.equal(await startHook(signedIn), '');
    await cli(['on'], signedIn);
    assert.match(await startHook(signedIn), /The acme team changed its rules for laravel/, 'on, it is said');
    // That start's own fetch in the background: let it finish before counting again.
    await waitFor(() => requests.some((r) => r.url.startsWith('/api/v1/rules')) && entry());
    await cli(['off'], signedIn);
    requests.length = 0;
    rmSync(join(home, 'ct', 'team-rules.json'), { force: true });
    rmSync(join(home, 'ct', 'rules.json'), { force: true });
    await cli(['off'], signedIn);
    // `rules` with nothing kept: says it is off and how to ask, and asks nothing; --refresh is the person asking.
    const shown = await cli([], signedIn);
    assert.match(shown.out, /Rules are off on this computer: a session asks .* nothing about rules, and nothing is kept for this repository\.\n.*rules on turns them on; .*rules --refresh asks the site once now/);
    // The check itself, as a hook from before the switch would start it: nothing either.
    await run(...coders(['team-rules-check', `--cwd=${repo}`]), { env: { ...env, ...signedIn } });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(requests.map((r) => r.url), [], 'not the rules, not the team block');
    assert.ok((await cli(['--refresh'], signedIn)).out.includes('Rules are off on this computer'));
    assert.equal(requests.filter((r) => r.url.startsWith('/api/v1/rules')).length, 1);
    requests.length = 0;
    rmSync(join(repo, '.keepplain'), { recursive: true });
    rmSync(join(home, 'ct', 'rules.json'), { force: true });

    const on = await cli(['on'], signedIn);
    // On: asked hourly; here (Node, no memory store) a session is only told how many, never given the text.
    assert.match(on.out, /Rules are on: once an hour a session here asks .* Without the KeepPlain program there is no memory here: a session is only told how many there are/);
    await startHook(signedIn);
    await waitFor(() => requests.length === 1);
    await startHook({ ...signedIn, KEEPPLAIN_RULES: '0' });
    await waitFor(() => entry()?.hash);
    assert.equal(await startHook({ ...signedIn, KEEPPLAIN_RULES: '0' }), '');
});

test('`rules` shows what the site has for this repository, and why; not that a session got it', async () => {
    const shown = await cli([], signedIn);
    assert.equal(shown.ok, true, shown.out);
    assert.match(shown.out, /Stacks found: laravel, php/);
    assert.match(shown.out, /GitHub owner acme: the Acme team's\. Its rules come first\./);
    assert.match(shown.out, /The site has 3 rules for this repository: Laravel \(1 from Acme, 1 yours\), Everywhere \(1 yours\):/);
    assert.ok(!shown.out.includes('to this session'), 'since M2 a session gets only the accepted ones');
    assert.match(shown.out, /Once accepted, the rules for Laravel come with the prompts they matter for/);
    assert.ok(shown.out.includes('- Runs artisan on the host — Run it in the app container.'));
    assert.match(shown.out, /Change them: http:\/\/x\/rules/);

    const out = await cli([], {});
    assert.equal(out.ok, false);

    // Turned off for the account on the site: said, and nothing for the agent.
    answer = 'off';
    assert.match((await cli(['--refresh'], signedIn)).out, /Rules are turned off for your account on the site/);
    assert.equal(await startHook(signedIn), '');
    rmSync(join(repo, 'composer.json'));
    assert.match((await cli(['--refresh'], signedIn)).out, /No stack found .*: only your rules for every session apply here\./);
});

test('rules --refresh --json asks the site now, signed in; not signed in it says not_connected and asks nothing (3.12.2026)', async () => {
    const last = (r) => JSON.parse(r.out.trim().split('\n').pop());
    // The account is optional, and the rules are the site's: a refresh without one is refused, not answered {rules: true}.
    const out = await cli(['--refresh', '--json'], {});
    assert.equal(out.ok, false);
    assert.equal(last(out).code, 'not_connected');
    assert.match(last(out).error, /^Your rules come from the site\. This computer is not connected to /);
    assert.equal(requests.length, 0, 'nothing asked');
    // Switching them stays local, signed in or not.
    assert.deepEqual(last(await cli(['off', '--json'], {})), { rules: false });
    assert.deepEqual(last(await cli(['on', '--json'], {})), { rules: true });

    const refreshed = await cli(['--refresh', '--json'], signedIn);
    assert.equal(refreshed.ok, true, refreshed.out);
    assert.deepEqual(last(refreshed), { rules: true, refreshed: true, records: 3, off_on_site: false });
    assert.equal(requests.filter((r) => r.url.startsWith('/api/v1/rules')).length, 1);
});

test('a failed ask waits an hour, not the next start: the rules and a team block alike', async () => {
    rmSync(join(home, 'ct', 'team-rules.json'), { force: true });
    mkdirSync(join(repo, '.keepplain'));
    writeFileSync(join(repo, '.keepplain', 'uses.json'), JSON.stringify([{ team: 'acme', stack: 'laravel', hash: 'a1a1', format: 'rule', agent: 'claude', path: 'CLAUDE.md' }]));
    answer = 'fail';
    await startHook(signedIn);
    await waitFor(() => requests.some((r) => r.url.startsWith('/t/')) && requests.some((r) => r.url.startsWith('/api/v1/rules')));
    await waitFor(() => Object.keys(state().failed ?? {}).length === 1 && JSON.parse(readFileSync(join(home, 'ct', 'team-rules.json'), 'utf8'))[Object.keys(JSON.parse(readFileSync(join(home, 'ct', 'team-rules.json'), 'utf8')))[0]]?.failed_at);
    const asked = requests.length;
    answer = 'rules';
    await startHook(signedIn);
    await startHook(signedIn);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(requests.length, asked, 'nothing asked again within the hour');
    // The person asking is never held back.
    assert.equal((await cli(['--refresh'], signedIn)).ok, true);
    assert.equal(requests.length, asked + 1);
    rmSync(join(home, 'ct', 'team-rules.json'), { force: true });
});

test('asked only where rules apply: a git repository or a folder with a stack, not the home or a scratch folder', async () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ct-scratch-')));
    await startHook(signedIn, hookCommand('session-start'), scratch);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(requests.length, 0, 'a folder of nothing: not asked');
    writeFileSync(join(scratch, 'composer.json'), JSON.stringify({ require: { 'laravel/framework': '^12.0' } }));
    await startHook(signedIn, hookCommand('session-start'), scratch);
    await waitFor(() => requests.length === 1);
    assert.equal(new URL(requests[0].url, 'http://x').searchParams.get('stacks'), 'laravel,php');
    // A git repository with no stack: its rules for every session, and its team's by its owner.
    rmSync(join(repo, 'composer.json'));
    await startHook(signedIn);
    await waitFor(() => requests.length === 2);
});

test('a stack added during a session is asked about at its next prompt, once; a prompt with nothing changed asks nothing (5.12.2026)', async () => {
    // A session in a git repository with no stack yet: the start asks for the rules for every session.
    rmSync(join(repo, 'composer.json'));
    await startHook(signedIn);
    await waitFor(() => entry()?.checked_at > 0);
    assert.equal(new URL(requests[0].url, 'http://x').searchParams.get('stacks'), '');
    // Prompts with nothing changed: no ask, the hourly one is the start's, even when an hour has passed.
    const old = state();
    for (const e of Object.values(old.repos)) e.checked_at = 1;
    writeFileSync(join(home, 'ct', 'rules.json'), JSON.stringify(old));
    await promptHook('fix the login form', signedIn);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(requests.length, 1, 'nothing changed: the prompt asks nothing');

    // The session writes a composer.json: the next prompt asks about Laravel now, and the one right after does not again.
    writeFileSync(join(repo, 'composer.json'), JSON.stringify({ require: { 'laravel/framework': '^12.0' } }));
    await promptHook('add a migration', signedIn);
    await promptHook('and run it', signedIn);
    await waitFor(() => entry()?.facts?.stacks?.includes('laravel'));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(requests.length, 2, 'one ask for the new stack');
    assert.equal(new URL(requests[1].url, 'http://x').searchParams.get('stacks'), 'laravel,php');
    assert.equal(Object.keys(state().pending ?? {}).length, 0, 'the answer clears the started mark');

    // Off on this computer: a prompt asks nothing, whatever changed.
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ dependencies: { vue: '^3' } }));
    await promptHook('style it', { ...signedIn, KEEPPLAIN_RULES: '0' });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(requests.length, 2);
});

test('the line for the person names each stack and whose rules', () => {
    assert.equal(summary({ rules: 1, team: null, sections: [{ scope: 'personal', label: 'Go', rules: 1 }] }), 'KeepPlain added 1 rule to this session: Go (1 yours)');
});
