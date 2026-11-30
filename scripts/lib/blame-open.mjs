/**
 * `keepplain blame --open <file>[:line[-line]]`: opens the KeepPlain app on its Blame screen at that file and those
 * lines, from an editor (a VS Code task, a JetBrains External Tool, Cursor). It works nothing out itself: it checks the
 * file as blame.file does (it exists, is a file, is in a git repository: serve-blame.mjs, blameError's reasons), gives
 * its path in the long form (realpath: no 8.3 short names, junctions and links followed, Git Bash's /f/… made F:/…), and
 * hands the system the app's address:
 *
 *   keepplain://blame?file=<absolute path, percent-encoded>&line=<n>[&to=<n>]
 *
 * The app answers it (its handler of the address, one instance). Opened without a shell, the address one argument of
 * the program that opens it: Windows, rundll32 url.dll,FileProtocolHandler (start is cmd's, which would read the & of
 * the address as its own); macOS, open; Linux, xdg-open. Whether anything answers keepplain:// is asked first where the
 * system can say (Windows: the registry; Linux: xdg-mime), and said (a sentence, exit code 1; with --json, code
 * app_not_installed), not left to a silent dialog. A file blame.file would refuse: its reason as code (not_found,
 * folder, binary, not_git, not_in_repository), and a line past the file's end (past_end), before anything is started.
 * A target "C:5" is a path (a drive's), never a file "C" at line 5; this computer's own share (\\localhost\F$\…) and
 * Git Bash's /tmp/… are taken as their Windows paths; another Git Bash path (/usr/…) is not there.
 */
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import { lineCount, locate } from './blame.mjs';
import { localPath } from './paths.mjs';
import { Failure } from './failure.mjs';

const run = promisify(execFile);

/** What the system runs a program with: {code, stdout, stderr}, never throwing for a non-zero exit. */
async function system(command, args) {
    try {
        const { stdout, stderr } = await run(command, args, { encoding: 'utf8', timeout: 15_000, windowsHide: true });
        return { code: 0, stdout, stderr };
    } catch (e) {
        return { code: typeof e.code === 'number' ? e.code : 1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? e.message ?? '') };
    }
}

/**
 * "<file>[:line[-line]]" → {file, line, to}. The lines only from the end, digits only: a Windows path's own colon
 * (C:\…) and one in a file's name stay the file's.
 */
export function parseTarget(arg) {
    const text = String(arg ?? '').trim();
    if (!text) throw new Failure('Which file? keepplain blame --open <file>[:line[-line]]');
    // An editor's macro with nothing in it (JetBrains' $SelectionStartLine$-$SelectionEndLine$ with no selection) leaves
    // "file:-" or "file:5-": no line, or the one.
    const m = /^(.+?):(\d*)(?:-(\d*))?$/.exec(text);
    // "C:5" alone is no file with a line: a drive; "C:" neither.
    if (!m || /^[A-Za-z]$/.test(m[1]) || (m[2] === '' && m[3] === undefined)) return { file: text, line: null, to: null };
    if (m[2] === '') return { file: m[1], line: null, to: null };
    const [line, to] = [Number(m[2]), m[3] ? Number(m[3]) : null];
    if (line < 1 || (to !== null && to < line)) throw new Failure(`Lines are from 1, the last not before the first: ${text}`);

    return { file: m[1], line, to };
}

/**
 * The file's absolute path in its long form, as the app and the index name it: a Git Bash path (/f/dev/…) made a
 * Windows one, then the real path (8.3 short names long, junctions and links followed). As given when it does not
 * exist (locate then says so).
 */
