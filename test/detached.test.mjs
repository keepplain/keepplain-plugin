// lib/detached.mjs: a process of its own, started on Windows through Windows PowerShell where Windows keeps it, not where
// PATH says (the app's window may have a PATH without it); and when it cannot be started, why.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { powershellPath, startDetached } from '../scripts/lib/detached.mjs';

const windows = process.platform === 'win32';

/** Whether process $pid is alive. */
const alive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e?.code === 'EPERM';
    }
};

test('Windows PowerShell where Windows keeps it', () => {
    assert.equal(powershellPath({ SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.equal(powershellPath({ windir: 'E:\\W' }), 'E:\\W\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

test('started with a PATH that has no PowerShell in it', { skip: !windows && 'Windows only', timeout: 60_000 }, () => {
    const child = startDetached(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { ...process.env, PATH: '', Path: '' });
    assert.ok(child.pid, child.error);
    assert.ok(alive(child.pid));
    process.kill(child.pid);
});

test('not started: no pid, and why', { skip: !windows && 'Windows only', timeout: 60_000 }, () => {
    const child = startDetached(process.execPath, ['-e', '0'], process.env, { shell: 'C:\\no-such-folder\\powershell.exe' });
    assert.deepEqual([child.pid, child.exitCode], [null, 1]);
    assert.match(child.error, /Windows PowerShell could not be run \(C:\\no-such-folder\\powershell\.exe: ENOENT\)/);
});
