// A keepplain from Homebrew, Scoop or winget belongs to that manager (docs/package-managers.md): `keepplain update`
// must not replace it and names the manager's command instead, and the hooks name a path the manager's next upgrade
// keeps. The copy in ~/.keepplain/bin (the installers, the npm package) is the program's own and updates itself.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { installedBy, stablePath, upgradeCommand } from '../scripts/lib/installed-by.mjs';
import { update } from '../scripts/lib/update.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ct-installed-by-'));
const place = (...parts) => {
    const file = join(dir, ...parts);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'the file the manager put here');

    return file;
};

const copies = {
    homebrew: [place('homebrew', 'Cellar', 'keepplain', '0.21.0', 'bin', 'keepplain'), /installed with Homebrew, which updates it: brew upgrade keepplain/],
    scoop: [place('scoop', 'apps', 'keepplain', 'current', 'keepplain.exe'), /installed with Scoop, which updates it: scoop update keepplain/],
    winget: [place('Microsoft', 'WinGet', 'Packages', 'KeepPlain.CLI_Microsoft.Winget.Source_8wekyb3d8bbwe', 'keepplain.exe'), /installed with winget, which updates it: winget upgrade KeepPlain\.CLI/],
};

for (const [manager, [file, says]] of Object.entries(copies)) {
    test(`a copy from ${manager}: update names the manager's command and changes nothing`, async () => {
        const before = readdirSync(dirname(file));
        // Nothing is asked of the network either: a release address that answers nothing would fail differently.
        process.env.KEEPPLAIN_RELEASES_URL = 'http://127.0.0.1:9/releases';
        await assert.rejects(update(null, { current: '0.21.0', executable: file }), (e) => says.test(e.message));
        assert.equal(readFileSync(file, 'utf8'), 'the file the manager put here');
        assert.deepEqual(readdirSync(dirname(file)), before);
        // The update notice names the same command.
        assert.match(`run ${upgradeCommand(file)}`, /^run (brew upgrade keepplain|scoop update keepplain|winget upgrade KeepPlain\.CLI)$/);
    });
}

test('the installers\' and the npm package\'s copy in ~/.keepplain/bin is the program\'s own', () => {
    for (const file of [join(dir, 'home', '.keepplain', 'bin', 'keepplain'), join(dir, 'home', '.keepplain', 'bin', 'keepplain.exe')]) {
        assert.equal(installedBy(file), null);
        assert.equal(upgradeCommand(file), 'keepplain update');
        assert.equal(stablePath(file), file);
    }
});

test('the brew command on PATH is a link into the Cellar: seen through it, the copy is still Homebrew\'s', (t) => {
    const link = join(dir, 'homebrew', 'bin', 'keepplain');
    mkdirSync(dirname(link), { recursive: true });
    try {
        symlinkSync(copies.homebrew[0], link, 'file');
    } catch {
        return t.skip('no symbolic links here without more rights');
    }
    assert.equal(installedBy(link)?.id, 'homebrew');
});

test('hooks name the path an upgrade keeps: Homebrew\'s opt prefix, Scoop\'s current', () => {
    assert.equal(stablePath('/opt/homebrew/Cellar/keepplain/0.21.0/bin/keepplain'), '/opt/homebrew/opt/keepplain/bin/keepplain');
    assert.equal(stablePath('/home/linuxbrew/.linuxbrew/Cellar/keepplain/0.21.0/bin/keepplain'), '/home/linuxbrew/.linuxbrew/opt/keepplain/bin/keepplain');
    assert.equal(stablePath('C:\\Users\\a\\scoop\\apps\\keepplain\\0.21.0\\keepplain.exe'), 'C:\\Users\\a\\scoop\\apps\\keepplain\\current\\keepplain.exe');
    // winget keeps one folder for the package whatever its version: its path stays as it is.
    const winget = 'C:\\Users\\a\\AppData\\Local\\Microsoft\\WinGet\\Packages\\KeepPlain.CLI_Microsoft.Winget.Source_8wekyb3d8bbwe\\keepplain.exe';
    assert.equal(stablePath(winget), winget);
});