export function longPath(file, cwd = process.cwd(), platform = process.platform) {
    let path = String(file);
    // Git Bash's /f/…, /cygdrive/f/… and /tmp/…, and this computer's own share (\\localhost\F$\…): lib/paths.mjs.
    if (platform === 'win32') path = localPath(path);
    // Another Git Bash path (/usr/…) names no Windows folder this can tell: as not there, not "not in git".
    if (platform === 'win32' && /^[\\/](?![\\/])/.test(path)) return path;
    // A drive with no folder after it ("C:5", "C:notes.txt": that drive's current folder, which this process has
    // not): as given, not made "C:\C:" (changed 30.11.2026).
    if (platform === 'win32' && /^[A-Za-z]:(?![\\/])/.test(path)) return path;
    path = isAbsolute(path) ? path : resolve(cwd, path);
    try {
        return realpathSync.native(path);
    } catch {
        return path;
    }
}

/** The app's address for $file at $line (to $to). */
export function blameAddress(file, line = null, to = null) {
    return `keepplain://blame?file=${encodeURIComponent(file)}${line ? `&line=${line}` : ''}${line && to ? `&to=${to}` : ''}`;
}

/** What opens $url on $platform: {check: [command, args] | null, open: [command, args]}. */
export function launcher(url, platform = process.platform) {
    if (platform === 'win32') return { check: ['reg', ['query', 'HKCR\\keepplain', '/v', 'URL Protocol']], open: ['rundll32', ['url.dll,FileProtocolHandler', url]] };
    if (platform === 'darwin') return { check: null, open: ['open', [url]] };

    return { check: ['xdg-mime', ['query', 'default', 'x-scheme-handler/keepplain']], open: ['xdg-open', [url]] };
}

const NOT_INSTALLED = 'The KeepPlain app is not installed here, or nothing answers keepplain:// addresses: install the app and open it once.';

/** A failure with its kind, which --json gives as code (keepplain.mjs, failureCode). */
const failure = (message, kind) => Object.assign(new Failure(message), { kind });

/**
 * Checks the target and opens the app on it. {url, file, line, to, launch: {command, args}, opened}. With $print, says
 * what it would run and runs nothing. $system runs a program ({code, stdout, stderr}): the tests give their own.
 */
export async function openBlame(arg, { cwd = process.cwd(), platform = process.platform, print = false, system: exec = system } = {}) {
    const target = parseTarget(arg);
    const file = longPath(target.file, cwd, platform);
    // The reasons blame.file gives, before any app is started: not there, a folder, not in git, outside the repository.
    try {
        await locate(file, cwd);
    } catch (e) {
        const said = String(e?.message ?? e);
        const why = /does not exist/.test(said) ? 'not_found' : /is a folder/.test(said) ? 'folder' : /is a binary file/.test(said) ? 'binary' : /is not in a git repository/.test(said) ? 'not_git' : /is not in the repository at/.test(said) ? 'not_in_repository' : null;
        throw why ? failure(said, why) : e;
    }
    // A line past the file's end: said, not an address the app opens at nothing (changed 30.11.2026).
    if (target.line !== null) {
        const lines = lineCount(file);
        if (target.line > lines) throw failure(`${file} has ${lines} lines: there is no line ${target.line}.`, 'past_end');
    }
    const url = blameAddress(file, target.line, target.to);
    const { check, open } = launcher(url, platform);
    const launch = { command: open[0], args: open[1] };
    const answer = { url, file, line: target.line, to: target.to, launch, opened: false };
    if (print) return answer;
    if (check) {
        const asked = await exec(check[0], check[1]);
        // reg says nothing found with a non-zero exit; xdg-mime with an empty answer.
        if (asked.code !== 0 || !asked.stdout.trim()) throw failure(NOT_INSTALLED, 'app_not_installed');
    }
    const done = await exec(open[0], open[1]);
    if (done.code !== 0) {
        if (platform === 'darwin' && /no application|LSOpenURLsWithRole|-10814/i.test(done.stderr)) throw failure(NOT_INSTALLED, 'app_not_installed');
        throw failure(`The system did not open ${url}: ${(done.stderr || done.stdout).trim() || `${open[0]} exited with ${done.code}`}`, 'open_failed');
    }

    return { ...answer, opened: true };
}
