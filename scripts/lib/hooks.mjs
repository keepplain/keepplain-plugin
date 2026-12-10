/**
 * The plugin's hooks, by event. Claude Code runs hooks/hooks.json, Codex runs codex/hooks.json (with --agent=codex);
 * each script there runs one of these. The single keepplain file runs them as `keepplain hook <agent> <event>`
 * (plan, stage 13.1), one command per event, git snapshot included. Cursor runs them from the hooks.json in ~/.cursor
 * (`hook cursor <event>`: sessionStart, beforeSubmitPrompt as `prompt`, stop, sessionEnd), Pi from the extension of
 * its package, which turns session_start, agent_start, agent_settled and session_shutdown into the same four events, and
 * Antigravity from ~/.gemini/config/hooks.json (antigravityHook: it has no end of a session, and answers in its own shape).
 *
 * Every event the agent writes on stdin carries the same fields that matter here: session_id, transcript_path and cwd
 * (Cursor's are conversation_id, transcript_path and workspace_roots: cursorEvent renames them).
 * A hook prints nothing but one JSON object (the Stop hook's suggestion; at the start, a team's rules and what the
 * share auto mode did, and the memory's records in force for the session's context), and never fails the session:
 * every error is swallowed.
 *
 *   session-start  Claude Code, Cursor and Pi: HEAD at the start of the session, so /keepplain:build can tell which
 *                  commits it made (Codex writes HEAD into the session itself; Cursor's first prompt does this when its
 *                  sessionStart did not run). Auto mode: catches up in the background on this agent's
 *                  sessions that never said they ended (a crash, a closed terminal) and remembers this one. In a
 *                  repository on github.com, the share auto mode's check in the background when due (lib/share.mjs),
 *                  and one line on what it put into pull requests since the last start. The import of past sessions
 *                  the person agreed to goes on in the background when it waits for nothing (lib/past.mjs).
 *   stop           after each answer. Auto mode: sends the session in the background as still going when it grew and
 *                  the last send is five minutes old (lib/auto.mjs, syncIfDue). Otherwise, once per session that used
 *                  Builds from the library and changed code, one line suggesting to share it (lib/nudge.mjs): a JSON
 *                  systemMessage, the only output Codex takes from a Stop hook. Where the person does not see one (the
 *                  Codex app, Cursor, Pi without a UI) the line waits instead, and the next prompt's context (Cursor's
 *                  postToolUse) asks the model to begin its answer with it (lib/unsaid.mjs).
 *   session-end    auto mode only: hands the session to `auto-send` in the background and returns. Codex ends its hooks'
 *                  processes when it exits, so there the hook waits for the upload as long as its own timeout allows.
 *   tool           Claude Code's PostToolUse, after every tool call, run without the agent waiting for it (async):
 *                  auto mode's sync, as at stop, so a turn the agent works on for an hour is not sent only at its end.
 *                  Nothing else, and no snapshot. scripts/tool.mjs runs it without loading the rest of this file.
 *   prompt         the git snapshot; Cursor's hook also notes the prompt and which conversation its workspace is in
 *                  (lib/cursor.mjs), and answers {"continue": true}, since Cursor waits for it. A memory agent under
 *                  Bun: the accepted records this prompt is about, the site's rules among them, as additionalContext
 *                  (memoryAtPrompt), matched here so the prompt never leaves the computer; and when the prompt asks
 *                  where code came from, one line sending the agent to search_my_work after git (lib/provenance.mjs).
 *                  When the folder's stacks or GitHub owner changed since the last ask, the site's rules are fetched
 *                  in the background, as at the start (rulesAtPrompt).
 *
 * Git snapshots (lib/snapshots.mjs) are every agent's but Codex's: at the start, at each prompt and after each answer.
 */
import { AGENTS, agentArgs, commandIn } from './agent.mjs';
import { autoMode, catchUp, inBackground, removeStaleTemps, RUNNING_MODES, sessionAutoMode, settled, stillHeld, syncIfDue, trackSession, waitForSend } from './auto.mjs';
import { pastDue } from './past.mjs';
import { siteUrl } from './config.mjs';
import { home, savedToken } from './credentials.mjs';
import { antigravityEvent, antigravityOutput, lastAntigravityPrompt, newAntigravityPrompt, noteAntigravityEvent, pruneAntigravityNotes } from './antigravity.mjs';
import { cursorEvent, noteCursorEvent, pruneCursorNotes, readCursorSidecar } from './cursor.mjs';
import { readEvent } from './event.mjs';
import { handoffDue, handoffMessage, handoffOn, handoffTargets, handoffThreshold, nearLimit, readLimits } from './handoff.mjs';
import { claimShare } from '../limits/cli.mjs';
import { editedThisTurn, markTurnStart, nudgeDue, nudgeMessage, nudgeOn } from './nudge.mjs';
import { projectRoot } from './playbooks.mjs';
import { asksProvenance, provenanceContext } from './provenance.mjs';
import { hookAnswer } from './readers/hooks.mjs';
import { pruneReaders, READERS, readerEvent, readerPath, reads } from './readers/index.mjs';
import { SESSION_ID } from './session.mjs';
import { sessionPath } from './sessions.mjs';
import { pruneSidecars, writeSidecar } from './sidecar.mjs';
import { pruneSnapshots, takeSnapshot } from './snapshots.mjs';
import { capGitTime, deferStopping } from './programs.mjs';

