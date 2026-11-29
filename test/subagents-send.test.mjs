// A Claude Code session with subagents, as the plugin sends it (lib/slim.mjs, SUBAGENTS: the contract): the folder of
// the made-up session the site's fixtures hold (test/fixtures/slim/claude-code-subagents.*), put where Claude Code
// keeps it, previewed. What would go is the site's own slimming of the session with its subagents, checked for privacy.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { privacyScan } from '../scripts/lib/privacy-settings.mjs';
import { coders } from './helpers.mjs';

const run = promisify(execFile);
const fixture = (name) => fileURLToPath(new URL(`./fixtures/slim/${name}`, import.meta.url));
const parse = (text) => text.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
const id = 'c0ffee00-0000-4000-8000-000000005a6e';

function sessionFolder(home) {
    const project = join(home, 'projects', '-home-you-harbor');
    mkdirSync(project, { recursive: true });
    copyFileSync(fixture('claude-code-subagents.jsonl'), join(project, `${id}.jsonl`));
    const given = JSON.parse(readFileSync(fixture('claude-code-subagents.files.json'), 'utf8'));
    for (const f of given.files) {
        const path = join(project, id, f.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, f.text);
        if (f.meta) writeFileSync(path.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(f.meta));
    }
    for (const [run, text] of Object.entries(given.journals)) writeFileSync(join(project, id, 'subagents', 'workflows', run, 'journal.jsonl'), text);

    return given;
}

async function preview(home) {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: home, TMPDIR: join(home, 'tmp'), TEMP: join(home, 'tmp'), TMP: join(home, 'tmp'), KEEPPLAIN_HOME: join(home, 'kp'), KEEPPLAIN_URL: 'http://127.0.0.1:9', KEEPPLAIN_NO_UPDATE_CHECK: '1' };
    for (const name of ['CLAUDECODE', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'KEEPPLAIN_TOKEN']) delete env[name];
    mkdirSync(env.TMPDIR, { recursive: true });
    const { stdout } = await run(...coders(['preview', id, '--whole', '--json']), { env });
    const sent = gunzipSync(readFileSync(join(env.TMPDIR, 'keepplain', `${id}.jsonl.gz`))).toString('utf8');
    process.env.KEEPPLAIN_HOME = env.KEEPPLAIN_HOME;

    return { answer: JSON.parse(stdout.trim().split('\n').at(-1)), sent };
}

test('a session goes with its subagents: their heads and conversations after its own lines, one privacy check for all', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ct-subagents-'));
    sessionFolder(home);
    const { answer, sent } = await preview(home);

    // The site's slimming of the same folder (claude-code-subagents.with.slim.jsonl), made as the session was going.
    // Read a day later, the subagent that had not reported yet is one that never did.
    const site = parse(readFileSync(fixture('claude-code-subagents.with.slim.jsonl'), 'utf8')).map((l) => (l.type === 'subagent' && l.status === 'running' ? { ...l, status: 'no_report' } : l));
    assert.deepEqual(parse(sent), parse(privacyScan().jsonl(site.map((l) => JSON.stringify(l)).join('\n'))));
    assert.deepEqual(answer.subagents, { count: 8, workflows: 1, left_out: 0, calls: site.filter((l) => l.type === 'subagent').reduce((n, l) => n + l.stats.calls, 0), running: 0 });
});
