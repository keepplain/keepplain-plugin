/**
 * KeepPlain in Antigravity, as files of its own folder (~/.gemini). Antigravity's plugins carry hooks only in its CLI,
 * and `agy plugin install` of this repository copies all of it and loses the hooks and the library; the user-level
 * hooks file is read by the App, the CLI and the IDE alike:
 *
 *   ~/.gemini/config/hooks.json                              {"keepplain": {SessionStart, PreInvocation, PostToolUse, Stop}}
 *   ~/.gemini/antigravity-cli/skills/keepplain-<name>/SKILL.md   /keepplain-build, -auto, -login, … and the library's lookup
 *
 *   ~/.gemini/config/mcp_config.json                         {"mcpServers": {"keepplain": {command, args}}}, with the local index on
 *
 * hooks.json names each set of hooks: ours is the one named keepplain, the others are left as they are. PreToolUse is
 * never ours: a hook of it that fails blocks every tool. The library goes through `keepplain mcp-call` in the skills: the
 * site's remote server is not added (whether Antigravity signs in to one is not known yet). With the local index on
 * (`keepplain index on`) the program's own server is: `keepplain mcp --agent=antigravity` over stdio, which signs in to
 * nothing and carries the memory's tools and the person's work on this computer; the entry is written as `agy mcp add`
 * writes one (checked on its CLI 1.4.0). A server under our name that someone else made is left as it is. A file this
 * cannot read is left alone, and the lines to add are printed instead. `disable` takes it all out again. Where the App
 * and the IDE read skills from is not known yet: the CLI's folder only.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { geminiHome } from './antigravity.mjs';
import { antigravityCommand } from './plugin.mjs';

export const SKILLS = ['build', 'auto', 'login', 'logout', 'lookup', 'resume', 'use', 'share', 'rules', 'handoff'];

/** Antigravity's event names and what each runs. */
export const HOOK_EVENTS = { SessionStart: 'session-start', PreInvocation: 'prompt', PostToolUse: 'tool', Stop: 'stop' };
/** The name of our set in hooks.json. */
export const HOOKS_NAME = 'keepplain';

/** The name of our server in mcp_config.json. */
export const SERVER_NAME = 'keepplain';

const paths = (env = process.env) => ({ hooks: join(geminiHome(env), 'config', 'hooks.json'), servers: join(geminiHome(env), 'config', 'mcp_config.json'), skills: join(geminiHome(env), 'antigravity-cli', 'skills') });
const skillFolder = (name) => `keepplain-${name}`;

/**
 * A JSON file: {data} when it is one (or is not there yet, or is empty, as Antigravity leaves mcp_config.json until a
 * server is added: {}), {unreadable: true} when it is something else.
 */
function readJson(path) {
    if (!existsSync(path)) return { data: {}, missing: true };
    try {
        const text = readFileSync(path, 'utf8');
        if (!text.trim()) return { data: {}, missing: true };
        const data = JSON.parse(text);

        return data && typeof data === 'object' && !Array.isArray(data) ? { data } : { unreadable: true };
    } catch {
        return { unreadable: true };
    }
}

const writeJson = (path, data) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
};

/**
 * Our set of hooks for $program (the file, or node and the script). The tool events take a matcher and a list of
 * hooks; the others are a plain list (a hooks file in the other shape fails as a whole, and only in agy's log).
 */
export function hookSet(program, windows = process.platform === 'win32') {
    const command = (event) => ({ type: 'command', command: antigravityCommand(program, ['hook', 'antigravity', event], windows), timeout: 15 });

    return Object.fromEntries(Object.entries(HOOK_EVENTS).map(([event, name]) => [event, event.endsWith('ToolUse') ? [{ matcher: '.*', hooks: [command(name)] }] : [command(name)]]));
}

/** Whether a set of hooks is ours: every command in it runs `… hook antigravity <event>`. */
export function isOurs(set) {
    const commands = Object.values(set ?? {}).flat().flatMap((h) => (Array.isArray(h?.hooks) ? h.hooks : [h])).map((h) => h?.command);

    return commands.length > 0 && commands.every((c) => typeof c === 'string' && /\shook antigravity (?:session-start|prompt|tool|stop)$/.test(c));
}

/** Our server's entry for $program: the program's own MCP server over stdio, told which agent starts it. */
export function serverEntry(program) {
    return { command: program[0], args: [...program.slice(1), 'mcp', '--agent=antigravity'], disabled: false };
}

/** Whether a server's entry is ours: it runs `… mcp --agent=antigravity`. One someone else made under our name is theirs. */
export function isOurServer(entry) {
    return typeof entry?.command === 'string' && Array.isArray(entry.args) && entry.args.slice(-2).join(' ') === 'mcp --agent=antigravity';
}

/**
 * Our server in mcp_config.json: there with $local (the local index is on), gone without it. 'added', 'updated',
 * 'removed', 'kept' (someone else's server has our name: left as it is), 'unreadable', or null when there was nothing to do.
 */