/** The longest one git command may take in a hook (runHook). */
export const HOOK_GIT_MS = 1000;
import { sweepPrepared } from './prepared.mjs';
import { noteFetchStarted, repositoryFacts, rulesFetchDue, rulesOn, siteRuleCount } from './rules.mjs';
import { rulesCheckDue, rulesNotice, teamRuleUses } from './team-rules.mjs';
import { shareCheckDue, takeNotices } from './share.mjs';
import { keepUnsaid, pruneUnsaid, showsMessages, takeUnsaid, unsaidContext } from './unsaid.mjs';
import { currentHead, projectOf, repositoryOnDisk, repositoryRoot } from './git.mjs';
import { usageCount, usageSendDue } from './usage-metrics.mjs';

export const HOOK_EVENTS = ['session-start', 'prompt', 'reply', 'stop', 'stop-failure', 'tool', 'session-end'];

/** Codex gives a SessionEnd hook three seconds at most (codex/hooks.json asks for all of them). */
const CODEX_WAIT_MS = 2500;

/** What the snapshot of each event is called in the session's chain. */
const SNAPSHOTS = { 'session-start': 'start', prompt: 'prompt', stop: 'stop' };

/** The event the agent wrote on stdin. */
export { readEvent };

/**
 * Runs the hook of $name for $agent (claude-code, codex, cursor or pi). $snapshot takes the git snapshot of the event in
 * the same run (every agent's but Codex's); the scripts of hooks/hooks.json leave it to snapshot.mjs, which Claude Code
 * runs alongside.
 */
export async function runHook(agent, name, options = {}) {
    // A hook has three seconds. One git command that hangs is cut at HOOK_GIT_MS, and those after it are not waited for
    // (programs.mjs, gitLate): the memory reads the project of a folder it knows from the disk (memory-store.mjs,
    // projectArea), so a slow git costs the snapshot, not the records.
    capGitTime(HOOK_GIT_MS);
    // What a git it stopped had started is stopped by a run of the program of its own, not waited for here.
    deferStopping((pid, since) => inBackground(['stop-started-by', String(pid), String(since)]));
    if (reads(agent)) return readerHook(agent, name, options);

    return agent === 'antigravity' ? antigravityHook(name, options) : dispatch(agent, name, options);
}

/**
 * A hook of an agent served through a reader (lib/readers): the agent's own event is read under the plugin's names
 * (readerEvent), and the session's file is the reader's, written anew for the events that send the session: the end
 * of a turn, a tool's end, the end of the session. The start and a prompt only need the folder and the session's id.
 * What the shared hooks print is not printed as it is: each of these agents takes text for the model in its own shape,
 * at its own events, or not at all (lib/readers/hooks.mjs, hookAnswer). Whatever goes wrong, nothing is printed and
 * the agent's session goes on.
 *
 * The end of a session is handed to a run of its own at once (the same hook again, with the event in
 * KEEPPLAIN_HOOK_EVENT), and this one returns: an agent on its way out does not wait for its hooks. Crush ends its
 * SessionEnd hook with itself, a second or so after starting it (seen in a live run: a hook that took four seconds never
 * finished), and reading the session takes about that long, more on a busy computer.
 */
async function readerHook(agent, name, { snapshot = true, event = null } = {}) {
    const printed = [];
    const log = console.log;
    console.log = (...args) => printed.push(args.map(String).join(' '));
    let id = null;
    try {
        const handed = handedEvent();
        event = readerEvent(agent, event ?? handed ?? (await readEvent()));
        id = event.session_id;
        if (name === 'session-end' && !handed) {
            if (id && !event.skip) inBackground(['hook', agent, name], { ...process.env, KEEPPLAIN_HOOK_EVENT: JSON.stringify({ session_id: id, cwd: event.cwd }) });
        } else if (!event.skip) {
            // An event the agent sends that is none of ours (Qwen's prompt hook after a tool's result) does nothing.
            if (id && ['stop', 'tool', 'session-end'].includes(name)) event.transcript_path = readerPath(agent, id);
            await dispatch(agent, name, { snapshot, event });
        }
    } catch {
        // Odd input or an unreadable home folder: the session goes on as it would without the plugin.
    } finally {
        console.log = log;
    }
    try {
        const answer = hookAnswer(agent, name, printed, { id });
        if (answer) process.stdout.write(answer);
    } catch {
        // nothing to say
    }
}

