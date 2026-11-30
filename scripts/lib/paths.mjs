/**
 * One way to tell whether two paths are the same place on this computer, and whether one is inside another: after
 * the file system's own resolving (realpath: a junction such as E:\dev → F:\dev, a symbolic link, an 8.3 name, the
 * letters' case as the disk keeps them), an administrative share of this computer (\\localhost\F$\…) as its drive,
 * slashes one way, and on Windows without regard to case. A file that is gone since (deleted, renamed) is resolved by
 * its nearest folder that is still there. Paths as a session wrote them down are compared so, never as text: the same
 * folder is spelt E:\dev\x by one session and F:/dev/x by git.
 */
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const WINDOWS = process.platform === 'win32';
/** \\localhost\f$\dev, \\127.0.0.1\F$\dev, \\?\UNC\localhost\f$\dev: this computer's own drive. */
const SHARE = /^(?:\\\\\?\\UNC\\|\\\\|\/\/)(?:localhost|127\.0\.0\.1|\[?::1\]?)[\\/]([a-z])\$(?=[\\/]|$)/i;

/**
 * A path as this computer's own, not resolved: an administrative share of it as its drive, \\?\ dropped, Git Bash's
 * /f/dev and /cygdrive/f/dev as F:/dev and its /tmp as the user's temporary folder (where Git for Windows mounts it).
 */
export function localPath(path) {
    let p = String(path);
    if (WINDOWS) {
        p = p.replace(SHARE, (_, drive) => `${drive.toUpperCase()}:`);
        p = p.replace(/^\\\\\?\\(?=[a-z]:)/i, '');
        p = p.replace(/^\/(?:cygdrive\/)?([a-z])(?=\/|$)/i, (_, drive) => `${drive.toUpperCase()}:`);
        p = p.replace(/^\/tmp(?=\/|$)/, () => tmpdir());
    }

    return p;
}

/** A path as this computer's own (localPath), resolved from $cwd. */
function local(path, cwd) {
    const p = localPath(path);

    return cwd ? resolve(cwd, p) : resolve(p);
}

const resolved = new Map();

/** The real path of $path (see above), with its own slashes: of a file gone since, its nearest folder still there's. */
export function realPlace(path, cwd = null) {
    if (typeof path !== 'string' || path === '') return null;
    const full = local(path, cwd);
    if (resolved.has(full)) return resolved.get(full);
    const rest = [];
    let real = full;
    for (let at = full; ; at = dirname(at)) {
        try {
            real = join(realpathSync.native(at), ...rest.reverse());
            break;
        } catch {
            if (dirname(at) === at) break;
            rest.push(basename(at));
        }
    }
    // A share realpath gives back as itself.
    real = local(real);
    if (resolved.size > 20_000) resolved.clear();
    resolved.set(full, real);

    return real;
}

/** The form paths are compared in: real, slashes one way, no slash at the end, lower case on Windows. */
export function placeKey(path, cwd = null) {
    const real = realPlace(path, cwd);
    if (real === null) return null;
    const p = real.replace(/\\/g, '/').replace(/(.)\/+$/, '$1');

    return WINDOWS ? p.toLowerCase() : p;
}

/** Whether $a and $b are the same place. */
export function samePlace(a, b) {
    const [x, y] = [placeKey(a), placeKey(b)];

    return x !== null && x === y;
}

/** Whether $path is $dir or inside it. */
export function withinPlace(path, dir) {
    const [p, d] = [placeKey(path), placeKey(dir)];
    if (p === null || d === null) return false;

    return p === d || p.startsWith(d.endsWith('/') ? d : `${d}/`);
}

/** $path from $dir, slashes forward ('' for the folder itself), or null when it is not inside it. */
export function placeFrom(dir, path) {
    const [p, d] = [placeKey(path), placeKey(dir)];
    if (p === null || d === null || !(p === d || p.startsWith(`${d}/`))) return null;
    // The rest as $path spells it after resolving: the case of its own letters.
    const real = realPlace(path).replace(/\\/g, '/');

    return p === d ? '' : real.slice(real.length - (p.length - d.length - 1));
}
