/**
 * Which package manager put this keepplain file where it is (docs/package-managers.md). A copy from Homebrew, Scoop or
 * winget belongs to that manager: `keepplain update` leaves it alone and names the manager's own command, and the
 * update notice names that command too. The copy the installers and the npm package put in ~/.keepplain/bin is the
 * program's own, and `keepplain update` replaces it as before.
 *
 * Each manager keeps every version in a folder of its own and points a stable path at the current one: Homebrew's
 * opt prefix (<prefix>/opt/keepplain) and Scoop's `current` junction. What the program writes into the agents and git
 * hooks names that stable path, or the first upgrade would remove the file the hooks run (brew cleans up the old
 * version after `brew upgrade`; Scoop after `scoop cleanup`).
 */
import { realpathSync } from 'node:fs';

const MANAGERS = [
    // <prefix>/Cellar/keepplain/<version>/bin/keepplain, whatever the prefix (/opt/homebrew, /usr/local, ~linuxbrew).
    { id: 'homebrew', name: 'Homebrew', upgrade: 'brew upgrade keepplain', path: /^(.*)[\\/]Cellar[\\/]keepplain[\\/][^\\/]+[\\/]bin[\\/](keepplain)$/ },
    // <root>/apps/keepplain/<version or current>/keepplain.exe, the root ~/scoop, $env:SCOOP or a global one.
    { id: 'scoop', name: 'Scoop', upgrade: 'scoop update keepplain', path: /^(.*)[\\/]apps[\\/]keepplain[\\/][^\\/]+[\\/](keepplain\.exe)$/i },
    // A portable package: %LOCALAPPDATA%\Microsoft\WinGet\Packages\<id>_<source>\, or %ProgramFiles%\WinGet\Packages.
    { id: 'winget', name: 'winget', upgrade: 'winget upgrade KeepPlain.CLI', path: /[\\/]WinGet[\\/]Packages[\\/][^\\/]+[\\/][^\\/]+\.exe$/i },
];

const real = (file) => {
    try {
        return realpathSync(file);
    } catch {
        return file;
    }
};

/** The manager that owns $executable ({id, name, upgrade}), or null: seen through links (brew's bin, winget's Links). */
export function installedBy(executable) {
    for (const file of new Set([executable, real(executable)])) {
        const manager = MANAGERS.find((m) => m.path.test(file));
        if (manager) return { id: manager.id, name: manager.name, upgrade: manager.upgrade };
    }

    return null;
}

/** The command that brings this copy to the latest release: the manager's, or keepplain update. */
export function upgradeCommand(executable) {
    return installedBy(executable)?.upgrade ?? 'keepplain update';
}

/** $executable as hooks should name it: through Homebrew's opt prefix or Scoop's `current`, which outlive an upgrade. */
export function stablePath(executable) {
    const [, root, name] = executable.match(MANAGERS[0].path) ?? [];
    if (root) return `${root}/opt/keepplain/bin/${name}`;
    const sep = executable.includes('\\') ? '\\' : '/';
    const [, scoop, exe] = executable.match(MANAGERS[1].path) ?? [];
    if (scoop) return [scoop, 'apps', 'keepplain', 'current', exe].join(sep);

    return executable;
}