/** The event a hook of a reader's agent handed to this run (KEEPPLAIN_HOOK_EVENT), or null; never passed further on. */
function handedEvent() {
    const text = process.env.KEEPPLAIN_HOOK_EVENT;
    if (!text) return null;
    delete process.env.KEEPPLAIN_HOOK_EVENT;
    try {
        const event = JSON.parse(text);

        return event && typeof event === 'object' && !Array.isArray(event) ? event : null;
    } catch {
        return null;
    }
}

/**
 * Antigravity's hooks (~/.gemini/config/hooks.json): SessionStart as `session-start`, PreInvocation as `prompt`,
 * PostToolUse as `tool`, Stop as `stop`; PreToolUse is never ours, since a hook of it that fails blocks every tool.
 * PreInvocation runs before every call of the model: only the first after a new message of the person's is a prompt,
 * told by the transcript (its text is not in the event). Antigravity fails a hook whose output has a field it does not
 * know, and a turn on output that is not UTF-8: what the shared hooks print is turned into its own (antigravityOutput),
 * one JSON object always, whatever went wrong.
 */
async function antigravityHook(name, { snapshot = true, event = null } = {}) {
    const printed = [];
    const log = console.log;
    console.log = (...args) => printed.push(args.map(String).join(' '));
    try {
        event = antigravityEvent(event ?? (await readEvent()));
        noteAntigravityEvent(event);
        let go = true;
        if (name === 'prompt') {
            const last = event.transcript_path ? await lastAntigravityPrompt(event.transcript_path) : null;
            go = newAntigravityPrompt(event.session_id, last);
            if (go) event = { ...event, prompt: last.text ?? '' };
        }
        if (go) await dispatch('antigravity', name, { snapshot, event });
    } catch {
        // Odd input or an unreadable home folder: the conversation goes on as it would without the plugin.
    } finally {
        console.log = log;
    }
    process.stdout.write(JSON.stringify(antigravityOutput(name, printed)));
}

async function dispatch(agent, name, { snapshot = agent !== 'codex', event = null } = {}) {
    try {
        event ??= await readEvent();
    } catch {
        return;
    }
    // Cursor names the conversation, the transcript and the workspace its own way.
    if (agent === 'cursor') event = cursorEvent(event);
    // Cursor also runs the hooks of a Claude Code plugin it imported, with its own input: its own hooks serve that.
    if (agent === 'claude-code' && typeof event.cursor_version === 'string') return;
    // First: an answer's code is in the chain before a sync of the session reads it.
    if (snapshot && SNAPSHOTS[name]) takeSnapshotOf(event, SNAPSHOTS[name]);

    try {
        const context = {
            event,
            agent,
            site: siteUrl(null, agent !== 'claude-code'),
            id: SESSION_ID.test(event.session_id ?? '') ? event.session_id : null,
            /** What `keepplain` needs to be told to read this agent's sessions. */
            agentArgs: agentArgs(agent),
        };
        if (name === 'session-start') {
            // Previews nobody sent go even when keepplain itself is not run again (lib/prepared.mjs).
            sweepPrepared();
            sessionStart({ ...context, memory: await memoryAtStart(context) });
        } else if (name === 'prompt') {
            // A message that decides on a record of the memory is answered here and goes no further: `keep N` / `drop N`
            // on a record this session's start listed to the person, or, with confirming in the chat turned on, on one
            // the agent proposed in it. Not in Pi, whose prompt event (before_agent_start) cannot stop a message: its
            // extension asks about one first, at its input event, with `reply` below.
            if (agent === 'pi' || !(await memoryDecision(context))) await prompt(context);
        }
        // Pi's input event: is this message the person's decision on a record? Answered and stopped by the extension
        // when it is ({decision: 'block', reason}); nothing printed when it is not, and the message goes on.
        else if (name === 'reply') await memoryDecision(context);
        else if (name === 'stop') await stop(context);
        else if (name === 'stop-failure') stopFailure(context);
        else if (name === 'tool' && agent === 'cursor') cursorTool(context);
        else if (name === 'tool') syncIfDue(context.site, context.id, { path: event.transcript_path, agent, args: context.agentArgs });
        else if (name === 'session-end') await sessionEnd(context);
        // The day's usage report (lib/usage-metrics.mjs), with the person's yes: once a day is over, sent by a process of
        // the installed program's in the background; the hook itself never goes to the network. Not under Node: the
        // report's sizes are read from the index, which only the program as Bun runs it reads.
        if (name === 'session-start' && globalThis.Bun && usageSendDue(home())) inBackground(['usage', 'send']);
    } catch {
        // A missing git, an unreadable home folder or odd input must not get in the way of the session. Counted, with the
        // person's yes, for the usage report (faults.hook_failures): never what went wrong, only that it did.
        usageCount(home(), 'faults.hook_failures', agent);
    }
}

