// `keepplain blame --open <file>[:line[-line]]` (lib/blame-open.mjs): the target read from an editor's argument, the
// file in its long form, the reasons blame.file gives before anything starts, and what each system would be asked to
// run. Nothing is opened here: the system is a fake that keeps what it was given (keepplain:// is not registered on
// the computer the tests run on, and must not be). A real repository in a temporary folder.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { blameAddress, longPath, openBlame, parseTarget } from '../../scripts/lib/blame-open.mjs';

const KEEPPLAIN = fileURLToPath(new URL('../../scripts/keepplain.mjs', import.meta.url));
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'kp-blame-open-')));
const repo = join(temp, 'shop repo');
const odd = join(repo, 'a b', 'pay #1 & 50%.ts');
mkdirSync(join(repo, 'a b'), { recursive: true });
execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' });
writeFileSync(odd, 'export const PAY = 1;\nexport const TAX = 2;\n');
writeFileSync(join(repo, 'plain.ts'), 'export const X = 1;\n');
const outside = join(temp, 'not a repo');
mkdirSync(outside, { recursive: true });
writeFileSync(join(outside, 'x.ts'), 'x\n');
after(() => rmSync(temp, { recursive: true, force: true }));

/** A system that runs nothing: it keeps each [command, args] and answers as told. */
function fake(answers = {}) {
    const ran = [];
    return {
        ran,
        system: async (command, args) => {
            ran.push([command, args]);
            return { code: 0, stdout: '', stderr: '', ...(answers[command] ?? {}) };
        },
    };
}

test('the target as an editor gives it: a path with spaces and a Windows drive, a line, a range', () => {
    assert.deepEqual(parseTarget('C:\\a b\\pay.ts:12-20'), { file: 'C:\\a b\\pay.ts', line: 12, to: 20 });
    assert.deepEqual(parseTarget('C:\\a b\\pay.ts:7'), { file: 'C:\\a b\\pay.ts', line: 7, to: null });
    assert.deepEqual(parseTarget('C:\\a b\\pay.ts'), { file: 'C:\\a b\\pay.ts', line: null, to: null });
    assert.deepEqual(parseTarget('/home/you/x:y/pay.ts:3'), { file: '/home/you/x:y/pay.ts', line: 3, to: null });
    // A drive and a number is not a file and a line.
    assert.deepEqual(parseTarget('C:5'), { file: 'C:5', line: null, to: null });
    // An editor's empty selection macros: no line, or the one.
    assert.deepEqual(parseTarget('C:\\a b\\pay.ts:-'), { file: 'C:\\a b\\pay.ts', line: null, to: null });
    assert.deepEqual(parseTarget('C:\\a b\\pay.ts:4-'), { file: 'C:\\a b\\pay.ts', line: 4, to: null });
    assert.throws(() => parseTarget('pay.ts:20-12'), /not before the first/);
    assert.throws(() => parseTarget('pay.ts:0'), /from 1/);
});

