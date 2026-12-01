// What the app's Settings ask of serve (serve.mjs): the privacy check tried on a text the person gives, the same check a
// session gets (their words, user name and kept values), with what it found by kind; the same through `keepplain
// privacy check`; and the rules the site gave for this computer's repositories, from rules.json. Run with Bun.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const SITE = 'http://127.0.0.1:9';
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-settings-')));
const home = join(temp, 'kp');
const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: SITE };
for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'KEEPPLAIN_RULES']) delete env[name];

// Two tokens of a kind: one the person kept (its hash in kept.json), one not; and a word of theirs to hide.
const TOKEN = 'ghp_Q7x9LmN2pR4sT6vW8yZ1aB3cD5eF7gH9jK2m';
const KEPT = 'ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
const TEXT = `Deploy for Globex failed.\nexport GITHUB_TOKEN=${TOKEN}\nretry with ${TOKEN} or ${KEPT}\nlog: C:\\Users\\mara\\work\\globex-billing\\out.txt`;
const H = 3_600_000;
const NOW = Date.now();

mkdirSync(home, { recursive: true });
writeFileSync(join(home, 'privacy.json'), JSON.stringify({ redact: ['Globex'] }));
writeFileSync(join(home, 'kept.json'), JSON.stringify({ sha256: [createHash('sha256').update(KEPT, 'utf8').digest('hex')] }));
// rules.json as the fetch keeps it: two repositories of this site, one of another site.
writeFileSync(join(home, 'rules.json'), JSON.stringify({
    off: {},
    repos: {
        [`${SITE}|f:/work/shop`]: { rules: 3, records: [{ id: '1' }, { id: '2' }, { id: '3' }], sections: [{ scope: 'personal', stack: 'laravel', label: 'Laravel', rules: 1 }, { scope: 'team', stack: 'laravel', label: 'Laravel', rules: 1 }, { scope: 'personal', stack: null, label: 'Everywhere', rules: 1 }, { scope: 'personal', stack: 'vue', label: 'Vue', rules: 0 }], team: { name: 'Acme', slug: 'acme', applies: true }, facts: { stacks: ['laravel', 'php'], owner: 'acme', have: [] }, checked_at: NOW - 2 * H },
        [`${SITE}|f:/work/blog`]: { rules: 1, sections: [{ scope: 'personal', stack: null, label: 'Everywhere', rules: 1 }], team: null, facts: { stacks: [], owner: null, have: [] }, checked_at: NOW - H },
        // Asked, never answered: no checked_at.
        [`${SITE}|f:/work/new`]: { rules: 0, sections: [], facts: { stacks: ['go'] } },
        ['https://keepplain.com|f:/work/shop']: { rules: 9, sections: [], facts: { stacks: ['laravel'] }, checked_at: NOW },
    },
}));

const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
const answers = new Map();
createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.id !== undefined && m.id !== null) answers.get(m.id)?.(m);
});
let next = 1;
const call = (method, params = {}) => new Promise((resolve) => {
    const id = next++;
    answers.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
});
const ok = async (method, params) => {
    const m = await call(method, params);
    if (m.error) throw new Error(`${method}: ${JSON.stringify(m.error)}`);
    return m.result;
};
// The server closed before its folder goes: Windows does not remove a file a process holds.
after(async () => {
    child.stdin.end();
    await once(child, 'exit');
    rmSync(temp, { recursive: true, force: true });
});

test('privacy.check: the person\'s words, keys and home folders hidden as a session\'s check hides them, by kind; nothing written', { timeout: 60_000 }, async () => {
    const before = readdirSync(home).sort();
    const r = await ok('privacy.check', { text: TEXT });
    assert.ok(!r.text.includes(TOKEN) && !r.text.includes('Globex') && !r.text.includes('mara'), r.text);
    assert.ok(r.text.includes(KEPT), 'a value the person kept goes as it is');
    assert.match(r.text, /Deploy for \[REDACTED:TERM\] failed\./);
    const by = Object.fromEntries(r.found.map((k) => [k.type, k]));
    // The token in three places, two different values, one of them (once) kept; the word twice, in any case.
    assert.deepEqual([by.GITHUB_TOKEN.count, by.GITHUB_TOKEN.values, by.GITHUB_TOKEN.kept, by.GITHUB_TOKEN.label], [3, 2, 1, 'GitHub token']);
    assert.deepEqual([by.TERM.count, r.words], [2, 1]);
    assert.ok(r.paths >= 1);
    assert.deepEqual(readdirSync(home).sort(), before, 'nothing written');
    assert.equal((await call('privacy.check', { text: 5 })).error.code, -32602);
});