/** snapshot.mjs start|prompt|stop, and the snapshot part of a run of the single file. */
export function takeSnapshotOf(event, kind) {
    try {
        // A resumed or compacted session starts again with the same id: its chain goes on.
        takeSnapshot(event, kind);
        if (kind === 'start') pruneSnapshots(event.cwd);
    } catch {
        // No git, odd input, an unreadable home folder: the session goes on as it would without the plugin.
    }
}

/** HEAD at the start of a session (Codex's own session file says it), written once: resume and compaction keep the id. */
function rememberStart(event, agent) {
    if (agent === 'codex' || !SESSION_ID.test(event.session_id ?? '')) return;
    writeSidecar({
        session_id: event.session_id,
        cwd: event.cwd ?? null,
        transcript_path: event.transcript_path ?? null,
        head: currentHead(event.cwd),
        started_at: Date.now(),
    });
    pruneSidecars();
}

function sessionStart({ event, agent, site, id, agentArgs, memory = null }, emit = true) {
    rememberStart(event, agent);
    if (agent === 'cursor') {
        noteCursorEvent('start', event);
        pruneCursorNotes();
    }
    if (agent === 'antigravity') pruneAntigravityNotes();
    // The other agents' sessions as this program keeps them (lib/readers): the ones not written for a month go.
    pruneReaders();
    // Since M2 the rules reach a session only through the memory store, and only once the person accepts them (the
    // owner's decision: not fed anywhere until accepted). The fetch is still triggered in the background so a memory
    // agent's site rules are ingested as candidates; where there is no store (Node, Cursor, Pi), nothing is fed.
    rulesAtStart({ event, site, agentArgs });
    // One systemMessage for everything the start has to say: the agents take one JSON object from a hook. Where the
    // memory store serves (a memory agent under Bun), memory.line says how many site rules wait to be accepted; where it
    // does not (Node, Cursor, Pi), one pointer line says how many there are and to install the program — a count, never
    // the rule text, so nothing is fed before acceptance.
    const rulesLine = memory != null ? memory?.line : rulesPointer({ event, site, agent });
    const messages = [teamRulesAtStart({ event, agent, site, agentArgs }), rulesLine, ...shareAtStart({ event, site, agentArgs })].filter(Boolean);
    const out = {};
    // Where a systemMessage is not shown (lib/unsaid.mjs), the lines wait for the model to say them at the next prompt.
    // A reader's agent is asked for no file here: of none of them is it known that it shows a hook's message.
    if (messages.length && !reads(agent) && showsMessages(agent, event, sessionFile(event, agent, id))) out.systemMessage = messages.join('\n');
    else keepUnsaid(agent, id, messages);
    pruneUnsaid();
    // The records in force of this project (memoryAtStart) go to the agent: Claude Code, Codex and Pi take
    // additionalContext, Cursor its additional_context. Only a memory agent with a store gets any; the rest get nothing.
    const given = [memory?.context].filter(Boolean).join('\n\n');
    if (given) {
        if (agent === 'cursor') out.additional_context = given;
        else out.hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext: given };
    }
    // Neither can tell the library's attach tool which conversation it is in: the start says it.
    if ((agent === 'cursor' || agent === 'antigravity') && id && SESSION_ID.test(id)) {
        out.additional_context = [out.additional_context, `KeepPlain current session: client=${agent}_plugin\nsession_id=${id}\nUse this exact id if attaching this conversation to a previous task; detect the repository again at query time.`].filter(Boolean).join('\n');
    }
    // Cursor's prompt hook takes no context: what it has to say goes into this start's, when the start is answered.
    const unsaid = agent === 'cursor' && emit ? unsaidContext(takeUnsaid(agent, id)) : '';
    if (unsaid) out.additional_context = [unsaid, out.additional_context].filter(Boolean).join('\n\n');
    if (emit && Object.keys(out).length) console.log(JSON.stringify(out));

    // The import of past sessions the person agreed to goes on: after a day's allowance, or a computer that was off.
    if (pastDue(site)) inBackground(['import-past', 'run', `--site=${site}`, ...agentArgs]);
    if (!id) return;
    const running = RUNNING_MODES.includes(autoMode(site, agent));
    if (running) removeStaleTemps();
    // A resumed session turned on for itself goes on being sent.
    if (RUNNING_MODES.includes(sessionAutoMode(site, id, agent))) trackSession(site, id, { path: event.transcript_path, agent, past: false });
    // Sessions turned on for themselves are caught up even when the computer's mode is off.
    if (catchUp(site, id, agent, undefined, undefined, running).length) inBackground(['auto-catch-up', id, ...agentArgs]);
}

