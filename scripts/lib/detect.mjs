/**
 * Which agents are on this computer, and where their programs are: looked at, nothing changed. lib/agents.mjs has what
 * goes further (their plugins and servers); these are on their own because the copy of the plugin in Claude's directory
 * needs them to name another agent to hand a session to, and has no lib/agents.mjs.
 *
 *   Claude Code  `claude` in PATH; its config folder (~/.claude, CLAUDE_CONFIG_DIR) says it is here without one
 *   Codex        `codex` in PATH, or the CLI the desktop app keeps in ~/.codex/plugins/.plugin-appserver (fit for its
 *                plugins; a terminal conversation with it needs --no-daemon, see LINES); ~/.codex (CODEX_HOME)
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
 * A command line a person runs in a terminal: the program (its full path, so one found outside PATH runs too), its
 * words, and last the slot ('{session}' or '{prompt}') the caller fills in; false when there is no program here.
 */
function commandLine(cli, words, slot) {
    return cli ? [cli, ...words, slot] : false;
}

/**
 * How a terminal goes on with one of the agent's sessions (resume, the session id as '{session}') and starts a new one
 * with a first message (start, the message as '{prompt}'): argvs, false when there is no program here to do it with,
 * null where it is not known (resume of Cursor and Antigravity: no way of theirs was confirmed, and "no program" cannot
 * be said of them either).
 *
 *   Claude Code  claude --resume <id>; claude <prompt>. The copy the Claude desktop app runs is the whole CLI (its help
 *                has both), and runs from outside the app.
 *   Codex        codex resume <id>; codex <prompt>. The copy the Codex desktop app keeps in ~/.codex/plugins/.plugin-appserver
 *                is not a packaged CLI: its terminal UI, resumed or new, stops at once with "this CLI has no complete
 *                local package" when it would start the shared background server, so that copy is given --no-daemon
 *                (its own help, at the top and under resume: "Run without the shared background server"), which runs
 *                the server inside the one process. A `codex` in PATH (npm, the standalone installer) is packaged and is
 *                run as it is.
 *   Cursor       cursor-agent <prompt>, from PATH or where its installer puts it; the IDE alone has no start.
 *   Pi           pi --session <id>; pi <prompt>. Its help: "--session <path|id>  Use specific session file or partial
 *                UUID". The id is the one in the session file's name (pi.mjs, piIdOf), the header's id. Pi looks for it
 *                among the sessions of the folder it runs in first, then of every folder, where it asks whether to fork
 *                the session into the folder it runs in: it is run from the session's folder. It looks in its sessions
 *                folder as its environment says (PI_CODING_AGENT_DIR, PI_CODING_AGENT_SESSION_DIR, the sessionDir
 *                setting), so it finds the session where the index found it when it runs with the same; an id found
 *                nowhere ends it with "No session found matching '<id>'" and 1.
 *   Antigravity  agy -i <prompt>: the message after -i, to stay open after it.
 */
const LINES = {
    'claude-code': (cli) => ({ resume: commandLine(cli, ['--resume'], '{session}'), start: commandLine(cli, [], '{prompt}') }),
    codex: (cli, packaged) => {
        const words = packaged ? [] : ['--no-daemon'];
        return { resume: commandLine(cli, ['resume', ...words], '{session}'), start: commandLine(cli, words, '{prompt}') };
    },
    cursor: (cli) => ({ resume: null, start: commandLine(cli, [], '{prompt}') }),
    pi: (cli) => ({ resume: commandLine(cli, ['--session'], '{session}'), start: commandLine(cli, [], '{prompt}') }),
    antigravity: (cli) => ({ resume: null, start: commandLine(cli, ['-i'], '{prompt}') }),
};

/**
 * Every agent: {id, name, cli (a path or null), resume, start, home, present}; native: the plugin goes in as files of
 * the agent's own folder (Cursor, Antigravity), so it needs no command of the agent's to install. Antigravity is there
 * when its CLI is in PATH or one of its surfaces (the App, the CLI, the IDE) has its folder in ~/.gemini.
 *
 * cli is the program this one runs for the agent's plugins and servers (plugin list, marketplace add, mcp remove), and
 * means only that. resume and start (LINES above) are what a person runs in a terminal with it: the app's "In a
 * terminal" (status --json) and handoff (lib/handoff.mjs) take them from here, and from nowhere else.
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
        { id: 'claude-code', name: 'Claude Code', cli: claudeCli, ...LINES['claude-code'](claudeCli), home: claudeHome, present: Boolean(claudeCli) || existsSync(claudeHome) },
        { id: 'codex', name: 'Codex', cli: codexCli, ...LINES.codex(codexCli, Boolean(pathCodex)), home: codexHome(env), present: Boolean(codexCli) || existsSync(codexHome(env)) },
        { id: 'cursor', name: 'Cursor', cli: cursorCli, ...LINES.cursor(cursorCli), home: cursorHome(env), native: true, present: Boolean(cursorCli) || existsSync(cursorHome(env)) },
        { id: 'pi', name: 'Pi', cli: piCli, ...LINES.pi(piCli), home: piHome(env), present: Boolean(piCli) || existsSync(piHome(env)) },
        { id: 'antigravity', name: 'Antigravity', cli: agyCli, ...LINES.antigravity(agyCli), home: antigravityHome, native: true, present: Boolean(agyCli) || SURFACES.some((s) => existsSync(join(geminiHome(env), s))) },
    ];
}
