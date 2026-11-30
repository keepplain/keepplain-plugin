/**
 * A process of its own that outlives the one that starts it (an index run `serve` starts for the app, the run after an
 * update), started with none of the starter's handles.
 *
 * On Windows a child made by CreateProcess with handles to inherit (Node's and Bun's spawn: libuv always asks for it)
 * gets every inheritable handle of its parent, which got its own parent's: the app's window starts `serve`, `serve`
 * starts the run, and the run held the window's listening socket after the window closed (the app's check, finding
 * 19). There is no way to start a child of Node without that, so the run is started through the shell (PowerShell's
 * Start-Process, ShellExecute), which hands the new process no handle; its environment is passed on. PowerShell itself
 * lives a second. Its own exit code is not known then: the run's end is seen by its process being gone, and what it did
 * by its state file (index.mjs, writeState), as before.
 *
 * Elsewhere detached and its standard streams ignored is enough: Node, Bun and Chromium open every descriptor with
 * close-on-exec, so the new program has none of them (read in their code, not checked on macOS or Linux here).
 */
import { spawn, spawnSync } from 'node:child_process';

/** An argument as Windows' command line takes it (the C runtime's rules: quotes, and the backslashes before one). */
export function windowsArg(arg) {
    const a = String(arg);
    if (a !== '' && !/[\s"]/.test(a)) return a;

    return `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

/** Whether process $pid is alive. */
function alive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e?.code === 'EPERM';
    }
}

/**
 * Starts $command with $argv and $env, detached, its streams ignored: {pid, exitCode, signalCode} as a child process
 * has them (exitCode null while it runs; on Windows 0 once it is gone, its own code not known), or with exitCode 1 and
 * pid null when it could not be started.
 */
export function startDetached(command, argv, env, { platform = process.platform, every = 500 } = {}) {
    if (platform !== 'win32') {
        const child = spawn(command, argv, { detached: true, stdio: 'ignore', windowsHide: true, env });
        child.on('error', () => {});
        child.unref();
        return child;
    }
    const started = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Start-Process -FilePath $env:KP_START_FILE -ArgumentList $env:KP_START_ARGS -WindowStyle Hidden -PassThru).Id'], {
        env: { ...env, KP_START_FILE: command, KP_START_ARGS: argv.map(windowsArg).join(' ') }, encoding: 'utf8', windowsHide: true, timeout: 30_000,
    });
    const pid = Number(String(started.stdout ?? '').trim()) || null;
    const child = { pid, exitCode: pid ? null : 1, signalCode: null, detachedByShell: true };
    if (pid) {
        const timer = setInterval(() => {
            if (alive(pid)) return;
            child.exitCode = 0;
            clearInterval(timer);
        }, every);
        timer.unref?.();
    }

    return child;
}
