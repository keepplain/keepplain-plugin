/**
 * The agents on this computer (found by lib/detect.mjs), for `keepplain enable`, `disable` and `status` (plan, stage
 * 13.3), and their own plugin commands, which do the installing: KeepPlain never edits an agent's settings itself.
 *
 * Also the KeepPlain MCP servers someone added by hand (`claude mcp add`, Codex's config.toml, Cursor's mcp.json): with
 * the plugin's own, the agent would see the same tools twice, and the desktop app mixes up their sign-ins. Pi has no MCP.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { antigravityInstalled } from './antigravity-install.mjs';
import { home } from './credentials.mjs';
import { cursorInstalled, cursorMcpServers, removeCursorMcpServer } from './cursor-install.mjs';
import { piHome } from './pi.mjs';
import { MARKETPLACE, PLUGIN_ID } from './plugin.mjs';
import { hooksPresent } from './readers/hooks.mjs';
import { configDir } from './session.mjs';
import { claudeAppData, detectAgents, findProgram } from './detect.mjs';
import { ranOutOfTime } from './programs.mjs';

export { detectAgents, findProgram };

const samePath = (a, b) => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/** The Pi package `keepplain enable` lays out. */
export const piPackageDir = (env = process.env) => join(home(env), 'plugin', 'pi');

/**
 * The KeepPlain packages Pi has in its settings: [{id, version, marketplace, source, removeAs}]. Ours is the local folder
 * enable lays out (a relative source is read from the agent folder, as Pi does); any other source that names keepplain
 * (the git package the README shows) is another install of it. removeAs: what `pi remove` takes for it. Pi saves a local
 * package relative to its agent folder but reads the path given to `pi remove` from the folder the command runs in, so a
 * local one goes by its absolute path.
 */
export function piPackages(env = process.env) {
    let settings;
    try {
        settings = JSON.parse(readFileSync(join(piHome(env), 'settings.json'), 'utf8'));
    } catch {
        return [];
    }
    const ours = piPackageDir(env);

    return (Array.isArray(settings?.packages) ? settings.packages : [])
        .map((p) => (typeof p === 'string' ? p : p?.source))
        .filter((source) => typeof source === 'string')
        .flatMap((source) => {
            const local = !/^(npm:|git:|https?:|ssh:)/.test(source);
            const removeAs = local ? resolve(piHome(env), source.replace(/^~(?=$|[\\/])/, homedir())) : source;
            if (local && samePath(removeAs, ours)) {
                let version = null;
                try {
                    version = JSON.parse(readFileSync(join(ours, 'package.json'), 'utf8')).version ?? null;
                } catch {
                    // laid out again, or not yet
                }

                return [{ id: PLUGIN_ID, version, marketplace: MARKETPLACE, source, removeAs }];
            }

            return /keepplain/i.test(source) ? [{ id: 'keepplain@keepplain', version: null, marketplace: 'keepplain', source, removeAs }] : [];
        });
}

/**
 * How long an agent's command may take. One that only reads (plugin list, marketplace list) answered in 0.3 to 4.5
 * seconds here (Windows 11, claude.exe and Codex 0.166 started cold), and status asks two of them, one after the other:
 * 30 seconds each keeps status within the desktop app's 120 seconds even when both say nothing. One that installs
 * (plugin install, marketplace add, pi install) took 0.3 to 9.4 seconds, and may fetch a package: two minutes.
 * KEEPPLAIN_CLI_READ_TIMEOUT_MS shortens the first, for the tests.
 */
export const readTimeoutMs = (env = process.env) => Number(env.KEEPPLAIN_CLI_READ_TIMEOUT_MS) || 30_000;
export const INSTALL_TIMEOUT_MS = 120_000;

/**
 * Runs the agent's CLI: {ok, out, stdout, timedOut}; out has stderr too. A .cmd from npm needs a shell on Windows;
 * everything passed here is ours (fixed words and paths), quoted for it. timeoutMs: readTimeoutMs() for a command that
 * only reads. Past it, what the command started is stopped too (on Windows the shell's node would go on).
 */