/**
 * The memory (scripts/local, docs/memory-plan.md on the site, stage M0) is the installed program's: it needs Bun's
 * SQLite, and the plugin run by Node has none of it. Whatever goes wrong there, the session starts and the prompt
 * goes on as they would without it.
 *
 * At a session's start: the confirmed records of this project for the agent's context, or null.
 */
async function memoryAtStart({ event, agent, id }) {
    if (!globalThis.Bun) return null;
    try {
        const { localOn } = await import('../local/cli.mjs');

        // With the local index on, the agent's KeepPlain server is this program's, which has the memory's tools. Where the
        // person sees this start's message (sessionStart below decides the same way), the waiting records are listed to
        // them, to be answered with `keep N` / `drop N`; elsewhere they are only counted.
        const visible = !reads(agent) && showsMessages(agent, event, sessionFile(event, agent, id));

        return await (await import('../local/memory-hooks.mjs')).memoryAtStart({ agent, session: id, cwd: event.cwd, tools: localOn(), visible, source: event.source ?? null });
    } catch {
        usageCount(home(), 'faults.hook_failures', agent);
        return null;
    }
}

/**
 * A prompt that is the person's `keep`, `keep N`, `drop N`, `keep all` or `drop all`: answered to them, stopped, true.
 * False for any other, and for these too in a session where no record came before the person (memoryCommand): its start
 * listed none, and the agent's proposals count only with confirming in the chat turned on (`keepplain memory chat on`).
 * Such a message then goes to the model as it is.
 */
async function memoryDecision({ event, agent, id }) {
    if (!globalThis.Bun || typeof event.prompt !== 'string') return false;
    try {
        const { blockOutput, memoryCommand } = await import('../local/memory-hooks.mjs');
        const answer = await memoryCommand({ agent, session: id, prompt: event.prompt, cwd: event.cwd });
        if (!answer) return false;
        console.log(JSON.stringify(blockOutput(agent, answer.message)));

        return true;
    } catch {
        return false;
    }
}

/**
 * A team's rules in this repository (team rules review, stage 33): one line when the team merged a proposal since the
 * block here was written, from what the last check found; and a new check in the background when it is due. Only for
 * repositories with a team's block, and only with this site's sign-in. No network here. Not while rules are off on this
 * computer (`keepplain rules off`, KEEPPLAIN_RULES=0; changed 1.12.2026, the check went on): the block in the
 * repository's files works as written, and the person is not told when the team changes it.
 */
function teamRulesAtStart({ event, agent, site, agentArgs }) {
    if (!event.cwd || !rulesOn(site)) return null;
    const root = projectRoot(event.cwd);
    if (!teamRuleUses(root).length) return null;
    const notice = rulesNotice(site, root, commandIn(agent, 'use'));
    if (signedIn(site) && rulesCheckDue(site, root).length) inBackground(['team-rules-check', `--cwd=${root}`, ...agentArgs]);

    return notice;
}

/**
 * The background fetch of this repository's rules when it is due (KeepPlain personal rules, stage 37; M2). Since M2 the
 * fetch no longer feeds the session: `rules-fetch` writes the site's rules into the memory store as candidates, and a
 * session gets them only once the person accepts them, through the memory (memoryAtStart / memoryAtPrompt). So nothing
 * is returned for the context here. The owner's decision (M2): rules are not fed anywhere until accepted; where there is
 * no memory store (the plugin under Node, Cursor, Pi) the site's rules are simply not fed. No network here; only with
 * this site's sign-in, and not when rules are turned off on this computer.
 *
 * Only where rules have something to apply to (changed 1.12.2026: any folder): a git repository, or a folder with a stack
 * the plugin knows (lib/stacks.mjs). What the site is asked is the folder's stacks and owner; a folder with neither, the
 * home folder or a scratch one, would only bring the rules for every session, which any repository's fetch brings too
 * and the memory keeps for every session.
 */
