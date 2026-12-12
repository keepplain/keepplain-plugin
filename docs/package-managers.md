# The keepplain program in package managers

What it takes to offer the `keepplain` program through npm, winget, Scoop and a Homebrew tap, and what each release
then needs. Nothing here is published yet: the owner publishes.

`node scripts/packages.mjs <version>` writes every manifest for a release into `dist/packages/<manager>/` (`dist/` is
not in git), from the release's `SHA256SUMS` on GitHub (or `--sums=<file>`), the description and keywords of
`.claude-plugin/plugin.json` and the next steps the install scripts print. Nothing is edited by hand per release.

| Manager | Where it lives | The person types | Who updates it |
|---|---|---|---|
| npm | the package `keepplain` on npmjs.com | `npx keepplain enable`, `npm i -g keepplain` | `keepplain update`, as with the install scripts |
| winget | `microsoft/winget-pkgs`, identifier `KeepPlain.CLI` | `winget install KeepPlain.CLI` | `winget upgrade KeepPlain.CLI` |
| Scoop | our bucket `keepplain/scoop-bucket` | `scoop bucket add keepplain https://github.com/keepplain/scoop-bucket`, then `scoop install keepplain/keepplain` | `scoop update keepplain` |
| Homebrew | our tap `keepplain/homebrew-tap` | `brew install keepplain/tap/keepplain` | `brew upgrade keepplain` |

## How the program behaves when a manager installed it

The install scripts do three things besides putting the file in `~/.keepplain/bin`: they check it against the
release's `SHA256SUMS`, add the folder to PATH (rc file, user PATH) and print the next steps (`enable`, `index on`,
`index`, `search`, `login`). Nothing else: no `enable`, no hooks. A manager checks the hash and puts the command on PATH
itself; the next steps are its install notes (winget `InstallationNotes`, Scoop `notes`, Homebrew `caveats`), and the
npm package prints them on its first run.

A copy that Homebrew, Scoop or winget put in place belongs to that manager (`scripts/lib/installed-by.mjs`, seen from
the file's own path):

- `keepplain update` changes nothing and names the manager's command, for example
  `This keepplain was installed with Homebrew, which updates it: brew upgrade keepplain`.
- The daily notice of a newer release names that command instead of `keepplain update`.
- What `enable` writes into the agents' and git hooks names a path the next upgrade keeps: Homebrew's
  `<prefix>/opt/keepplain/bin/keepplain` instead of the versioned `Cellar/keepplain/<version>/…` (brew removes the old
  version after `brew upgrade`), Scoop's `apps\keepplain\current\keepplain.exe` instead of `apps\keepplain\<version>\…`.
  winget keeps a portable package in one folder whatever its version.

A manager's upgrade does not run what `keepplain update` runs after it (`keepplain refresh-plugin`, which lays the plugin
out again in the agents that are connected). The install notes say so; whether the program should do it by itself at its
next start is an open question below.

The npm package is different: it holds no program. Its `keepplain` command downloads the release file for its own
version into `~/.keepplain/bin`, checked against `SHA256SUMS`, exactly where the install scripts put it, and runs it
from there. That file is the program's own, so `keepplain update` works as before, and the hooks name a path that
neither npx's cache nor a global `node_modules` would keep.

## npm

Why a launcher and not one package per platform. The usual way (esbuild, Biome) is a small main package with one
optional dependency per platform (`@keepplain/cli-darwin-arm64` …, each limited with `os` and `cpu`). Compared by what
matters here:

- What the person sees: the same with both, `npx keepplain …` runs. Per-platform packages install the program inside
  `node_modules` or npx's cache (`%LocalAppData%\npm-cache`, `~/.npm`; https://docs.npmjs.com/cli/v11/using-npm/config),
  and `enable` would write that path into the agents' hooks: `npm update` or a cleaned cache breaks them, and
  `keepplain update` would have to refuse. The launcher puts the file where the install scripts do.
