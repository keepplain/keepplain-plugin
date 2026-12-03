/**
 * keepplain enable, disable and status (plan, stage 13.3): the installed keepplain connects the agents on this
 * computer to itself once, through each agent's own plugin system.
 *
 * enable lays the plugin out in ~/.keepplain/plugin (lib/plugin.mjs) and installs it from there as
 * keepplain@keepplain-local: `claude plugin marketplace add` and `claude plugin install`, `codex plugin marketplace
 * add` and `codex plugin add`, `pi install` of the package it laid out (a local package is loaded where it is: laying it
 * out again updates it). Cursor has no command for it: its hooks, skills and library entry are files of ~/.cursor
 * (lib/cursor-install.mjs), and Antigravity's hooks and skills files of ~/.gemini (lib/antigravity-install.mjs). It says what it found and what it will do before it does anything, and asks, unless
 * --yes. On the way:
 *   - the plugin from the GitHub marketplace (keepplain@keepplain) is replaced, or its hooks and snapshots would
 *     run twice; for Pi, the git package of the README;
 *   - the plugin from Claude's plugin directory (keepplain@synced, added on claude.ai) is left as it is: it has no
 *     install record to uninstall, and the person chose it. That copy has no hooks (scripts/directory.mjs): alone,
 *     Claude Code gets no copy of ours next to it and the person is told what it lacks; next to one with hooks, that one
 *     stays too, and the person is told to take the directory's off, which only claude.ai can do;
 *   - a KeepPlain MCP server added by hand is removed, or kept and the plugin brings none to that agent;
 *   - auto mode is one question for every agent found (--auto=off|on|team|push), off unless the person says otherwise;
 *     without an answer each agent keeps the mode it has, which may differ from the others'.
 *     Codex's trust in the hooks stays Codex's: one line says where to give it;
 *   - in a git repository, one question about its git hooks (lib/githooks.mjs, --git-hooks, --no-git-hooks,
 *     --no-trailers), no unless they are there already. Every repository they went into is remembered, for disable.
 *   - the one-time import of past sessions (lib/past.mjs): the agents' sessions of the last 30 days (--import-days=N)
 *     that are still on disk go to the person's private drafts in the background. Asked once, yes by default, and only
 *     in a terminal: --yes and --json import nothing without --import-past (the app's tick); --no-import-past skips it.
 * The choices are kept in ~/.keepplain/enable.json, so `keepplain update` lays the plugin out again the same way
 * (refresh): the plugin's version is always the file's.
 *
 * disable takes all of it off again; the sign-in, the settings and the file itself stay. status says how things are.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { AGENT_IDS, AGENTS, agentId } from './agent.mjs';
import { hooksInstalled, hooksSupported, installHooks as installAgentHooks, removeHooks as removeAgentHooks } from './readers/hooks.mjs';
import { READERS, readerAgents } from './readers/index.mjs';
import { detectAgents as pluginAgents, findProgram, installedPlugins, manualMcpServers, piPackageDir, pluginState, readTimeoutMs, removeMcpServer, runCli } from './agents.mjs';
import { autoMode, inBackground, setAutoMode } from './auto.mjs';
import { manualHookLines as antigravityHookLines, manualServerLines as antigravityServerLines, installAntigravity, SKILLS as ANTIGRAVITY_SKILLS, uninstallAntigravity } from './antigravity-install.mjs';
import { manualHookLines as cursorHookLines, installCursor, SKILLS as CURSOR_SKILLS, uninstallCursor } from './cursor-install.mjs';
import { hooksOf, installedHooks, installHooks, manualHookLines, removeHooks, TRAILER } from './githooks.mjs';
import { enabled as limitsEnabled, shareState as limitsShare, uninstall as uninstallLimits } from '../limits/cli.mjs';
import { limitsDir } from '../limits/samples.mjs';
import { rulesOn } from './rules.mjs';
import { home, savedUsername, writePrivate } from './credentials.mjs';
import { Failure } from './failure.mjs';
import { describeProjects, findPast, PAST_DAYS, pastDays, pastState, pastSummary, queuePast, setPastState, teamOffers } from './past.mjs';
import { MARKETPLACE, PLUGIN_ID, pluginFiles, pluginSources, psCommand, shCommand } from './plugin.mjs';
import { localOn } from '../local/cli.mjs';
import { BINARY_VERSION, selfProgram } from './runtime.mjs';

const pluginDir = () => join(home(), 'plugin');
const choicesFile = () => join(home(), 'enable.json');
const AUTO = { off: null, on: 'all', all: 'all', team: 'team', push: 'push' };
const autoName = (mode) => (mode === 'all' ? 'on' : mode ?? 'off');
const MCP_KEY = { 'claude-code': 'claude', codex: 'codex', cursor: 'cursor' };
/** What Claude Code calls a plugin added from Claude's plugin directory on claude.ai: keepplain@synced. */
const SYNCED = 'synced';
const DIRECTORY = "KeepPlain from Claude's plugin directory";
/** What that copy lacks: it has no hooks, so whatever they do does not happen in that agent. */
const DIRECTORY_LACKS = 'no auto mode, rules, git snapshots or handoff offer';
/**
 * The agents enable, disable and status know: the five the plugin goes into (lib/detect.mjs), then the ones it reads
 * through a reader that are on this computer (lib/readers). Of those, the ones whose hooks it knows get them as files of
 * the agent's own (native); the rest, and all of them on Windows, are only read (`reads`, not native).
 */
function detectAgents(env = process.env) {
    const read = readerAgents(env).map((agent) => {
        const cli = agent.command ? findProgram(agent.command, env) : null;

        return { id: agent.id, name: agent.name, cli: null, command: cli, home: agent.home, reads: true, native: hooksSupported(agent.id), present: agent.present || Boolean(cli) };
    });

    return [...pluginAgents(env), ...read.filter((agent) => agent.present)];
}

/** An agent the plugin can be put into from here: it has a command that installs it, or its files are all it takes. */
const installable = (agent) => Boolean((agent.cli && !agent.reads) || agent.native);
/** Where the hooks of an agent read through a reader are: its own file, with the home folder as ~. */
const hooksFile = (agent) => {
    const spec = READERS[agent.id]?.hooks;

    return spec ? (spec.where ?? spec.file)(process.env) : agent.home;
};
/** What is said of an agent that is only read here: on Windows, or one whose hooks the plugin does not know. */
const onlyRead = (agent) => `${agent.name}: its sessions are read where it keeps them (keepplain sessions, keepplain build, keepplain import-past); ${READERS[agent.id]?.hooks ? 'its hooks, for auto mode, are put in on macOS and Linux only for now' : 'it has no hooks the plugin can use, so there is no auto mode for it'}.`;
/** Why only some of an agent's hooks are ours, and what to do: a hook file of the person's own, or one of ours taken out. */
const partialWhy = (agent) =>
    READERS[agent.id]?.hooks?.own
        ? `a hook file of your own is in the way; keepplain enable --agent=${agent.id} leaves it as it is, and keepplain disable takes out only ours`
        : `keepplain enable --agent=${agent.id} puts the rest in again, keepplain disable takes them all out`;
