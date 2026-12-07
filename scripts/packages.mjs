#!/usr/bin/env node
/**
 * The keepplain program for package managers (docs/package-managers.md): from a release's version and its SHA256SUMS,
 * the manifests for npm, winget, Scoop and a Homebrew tap, in dist/packages/<manager>/, ready to publish as they are.
 *
 *   node scripts/packages.mjs 0.21.0                        SHA256SUMS from the GitHub release keepplain--v0.21.0
 *   node scripts/packages.mjs 0.21.0 --sums=dist/SHA256SUMS  that file (the release job's own, before it is uploaded)
 *
 * Nothing here is written by hand per release: the files come from the release (version, the five files' sums) and
 * from texts that are in the repository already (the description and keywords of .claude-plugin/plugin.json, the
 * next steps the installers print). dist/ is not in git. The npm package carries no program: its command downloads the
 * release file on first run (scripts/npm/keepplain.mjs).
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPOSITORY } from './lib/update.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['keepplain-darwin-arm64', 'keepplain-darwin-x64', 'keepplain-linux-arm64', 'keepplain-linux-x64', 'keepplain-windows-x64.exe'];
// The winget identifier: KeepPlain.KeepPlain stays free for the desktop app.
export const WINGET_ID = 'KeepPlain.CLI';
const WINGET_SCHEMA = '1.28.0';

const fail = (message) => {
    console.error(message);
    process.exit(1);
};

const [version, ...rest] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) fail('Usage: node scripts/packages.mjs <version> [--sums=<file or url>]');
const sumsAt = rest.find((a) => a.startsWith('--sums='))?.slice('--sums='.length);

const tag = `keepplain--v${version}`;
const download = `https://github.com/${REPOSITORY}/releases/download/${tag}`;
const repository = `https://github.com/${REPOSITORY}`;
const plugin = JSON.parse(readFileSync(join(ROOT, '.claude-plugin/plugin.json'), 'utf8'));
// The plugin's first sentence says what the program does; the rest is about the plugin.
const summary = plugin.description.match(/^[^.]+\./)[0];
// Homebrew wants a desc under 80 characters, without the full stop: the same sentence up to its first comma.
const brewDesc = summary.split(',')[0];
const keywords = plugin.keywords;
const homepage = 'https://keepplain.com';
// What install.sh and install.ps1 print after the file is in place.
const NEXT = [
    ['keepplain enable', 'connect your agents'],
    ['keepplain index on', 'keep an index of your sessions on this computer'],
    ['keepplain index', 'read the sessions that are here already'],
    ['keepplain search <words>', 'find a session by its words, every agent at once'],
    ['keepplain login', 'optional: for sending sessions to keepplain.com'],
];
const next = NEXT.map(([c, what]) => `  ${c.padEnd(26)} ${what}`).join('\n');
// A package manager's upgrade does not run `keepplain update`, which lays the plugin out again in the agents.
const AFTER_UPGRADE = 'After an upgrade, keepplain refresh-plugin brings the agents you connected to the new version.';

async function readSums() {
    const where = sumsAt ?? `${download}/SHA256SUMS`;
    let text;
    if (/^https?:\/\//.test(where)) {
        const response = await fetch(where, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) fail(`${where}: ${response.status}`);
        text = await response.text();
    } else {
        text = readFileSync(where, 'utf8');
    }
    const sums = Object.fromEntries(text.split('\n').map((l) => l.trim().split(/\s+\*?/)).filter(([h, n]) => /^[0-9a-f]{64}$/i.test(h) && n).map(([h, n]) => [n, h.toLowerCase()]));
    const missing = FILES.filter((f) => !sums[f]);
    if (missing.length) fail(`${where} does not list ${missing.join(', ')}.`);

    return sums;
}

const sums = await readSums();
const out = join(ROOT, 'dist', 'packages');
rmSync(out, { recursive: true, force: true });
const write = (path, text) => {
    const file = join(out, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    console.log(`dist/packages/${path}`);
};
const yaml = (s) => JSON.stringify(s);

// npm: the launcher, and a package.json that names it.
{
    const pkg = {
        name: 'keepplain',
        version,
        description: summary,
        keywords,
        homepage,
        repository: { type: 'git', url: `git+${repository}.git` },
        bugs: `${repository}/issues`,
        license: plugin.license,
        type: 'module',
        bin: { keepplain: 'bin/keepplain.mjs' },
        files: ['bin/'],
        os: ['darwin', 'linux', 'win32'],
        cpu: ['x64', 'arm64'],
        engines: { node: '>=18' },
    };
    write('npm/package.json', JSON.stringify(pkg, null, 2) + '\n');
    mkdirSync(join(out, 'npm', 'bin'), { recursive: true });
    copyFileSync(join(ROOT, 'scripts', 'npm', 'keepplain.mjs'), join(out, 'npm', 'bin', 'keepplain.mjs'));
    console.log('dist/packages/npm/bin/keepplain.mjs');
    copyFileSync(join(ROOT, 'LICENSE'), join(out, 'npm', 'LICENSE'));
    write('npm/README.md', `# keepplain

${summary}

\`\`\`
npx keepplain enable
\`\`\`

or \`npm i -g keepplain\`. The first run downloads the keepplain program for this computer from the [GitHub release ${version}](${repository}/releases/tag/${tag}), checks it against the release's SHA256SUMS and puts it in \`~/.keepplain/bin\`, as the [install script](${homepage}) does. Then:

\`\`\`
${next}
\`\`\`

\`keepplain update\` brings the program to the latest release. macOS (arm64, x64), Linux (x64, arm64, glibc) and Windows (x64). More: ${homepage}
`);
}

// winget: the three files of a multi-file manifest, in the folder winget-pkgs keeps them in.
{
    const [publisher, name] = WINGET_ID.split('.');
    const folder = `winget/manifests/${publisher[0].toLowerCase()}/${publisher}/${name}/${version}`;
    const header = (type) => `# Made by scripts/packages.mjs in ${repository}\n# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.${WINGET_SCHEMA}.schema.json\n\n`;
    write(`${folder}/${WINGET_ID}.yaml`, `${header('version')}PackageIdentifier: ${WINGET_ID}
PackageVersion: ${version}
DefaultLocale: en-US
ManifestType: version
ManifestVersion: ${WINGET_SCHEMA}
`);
    write(`${folder}/${WINGET_ID}.installer.yaml`, `${header('installer')}PackageIdentifier: ${WINGET_ID}
PackageVersion: ${version}
InstallerType: portable
Commands:
- keepplain
Installers:
- Architecture: x64
  InstallerUrl: ${download}/keepplain-windows-x64.exe
  InstallerSha256: ${sums['keepplain-windows-x64.exe'].toUpperCase()}
ManifestType: installer
ManifestVersion: ${WINGET_SCHEMA}
`);
    write(`${folder}/${WINGET_ID}.locale.en-US.yaml`, `${header('defaultLocale')}PackageIdentifier: ${WINGET_ID}
PackageVersion: ${version}
PackageLocale: en-US
Publisher: KeepPlain
PublisherUrl: ${homepage}
PublisherSupportUrl: ${repository}/issues
PrivacyUrl: ${plugin.privacyPolicyUrl}
PackageName: KeepPlain CLI
PackageUrl: ${homepage}
License: ${plugin.license}
LicenseUrl: ${repository}/blob/master/LICENSE
ShortDescription: ${yaml(summary)}
Description: ${yaml(plugin.description)}
Moniker: keepplain
Tags:
${keywords.map((k) => `- ${k}`).join('\n')}
ReleaseNotesUrl: ${repository}/releases/tag/${tag}
InstallationNotes: ${yaml(`Next:\n${next}\n${AFTER_UPGRADE}`)}
ManifestType: defaultLocale
ManifestVersion: ${WINGET_SCHEMA}
`);
}

// Scoop: a bucket of our own (keepplain/scoop-bucket). checkver reads the release list and takes the first keepplain
// tag; autoupdate takes the hash from that release's SHA256SUMS.
{
    const exe = 'keepplain-windows-x64.exe';
    const manifest = {
        version,
        description: summary,
        homepage,
        license: plugin.license,
        notes: ['Next:', ...next.split('\n'), AFTER_UPGRADE],
        architecture: {
            '64bit': { url: `${download}/${exe}#/keepplain.exe`, hash: sums[exe] },
        },
        bin: 'keepplain.exe',
        checkver: {
            url: `https://api.github.com/repos/${REPOSITORY}/releases`,
            regex: '"tag_name":\\s*"keepplain--v([\\d.]+)"',
        },
        autoupdate: {
            architecture: {
                '64bit': { url: `https://github.com/${REPOSITORY}/releases/download/keepplain--v$version/${exe}#/keepplain.exe` },
            },
            hash: { url: '$baseurl/SHA256SUMS' },
        },
    };
    write('scoop/bucket/keepplain.json', JSON.stringify(manifest, null, 4) + '\n');
}

// Homebrew: a formula in a tap of our own (keepplain/homebrew-tap). A formula, not a cask: Homebrew does not set
// quarantine on what a formula downloads, and the macOS files are signed ad hoc, not notarized.
{
    const os = (name, files) => `  ${name} do
    on_arm do
      url "${download}/${files.arm}"
      sha256 "${sums[files.arm]}"
    end
    on_intel do
      url "${download}/${files.intel}"
      sha256 "${sums[files.intel]}"
    end
  end`;
    write('homebrew/Formula/keepplain.rb', `# Made by scripts/packages.mjs in ${repository}
class Keepplain < Formula
  desc "${brewDesc}"
  homepage "${homepage}"
  version "${version}"
  license "${plugin.license}"

${os('on_macos', { arm: 'keepplain-darwin-arm64', intel: 'keepplain-darwin-x64' })}
${os('on_linux', { arm: 'keepplain-linux-arm64', intel: 'keepplain-linux-x64' })}

  livecheck do
    url "${repository}.git"
    regex(/^keepplain--v(\\d+(?:\\.\\d+)+)$/i)
  end

  def install
    os = OS.mac? ? "darwin" : "linux"
    arch = Hardware::CPU.arm? ? "arm64" : "x64"
    bin.install "keepplain-#{os}-#{arch}" => "keepplain"
  end

  def caveats
    <<~EOS
      Next:
${next.split('\n').map((l) => `      ${l}`).join('\n')}
      ${AFTER_UPGRADE}
    EOS
  end

  test do
    assert_match "keepplain #{version}", shell_output("#{bin}/keepplain version")
  end
end
`);
}