test('keepplain privacy check --stdin: the same check, the text on stdin only', { timeout: 60_000 }, async () => {
    const out = execFileSync(process.execPath, [KEEPPLAIN, 'privacy', 'check', '--stdin', '--json'], { env, input: TEXT, encoding: 'utf8' });
    const r = JSON.parse(out.trim().split('\n').at(-1));
    assert.deepEqual(r, await ok('privacy.check', { text: TEXT }));
});

test('privacy check: at most 200,000 characters by both ways; a long Cyrillic text and UTF-16 from PowerShell come through whole', { timeout: 120_000 }, async () => {
    assert.equal((await call('privacy.check', { text: 'a'.repeat(200_001) })).error.code, -32602);
    assert.equal((await ok('privacy.check', { text: 'a'.repeat(200_000) })).text.length, 200_000);
    const cli = (input) => JSON.parse(execFileSync(process.execPath, [KEEPPLAIN, 'privacy', 'check', '--stdin', '--json'], { env, input, encoding: 'utf8', maxBuffer: 1 << 24 }).trim().split('\n').at(-1));
    assert.throws(() => execFileSync(process.execPath, [KEEPPLAIN, 'privacy', 'check', '--stdin'], { env, input: 'a'.repeat(200_001), stdio: 'pipe' }), /at most 200000 characters/);
    // Two bytes a letter, over many reads of stdin: a letter cut between two of them is no U+FFFD.
    const russian = 'Привет мир, Globex '.repeat(10_000);
    const r = cli(russian);
    assert.equal(r.text, russian.replaceAll('Globex', '[REDACTED:TERM]'));
    // What PowerShell 5.1's Out-File writes: UTF-16 with its BOM.
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Отчёт для Globex', 'utf16le')]);
    assert.equal(cli(utf16).text, 'Отчёт для [REDACTED:TERM]');
});

test('rules.status: the rules the site gave for each repository of this computer, the latest check first; on or off', { timeout: 60_000 }, async () => {
    const r = await ok('rules.status');
    assert.equal(r.on, true);
    assert.deepEqual(r.repositories.map((x) => [x.root, x.rules, x.stacks]), [['f:/work/blog', 1, []], ['f:/work/shop', 3, ['laravel', 'php']], ['f:/work/new', 0, ['go']]]);
    assert.equal(r.repositories[2].checked_at, null);
    assert.equal(r.checked_at, new Date(NOW - H).toISOString());
    const shop = r.repositories[1];
    assert.deepEqual([shop.team, shop.sections.map((x) => `${x.label}:${x.scope}:${x.rules}`)], [{ name: 'Acme', slug: 'acme', applies: true }, ['Laravel:personal:1', 'Laravel:team:1', 'Everywhere:personal:1']]);
    execFileSync(process.execPath, [KEEPPLAIN, 'rules', 'off', '--json'], { env, encoding: 'utf8' });
    assert.deepEqual([(await ok('rules.status')).on, (await ok('rules.status')).off_by], [false, 'computer']);
    execFileSync(process.execPath, [KEEPPLAIN, 'rules', 'on', '--json'], { env, encoding: 'utf8' });
    // Off for this run by the environment, whatever the computer says: a server of its own with KEEPPLAIN_RULES=0.
    const other = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env: { ...env, KEEPPLAIN_RULES: '0' }, stdio: ['pipe', 'pipe', 'pipe'] });
    const line = once(createInterface({ input: other.stdout }), 'line');
    other.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'rules.status', params: {} })}\n`);
    const { result } = JSON.parse((await line)[0]);
    other.stdin.end();
    await once(other, 'exit');
    assert.deepEqual([result.on, result.off_by, (await ok('rules.status')).on], [false, 'environment', true]);
});