/** The command line Cursor runs a hook with (through PowerShell on Windows). */
const cursorRun = () => (process.platform === 'win32' ? psCommand(selfProgram()) : shCommand(selfProgram()));
const RESTART = {
    'claude-code': 'Restart Claude Code',
    codex: 'Start a new Codex session',
    cursor: 'Restart Cursor (or run "Developer: Reload Window")',
    pi: 'Type /reload in Pi, or start it again',
    antigravity: 'Start a new Antigravity conversation',
};
const restartOf = (agent) => RESTART[agent.id] ?? `Start a new ${agent.name} session`;
/** The agents auto mode is set for: every one but those that are only read, which run no hook of ours. */
const runsHooks = (agent) => !agent.reads || agent.native;

/**
 * @param {{site: string, version: string, interactive: boolean, flags: {yes?: boolean, agents?: string[], auto?: string, mcp?: string, gitHooks?: boolean, trailers?: boolean, importPast?: boolean, importDays?: string}}} context
 *        gitHooks: true or false from --git-hooks / --no-git-hooks, undefined to ask; importPast the same for the
 *        import of past sessions, which only a terminal asks about. account: what the site says of the person
 *        (/api/v1/me) or null: whether the import is still open (once per account) and their teams, for the question that
 *        follows the import's in a terminal (share those of a team's repositories with it?). signedIn: the CLI has a token.
 */