function placeServer(file, program, local) {
    const servers = readJson(file);
    if (servers.unreadable) return local ? 'unreadable' : null;
    const all = servers.data.mcpServers && typeof servers.data.mcpServers === 'object' && !Array.isArray(servers.data.mcpServers) ? servers.data.mcpServers : {};
    const there = all[SERVER_NAME];
    if (there && !isOurServer(there)) return local ? 'kept' : null;
    if (local) {
        // Whether the person switched it off in Antigravity is theirs to say: kept.
        writeJson(file, { ...servers.data, mcpServers: { ...all, [SERVER_NAME]: { ...serverEntry(program), disabled: there?.disabled === true } } });

        return there ? 'updated' : 'added';
    }
    if (!there) return null;
    const { [SERVER_NAME]: _ours, ...rest } = all;
    writeJson(file, { ...servers.data, mcpServers: rest });

    return 'removed';
}

/** Whether the SKILL.md at $file is ours: it names itself keepplain-<name>. A folder someone else made under that name is theirs. */
function isOurSkill(file, name) {
    try {
        return new RegExp(`^name: ${skillFolder(name)}\\s*$`, 'm').test(readFileSync(file, 'utf8'));
    } catch {
        return false;
    }
}

/**
 * Puts the hooks and skills into ~/.gemini, and with $local (the local index is on) the program's own server. $files:
 * the plugin's files by path (`antigravity/skills/<name>/SKILL.md`); $program: what runs keepplain. Returns what was
 * done: {hooks, server, skills, skipped}: hooks is 'added', 'updated' or 'unreadable'; server as placeServer says;
 * skills the folders written; skipped the folders under our names that someone else made, left as they are.
 */
export function installAntigravity({ files, program, local = false, env = process.env, windows = process.platform === 'win32' }) {
    const where = paths(env);
    const done = { hooks: 'added', server: placeServer(where.servers, program, local), skills: [], skipped: [] };

    const hooks = readJson(where.hooks);
    if (hooks.unreadable) done.hooks = 'unreadable';
    else {
        if (hooks.data[HOOKS_NAME]) done.hooks = 'updated';
        writeJson(where.hooks, { ...hooks.data, [HOOKS_NAME]: hookSet(program, windows) });
    }

    for (const name of SKILLS) {
        const text = files[`antigravity/skills/${name}/SKILL.md`];
        if (typeof text !== 'string') continue;
        const file = join(where.skills, skillFolder(name), 'SKILL.md');
        if (existsSync(file) && !isOurSkill(file, name)) {
            done.skipped.push(skillFolder(name));
            continue;
        }
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
        done.skills.push(skillFolder(name));
    }

    return done;
}

/** Takes ours out again: our set of hooks (the file with it when it held nothing else) and the skills. */
export function uninstallAntigravity({ env = process.env } = {}) {
    const where = paths(env);
    const removed = { hooks: false, server: placeServer(where.servers, null, false) === 'removed', skills: [] };

    const hooks = readJson(where.hooks);
    if (!hooks.unreadable && !hooks.missing && isOurs(hooks.data[HOOKS_NAME])) {
        const { [HOOKS_NAME]: _ours, ...rest } = hooks.data;
        if (Object.keys(rest).length) writeJson(where.hooks, rest);
        else rmSync(where.hooks, { force: true });
        removed.hooks = true;
    }

    for (const name of SKILLS) {
        const file = join(where.skills, skillFolder(name), 'SKILL.md');
        if (!existsSync(file) || !isOurSkill(file, name)) continue;
        rmSync(join(where.skills, skillFolder(name)), { recursive: true, force: true });
        removed.skills.push(skillFolder(name));
    }

    return removed;
}

/** What of ours is in ~/.gemini: [{id, version, marketplace, hooks, skills}] like the other agents' plugins, empty when nothing is. */
export function antigravityInstalled(env = process.env, { id, marketplace, version } = {}) {
    const where = paths(env);
    const hooks = readJson(where.hooks);
    const hasHooks = !hooks.unreadable && isOurs(hooks.data[HOOKS_NAME]);
    const skills = SKILLS.filter((name) => isOurSkill(join(where.skills, skillFolder(name), 'SKILL.md'), name));
    if (!hasHooks && !skills.length) return [];
    const servers = readJson(where.servers);

    // The version they were laid out in is not in them: the caller has it (enable.json) and passes it in.
    return [{ id: id ?? 'keepplain@keepplain-local', version: version ?? null, marketplace: marketplace ?? 'keepplain-local', hooks: hasHooks, server: !servers.unreadable && isOurServer(servers.data.mcpServers?.[SERVER_NAME]), skills }];
}

/** The lines to put into mcp_config.json by hand when it could not be read. */
export function manualServerLines(program) {
    return JSON.stringify({ mcpServers: { [SERVER_NAME]: serverEntry(program) } }, null, 2);
}

/** The lines to put into hooks.json by hand when it could not be read. */
export function manualHookLines(program, windows = process.platform === 'win32') {
    return JSON.stringify({ [HOOKS_NAME]: hookSet(program, windows) }, null, 2);
}