function rulesAtStart({ event, site, agentArgs }, { changed = false } = {}) {
    if (!event.cwd || !signedIn(site) || !rulesOn(site)) return;
    const root = projectRoot(event.cwd);
    const facts = repositoryFacts(root);
    if (!repositoryOnDisk(root) && !facts.stacks.length) return;
    if (!rulesFetchDue(site, root, facts, undefined, undefined, { changed })) return;
    noteFetchStarted(site, root, facts);
    inBackground(['rules-fetch', `--cwd=${root}`, ...agentArgs]);
}

/**
 * The same fetch at a prompt, only when the folder's stacks or owner changed since the last one (changed 5.12.2026): a
 * session started in an empty folder that then got its composer.json or package.json, or its GitHub remote, has the
 * site asked about them now, not at the next session's start. The rules still come as candidates the person accepts;
 * the hourly ask stays the start's.
 */
function rulesAtPrompt(context) {
    rulesAtStart(context, { changed: true });
}

/**
 * The one line a session that gets no rules from the memory is shown instead of silence (owner's decision, M2). Only a
 * count, never the rule text, so "not fed until accepted" holds. Null when there are no site rules, or signed out, or
 * rules are off.
 *
 * What it says is what is so (changed 1.12.2026: it always said to install the program). Run by the plugin's scripts
 * under Node, there is no memory: the program, installed, is what keeps and gives them. Run by the program, the memory
 * is here: an agent it reads through a reader (Copilot CLI, Gemini CLI and the others: not a memory agent) is not given
 * them in its sessions yet, and the line says where they are. A memory agent here gets the memory's own line; when
 * that failed, nothing is said rather than something untrue.
 */
function rulesPointer({ event, site, agent }) {
    if (!event.cwd || !signedIn(site) || !rulesOn(site)) return null;
    const n = siteRuleCount(site, projectRoot(event.cwd));
    if (!n) return null;
    const rules = `${n} rule${n === 1 ? '' : 's'}`;
    if (!globalThis.Bun) return `KeepPlain: you have ${rules} from the site. Install the KeepPlain program and accept ${n === 1 ? 'it' : 'them'} to use ${n === 1 ? 'it' : 'them'}.`;
    if (memoryAgent(agent)) return null;

    return `KeepPlain: you have ${rules} from the site. ${AGENTS[agent]?.name ?? 'This agent'} is not given them in its sessions yet; see ${n === 1 ? 'it' : 'them'} in Memory in the KeepPlain app, or with keepplain memory review --site.`;
}

/**
 * The share auto mode (KeepPlain github-distribution-plan, stage 39): what it put into pull requests since the last
 * start, once; and in a repository, its check in the background when one is due (at most hourly, daily while the site
 * says it is off). No network here: `share-auto` asks the site. Returns the lines to show.
 */
function shareAtStart({ event, site, agentArgs }) {
    if (!signedIn(site)) return [];
    const notices = takeNotices();
    const root = event.cwd ? repositoryRoot(event.cwd) : null;
    if (root && shareCheckDue(site, root)) inBackground(['share-auto', `--cwd=${root}`, ...agentArgs]);

    return notices;
}

/**
 * A question of where code came from (lib/provenance.mjs): one line pointing the agent at the person's memory, which
 * holds the conversation behind a change. Only with this site's sign-in, in a folder; matched here, the prompt is not kept.
 */
function provenanceAtPrompt({ event, agent, site }) {
    if (!event.cwd || typeof event.prompt !== 'string' || !signedIn(site) || !asksProvenance(event.prompt)) return null;

    return provenanceContext(agent, projectOf(event.cwd)?.key);
}

const signedIn = (site) => process.env.KEEPPLAIN_TOKEN || process.env.CLAUDE_PLUGIN_OPTION_TOKEN || savedToken(site);

/**
 * The agents whose rules move to the memory store (plan, stage M2), as scripts/local/memory-hooks.mjs lists them
 * (MEMORY_AGENTS; not imported here, since that file is the installed program's and this one also runs under Node):
 * they get the records and the memory's tools. `keep N` works in all of them but Antigravity.
 */
const memoryAgent = (agent) => ['claude-code', 'codex', 'cursor', 'pi', 'antigravity'].includes(agent);

/**
 * The memory's records this prompt is about (scripts/local/memory-hooks.mjs, memoryAtPrompt), for a memory agent: where
 * the site's rules, once accepted, are given, through the same matcher the fetched rules went through. Null otherwise.
 */
async function memoryAtPrompt({ event, agent, id }) {
    if (!globalThis.Bun || !memoryAgent(agent)) return null;
    try {
        return await (await import('../local/memory-hooks.mjs')).memoryAtPrompt({ agent, session: id, cwd: event.cwd, prompt: event.prompt });
    } catch {
        usageCount(home(), 'faults.hook_failures', agent);
        return null;
    }
}