export async function enable({ site, version, interactive, flags, json = false, account = async () => null, signedIn = false }) {
    if (flags.auto !== undefined && !(flags.auto in AUTO)) throw new Failure(`--auto takes off, on, team or push, not "${flags.auto}".`);
    if (flags.mcp !== undefined && !['remove', 'keep'].includes(flags.mcp)) throw new Failure(`--mcp takes remove or keep, not "${flags.mcp}".`);
    if (!interactive && !flags.yes) throw new Failure('keepplain enable asks before it changes anything: run it in a terminal, or add --yes to go ahead with the defaults.');
    const pastWindow = pastDays(flags.importDays) ?? PAST_DAYS;
    if (Number.isNaN(pastWindow)) throw new Failure('--import-days takes a whole number of days from 1 to 90.');

    const agents = chosenAgents(flags.agents).filter((a) => a.present);
    if (!agents.length) throw new Failure('Found none of Claude Code, Codex, Cursor, Pi, Antigravity or the agents KeepPlain reads on this computer. Install one of them, then run keepplain enable again.');

    const prompt = interactive && !json ? createInterface({ input: process.stdin, output: process.stdout }) : null;
    // --json (the desktop app): the steps as events, the closing lines as notes of the last one.
    const { log, say, event, said } = reporter(json);
    try {
        const ask = async (question, fallback) => {
            if (!prompt || flags.yes) return fallback;
            const answer = (await prompt.question(`${question} `)).trim().toLowerCase();

            return answer || fallback;
        };

        // What is there.
        const state = agents.map((agent) => {
            const plugins = installedPlugins(agent);
            const synced = plugins.find((p) => p.marketplace === SYNCED);
            const ours = plugins.find((p) => p.marketplace === MARKETPLACE);
            const others = plugins.filter((p) => p !== synced && p !== ours);

            // Alone, the directory's copy is what the person chose: no second copy of the same commands next to it. Next
            // to a copy with hooks it is no reason to take that copy away: those hooks run nowhere else.
            return { agent, plugins, synced, directoryOnly: Boolean(synced && !ours && !others.length), ours, others, servers: manualMcpServers(agent, site) };
        });
        log(`keepplain ${version} (${selfProgram().join(' ')})`);
        log('Found:');
        event({ event: 'found', agents: state.map(({ agent, plugins }) => ({ id: agent.id, name: agent.name, cli: agent.cli ?? null, plugins: plugins.map((p) => p.id) })) });
        for (const { agent, plugins, servers } of state) {
            const has = agent.reads ? (plugins.length ? (plugins[0].partial ? "some of KeepPlain's hooks" : "KeepPlain's hooks") : 'no KeepPlain hooks') : plugins.length ? plugins.map((p) => `${p.id} ${p.version ?? ''}`.trim()).join(', ') : 'no KeepPlain plugin';
            const hand = servers.length ? `; KeepPlain MCP server added by hand: ${servers.map(describeServer).join(', ')}` : '';
            const where = agent.cli ?? (agent.native ? `${agent.home} (its files are all it takes)` : agent.reads ? `${agent.home} (its sessions are read)` : `${agent.home}, but not its command`);
            log(`  ${agent.name.padEnd(12)} ${where}; ${has}${hand}`);
        }

        // The questions.
        for (const s of state) {
            if (!s.others.length || !installable(s.agent)) continue;
            const question = `${s.agent.name} has ${s.others.map((p) => p.id).join(', ')} installed; its hooks would run twice next to this one. Replace it? [Y/n]`;
            s.replace = (await ask(question, 'y')).startsWith('y');
        }
        const withServers = state.filter((s) => s.servers.length && installable(s.agent));
        let mcp = flags.mcp;
        if (withServers.length && !mcp) {
            const answer = await ask('Remove the KeepPlain MCP server added by hand, so the plugin brings its own [r], or keep it and install the plugin without one [K]?', 'k');
            mcp = answer.startsWith('r') ? 'remove' : 'keep';
        }
        // Auto mode is each agent's own (lib/auto.mjs). One mode for all of them only when the person names one (--auto, or
        // an answer); otherwise each keeps what it has: the first agent's mode taken for the rest would start sending the
        // sessions of an agent the person never turned it on for. auto: a name, or null when they differ and each keeps its own.
        const hooked = agents.filter(runsHooks);
        const before = Object.fromEntries(hooked.map((a) => [a.id, autoName(autoMode(site, a.id))]));
        const kinds = [...new Set(Object.values(before))];
        const current = kinds.length > 1 ? null : (kinds[0] ?? 'off');
        const each = hooked.map((a) => `${a.name} ${before[a.id]}`).join(', ');
        let auto = flags.auto;
        if (auto === undefined) {
            const answer = await ask(`Auto mode: send sessions to ${site} by themselves (on), only those in repositories of teams that ask (team), only those whose commits you push (push), or only when you run build (off)? [${current ?? `as each has it: ${each}`}]`, current);
            auto = answer in AUTO ? answer : current;
        }
        /** The mode each agent has once this is done: 'all', 'team', 'push' or null. */
        const modeAfter = (id) => (auto !== null ? AUTO[auto] : (AUTO[before[id]] ?? null));

        // This repository's git hooks, if it is one.
        const repo = hooksOf(process.cwd());
        const hooksThere = repo && !repo.shared ? installedHooks(repo) : [];
        let gitHooks = flags.gitHooks;
        if (repo && gitHooks === undefined) {
            const had = hooksThere.length > 0;
            const answer = await ask(`Git hooks for ${repo.root}: an ${TRAILER} trailer in commits made with a session, and the sessions behind a push found when you push? The session id becomes part of the repository's history. [${had ? 'Y/n' : 'y/N'}]`, had ? 'y' : 'n');
            gitHooks = answer.startsWith('y');
        }
        const trailers = flags.trailers ?? true;

        // The import of past sessions: asked once (an answer is remembered), never without asking. --yes and --json
        // import nothing unless --import-past says so. One already going is left as it is, never queued again; one the
        // site closed (it runs once per account) is not offered.
        const pastBefore = pastState(site);
        const pastGoing = Boolean(pastBefore && ['running', 'login'].includes(pastBefore.status) && pastBefore.queue?.length);
        const asking = flags.importPast === undefined && prompt && !flags.yes && !pastBefore;
        const me = signedIn && !pastGoing && (flags.importPast === true || asking) ? await account() : null;
        const pastClosed = me?.past_import?.open === false;
        let past = null;
        if ((flags.importPast === true || asking) && !pastGoing && !pastClosed) {
            if (asking) log('Looking for your past sessions…');
            // Every agent's sessions still on this computer (those of --agent only), as `import-past` finds them.
            const { sessions } = await findPast({ site, agents: flags.agents?.length ? agents.map((a) => a.id) : AGENT_IDS, days: pastWindow });
            if (sessions.length) {
                const answer = flags.importPast === true ? 'y' : await ask(`Import your sessions from the last ${pastWindow} days? Found ${sessions.length}: ${describeProjects(sessions)}. They stay private: your own drafts. [Y/n]`, 'y');
                past = { sessions, agreed: answer.startsWith('y') };
            }
        }
        // Then one question per team whose repositories some of them ran in: yes by default only when the auto mode
        // chosen above already sends this computer's sessions to that team.
        if (past?.agreed && asking) {
            for (const offer of teamOffers(past.sessions, me?.teams ?? [], modeAfter)) {
                const n = offer.sessions.length;
                const answer = await ask(`${n === 1 ? 'One of these sessions' : `${n} of these sessions`} ran in ${offer.name}'s repositories. Share ${n === 1 ? 'it' : 'them'} with ${offer.name} too? [${offer.default ? 'Y/n' : 'y/N'}]`, offer.default ? 'y' : 'n');
                if (answer.startsWith('y')) for (const s of offer.sessions) s.share = offer.slug;
            }
        }

        // The plan, then the go-ahead.
        const installing = state.filter((s) => installable(s.agent) && !s.directoryOnly && (!s.others.length || s.replace));
        const plan = [`Lay out the plugin ${version} in ${pluginDir()}`];
        for (const s of state) {
            if (s.agent.reads && !installable(s.agent)) plan.push(`${s.agent.name}: nothing to put in; its sessions are read where it keeps them`);
            else if (!installable(s.agent)) plan.push(`${s.agent.name}: its command is not in PATH, so install the plugin from inside it (printed at the end)`);
            else if (s.directoryOnly) plan.push(`${s.agent.name}: keep ${DIRECTORY} (${s.synced.id}), no copy of ours`);
            else if (s.others.length && !s.replace) plan.push(`${s.agent.name}: leave it as it is (it keeps ${s.others.map((p) => p.id).join(', ')})`);
            else {
                if (s.replace) plan.push(`${s.agent.name}: uninstall ${s.others.map((p) => p.id).join(', ')}`);
                if (s.servers.length && mcp === 'remove') plan.push(`${s.agent.name}: remove the MCP server ${s.servers.map(describeServer).join(', ')}`);
                plan.push(installLine(s, mcp));
            }
        }
        if (auto === null) plan.push(`Auto mode: as each agent has it (${each})`);
        else plan.push(`Auto mode: ${auto}${auto === current ? ' (as it is)' : current === null ? ` for each of them (now ${each})` : ''}`);
        if (past?.agreed) plan.push(`Import ${past.sessions.length} past session${past.sessions.length === 1 ? '' : 's'} to your private drafts in the background, oldest first${signedIn ? '' : ', once you sign in'}`);
        if (pastGoing && flags.importPast === true) plan.push('The import of past sessions goes on as it is: it is not started again');
        const shares = new Map();
        for (const s of past?.agreed ? past.sessions : []) if (s.share) shares.set(s.share, (shares.get(s.share) ?? 0) + 1);
        for (const [team, n] of shares) plan.push(`Then move ${n} of them to the team ${team}, each once it is imported`);
        if (repo && gitHooks && repo.shared) plan.push(`Git hooks: ${repo.root} keeps its hooks in ${repo.dir} (core.hooksPath), which is not ours to change: the lines to add there are printed at the end`);
        else if (repo && gitHooks) plan.push(`Git hooks in ${repo.dir}: ${trailers ? 'prepare-commit-msg (the trailer) and pre-push' : 'pre-push only (no trailers)'}`);
        else if (repo && hooksThere.length) plan.push(`Git hooks: take ours out of ${repo.dir}`);
        log(`\nThis will:\n${plan.map((p) => `  - ${p}`).join('\n')}`);
        event({ event: 'plan', steps: plan });
        if (!(await ask('Go ahead? [Y/n]', 'y')).startsWith('y')) {
            log('Nothing was changed.');
            return;
        }

        // The work.
        const mcpFor = Object.fromEntries(state.filter((s) => MCP_KEY[s.agent.id]).map((s) => [MCP_KEY[s.agent.id], !(s.servers.length && mcp === 'keep')]));
        const choices = { ...readChoices(), mcp: { ...readChoices().mcp, ...mcpFor } };
        layOut({ site, version, mcp: choices.mcp });
        writeChoices(choices);
        const done = [];
        const notes = [];
        const failed = [];
        // One agent at a time. In a terminal the first failure stops it; for the app the others still go, and it says which failed.
        const attempt = (agent, text, work) => {
            event({ event: 'step', agent: agent.id, text, status: 'running' });
            try {
                work();
                event({ event: 'step', agent: agent.id, text, status: 'done' });
                return true;
            } catch (e) {
                if (!json) throw e;
                failed.push({ agent: agent.id, name: agent.name, message: e.short ?? e.message, details: e.details ?? null });
                event({ event: 'step', agent: agent.id, text, status: 'failed', message: e.short ?? e.message, details: e.details ?? null });
                return false;
            }
        };
        for (const s of state) {
            if (!installing.includes(s)) continue;
            const { agent } = s;
            const ok = attempt(agent, installLine(s, mcp), () => {
                if (s.replace) for (const p of s.others) removeOther(agent, p);
                if (mcp === 'remove') for (const server of s.servers) check(agent, removeMcpServer(agent, server), `remove the MCP server ${server.name}`);
                notes.push(...installPlugin(agent, s.ours, { site, version, mcp: choices.mcp }));
            });
            if (ok) done.push(agent);
        }

        // Only an agent whose mode the person changed is written: turned off, it also forgets the sessions it saw.
        for (const agent of hooked) if (autoMode(site, agent.id) !== modeAfter(agent.id)) setAutoMode(site, modeAfter(agent.id), agent.id);
        const after = Object.fromEntries(hooked.map((a) => [a.id, modeAfter(a.id)]));

        if (repo && !repo.shared && gitHooks) {
            installHooks(repo, selfProgram(), { trailers });
            writeChoices({ ...readChoices(), git_hooks: [...new Set([...(readChoices().git_hooks ?? []), repo.root])] });
        } else if (repo && !repo.shared && hooksThere.length) {
            removeHooks(repo);
            writeChoices({ ...readChoices(), git_hooks: (readChoices().git_hooks ?? []).filter((r) => r !== repo.root) });
        }

        if (past?.agreed) {
            queuePast(site, past.sessions, { days: pastWindow, agents: agents.map((a) => a.id), signedIn });
            if (signedIn) inBackground(['import-past', 'run', `--site=${site}`]);
        } else if (past) setPastState(site, { status: 'declined', asked_at: Date.now() });

        log('');
        // An agent read through a reader whose file could not take the hooks has a note saying so instead.
        for (const agent of done) if (!agent.reads || hooksInstalled(agent.id)) say(installedLine(agent, version));
        for (const s of state.filter((x) => x.synced && installable(x.agent))) {
            say(s.directoryOnly
                ? `${s.agent.name}: ${DIRECTORY} stays. That copy has no hooks: ${DIRECTORY_LACKS} in ${s.agent.name}, whatever auto mode says here. To have them, remove it on claude.ai, in Customize → Plugins, and run keepplain enable again.`
                : `${s.agent.name}: ${DIRECTORY} is here too, with the same commands. Remove it on claude.ai, in Customize → Plugins.`);
        }
        for (const note of notes) say(note);
        for (const s of state.filter((x) => !installable(x.agent))) say(manualSteps(s.agent));
        const mode = auto === null ? null : AUTO[auto];
        if (mode) {
            const which = { team: 'only those in repositories of teams that ask for it', push: 'only those whose commits you push, from repositories with the git hooks', all: 'every session' }[mode];
            say(`Auto mode is ${auto}: sessions go to ${site} by themselves (${which}). Nothing is published by it; keepplain enable --auto=off stops it.`);
        } else if (auto === null) say(`Auto mode stays as each agent has it: ${each}. keepplain enable --auto=on, team, push or off sets one for all of them.`);
        if (['all', 'team'].includes(after.codex) && done.some((a) => a.id === 'codex')) say('Codex runs the plugin\'s hooks only once you trust them: type /hooks in Codex and trust the three KeepPlain hooks.');
        if (Object.values(after).includes('push') && !(repo && gitHooks && !repo.shared)) say('Push mode sends from repositories with the KeepPlain git hooks: run keepplain enable --git-hooks in each of them.');
        if (repo && !repo.shared && gitHooks) say(`Git hooks are in ${repo.dir}. ${trailers ? `Commits made with a session get an ${TRAILER} trailer; a` : 'A'} push looks for the sessions behind it.`);
        if (repo && repo.shared && gitHooks) say(`Add these lines to the hooks in ${repo.dir}, right after the first line of each:\n\n${manualHookLines(selfProgram(), { trailers })}`);
        if (pastClosed && flags.importPast === true) say('Your past sessions were imported already: that import runs once per account.');
        if (past?.agreed) {
            const n = past.sessions.length;
            say(signedIn
                ? `Importing ${n} past session${n === 1 ? '' : 's'} to your private drafts in the background, oldest first, as far as the site's daily allowance goes; the rest go the next days. keepplain import-past status says how far it got.`
                : `${n} past session${n === 1 ? '' : 's'} will go to your private drafts once you sign in.`);
        }
        // The account is optional (the owner's decision, 3.12.2026): not a step left undone, so said as what it adds.
        if (!savedUsername(site)) say(`Not signed in to ${site}: what runs on this computer needs no account. keepplain login is for sending sessions to the site and getting your rules from it.`);
        event({ event: 'done', installed: done.map((a) => ({ id: a.id, name: a.name, restart: restartOf(a) })), failed, notes: said, auto, auto_by_agent: Object.fromEntries(Object.entries(after).map(([id, m]) => [id, autoName(m)])), signed_in: Boolean(savedUsername(site)), past_import: pastSummary(site) });
    } finally {
        prompt?.close();
    }
}

