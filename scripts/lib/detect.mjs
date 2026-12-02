/**
 * Which agents are on this computer, and where their programs are: looked at, nothing changed. lib/agents.mjs has what
 * goes further (their plugins and servers); these are on their own because the copy of the plugin in Claude's directory
 * needs them to name another agent to hand a session to, and has no lib/agents.mjs.
 *
 *   Claude Code  `claude` in PATH; its config folder (~/.claude, CLAUDE_CONFIG_DIR) says it is here without one
 *   Codex        `codex` in PATH, or the CLI the desktop app keeps in ~/.codex/plugins/.plugin-appserver (fit for its
 *                plugins; a terminal conversation with it needs --no-daemon, see resumeLine); ~/.codex (CODEX_HOME)
 *                says it is here without one
 *   Cursor       ~/.cursor says the IDE is here; `cursor-agent` (the CLI) is looked for in PATH and where its installer
 *                puts it. Nothing is installed through a command of its own: the hooks, skills and library entry are files
 *                in ~/.cursor (lib/cursor-install.mjs), so a Cursor without the CLI is served the same
 *   Pi           `pi` in PATH; ~/.pi/agent (PI_CODING_AGENT_DIR) says it is here without one
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { geminiHome, SURFACES } from './antigravity.mjs';
import { cursorHome } from './cursor.mjs';
import { piHome } from './pi.mjs';
import { codexHome, configDir } from './session.mjs';
import { findProgram } from './programs.mjs';

export { findProgram };

/** The Cursor CLI where its installer puts it, when it is not in PATH (yet): %LOCALAPPDATA%\\cursor-agent, or ~/.local/bin. */
function cursorAgentCli(env) {
    const path = process.platform === 'win32' ? join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'cursor-agent', 'cursor-agent.exe') : join(homedir(), '.local', 'bin', 'cursor-agent');

    return existsSync(path) ? path : null;
}

/** Where the Claude desktop app keeps its data: %APPDATA%\Claude, ~/Library/Application Support/Claude, ~/.config/Claude (KEEPPLAIN_CLAUDE_APP_DATA, for the tests). */
export function claudeAppData(env) {
    if (env.KEEPPLAIN_CLAUDE_APP_DATA) return env.KEEPPLAIN_CLAUDE_APP_DATA;
    if (process.platform === 'win32') return join(env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Claude');
    if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Claude');

    return join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'Claude');
}

/**
 * Claude Code the Claude desktop app runs for its sessions, when `claude` is not in PATH: the newest of
 * claude-code/<version>/<build>/claude.exe (Windows), or claude.app's binary in the same folder (macOS). Null when there is none.
 */
function desktopClaudeCli(env) {
    const root = join(claudeAppData(env), 'claude-code');
    const dirs = (path) => {
        try {
            return readdirSync(path, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
        } catch {
            return [];
        }
    };
    const versions = dirs(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const binary = process.platform === 'win32' ? 'claude.exe' : 'claude';
    for (const version of versions) {
        for (const build of dirs(join(root, version))) {
            for (const candidate of [join(root, version, build, binary), join(root, version, build, 'claude.app', 'Contents', 'MacOS', 'claude')]) {
                if (existsSync(candidate)) return candidate;
            }
        }
    }

    return null;
}

/**
 * How a terminal goes on with one of the agent's sessions: the command line, its session id as '{session}', or false
 * when there is no program here to do it with.
 *
 *   Claude Code  claude --resume <id>. The copy the Claude desktop app runs is the whole CLI (its help has --resume).
 *   Codex        codex resume <id>. The copy the Codex desktop app keeps in ~/.codex/plugins/.plugin-appserver is not
 *                a packaged CLI: its terminal UI stops at once with "this CLI has no complete local package" when it
 *                would start the shared background server, so that copy is given --no-daemon (its own help: "Run
 *                without the shared background server"), which runs the server inside the one process. A `codex` in
 *                PATH (npm, the standalone installer) is packaged and is run as it is.
 */
function resumeLine(cli, ...words) {
    return cli ? [cli, ...words, '{session}'] : false;
}

/**
 * Every agent: {id, name, cli (a path or null), resume, home, present}; native: the plugin goes in as files of the
 * agent's own folder (Cursor, Antigravity), so it needs no command of the agent's to install. Antigravity is there when
 * its CLI is in PATH or one of its surfaces (the App, the CLI, the IDE) has its folder in ~/.gemini.
 *
 * cli is the program this one runs for the agent's plugins and servers (plugin list, marketplace add, mcp remove), and
 * means only that. resume (resumeLine above) is whether a person can go on with a session in a terminal with it: an
 * argv, false (no), or null where it is not known here (Cursor, Pi, Antigravity).
 */
export function detectAgents(env = process.env) {
    const exe = process.platform === 'win32' ? '.exe' : '';
    const desktopCodex = join(codexHome(env), 'plugins', '.plugin-appserver', `codex${exe}`);
    const claudeHome = configDir(env);
    const claudeCli = findProgram('claude', env) ?? desktopClaudeCli(env);
    const pathCodex = findProgram('codex', env);
    const codexCli = pathCodex ?? (existsSync(desktopCodex) ? desktopCodex : null);
    const cursorCli = findProgram('cursor-agent', env) ?? cursorAgentCli(env);
    const piCli = findProgram('pi', env);
    const agyCli = findProgram('agy', env);
    const antigravityHome = join(geminiHome(env), 'antigravity-cli');

    return [
        { id: 'claude-code', name: 'Claude Code', cli: claudeCli, resume: resumeLine(claudeCli, '--resume'), home: claudeHome, present: Boolean(claudeCli) || existsSync(claudeHome) },
        { id: 'codex', name: 'Codex', cli: codexCli, resume: pathCodex ? resumeLine(pathCodex, 'resume') : resumeLine(codexCli, 'resume', '--no-daemon'), home: codexHome(env), present: Boolean(codexCli) || existsSync(codexHome(env)) },
        { id: 'cursor', name: 'Cursor', cli: cursorCli, home: cursorHome(env), native: true, present: Boolean(cursorCli) || existsSync(cursorHome(env)) },
        { id: 'pi', name: 'Pi', cli: piCli, home: piHome(env), present: Boolean(piCli) || existsSync(piHome(env)) },
        { id: 'antigravity', name: 'Antigravity', cli: agyCli, home: antigravityHome, native: true, present: Boolean(agyCli) || SURFACES.some((s) => existsSync(join(geminiHome(env), s))) },
    ];
}