export function runCli(cli, args, { env = process.env, cwd, timeoutMs = INSTALL_TIMEOUT_MS } = {}) {
    const shell = /\.(cmd|bat)$/i.test(cli);
    const quote = (a) => (/[\s&^|<>()"]/.test(a) ? `"${a}"` : a);
    const since = Date.now();
    const r = shell
        ? spawnSync([cli, ...args].map(quote).join(' '), { shell: true, env, cwd, encoding: 'utf8', timeout: timeoutMs, windowsHide: true })
        : spawnSync(cli, args, { env, cwd, encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
    const timedOut = ranOutOfTime(r.error, since, { env });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || (timedOut ? `${cli} ${args.join(' ')} did not answer within ${Math.round(timeoutMs / 1000)} seconds.` : r.error ? r.error.message : '');

    return { ok: r.status === 0, out, stdout: r.stdout ?? '', timedOut };
}

/** The JSON a --json command printed, or null. Codex writes warnings next to it. */
function jsonOf({ ok, stdout }) {
    if (!ok) return null;
    const start = stdout.search(/^[[{]/m);
    try {
        return start < 0 ? null : JSON.parse(stdout.slice(start));
    } catch {
        return null;
    }
}

/**
 * The version of KeepPlain the Claude desktop app brought from Claude's plugin directory (added on claude.ai), or null.
 * `claude plugin list` does not show it: the app keeps the plugins of the account in its own folder,
 * local-agent-mode-sessions/<account>/<organization>/rpm/plugin_*, and hands them to the sessions it starts. That layout
 * is the app's, not ours: whatever does not look as expected is "not there".
 */
export function appDirectoryPlugin(env = process.env) {
    const root = join(claudeAppData(env), 'local-agent-mode-sessions');
    const dirs = (path) => {
        try {
            return readdirSync(path, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(path, d.name));
        } catch {
            return [];
        }
    };
    for (const account of dirs(root)) {
        for (const organization of dirs(account)) {
            for (const plugin of dirs(join(organization, 'rpm'))) {
                try {
                    const manifest = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'));
                    if (manifest?.name === 'keepplain') return { version: typeof manifest.version === 'string' ? manifest.version : null };
                } catch {
                    // not a plugin folder, or not readable
                }
            }
        }
    }

    return null;
}

/** The version `keepplain enable` laid an agent's files out in, from enable.json; null when unknown. */
function enabledVersion(agent, env) {
    try {
        return JSON.parse(readFileSync(join(home(env), 'enable.json'), 'utf8'))[agent]?.version ?? null;
    } catch {
        return null;
    }
}

/** The KeepPlain plugins installed in the agent: [{id, version, marketplace}] (empty when it cannot tell). */
export const installedPlugins = (agent, env = process.env) => pluginState(agent, env).plugins;

/**
 * Codex's `plugin list` also lists the plugins of the person's ChatGPT account (the remote_plugin feature), and for that
 * it first fetches OpenAI's whole remote catalog whenever its copy (<CODEX_HOME>/cache/remote_plugin_catalog) is old:
 * about 100 MB from chatgpt.com, which took five and a half minutes through a VPN (Codex 0.166, Windows 11). KeepPlain
 * is not one of those: it comes from a marketplace on disk or in git. So the list is asked for without them; a Codex
 * that does not know the feature ignores the setting (where --disable would fail on it).
 */
const CODEX_LOCAL_ONLY = ['-c', 'features.remote_plugin=false'];

/**
 * installedPlugins, and whether the agent's command answered: {plugins, unanswered}. unanswered: it said nothing
 * within readTimeoutMs, so what is installed is not known (plugins is empty).
 */
export function pluginState(agent, env = process.env) {
    if (agent.cli && !agent.reads && (agent.id === 'claude-code' || agent.id === 'codex')) {
        const r = runCli(agent.cli, ['plugin', 'list', '--json', ...(agent.id === 'codex' ? CODEX_LOCAL_ONLY : [])], { env, timeoutMs: readTimeoutMs(env) });

        return r.timedOut ? { plugins: [], unanswered: true } : { plugins: listedPlugins(agent, jsonOf(r), env), unanswered: false };
    }

    return { plugins: filePlugins(agent, env), unanswered: false };
}

/** What `plugin list --json` of Claude Code or Codex said, as installedPlugins gives it. */
function listedPlugins(agent, list, env) {
    if (agent.id === 'claude-code') {
        const found = (Array.isArray(list) ? list : [])
            .filter((p) => typeof p.id === 'string' && p.id.startsWith('keepplain@'))
            .map((p) => ({ id: p.id, version: p.version ?? null, marketplace: p.id.slice('keepplain@'.length) }));
        const app = found.some((p) => p.marketplace === 'synced') ? null : appDirectoryPlugin(env);

        return app ? [...found, { id: 'keepplain@synced', version: app.version, marketplace: 'synced' }] : found;
    }

    return (Array.isArray(list?.installed) ? list.installed : [])
        .filter((p) => p.name === 'keepplain' && p.installed !== false)
        .map((p) => ({ id: p.pluginId ?? `keepplain@${p.marketplaceName}`, version: p.version ?? null, marketplace: p.marketplaceName }));
}

/** The agents whose plugin is files: read from them, no command run. */
function filePlugins(agent, env) {
    if (agent.id === 'pi') return piPackages(env);
    // An agent read through a reader has no plugin: ours is the hooks in its own file (lib/readers/hooks.mjs).
    // Some of them count: what is there is ours to show, take out and write again (partial says the rest is missing).
    if (agent.reads) {
        const present = hooksPresent(agent.id, { env });

        return present === 'none' ? [] : [{ id: PLUGIN_ID, marketplace: MARKETPLACE, version: enabledVersion(agent.id, env), hooks: true, partial: present === 'some' }];
    }
    if (agent.id === 'antigravity') return antigravityInstalled(env, { id: PLUGIN_ID, marketplace: MARKETPLACE, version: enabledVersion('antigravity', env) });
    if (agent.id === 'cursor') {
        // The files are ours by their content; the version they were laid out in is in enable.json.
        let version = null;
        try {
            version = JSON.parse(readFileSync(join(home(env), 'enable.json'), 'utf8')).cursor?.version ?? null;
        } catch {
            // never enabled, or not readable: unknown
        }

        return cursorInstalled(env, { id: PLUGIN_ID, marketplace: MARKETPLACE, version });
    }

    // Claude Code or Codex without its command: nothing to ask.
    return [];
}

const isOurServer = (url, site) => typeof url === 'string' && (url.replace(/\/+$/, '') === `${site}/mcp` || /^https:\/\/keepplain\.com\/mcp\/?$/.test(url));

/**
 * MCP servers of KeepPlain added by hand: [{name, scope, project?}]. Claude Code keeps them in ~/.claude.json (in
 * CLAUDE_CONFIG_DIR when that is set): user scope at the top, local scope under each project. Codex in config.toml.
 */
export function manualMcpServers(agent, site, env = process.env) {
    // Pi and Antigravity reach the library through the program (mcp-call): no server of theirs is ours to find.
    // The agents read through a reader get no library from the plugin: a server of theirs is theirs.
    if (agent.id === 'pi' || agent.id === 'antigravity' || agent.reads) return [];
    if (agent.id === 'cursor') return cursorMcpServers(site, env);
    if (agent.id === 'claude-code') {
        const file = env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, '.claude.json') : join(homedir(), '.claude.json');
        let config;
        try {
            config = JSON.parse(readFileSync(file, 'utf8'));
        } catch {
            return [];
        }
        const found = Object.entries(config.mcpServers ?? {}).filter(([, s]) => isOurServer(s?.url, site)).map(([name]) => ({ name, scope: 'user' }));
        for (const [project, p] of Object.entries(config.projects ?? {})) {
            for (const [name, s] of Object.entries(p?.mcpServers ?? {})) if (isOurServer(s?.url, site)) found.push({ name, scope: 'local', project });
        }

        return found;
    }

    let toml;
    try {
        toml = readFileSync(join(agent.home, 'config.toml'), 'utf8');
    } catch {
        return [];
    }
    // Only what is needed here: [mcp_servers.<name>] tables and their url.
    const found = [];
    let current = null;
    for (const line of toml.split(/\r?\n/)) {
        const table = line.match(/^\s*\[mcp_servers\.("?)([^\]."]+)\1\]\s*$/);
        if (table) current = table[2];
        else if (/^\s*\[/.test(line)) current = null;
        else if (current && isOurServer(line.match(/^\s*url\s*=\s*["']([^"']+)["']/)?.[1], site)) found.push({ name: current, scope: 'user' });
    }

    return found;
}

/** Removes a server found by manualMcpServers with the agent's own command. */
export function removeMcpServer(agent, server, env = process.env) {
    if (agent.id === 'cursor') return removeCursorMcpServer(server.name, env);
    if (agent.id === 'claude-code') return runCli(agent.cli, ['mcp', 'remove', server.name, '--scope', server.scope], { env, cwd: server.project });

    return runCli(agent.cli, ['mcp', 'remove', server.name], { env });
}

/** The plugin's MCP server as Claude Code names it: plugin:<plugin>:<server>. */
export const PLUGIN_MCP_SERVER = 'plugin:keepplain:keepplain';

/**
 * Claude Code remembers for about 15 minutes that a server answered 401, in <config>/mcp-needs-auth-cache.json
 * ({"<server>": {"timestamp": …}}), and until then shows it as "needs authorization" in every session, even once
 * mcp-headers has a token. After a sign-in that note is wrong: this takes the plugin's server out of it and leaves the
 * rest of the file as it was. Only a file it can read and understand is written back. Whether it took one out.
 */
export function forgetMcpNeedsAuth(env = process.env, server = PLUGIN_MCP_SERVER) {
    const file = join(configDir(env), 'mcp-needs-auth-cache.json');
    try {
        const cache = JSON.parse(readFileSync(file, 'utf8'));
        let kept;
        if (Array.isArray(cache)) {
            kept = cache.filter((e) => e !== server && e?.name !== server && e?.server !== server && e?.serverName !== server);
            if (kept.length === cache.length) return false;
        } else if (cache && typeof cache === 'object' && Object.hasOwn(cache, server)) {
            kept = { ...cache };
            delete kept[server];
        } else {
            return false;
        }
        writeFileSync(file, JSON.stringify(kept));

        return true;
    } catch {
        // No such file, or one this does not understand: nothing to take out.
        return false;
    }
}