/** After `keepplain update`: the plugin laid out again by the new file, and updated where it is installed. Quiet. */
export function refresh({ site, version }) {
    // The git hooks call the file by its path, which may be another one now.
    for (const root of readChoices().git_hooks ?? []) {
        const repo = hooksOf(root);
        const there = repo && !repo.shared ? installedHooks(repo) : [];
        if (there.length) installHooks(repo, selfProgram(), { trailers: there.includes('prepare-commit-msg') });
    }
    if (!existsSync(pluginDir())) return;
    const mcp = readChoices().mcp ?? {};
    layOut({ site, version, mcp });
    for (const agent of detectAgents().filter(installable)) {
        const ours = installedPlugins(agent).find((p) => p.marketplace === MARKETPLACE);
        if (ours) installPlugin(agent, ours, { quiet: true, site, version, mcp });
    }
}

/**
 * refresh-plugin --agent=a,b or all, or --json (the app's "bring the plugin to this version"): the plugin laid out again
 * in this version and put again into each agent named that KeepPlain is connected to (ours, keepplain@keepplain-local), as
 * enable updates it, and nothing else: auto mode, the git hooks, the index, the account and the choices stay as they
 * are. One agent failing does not stop the others. An agent named that is not on this computer, whose command is not
 * here, or that KeepPlain is not connected to is told, and none is connected by it. all: every agent connected here.
 *
 * @return {{version: string, agents: {agent: string, name: string, ok: boolean, from?: string|null, to?: string, restart?: string, notes?: string[], code?: string, error?: string, details?: string|null}[]}}
 */
export function refreshAgents({ site, version, names }) {
    const here = detectAgents();
    const named = names[0] === 'all' ? here.filter((a) => a.present && installable(a)).map((a) => a.id) : names;
    const targets = named.map((id) => {
        const agent = here.find((a) => a.id === id && a.present);
        const name = agent?.name ?? AGENTS[id].name;
        const no = (code, error) => ({ agent: id, name, ok: false, code, error });
        if (!agent) return no('not_found', `${name} is not on this computer.`);
        if (!installable(agent)) return no('not_installable', agent.reads ? onlyRead(agent) : `${name}'s command is not in PATH, so its plugin cannot be brought up from here.`);
        const plugins = installedPlugins(agent);
        const ours = plugins.find((p) => p.marketplace === MARKETPLACE);
        if (!ours) return no('not_connected', `KeepPlain is not connected to ${name} here${plugins.length ? ` (it has ${plugins.map((p) => p.id).join(', ')} from elsewhere)` : ''}: keepplain enable --agent=${id} connects it.`);

        return { agent, ours };
    });
    // all lists only the agents connected here; named ones are each told.
    const shown = names[0] === 'all' ? targets.filter((t) => t.ours) : targets;
    const mcp = readChoices().mcp ?? {};
    if (shown.some((t) => t.ours)) layOut({ site, version, mcp });

    const agents = shown.map((t) => {
        if (!t.ours) return t;
        const { agent, ours } = t;
        const about = { agent: agent.id, name: agent.name };
        try {
            const notes = installPlugin(agent, ours, { site, version, mcp });
            return { ...about, ok: true, from: ours.version ?? null, to: version, restart: restartOf(agent), ...(notes.length ? { notes } : {}) };
        } catch (e) {
            return { ...about, ok: false, code: 'failed', error: e.short ?? e.message, details: e.details ?? null };
        }
    });

    return { version, agents };
}