- Install scripts: neither needs one. Per-platform packages break when optional dependencies are left out
  (`--omit=optional`, https://docs.npmjs.com/cli/v11/configuring-npm/package-json; esbuild documents the same:
  https://esbuild.github.io/getting-started/#install-esbuild). pnpm refuses unreviewed build scripts by default
  (https://pnpm.io/settings/build) and Bun runs none (https://bun.sh/docs/install/lifecycle), which is why neither
  design may use `postinstall`.
- Size: our files are 90–117 MB each (release 0.21.0). Per-platform packages put about 530 MB on npm per release; the
  launcher package is 4.2 kB, and each person downloads one file from GitHub (which GitHub counts).
- Cost per release: six packages to publish against one.
- What the launcher costs: the first run needs GitHub reachable (not only the npm registry), and Node's `fetch` does
  not use `HTTPS_PROXY` by itself; behind a proxy it says to use the install script. A machine that only reaches a
  private npm mirror needs per-platform packages; if that comes up, they can be added later under the same name.

Built: `scripts/npm/keepplain.mjs` (the command), `dist/packages/npm/` (package.json, README, LICENSE). Checked on
Windows x64: `npm pack --dry-run`; the packed file installed into a temporary prefix with `--ignore-scripts` and run in a
sandbox home: it downloaded `keepplain-windows-x64.exe` 0.21.0, matched `SHA256SUMS`, printed the next steps;
`npx ./keepplain-0.21.0.tgz version` then answered `keepplain 0.21.0` without downloading again, and exit codes pass
through. macOS and Linux runs of the launcher were not tried.

Owner's steps, once (about 20 minutes):

1. An account on npmjs.com with two-factor authentication. Since November 2025 only granular tokens exist, and
   publishing directly needs 2FA or a token with "bypass 2FA" (https://docs.npmjs.com/about-access-tokens,
   https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages).
2. `node scripts/packages.mjs <version>` (0.22.0, the first release that knows these managers), then
   `cd dist/packages/npm` and `npm publish` (asks for the 2FA code). There is no review: the package is live in a
   minute. The name `keepplain` was free on 2026-12-07.
3. Try it: `npx keepplain@<version> version` on a clean machine.
4. Later, for releases from the workflow: on npmjs.com, package Settings → Trusted publishing, add GitHub Actions with
   `keepplain/keepplain-plugin` and `release.yml`; then "Require two-factor authentication and disallow tokens"
   (https://docs.npmjs.com/trusted-publishers).

Each release: `npm publish` of the new `dist/packages/npm`. In `release.yml` later: a job after `release` with
`permissions: id-token: write`, Node 22.14 or newer and npm 11.5.1 or newer (what trusted publishing requires),
running `node scripts/packages.mjs "$version" --sums=dist/SHA256SUMS` and `npm publish dist/packages/npm`. No token is
kept; npm adds provenance by itself. The package's `repository.url` must name this repository, as it does.

## winget

Sources: https://learn.microsoft.com/en-us/windows/package-manager/package/repository,
https://github.com/microsoft/winget-pkgs/tree/master/doc (Authoring.md, Policies.md, Validation.md, Moderation.md,
manifest/schema/1.28.0).

- A single standalone `.exe` is a `portable` installer (Validation.md says a standalone exe should be `portable`, not
  `exe`). `Commands: [keepplain]` names the command; winget links it into its Links folder on PATH.
- Manifest schema 1.28.0 (the newest in `doc/manifest/schema`; Microsoft Learn still shows 1.12.0). Three files:
  `KeepPlain.CLI.yaml` (version), `KeepPlain.CLI.installer.yaml`, `KeepPlain.CLI.locale.en-US.yaml`, in
  `manifests/k/KeepPlain/CLI/<version>/`. A single-file manifest is not accepted.
- Signing: the documents require a signature only of MSIX installers. Nothing says an unsigned exe is refused; what
  the pipeline does check is URL reachability and SmartScreen reputation, the domain (the publisher's own; GitHub
  releases of the publisher's repository are the usual case), the hash, a static antivirus/PUA scan and an install by
  a standard user with Defender watching. "If a package is flagged by any of the security scans … it cannot be
  accepted" (Policies.md). An unsigned Bun-compiled file is the one real risk here: a Defender or SmartScreen flag on
  it would stop the submission until Microsoft clears the file (submit it at
  https://www.microsoft.com/wdsi/filesubmission).
- Labels that stop a submission: `Validation-Defender-Error`, `Binary-Validation-Error`, `Validation-Domain`,
  `Error-Hash-Mismatch`, `URL-Validation-Error`, `Manifest-Validation-Error`; `Needs-Author-Feedback` closes the PR after
  10 days without an answer.
- `winget validate` passed on this machine (winget 1.29) for the 0.21.0 manifests in `dist/packages/winget/`.

Owner's steps, once (about 30 minutes of work; review takes from a day to a week or more, no timeline is published;
after merge the package is in the source within about an hour, Validation.md):

1. Decide the identifier: `KeepPlain.CLI` keeps `KeepPlain.KeepPlain` for the desktop app (an open question below).
2. Optionally try the install first, in Windows Sandbox, not on your own profile: `winget settings --enable
   LocalManifestFiles`, then `winget install --manifest <folder>`, and check `keepplain version` and
   `keepplain update` (it must name `winget upgrade KeepPlain.CLI`, which comes with the next release).
3. Fork `microsoft/winget-pkgs`, copy `dist/packages/winget/manifests/k/KeepPlain/CLI/<version>/` to the same path in the
   fork, commit, open one PR for that one version, and sign the Microsoft CLA when the bot asks.
4. Answer the moderators if they label the PR.

Each release: a PR with the new version folder (the same three files from `scripts/packages.mjs`). In `release.yml`
later: a job that pushes the folder to the fork and opens the PR, needing a personal access token of the owner's
account as a secret; community actions (Komac, winget-releaser) do this, but which token scope they need was not
checked in their documentation. The program in 0.21.0 does not know winget: a copy installed from winget at 0.21.0
would still try `keepplain update` (and replace winget's file). 0.22.0 is the release with `scripts/lib/installed-by.mjs`,
so winget gets 0.22.0 as its first version and never 0.21.0.

## Scoop

Sources: https://github.com/ScoopInstaller/Scoop/wiki/App-Manifests, App-Manifest-Autoupdate, Buckets,
Criteria-for-including-apps-in-the-main-bucket; https://github.com/ScoopInstaller/BucketTemplate.

- `dist/packages/scoop/bucket/keepplain.json`: the x64 file, saved as `keepplain.exe` (the `#/keepplain.exe` ending of
  the URL), `bin: keepplain.exe`, the next steps as `notes`.
- `checkver` cannot be the plain `"github"` form: that one matches tags `v1.2.3` only. It reads the release list
  through the GitHub API and takes the first `"tag_name": "keepplain--v…"`; checked against the API on 2026-12-07
  (gives 0.21.0).
- `autoupdate` builds the URL from `$version` and takes the hash from `$baseurl/SHA256SUMS` with Scoop's built-in
  pattern (a hash, spaces, the file's name); checked against the real `SHA256SUMS`.
- The JSON was checked by reading against `schema.json` (required: version, homepage, license) and the wiki; Scoop is
  not installed here, so `scoop install` was not run.

Owner's steps, once (about 30 minutes, no review):

1. Create `keepplain/scoop-bucket` from https://github.com/ScoopInstaller/BucketTemplate ("Use this template").
2. Follow its README: allow Actions; Workflow permissions as it says; put the repository's name in `bin/auto-pr.ps1`;
   add the topic `scoop-bucket`.
3. Add `dist/packages/scoop/bucket/keepplain.json` as `bucket/keepplain.json` and push. Remove the template's example.
4. Try it on Windows: `scoop bucket add keepplain https://github.com/keepplain/scoop-bucket`, `scoop install
   keepplain/keepplain`, `keepplain version`.

Each release: nothing. The template's Excavator workflow runs checkver and autoupdate every 4 hours and commits the new
version. `release.yml` needs no change.

Main or Extras later: Main takes "reasonably well-known and widely used" command-line developer tools, for example
"at least 500 stars and 150 forks" on GitHub, with a standard install (Criteria page). Extras takes what does not fit
Main. KeepPlain fits Main by kind (command line) but not yet by notability.

## Homebrew

Sources: https://docs.brew.sh/How-to-Create-and-Maintain-a-Tap, Formula-Cookbook, Acceptable-Formulae, Acceptable-Casks,
Cask-Cookbook, Brew-Livecheck, Manpage.

Formula or cask. Homebrew's own rules put "binary-only software" in a cask (Acceptable-Formulae), and casks may now
target Linux too (Acceptable-Casks). But a cask's macOS executables "must pass Homebrew's Gatekeeper checks"
(Acceptable-Casks), and our macOS files are signed ad hoc, not notarized: a cask download is quarantined and Gatekeeper
would stop the file. A formula in our own tap installs the prebuilt file without quarantine, on macOS and Linux alike,
and a tap is not held to homebrew-core's rules. So: a formula, in `keepplain/homebrew-tap`. With a Developer ID
signature and notarization, a cask would become the better fit.

`dist/packages/homebrew/Formula/keepplain.rb`: `on_macos`/`on_linux` with `on_arm`/`on_intel` for the four files,
`bin.install … => "keepplain"`, `livecheck` on the repository's tags `keepplain--v<version>`, the next steps as `caveats`,
and a test that runs `keepplain version`. Ruby and Homebrew are not on this machine: the formula was checked only by
reading it against the Formula Cookbook.

Why not homebrew-core for now: it wants formulas built from source or portable output (Acceptable-Formulae), so the
formula would have to build the program with Bun; software that updates itself must have that turned off (our
`installed-by.mjs` does it for Homebrew's copy); and there is a notability bar (linked from Acceptable-Formulae as the
Package Acceptance Policy, not read here).

Owner's steps, once (about 30 minutes, no review), on a Mac or Linux with Homebrew:

1. `brew tap-new keepplain/tap`: a local tap with the test-bot workflows.
2. Copy `dist/packages/homebrew/Formula/keepplain.rb` to its `Formula/`; run `brew audit --formula keepplain/tap/keepplain`
   and `brew install keepplain/tap/keepplain`, then `brew test keepplain`.
3. Create the GitHub repository `keepplain/homebrew-tap` and push the tap to it.
4. Note for the README: the tap documentation now says non-official taps need trusting
   (`brew trust --tap keepplain/tap`); check what `brew install keepplain/tap/keepplain` asks on a clean machine
   before writing the install line.

Each release: the formula of the new version pushed to the tap (no bottles are needed: the formula only copies a
file). In `release.yml` later: a job that runs `scripts/packages.mjs`, then commits `Formula/keepplain.rb` to
`keepplain/homebrew-tap` with a deploy key or a fine-grained token limited to that repository, kept as a secret.

## Install lines for README.md, once each is live

Not in `README.md` yet: they would promise commands that do not work today.

```
npx keepplain enable                                  # any computer with Node.js 18+
npm i -g keepplain                                    # or keep the command on PATH
winget install KeepPlain.CLI                          # Windows
scoop bucket add keepplain https://github.com/keepplain/scoop-bucket
scoop install keepplain/keepplain                     # Windows, with Scoop
brew install keepplain/tap/keepplain                  # macOS, Linux
```

`keepplain update` stays the line for the install scripts and npm; the manager's own upgrade for the others.

## The desktop app (keepplain/keepplain-desktop)

Not built; a recommendation.

- winget: the app is in the Microsoft Store, and winget's `msstore` source serves it already:
  `winget search KeepPlain --source msstore` finds `KeepPlain`, id `9P1P4ML30HT9` (2026-12-07), so
  `winget install 9P1P4ML30HT9` installs it today, signed by the Store. A second entry for the NSIS `.exe` adds little. An unsigned NSIS installer would meet the same SmartScreen and Defender
  checks as the CLI, with a worse chance, and must install silently (Policies.md).
- Homebrew cask: worth it only once the `.dmg` is signed with a Developer ID and notarized (an Apple Developer account,
  99 USD a year). Without that, Gatekeeper stops the app and Acceptable-Casks refuses casks that need it bypassed.
  `install.sh --app` stays the way to install it on macOS until then.

## Open questions for the owner

1. The winget identifier: `KeepPlain.CLI` (and `KeepPlain.KeepPlain` left for the app), or another.
2. After a manager's upgrade the agents keep the plugin laid out by the old version until `keepplain refresh-plugin`.
   The notes say so. Alternatives: the program refreshes it by itself when it starts as a newer version than the
   laid-out plugin; or Scoop's manifest runs it in `post_install` (Homebrew forbids new `post_install` methods).
3. winget gets a manifest only from the release whose program knows winget (see above): 0.22.0, the first one that does.
4. The npm launcher downloads from GitHub on first run; per-platform npm packages only if someone needs a registry-only
   install.
5. `keepplain disable` ends with how to remove the file by hand; for a manager's copy it should name `brew uninstall`,
   `scoop uninstall` or `winget uninstall` (not changed).
