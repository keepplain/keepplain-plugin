#!/usr/bin/env node
/**
 * The `keepplain` command of the npm package (docs/package-managers.md): `npx keepplain …` and `npm i -g keepplain`.
 * The package holds no program. The first run does what https://keepplain.com/install.sh does: it downloads the
 * keepplain file for this computer from the GitHub release of the package's version, checks it against that release's
 * SHA256SUMS and puts it in ~/.keepplain/bin (KEEPPLAIN_HOME/bin). Then, and every later time, it runs that file with
 * the arguments given. No install script: npm, pnpm, Bun and Yarn all run the package as it is, with scripts off too.
 *
 * The file in ~/.keepplain/bin is the program's own, as with the installers: `keepplain update` replaces it, and the
 * agents' hooks run it by that path, which neither npx's cache nor a global node_modules would keep. A newer package
 * (npm update) brings an older file up to its version; a newer file (keepplain update) is left as it is.
 * KEEPPLAIN_DOWNLOAD=<url> takes the files from a mirror of a release, as with the installers.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const REPOSITORY = 'keepplain/keepplain-plugin';
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const home = process.env.KEEPPLAIN_HOME || join(homedir(), '.keepplain');
const dir = join(home, 'bin');
const windows = process.platform === 'win32';
const file = join(dir, windows ? 'keepplain.exe' : 'keepplain');
// The version this package last made sure of, so the file is asked its own version only after the package changed.
const stamp = join(home, 'npm.json');
// How the person runs it again: through npx, or the command npm put on PATH.
const cmd = process.env.npm_command === 'exec' ? 'npx keepplain' : 'keepplain';

const fail = (message) => {
    console.error(`keepplain: ${message}`);
    process.exit(1);
};

/** The release file for this computer, as install.sh and install.ps1 choose it. */
function assetName() {
    if (windows) return 'keepplain-windows-x64.exe'; // Windows on ARM runs the x64 file.
    if (!['darwin', 'linux'].includes(process.platform)) fail(`there is no keepplain file for ${process.platform}. The plugin from the agent works there: https://keepplain.com/plugins`);
    let arch = { x64: 'x64', arm64: 'arm64' }[process.arch];
    if (!arch) fail(`there is no keepplain file for ${process.arch} yet.`);
    // Node under Rosetta on Apple silicon says x64: the native file is the better one.
    if (process.platform === 'darwin' && arch === 'x64' && spawnSync('sysctl', ['-n', 'sysctl.proc_translated'], { encoding: 'utf8' }).stdout?.trim() === '1') arch = 'arm64';
    if (process.platform === 'linux' && !process.report?.getReport?.().header?.glibcVersionRuntime) {
        fail('there is no keepplain file for musl-based Linux (Alpine) yet. The plugin from the agent works there: https://keepplain.com/plugins');
    }

    return `keepplain-${process.platform}-${arch}`;
}

const parse = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
function older(a, b) {
    const [x, y] = [parse(a), parse(b)];
    for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);

    return false;
}

/** The version of the file that is there, or null when it does not run. */
function installedVersion() {
    const r = spawnSync(file, ['version'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, KEEPPLAIN_NO_UPDATE_CHECK: '1' } });

    return r.status === 0 ? (r.stdout.match(/keepplain (\d+\.\d+\.\d+)/)?.[1] ?? null) : null;
}

async function download(url) {
    let response;
    try {
        response = await fetch(url, { headers: { 'User-Agent': `keepplain-npm/${version}` }, signal: AbortSignal.timeout(300_000) });
    } catch (e) {
        fail(`could not download ${url}: ${e.cause?.message ?? e.message}. Behind a proxy, install with https://keepplain.com/install.sh or install.ps1 instead.`);
    }
    if (!response.ok) fail(`could not download ${url}: ${response.status}.`);

    return Buffer.from(await response.arrayBuffer());
}

async function install() {
    const name = assetName();
    const base = (process.env.KEEPPLAIN_DOWNLOAD || `https://github.com/${REPOSITORY}/releases/download/keepplain--v${version}`).replace(/\/+$/, '');
    console.error(`Downloading ${name} ${version}...`);
    const sums = (await download(`${base}/SHA256SUMS`)).toString('utf8');
    const expected = sums.split('\n').map((l) => l.trim().split(/\s+\*?/)).find(([, n]) => n === name)?.[0];
    if (!expected) fail(`SHA256SUMS of the release does not list ${name}.`);
    const body = await download(`${base}/${name}`);
    if (createHash('sha256').update(body).digest('hex') !== expected.toLowerCase()) fail(`${name} does not match the release's SHA256SUMS. Nothing was installed.`);

    mkdirSync(dir, { recursive: true });
    const fresh = `${file}.${process.pid}.new`;
    writeFileSync(fresh, body);
    chmodSync(fresh, 0o755);
    // A running keepplain.exe (a hook) cannot be overwritten on Windows, but it can step aside: the program removes
    // keepplain.exe.old at its next start.
    if (windows && existsSync(file)) {
        rmSync(`${file}.old`, { force: true });
        renameSync(file, `${file}.old`);
    }
    renameSync(fresh, file);
    console.error(`Installed keepplain ${version} to ${file}`);
}

const args = process.argv.slice(2);
let installed = false;
let known = null;
try {
    known = JSON.parse(readFileSync(stamp, 'utf8')).version;
} catch {
    // No stamp yet.
}
if (!existsSync(file)) {
    await install();
    installed = true;
} else if (known !== version) {
    const there = installedVersion();
    if (!there || older(there, version)) {
        await install();
        installed = true;
    }
}
if (known !== version) {
    try {
        mkdirSync(home, { recursive: true });
        writeFileSync(stamp, JSON.stringify({ version }) + '\n');
    } catch {
        // Asked again next time.
    }
}

// Just installed and nothing asked: what the installers say next.
if (installed && !args.length) {
    console.log('');
    console.log('Next:');
    console.log(`  ${cmd} enable           connect your agents`);
    console.log(`  ${cmd} index on         keep an index of your sessions on this computer`);
    console.log(`  ${cmd} index            read the sessions that are here already`);
    console.log(`  ${cmd} search <words>   find a session by its words, every agent at once`);
    console.log(`  ${cmd} login            optional: for sending sessions to keepplain.com`);
    process.exit(0);
}

const run = spawnSync(file, args, { stdio: 'inherit', windowsHide: false });
if (run.error) fail(`could not run ${file}: ${run.error.message}`);
if (run.signal) process.kill(process.pid, run.signal);
process.exit(run.status ?? 1);