export async function disable({ interactive, flags, json = false }) {
    if (!interactive && !flags.yes) throw new Failure('keepplain disable asks before it changes anything: run it in a terminal, or add --yes.');
    const { log, say, event, said } = reporter(json);
    const agents = chosenAgents(flags.agents).filter(installable);
    // Some of the agents only (--agent, the app's switch for one): the laid-out plugin, the choices and the git hooks stay
    // while another agent still runs ours, or taking them away would break it.
    const whole = !flags.agents?.length || detectAgents().filter((a) => installable(a) && !agents.some((x) => x.id === a.id)).every((a) => !installedPlugins(a).some((p) => p.marketplace === MARKETPLACE));
    const state = agents.map((agent) => {
        const plugins = installedPlugins(agent);

        return { agent, ours: plugins.find((p) => p.marketplace === MARKETPLACE), synced: plugins.find((p) => p.marketplace === SYNCED) };
    });
    const fromDirectory = state.filter((s) => s.synced).map((s) => `${s.agent.name}: ${DIRECTORY} stays; remove it on claude.ai, in Customize → Plugins.`);
    // Every repository enable put git hooks in, and this one.
    const repos = !whole ? [] : [...new Set([...(readChoices().git_hooks ?? []), hooksOf(process.cwd())?.root].filter(Boolean))]
        .map((root) => hooksOf(root))
        .filter((repo) => repo && !repo.shared && installedHooks(repo).length);
    const addedLibrary = readChoices().cursor?.mcp === 'added';
    // The recording of Claude's limits (`keepplain limits install`): the status line in Claude Code's settings and the
    // mark the hooks module asks, both outside the plugin, so taking the plugin out leaves them (changed 1.12.2026: the
    // status line kept recording, and sharing went on, after disable). Taken off with Claude Code, as `limits
    // uninstall` does: the person's own status line back, the samples kept.
    const limits = (whole || agents.some((a) => a.id === 'claude-code')) && limitsEnabled();
    const plan = [
        ...state.filter((s) => s.ours).map((s) => {
            if (s.agent.id === 'cursor') return `Cursor: take the hooks and skills${addedLibrary ? ' and the library entry' : ''} out of ~/.cursor`;
            if (s.agent.id === 'pi') return `Pi: remove the package ${piPackageDir()}`;
            if (s.agent.id === 'antigravity') return 'Antigravity: take the hooks and skills out of ~/.gemini';
            if (s.agent.reads) return `${s.agent.name}: take the hooks out of ${hooksFile(s.agent)}`;

            return `${s.agent.name}: uninstall ${PLUGIN_ID} and its marketplace`;
        }),
        ...repos.map((repo) => `Git hooks: take ours out of ${repo.dir}`),
        ...(limits ? [`Limits: stop recording Claude's usage limits and put your own status line back (the samples stay in ${limitsDir()})`] : []),
        ...(whole && existsSync(pluginDir()) ? [`Delete ${pluginDir()}`] : []),
    ];
    if (!plan.length) {
        if (json) return event({ event: 'done', removed: [], failed: [], notes: [`${PLUGIN_ID} is not installed here; nothing to take off.`, ...fromDirectory] });
        return console.log([`${PLUGIN_ID} is not installed here; nothing to take off.`, ...fromDirectory].join('\n'));
    }

    log(`This will:\n${plan.map((p) => `  - ${p}`).join('\n')}`);
    event({ event: 'plan', steps: plan });
    if (!flags.yes) {
        const prompt = createInterface({ input: process.stdin, output: process.stdout });
        const answer = (await prompt.question('Go ahead? [Y/n] ')).trim().toLowerCase();
        prompt.close();
        if (answer && !answer.startsWith('y')) return console.log('Nothing was changed.');
    }

    const removed = [];
    const failed = [];
    for (const { agent, ours } of state) {
        const text = `${agent.name}: take KeepPlain off`;
        if (ours) event({ event: 'step', agent: agent.id, text, status: 'running' });
        try {
            if (agent.id === 'cursor') {
                if (!ours) continue;
                uninstallCursor({ removeServer: addedLibrary });
                if (!whole) writeChoices(Object.fromEntries(Object.entries(readChoices()).filter(([key]) => key !== 'cursor')));
            } else if (agent.id === 'antigravity') {
                if (!ours) continue;
                uninstallAntigravity();
                if (!whole) writeChoices(Object.fromEntries(Object.entries(readChoices()).filter(([key]) => key !== 'antigravity')));
            } else if (agent.reads) {
                if (!ours) continue;
                removeAgentHooks(agent.id);
                if (!whole) writeChoices(Object.fromEntries(Object.entries(readChoices()).filter(([key]) => key !== agent.id)));
            } else if (agent.id === 'pi') {
                if (!ours) continue;
                step(agent, ['remove', ours.removeAs ?? ours.source]);
            } else {
                if (ours) step(agent, agent.id === 'codex' ? ['plugin', 'remove', PLUGIN_ID] : ['plugin', 'uninstall', PLUGIN_ID]);
                // Harmless when it is not there.
                runCli(agent.cli, ['plugin', 'marketplace', 'remove', MARKETPLACE]);
            }
            if (ours) {
                removed.push(agent.id);
                event({ event: 'step', agent: agent.id, text, status: 'done' });
            }
        } catch (e) {
            if (!json) throw e;
            failed.push({ agent: agent.id, name: agent.name, message: e.short ?? e.message, details: e.details ?? null });
            event({ event: 'step', agent: agent.id, text, status: 'failed', message: e.short ?? e.message, details: e.details ?? null });
        }
    }
    for (const repo of repos) removeHooks(repo);
    if (limits) {
        const undone = uninstallLimits();
        say(`Limits: recording stopped${undone.restored ? `, your status line is back (${undone.restored})` : ''}; the samples stay in ${limitsDir()}. Connecting KeepPlain again does not start it: keepplain limits install does.`);
    }
    if (whole && !failed.length) {
        rmSync(pluginDir(), { recursive: true, force: true });
        rmSync(choicesFile(), { force: true });
    }
    for (const line of fromDirectory) say(line);
    if (json) return event({ event: 'done', removed, failed, notes: said });
    if (!whole) return console.log(`Done: ${state.filter((x) => x.ours).map((x) => x.agent.name).join(', ')} no longer run KeepPlain; the other agents keep it.`);
    console.log(`Done: the agents no longer run KeepPlain. The sign-in and settings stay in ${home()}; the keepplain file stays too (${selfProgram()[0]}). To remove it, delete that file and the "KeepPlain CLI" line from your shell's rc file (on Windows, the folder from your user PATH).`);
}