/**
 * A prompt: the git snapshot is taken already. Cursor's hook notes it (the times of the turns and which conversation the
 * workspace is in, lib/cursor.mjs) and answers, since Cursor waits for that. Its first prompt of a conversation does
 * what the start would, for the versions whose sessionStart does not run.
 */
async function prompt({ event, agent, site, id, agentArgs }) {
    try {
        rulesAtPrompt({ event, site, agentArgs });
    } catch {
        // A rules file or folder that cannot be read: the prompt goes on, the next one tries again.
    }
    markTurnAt({ event, agent, id });
    if (agent !== 'cursor') {
        // Since M2 a prompt's rules come only from the memory store (triggered records, matched here), for a memory agent
        // where the store serves. The other agents, and Node where there is no store, get none (the owner's decision).
        const rules = memoryAgent(agent) && globalThis.Bun ? await memoryAtPrompt({ event, agent, id }) : null;
        // What an earlier hook could not show the person (lib/unsaid.mjs): the model says it. Pi keeps the rules in the
        // system prompt of every run, so its lines come apart, for this run only, with the line on where code came from.
        const unsaid = unsaidContext(takeUnsaid(agent, id));
        const origin = provenanceAtPrompt({ event, agent, site });
        const once = [unsaid, origin].filter(Boolean).join('\n\n');
        const context = agent === 'pi' ? rules : [once, rules].filter(Boolean).join('\n\n');
        const out = {};
        if (context) out.hookSpecificOutput = { hookEventName: 'UserPromptSubmit', additionalContext: context };
        if (agent === 'pi' && once) out.unsaidContext = once;
        if (Object.keys(out).length) console.log(JSON.stringify(out));
        return;
    }
    // A `keep N` / `drop N` that decides on a proposed record was already caught by memoryDecision in dispatch (it stops
    // the prompt with {continue:false, user_message} and this is not reached); here the prompt is a real one. The memory's
    // records and the remember instructions are delivered at the real session-start (its additional_context); this
    // first-prompt fallback carries no memory so it never marks records fed without delivering them.
    const first = id && !readCursorSidecar(id)?.prompts?.length;
    noteCursorEvent('prompt', event);
    if (first) sessionStart({ event, agent, site, id, agentArgs }, false);
    console.log(JSON.stringify({ continue: true }));
}

async function stop({ event, agent, site, id, agentArgs }) {
    if (agent === 'cursor') noteCursorEvent('stop', event);
    keepIndex(agent, id, false);
    // The person's rules once more after a turn that changed code (memory-hooks.mjs, rulesAtStop): the end is held for
    // one more step. Read before the rest, which may return early.
    const reminder = await rulesAtStop({ event, agent, id });
    // Codex keeps its plan's limits in every session: with `limits share on`, a turn's end sends the day's numbers,
    // whatever the auto mode.
    if (agent === 'codex' && signedIn(site) && claimShare()) inBackground(['limits', 'share', '--auto', `--site=${site}`]);
    const mode = sessionAutoMode(site, id, agent);
    // Push mode sends at the push; it needs no suggestion either.
    if (id && mode === 'push') return holdFor(reminder);
    const messages = [];
    if (id && mode) {
        // Antigravity has no end of a session, nor have some of the agents read through a reader (Qwen, Cline): the end
        // of its first turn sends it, as still going, the rest every five minutes.
        syncIfDue(site, id, { path: event.transcript_path, agent, args: agentArgs, first: agent === 'antigravity' || READERS[agent]?.hooks?.endless === true });
    } else if (id && nudgeOn() && !reads(agent)) {
        const path = sessionFile(event, agent, id);
        const builds = path ? nudgeDue({ agent, id, path }) : null;
        if (builds) messages.push(nudgeMessage(builds, commandIn(agent, 'build')));
    }
    // The limit of this agent is nearly used up (handoff plan, 47.3): once per crossing, the agents to go on in.
    if (id && handoffOn() && !reads(agent)) {
        const hit = nearLimit(readLimits(agent, sessionFile(event, agent, id)), handoffThreshold());
        if (hit && handoffDue(agent, id, hit)) {
            const message = handoffMessage(agent, hit, handoffTargets(agent));
            if (message) messages.push(message);
        }
    }
    if (!messages.length) return holdFor(reminder);
    // Shown where the agent shows a systemMessage; elsewhere the model says it at the next prompt (lib/unsaid.mjs).
    if (!reads(agent) && showsMessages(agent, event, sessionFile(event, agent, id))) console.log(JSON.stringify({ systemMessage: messages.join('\n'), ...holding(reminder) }));
    else {
        keepUnsaid(agent, id, messages);
        holdFor(reminder);
    }
}