test('the address: the long path percent-encoded, as the app decodes it back, and its lines', () => {
    const url = blameAddress(odd, 3, 9);
    assert.match(url, /^keepplain:\/\/blame\?file=[^&\s#]+&line=3&to=9$/);
    assert.equal(new URL(url).searchParams.get('file'), odd);
    assert.equal(blameAddress(odd), `keepplain://blame?file=${encodeURIComponent(odd)}`);
});

test('the file in its long form: through a junction or link, and a Git Bash path on Windows', async () => {
    const link = join(temp, 'via');
    symlinkSync(repo, link, process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(longPath(join(link, 'plain.ts')), join(repo, 'plain.ts'));
    if (process.platform === 'win32') {
        const bash = `/${repo[0].toLowerCase()}${repo.slice(2).replace(/\\/g, '/')}/plain.ts`;
        assert.equal(longPath(bash), join(repo, 'plain.ts'));
        // An 8.3 short name, where the file system gives one.
        const short = spawnSync('cmd', ['/c', 'for', '%I', 'in', `("${repo}")`, 'do', '@echo', '%~sI'], { encoding: 'utf8' }).stdout.trim();
        if (short && short !== repo) assert.equal(longPath(join(short, 'plain.ts')), join(repo, 'plain.ts'));
    }
    const { system, ran } = fake();
    const opened = await openBlame(`${join(link, 'a b', 'pay #1 & 50%.ts')}:2`, { platform: 'linux', system: async (c, a) => (c === 'xdg-mime' ? { code: 0, stdout: 'keepplain.desktop\n', stderr: '' } : system(c, a)) });
    assert.equal(new URL(opened.url).searchParams.get('file'), odd);
    assert.deepEqual(ran, [['xdg-open', [opened.url]]]);
});

test('a file blame.file would refuse: its reason, before anything is started', async () => {
    const cases = [[join(repo, 'gone.ts'), 'not_found'], [join(repo, 'a b'), 'folder'], [join(outside, 'x.ts'), 'not_git']];
    for (const [file, why] of cases) {
        const { system, ran } = fake();
        await assert.rejects(openBlame(`${file}:1`, { platform: 'win32', system }), (e) => e.kind === why, why);
        assert.deepEqual(ran, [], `${why}: nothing run`);
    }
});

test('what each system is asked to run, without a shell, the address one argument; no app: said, not silent', async () => {
    const target = `${odd}:2-3`;
    const url = blameAddress(odd, 2, 3);
    // Windows: the registry asked, then rundll32 (start is cmd's, which reads & as its own).
    let f = fake({ reg: { stdout: 'HKEY_CLASSES_ROOT\\keepplain\n    URL Protocol    REG_SZ\n' } });
    assert.equal((await openBlame(target, { platform: 'win32', system: f.system })).opened, true);
    assert.deepEqual(f.ran, [['reg', ['query', 'HKCR\\keepplain', '/v', 'URL Protocol']], ['rundll32', ['url.dll,FileProtocolHandler', url]]]);
    f = fake({ reg: { code: 1, stderr: 'ERROR: The system was unable to find the specified registry key or value.' } });
    await assert.rejects(openBlame(target, { platform: 'win32', system: f.system }), (e) => e.kind === 'app_not_installed');
    assert.equal(f.ran.length, 1, 'rundll32 not run');
    // macOS: open, whose own answer says when nothing knows the address.
    f = fake();
    await openBlame(target, { platform: 'darwin', system: f.system });
    assert.deepEqual(f.ran, [['open', [url]]]);
    f = fake({ open: { code: 1, stderr: `No application knows how to open URL ${url} (Error Domain=NSOSStatusErrorDomain Code=-10814)` } });
    await assert.rejects(openBlame(target, { platform: 'darwin', system: f.system }), (e) => e.kind === 'app_not_installed');
    // Linux: xdg-mime asked; no handler, xdg-open not run.
    f = fake({ 'xdg-mime': { stdout: '' } });
    await assert.rejects(openBlame(target, { platform: 'linux', system: f.system }), (e) => e.kind === 'app_not_installed');
    assert.deepEqual(f.ran.map(([c]) => c), ['xdg-mime']);
    // A handler there and the opening failing all the same: said.
    f = fake({ 'xdg-mime': { stdout: 'keepplain.desktop\n' }, 'xdg-open': { code: 4, stderr: 'xdg-open: no method available' } });
    await assert.rejects(openBlame(target, { platform: 'linux', system: f.system }), (e) => e.kind === 'open_failed' && /no method available/.test(e.message));
});

test('the command from an editor: --print says the address and what would open it, and opens nothing', () => {
    const env = { ...process.env, KEEPPLAIN_HOME: join(temp, 'kp'), KEEPPLAIN_URL: 'http://127.0.0.1:9', KEEPPLAIN_NO_UPDATE_CHECK: '1' };
    const r = spawnSync(process.execPath, [KEEPPLAIN, 'blame', '--open', `${odd}:2-3`, '--print', '--json'], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual([out.url, out.opened, out.launch.args.at(-1)], [blameAddress(odd, 2, 3), false, blameAddress(odd, 2, 3)]);
    // A file not there: its reason, exit 1.
    const gone = spawnSync(process.execPath, [KEEPPLAIN, 'blame', '--open', `${join(repo, 'gone.ts')}:1`, '--print', '--json'], { encoding: 'utf8', env });
    assert.equal(gone.status, 1);
    assert.equal(JSON.parse(gone.stdout).code, 'not_found');
});