export function status({ site, version }) {
    const lines = [`keepplain ${version}: ${BINARY_VERSION ? selfProgram()[0] : `${selfProgram().join(' ')} (the scripts, under Node)`}`];
    const user = savedUsername(site);
    lines.push(`Site:         ${site}, ${user ? `signed in as @${user}` : 'not signed in (keepplain login, for sending sessions and your rules from the site)'}`);
    lines.push(rulesOn(site)
        ? 'Rules:        on: sessions ask the site for your rules and whether a team changed its block here (keepplain rules off stops it)'
        : "Rules:        off: sessions ask the site nothing about rules; a team's block in a repository's files works as written, you are not told when the team changes it (keepplain rules on)");
    const share = limitsShare();
    lines.push(limitsEnabled()
        ? `Limits:       recording Claude's usage limits on this computer (keepplain limits uninstall stops it); sharing ${share.on ? 'on: the fitted numbers go to your account once a day (keepplain limits share off)' : 'off'}`
        : `Limits:       not recording${share.on ? "; sharing is on: once a day the end of a Codex turn sends Codex's numbers and those of what was recorded before (keepplain limits share off)" : ''}`);
    for (const agent of detectAgents()) {
        if (!agent.present) {
            lines.push(`${agent.name.padEnd(13)} not found`);
            continue;
        }
        const { plugins, unanswered } = pluginState(agent);
        const ours = plugins.find((p) => p.marketplace === MARKETPLACE);
        if (agent.reads) {
            // Nothing but hooks goes into an agent read through a reader, and those only where the plugin can put them.
            const hooks = !agent.native ? (READERS[agent.id].hooks ? 'no hooks here (macOS and Linux only for now), so no auto mode' : 'it has no hooks the plugin can use, so no auto mode')
                : ours ? `${ours.partial ? `some of its hooks in ${hooksFile(agent)}, not all (${partialWhy(agent)})` : `hooks in ${hooksFile(agent)}`}${ours.version && ours.version !== version ? ' (older than this file: keepplain enable)' : ''}; auto mode ${autoName(autoMode(site, agent.id))}`
                    : `no KeepPlain hooks (keepplain enable --agent=${agent.id}); auto mode ${autoName(autoMode(site, agent.id))}`;
            lines.push(`${agent.name.padEnd(13)} its sessions are read from ${agent.home}; ${hooks}`);
            continue;
        }
        const notes = [];
        if (!agent.cli && !agent.native) notes.push('its command is not in PATH, so the plugins cannot be listed');
        else if (unanswered) notes.push(`its command did not answer within ${Math.round(readTimeoutMs() / 1000)} seconds (${agent.cli} plugin list), so the plugins cannot be listed`);
        else if (!plugins.length) notes.push('no KeepPlain plugin (keepplain enable)');
        for (const p of plugins) {
            const from = p.marketplace === SYNCED ? " (from Claude's plugin directory)" : '';
            notes.push(`${p.id} ${p.version ?? ''}`.trim() + from + (p === ours && p.version && p.version !== version ? ` (older than this file: keepplain enable)` : ''));
        }
        if (ours && agent.id === 'cursor') notes.push(`hooks ${ours.hooks ? 'in ~/.cursor/hooks.json' : 'missing (keepplain enable)'}, ${ours.skills.length} of ${CURSOR_SKILLS.length} skills`);
        if (ours && agent.id === 'antigravity') notes.push(`hooks ${ours.hooks ? 'in ~/.gemini/config/hooks.json' : 'missing (keepplain enable)'}, ${ours.skills.length} of ${ANTIGRAVITY_SKILLS.length} skills`);
        const withHooks = plugins.filter((p) => p.marketplace !== SYNCED);
        if (withHooks.length > 1) notes.push('two KeepPlain plugins: their hooks run twice (keepplain enable keeps one)');
        if (withHooks.length && withHooks.length < plugins.length) notes.push("the directory's copy repeats the same commands: remove it on claude.ai, in Customize → Plugins");
        else if (plugins.length && !withHooks.length) notes.push(`that copy has no hooks: ${DIRECTORY_LACKS} here`);
        const servers = manualMcpServers(agent, site);
        if (servers.length) notes.push(`MCP server ${agent.id === 'cursor' ? 'in ~/.cursor/mcp.json' : 'added by hand'}: ${servers.map(describeServer).join(', ')}`);
        notes.push(`auto mode ${autoName(autoMode(site, agent.id))}`);
        lines.push(`${agent.name.padEnd(13)} ${notes.join('; ')}`);
    }
    const repo = hooksOf(process.cwd());
    if (repo) {
        const there = repo.shared ? [] : installedHooks(repo);
        const said = repo.shared ? `core.hooksPath ${repo.dir}, not ours (keepplain enable --git-hooks prints the lines to add)` : there.length ? there.join(', ') : 'none (keepplain enable --git-hooks)';
        lines.push(`Git hooks:    ${repo.root}: ${said}`);
    }
    console.log(lines.join('\n'));
}

/**
 * status --json's agents: what status says of each, as data. connected: a KeepPlain plugin is in it, from wherever;
 * managed: ours (keepplain@keepplain-local), the one enable and disable put in and take out. unanswered: its command
 * did not answer in time, so connected and managed are not known (both false, and a note says why). cli: the program
 * run for its plugins; resume: how a terminal goes on with one of its sessions, an argv with '{session}' in place of
 * the session id, false when no program here can, null when it is not known (lib/detect.mjs, LINES).
 */
/**
 * The agents `auto --agent=` sets (keepplain.mjs, autoForAgents), as {id, name, present, hooks}: hooks when KeepPlain's
 * hooks run in it here, so that auto mode does something there. The ids as named, in their order; ['all'] is every agent
 * here that runs them and that KeepPlain is connected to (a plugin of ours, or one from elsewhere, with hooks: not the
 * directory's copy, which has none).
 */
export function autoAgents(names) {
    const here = detectAgents();
    const about = (agent) => ({ id: agent.id, name: agent.name, present: agent.present, hooks: runsHooks(agent) });
    if (names[0] === 'all') return here.filter((a) => a.present && runsHooks(a) && installedPlugins(a).some((p) => p.marketplace !== SYNCED)).map(about);

    return names.map((id) => {
        const agent = here.find((a) => a.id === id);

        return agent ? about(agent) : { id, name: AGENTS[id].name, present: false, hooks: false };
    });
}