/**
 * Where this turn starts in the session file, for the Stop hook's reminder of the person's rules (rulesAtStop below):
 * only under Bun, where the memory is, and for the agents whose Stop hook can hold the end (STOP_AGENTS in
 * scripts/local/memory-hooks.mjs: Claude Code, Codex). A stat and a small file; nothing here stops the prompt.
 */
function markTurnAt({ event, agent, id }) {
    if (!globalThis.Bun || !id || reads(agent) || !['claude-code', 'codex'].includes(agent)) return;
    try {
        const path = sessionFile(event, agent, id);
        if (path) markTurnStart({ agent, id, path });
    } catch {
        // An unreadable home folder: this turn is not reminded of the rules.
    }
}

/** Claude Code's and Codex's shape for a Stop hook that holds the end for one more step, with what the agent is told. */
const holding = (reason) => (reason ? { decision: 'block', reason } : {});

function holdFor(reason) {
    if (reason) console.log(JSON.stringify(holding(reason)));
}

/**
 * The reason to hold a turn's end (scripts/local/memory-hooks.mjs, rulesAtStop), or null: only under Bun, where the
 * memory is, for an agent whose Stop hook can hold it, and only when the turn changed code (read from where the prompt
 * hook marked the turn's start, markTurnAt). Nothing that goes wrong here stops the turn's end.
 */
async function rulesAtStop({ event, agent, id }) {
    if (!globalThis.Bun || !id || reads(agent)) return null;
    try {
        const { rulesAtStop: reason, STOP_AGENTS } = await import('../local/memory-hooks.mjs');
        if (!STOP_AGENTS.includes(agent)) return null;
        const edited = () => {
            const path = sessionFile(event, agent, id);

            return path ? editedThisTurn({ agent, id, path }) : false;
        };

        return await reason({ agent, session: id, edited, stopHookActive: event.stop_hook_active === true });
    } catch {
        usageCount(home(), 'faults.hook_failures', agent);
        return null;
    }
}

/**
 * The local index of this computer's sessions (scripts/local), when the person turned it on (`keepplain index on`): a
 * turn's end reads the session again in the background at most every five minutes, its end always. Only the installed
 * program holds the index (it needs Bun's SQLite); the plugin run by Node leaves it to that one.
 */
async function keepIndexAsync(agent, id, final) {
    if (!id || !globalThis.Bun) return;
    const { indexDue, localOn } = await import('../local/cli.mjs');
    if (localOn() && indexDue(id, { final })) inBackground(['index', `--session=${id}`, `--agent=${agent}`]);
}

function keepIndex(agent, id, final) {
    keepIndexAsync(agent, id, final).catch(() => {});
}

/** The session's file: the one the event names, or the one found for its id; null when there is neither. */
function sessionFile(event, agent, id) {
    try {
        return event.transcript_path || (id ? sessionPath(agent, id) : null) || null;
    } catch {
        return null;
    }
}

/**
 * Cursor's postToolUse: the one hook in a Cursor turn that puts text into the model's context. What its Stop hook could
 * not show the person goes there, once; otherwise nothing.
 */
function cursorTool({ agent, id }) {
    const unsaid = unsaidContext(takeUnsaid(agent, id));
    if (unsaid) console.log(JSON.stringify({ additional_context: unsaid }));
}

/**
 * Claude Code's StopFailure hook (hooks/hooks.json, matcher rate_limit): the turn ended on the limit itself. One line
 * with the agents to go on in; the brief is the handoff command's.
 */
export function stopFailure({ event, agent, id }) {
    if (!handoffOn() || event.error !== 'rate_limit') return;
    const hit = { kind: 'five_hour', percentUsed: 100 };
    if (!handoffDue(agent, id ?? 'failed', { ...hit, resetsAt: new Date(Math.floor(Date.now() / 600_000) * 600_000).toISOString() })) return;
    const message = handoffMessage(agent, hit, handoffTargets(agent), { reason: 'failed' });
    if (message) console.log(JSON.stringify({ systemMessage: message }));
}

async function sessionEnd({ event, agent, site, id, agentArgs }) {
    await keepIndexAsync(agent, id, true).catch(() => {});
    if (!id || !RUNNING_MODES.includes(sessionAutoMode(site, id, agent))) return;
    const session = trackSession(site, id, { path: event.transcript_path, agent, past: false });
    if (settled(session) || stillHeld(session)) return;

    const started = Date.now();
    trackSession(site, id, { tried: started });
    inBackground(['auto-send', id, ...agentArgs]);
    if (agent === 'codex') await waitForSend(site, id, started, CODEX_WAIT_MS);
}
