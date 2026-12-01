// index.run when the run cannot be started (serve.mjs): an error that says why, not "started" with no run and nothing
// after (the app's check, finding 9). Windows: the run is started through Windows PowerShell where Windows keeps it, and
// here that folder is not there. Run with Bun.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));

test('index.run that could not start the run: -32603 not_started with the reason, and no index.finished after', { skip: process.platform !== 'win32' && 'Windows only', timeout: 60_000 }, async () => {
    const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-index-start-')));
    const home = join(temp, 'kp');
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex'), KEEPPLAIN_NO_UPDATE_CHECK: '1', KEEPPLAIN_URL: 'http://127.0.0.1:9', SystemRoot: join(temp, 'no-windows') };
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'SYSTEMROOT']) delete env[name];
    const child = spawn(process.execPath, [KEEPPLAIN, 'serve', '--stdio'], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = [];
    const waiting = [];
    createInterface({ input: child.stdout }).on('line', (line) => {
        const m = JSON.parse(line);
        lines.push(m);
        waiting.shift()?.(m);
    });
    try {
        const answer = new Promise((resolve) => waiting.push(resolve));
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'index.run', params: {} })}\n`);
        const m = await answer;
        assert.equal(m.error?.code, -32603, JSON.stringify(m));
        assert.equal(m.error.data.why, 'not_started');
        assert.match(m.error.message, /The index run could not be started: Windows PowerShell could not be run \(.*no-windows.*powershell\.exe: ENOENT\)/);
        // What a watch of a run that never began would tell after it: nothing.
        await new Promise((resolve) => setTimeout(resolve, 2500));
        assert.deepEqual(lines.filter((l) => l.method === 'index.finished'), []);
    } finally {
        child.stdin.end();
        await once(child, 'exit');
        rmSync(temp, { recursive: true, force: true });
    }
});