export function agentStatus({ site, version }) {
    return detectAgents().map((agent) => {
        const about = { id: agent.id, name: agent.name, present: agent.present, cli: agent.cli ?? null, resume: agent.resume ?? null, home: agent.home, restart: restartOf(agent), ...(agent.reads ? { reads: true } : {}) };
        if (!agent.present) return { ...about, can_install: false, connected: false, managed: false, outdated: false, plugins: [], mcp_by_hand: [], auto: 'off', notes: [] };
        const { plugins, unanswered } = pluginState(agent);
        const ours = plugins.find((p) => p.marketplace === MARKETPLACE);
        const servers = manualMcpServers(agent, site);
        const notes = [];
        if (agent.reads && !installable(agent)) notes.push(onlyRead(agent));
        else if (!installable(agent)) notes.push(`Its command is not in PATH, so its plugins cannot be listed or installed from here. ${manualSteps(agent)}`);
        else if (unanswered) notes.push(`Its command did not answer within ${Math.round(readTimeoutMs() / 1000)} seconds, so whether KeepPlain is in it is not known. ${agent.cli} plugin list --json is what was asked.`);
        const withHooks = plugins.filter((p) => p.marketplace !== SYNCED);
        if (withHooks.length > 1) notes.push('Two KeepPlain plugins: their hooks run twice. Connecting it again keeps one.');
        if (ours && agent.id === 'cursor' && !ours.hooks) notes.push('Its hooks are missing from ~/.cursor/hooks.json: connect it again.');
        if (ours && agent.id === 'antigravity' && !ours.hooks) notes.push('Its hooks are missing from ~/.gemini/config/hooks.json: connect it again.');
        if (ours?.partial) notes.push(`Only some of KeepPlain's hooks are in ${hooksFile(agent)}: ${partialWhy(agent)}.`);
        if (plugins.some((p) => p.marketplace === SYNCED)) notes.push(`${DIRECTORY}${withHooks.length ? ' repeats the same commands' : ` has no hooks: ${DIRECTORY_LACKS} here`}. Remove it on claude.ai, in Customize → Plugins${withHooks.length ? '' : ', then connect it here'}.`);
        else if (plugins.length && !ours) notes.push(`Installed from elsewhere (${plugins.map((p) => p.id).join(', ')}): connecting it here replaces it.`);

        return {
            ...about,
            ...(unanswered ? { unanswered: true } : {}),
            can_install: installable(agent),
            connected: plugins.length > 0,
            managed: Boolean(ours),
            outdated: Boolean(ours?.version && ours.version !== version),
            plugins: plugins.map((p) => ({ id: p.id, version: p.version ?? null, source: p.marketplace === MARKETPLACE ? 'local' : p.marketplace === SYNCED ? 'directory' : 'other' })),
            mcp_by_hand: servers.map(describeServer),
            auto: runsHooks(agent) ? autoName(autoMode(site, agent.id)) : 'off',
            notes,
        };
    });
}

function chosenAgents(names) {
    const all = detectAgents();
    if (!names?.length) return all;
    const wanted = names.map((n) => agentId(n) ?? n);
    const missing = wanted.filter((n) => !all.some((a) => a.id === n));
    const unknown = missing.filter((n) => !READERS[n]);
    if (unknown.length) throw new Failure(`--agent takes claude-code, codex, cursor, pi, antigravity or an agent KeepPlain reads (${Object.keys(READERS).join(', ')}), not ${unknown.join(', ')}.`);
    // An agent read through a reader is listed only when it is on this computer: named and not here, that is said.
    if (missing.length) throw new Failure(`${missing.map((n) => READERS[n].name).join(', ')}: not found on this computer (neither its command nor its folder).`);

    return all.filter((a) => wanted.includes(a.id));
}

function layOut({ site, version, mcp }) {
    const files = pluginFiles(pluginSources(), { program: selfProgram(), version, site, mcp, local: localOn() });
    rmSync(pluginDir(), { recursive: true, force: true });
    for (const [path, text] of Object.entries(files)) writePrivate(join(pluginDir(), path), text);
}

/** What the plan says of an agent it will install into. */
function installLine(s, mcp) {
    const { agent, ours } = s;
    const verb = ours ? 'update' : 'install';
    if (agent.id === 'cursor') return `Cursor: ${verb} the hooks (${'~/.cursor/hooks.json'}), the skills (~/.cursor/skills/keepplain-*)${s.servers.length && mcp === 'keep' ? '' : ' and the library (~/.cursor/mcp.json)'}`;
    if (agent.id === 'pi') return `Pi: ${verb} the package ${piPackageDir()} (pi install)`;
    if (agent.id === 'antigravity') return `Antigravity: ${verb} the hooks (~/.gemini/config/hooks.json) and the skills (~/.gemini/antigravity-cli/skills/keepplain-*)`;
    if (agent.reads) return `${agent.name}: ${verb} the hooks (${hooksFile(agent)})`;

    return `${agent.name}: ${verb} ${PLUGIN_ID}${s.servers.length && mcp === 'keep' ? ', without its MCP server' : ''}`;
}

const installedLine = (agent, version) =>
    agent.id === 'cursor'
        ? `Cursor: KeepPlain ${version} is in ~/.cursor (hooks, skills, library). ${RESTART.cursor} to load it.`
        : agent.id === 'antigravity'
          ? `Antigravity: KeepPlain ${version} is in ~/.gemini (hooks, skills; the library through /keepplain-lookup). ${RESTART.antigravity} to load it.`
          : agent.reads
            ? `${agent.name}: KeepPlain's hooks are in ${hooksFile(agent)}${READERS[agent.id].hooks.context?.prompt ? ': auto mode, and your rules in its sessions' : ': auto mode (it takes no text from a hook, so no rules there)'}. ${restartOf(agent)} to load them.`
            : `${agent.name}: ${PLUGIN_ID} ${version} is installed. ${RESTART[agent.id]} to load it.`;

/**
 * Puts the plugin into an agent from what layOut wrote: the plugin systems of Claude Code and Codex from the local
 * marketplace, Pi's package with `pi install`, Cursor's files into ~/.cursor. Returns the lines to say afterwards.
 */
function installPlugin(agent, ours, { quiet = false, site, version, mcp = {} } = {}) {
    if (agent.id === 'cursor') return installCursorFiles({ site, version, mcp });
    if (agent.id === 'antigravity') return installAntigravityFiles({ site, version, mcp });
    if (agent.reads) return installReaderHooks(agent, version);
    const run = quiet ? (a) => runCli(agent.cli, a) : (a) => step(agent, a);
    if (agent.id === 'pi') {
        // A local package is loaded where it is: laid out again, it is updated. Installed once.
        if (!ours) run(['install', piPackageDir()]);
        return [];
    }
    if (agent.id === 'codex') {
        // A local marketplace is read where it is; adding the plugin again installs the version it has now.
        const added = runCli(agent.cli, ['plugin', 'marketplace', 'list', '--json'], { timeoutMs: readTimeoutMs() });
        if (!added.out.includes(MARKETPLACE)) run(['plugin', 'marketplace', 'add', pluginDir()]);
        run(['plugin', 'add', PLUGIN_ID]);
        return [];
    }
    const added = runCli(agent.cli, ['plugin', 'marketplace', 'list', '--json'], { timeoutMs: readTimeoutMs() });
    if (!added.out.includes(`"${MARKETPLACE}"`)) run(['plugin', 'marketplace', 'add', pluginDir()]);
    run(ours ? ['plugin', 'update', PLUGIN_ID] : ['plugin', 'install', PLUGIN_ID]);

    return [];
}

/** Cursor's hooks, skills and library entry, written into ~/.cursor; what could not be is said, with the lines to add. */
function installCursorFiles({ site, version, mcp }) {
    const program = selfProgram();
    const local = localOn();
    const files = pluginFiles(pluginSources(), { program, version, site, mcp, local });
    const run = cursorRun();
    const before = readChoices().cursor ?? {};
    // With the local index on, Cursor's KeepPlain server is this computer's `keepplain mcp` (stdio), which carries the
    // memory tools and signs in to nothing; a user-level server is auto-approved by the Cursor CLI. Off, it is the site's
    // remote server (browser OAuth), as Claude Code's and Codex's are (lib/plugin.mjs).
    const server = mcp.cursor === false ? null : local ? { command: program[0], args: [...program.slice(1), 'mcp'] } : `${site}/mcp`;
    const done = installCursor({ files, run, server });
    // The entry we added stays ours after a later run finds it there.
    writeChoices({ ...readChoices(), cursor: { version, mcp: done.mcp === 'added' || before.mcp === 'added' ? 'added' : done.mcp } });

    const notes = [];
    for (const folder of done.skipped) notes.push(`Cursor: ~/.cursor/skills/${folder} was made by someone else, so it was left as it is: /${folder} is not KeepPlain's.`);
    if (done.hooks === 'unreadable') notes.push(`Cursor: ~/.cursor/hooks.json could not be read (comments, or a syntax error), so it was left as it is. Add these hooks by hand:\n${cursorHookLines(run)}`);
    if (done.mcp === 'added' && local) notes.push("Cursor: KeepPlain's server is in ~/.cursor/mcp.json as this computer's keepplain (memory and your work, no sign-in). Reload Cursor to load it.");
    if (done.mcp === 'added' && !local) notes.push('Cursor: the library is in ~/.cursor/mcp.json. Open Cursor → Settings → MCP → keepplain and press Connect: it signs in through the browser.');
    if (done.mcp === 'unreadable' && local) notes.push(`Cursor: ~/.cursor/mcp.json could not be read, so the server was not added. Add it by hand: {"mcpServers": {"keepplain": {"command": ${JSON.stringify(program[0])}, "args": ${JSON.stringify([...program.slice(1), 'mcp'])}}}}`);
    if (done.mcp === 'unreadable' && !local) notes.push(`Cursor: ~/.cursor/mcp.json could not be read, so the library was not added. Add this server by hand: {"mcpServers": {"keepplain": {"url": "${site}/mcp"}}}`);

    return notes;
}

/** Antigravity's hooks and skills, written into ~/.gemini; what could not be is said, with the lines to add. */
function installAntigravityFiles({ site, version, mcp }) {
    const files = pluginFiles(pluginSources(), { program: selfProgram(), version, site, mcp });
    // With the local index on, Antigravity gets this computer's `keepplain mcp` (stdio, no sign-in): the memory's tools
    // and the person's own work. The site's remote server is still not added (its sign-in in Antigravity is unknown).
    const done = installAntigravity({ files, program: selfProgram(), local: localOn() });
    writeChoices({ ...readChoices(), antigravity: { version } });

    const notes = [];
    if (done.server === 'added') notes.push("Antigravity: KeepPlain's server is in ~/.gemini/config/mcp_config.json as this computer's keepplain (memory and your work, no sign-in). Start a new conversation to load it.");
    if (done.server === 'kept') notes.push('Antigravity: ~/.gemini/config/mcp_config.json has a server named keepplain that someone else made, so it was left as it is: the memory\'s tools are not in Antigravity.');
    if (done.server === 'unreadable') notes.push(`Antigravity: ~/.gemini/config/mcp_config.json could not be read, so the server was not added. Add it by hand:\n${antigravityServerLines(selfProgram())}`);
    for (const folder of done.skipped) notes.push(`Antigravity: ~/.gemini/antigravity-cli/skills/${folder} was made by someone else, so it was left as it is: /${folder} is not KeepPlain's.`);
    if (done.hooks === 'unreadable') notes.push(`Antigravity: ~/.gemini/config/hooks.json could not be read (a syntax error), so it was left as it is. Add these hooks to it by hand:\n${antigravityHookLines(selfProgram())}`);

    return notes;
}

/**
 * The hooks of an agent read through a reader, written into the agent's own file (lib/readers/hooks.mjs); what could
 * not be is said.
 */
function installReaderHooks(agent, version) {
    const done = installAgentHooks(agent.id);
    if (!done.unreadable) writeChoices({ ...readChoices(), [agent.id]: { version } });

    const notes = [];
    if (done.unreadable) notes.push(`${agent.name}: ${done.file} could not be read (comments, or a syntax error), so it was left as it is and KeepPlain's hooks are not in ${agent.name}. Fix the file and run keepplain enable --agent=${agent.id} again.`);
    for (const path of done.skipped) notes.push(`${agent.name}: ${path} is a hook of your own, so it was left as it is: KeepPlain's hook of that event is not in ${agent.name}.`);

    return notes;
}

/** Another install of the plugin that would run its hooks twice: the agent's own command takes it away. */
function removeOther(agent, p) {
    if (agent.id === 'pi') return step(agent, ['remove', p.removeAs ?? p.source]);

    return step(agent, agent.id === 'codex' ? ['plugin', 'remove', p.id] : ['plugin', 'uninstall', p.id]);
}

/** The agent's command, stopping at the first that fails with what it said. */
function step(agent, args) {
    return check(agent, runCli(agent.cli, args), args.join(' '));
}

function check(agent, result, what) {
    if (!result.ok) {
        // short and details, for the app: the line of the agent's output that says why (Codex warns first), then all of it.
        const lines = result.out.split('\n').map((l) => l.trim()).filter(Boolean);
        const said = lines.filter((l) => !/^warn/i.test(l));
        const why = said.find((l) => /error|denied|not found|failed|cannot|could not/i.test(l)) ?? said.at(-1);
        throw Object.assign(new Failure(`${agent.name} could not ${what}:\n${result.out}`), { short: why ? `${agent.name} said: ${why}` : `${agent.name} could not ${what}.`, details: `${agent.cli ?? agent.id} ${what}\n${result.out}` });
    }

    return result;
}

/**
 * Where enable and disable say things: the terminal, or for --json (the desktop app) one JSON event a line, with the
 * closing sentences kept as the notes of the last event.
 */
function reporter(json) {
    const said = [];

    return {
        said,
        log: json ? () => {} : (text) => console.log(text),
        say: json ? (text) => said.push(text) : (text) => console.log(text),
        event: json ? (data) => console.log(JSON.stringify(data)) : () => {},
    };
}

function manualSteps(agent) {
    if (agent.reads) return onlyRead(agent);

    return agent.id === 'codex'
        ? `Codex: its command is not in PATH. In a terminal where it is: codex plugin marketplace add "${pluginDir()}", then codex plugin add ${PLUGIN_ID}.`
        : agent.id === 'pi'
          ? `Pi: its command is not in PATH. In a terminal where it is: pi install "${piPackageDir()}".`
          : `Claude Code: its command is not in PATH. Inside Claude Code: /plugin marketplace add ${pluginDir()}, then /plugin install ${PLUGIN_ID}.`;
}

function describeServer(s) {
    return s.scope === 'local' ? `${s.name} (in ${s.project})` : s.name;
}

function readChoices() {
    try {
        return JSON.parse(readFileSync(choicesFile(), 'utf8'));
    } catch {
        return {};
    }
}

function writeChoices(choices) {
    writePrivate(choicesFile(), JSON.stringify(choices, null, 2));
}
