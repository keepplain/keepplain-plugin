/**
 * The memory in the agents' hooks (docs/memory-plan.md on the site, stage M0), for Claude Code and Codex, whose
 * prompt hook can stop a prompt and say why to the person:
 *
 *   at the start of a session   the records in force of the folder's project go into the agent's context, twenty at most,
 *                               the newest first, each noted as fed; and, when the agent's KeepPlain server is this
 *                               program's (it has the remember tool), the session's id and when to propose a record;
 *   at a prompt                 a message that is nothing but `keep`, `keep N` or `drop N` is the person deciding on what
 *                               the agent proposed in this session. The hook answers it from the store, with the text
 *                               as kept there and not as the model retold it, and the message does not reach the model.
 *
 * A reply does not prove a person typed it (another session, a scheduled task or a subagent's report come through the
 * same hook): it is a bar against a planted "confirm it", not a boundary, and the history says by what means each
 * record was confirmed. Only the program as Bun runs it has the store; under Node these do nothing.
 */
import { existsSync } from 'node:fs';
import { home as keepplainHome } from '../lib/credentials.mjs';
import { projectOf, repositoryRoot } from '../lib/git.mjs';

export const MEMORY_AGENTS = ['claude-code', 'codex'];

/** A message that is one command and nothing else: {verb, id}; id null for a bare `keep`. */
export function parseCommand(prompt) {
    const found = /^(keep|drop)(?:\s+(?:#|№)?\s?(\d{1,9}))?$/i.exec(String(prompt ?? '').trim());
    if (!found) return null;
    const [, verb, id] = found;
    if (verb.toLowerCase() === 'drop' && !id) return null;

    return { verb: verb.toLowerCase(), id: id ? Number(id) : null };
}

const quoted = (text) => `"${String(text).replace(/\s+/g, ' ').trim()}"`;
const QUOTE_STATES = { agent_said: 'as the agent quoted you, not checked against the session', person_said: 'your own words', verified: 'found in the session', not_found: 'NOT found in the session' };

/** A record as the person is shown it: the store's text, its reason, and their words it came from. */
export function describe(m) {
    return [
        `#${m.id} (${m.kind}): ${quoted(m.text)}`,
        m.reason ? `   Why: ${quoted(m.reason)}` : null,
        m.quote ? `   From: ${quoted(m.quote)} (${QUOTE_STATES[m.quote_state] ?? m.quote_state})` : null,
    ].filter(Boolean).join('\n');
}

/**
 * The person's decision typed as a message: null when the prompt is not one (it goes to the model as it is), or
 * {message}, what the hook tells the person instead of sending it on.
 */
export async function memoryCommand({ agent, session, prompt, cwd = null, home = keepplainHome() }) {
    if (!globalThis.Bun || !session || !MEMORY_AGENTS.includes(agent)) return null;
    const command = parseCommand(prompt);
    if (!command) return null;
    const { memoryPath, openMemory } = await import('./memory-store.mjs');
    if (!existsSync(memoryPath(home))) return null;
    const { confirm, drop, proposedAny, proposedIn, shown, undecided } = await import('./memory-records.mjs');
    const db = await openMemory(memoryPath(home));
    try {
        const any = proposedAny(db, session);
        const { verb, id } = command;
        if (id === null) {
            // "keep" where nothing was proposed is a word to the agent.
            if (!any) return null;
            const waiting = undecided(db, session);
            if (!waiting.length) return { message: 'KeepPlain memory: nothing proposed in this session waits for your decision.' };

            return { message: ['KeepPlain memory: proposed in this session and waiting for you. Type "keep N" to accept one, "drop N" to reject it.', ...waiting.map(describe)].join('\n') };
        }
        if (!proposedIn(db, id, session)) {
            const record = shown(db, id);
            if (!record) return any ? { message: `KeepPlain memory: there is no #${id}. Type "keep" to see what this session proposed.` } : null;

            return { message: `KeepPlain memory: #${id} was not proposed in this session, so a message here does not decide it. In a terminal: keepplain memory confirm ${id}` };
        }
        if (verb === 'keep') {
            const done = confirm(db, id, { way: 'chat', session, note: agent });
            // Record whether each depends_on anchor was in the main branch at confirm, for the "check" mark (plan, M3).
            if (done.ok && cwd) {
                const { captureMainBranch } = await import('./memory-lifecycle.mjs');
                captureMainBranch(db, id, repositoryRoot(cwd));
            }
            if (done.ok) return { message: `KeepPlain memory: kept. New sessions in this project start with it.\n${describe(done.record)}\nUndo: drop ${id}` };
            if (done.why === 'active') return { message: `KeepPlain memory: already kept.\n${describe(done.record)}` };
            if (done.why === 'changed') return { message: `KeepPlain memory: #${id} changed while you were deciding; nothing was kept. Type "keep" to read it again.` };

            return { message: `KeepPlain memory: #${id} was dropped earlier and stays in the archive; nothing was kept.` };
        }
        const done = drop(db, id, { way: 'chat', session });
        if (done.ok) return { message: `KeepPlain memory: ${done.undone ? 'taken back' : 'dropped'}. No session is given it.\n${describe(done.record)}` };
        if (done.why === 'confirmed_elsewhere') return { message: `KeepPlain memory: #${id} was confirmed outside this session; a message here does not switch it off.` };

        return { message: `KeepPlain memory: #${id} is in the archive already.` };
    } finally {
        db.close();
    }
}

/** What a prompt hook prints to stop the prompt and show $message to the person, in $agent's shape. */
export function blockOutput(agent, message) {
    const out = { decision: 'block', reason: message };
    // Claude Code would add "Original prompt: keep 12" to what it shows.
    if (agent === 'claude-code') out.hookSpecificOutput = { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true };
    // Codex: `codex exec` prints "hook: UserPromptSubmit Blocked" and not the reason, nor a systemMessage sent with it
    // (both tried in a live run, M0, codex-cli 0.171); what its interactive window and its app show is not known yet.

    return out;
}

/**
 * The memory for a session's start (plan, stages M0 and M2): {context, line} or null. context is the records in force of
 * $cwd's project, its stacks and everywhere, without triggers (triggered ones come with the prompt), each noted as fed to
 * $session; with $tools (the agent's server has the memory tools), how to use them. line is one message for the person:
 * how many rules from the site wait to be accepted, said while any do, since a site rule is given to no session until then.
 */
export async function memoryAtStart({ agent, session, cwd, tools = false, home = keepplainHome() }) {
    if (!globalThis.Bun || !cwd || !MEMORY_AGENTS.includes(agent)) return null;
    const project = projectOf(cwd);
    if (!project) return null;
    const { memoryPath, openMemory, projectKeys } = await import('./memory-store.mjs');
    const { detectStacks } = await import('../lib/stacks.mjs');
    let records = [];
    let pendingSite = 0;
    if (existsSync(memoryPath(home))) {
        const { feed, pendingSiteCount } = await import('./memory-records.mjs');
        const { applyChecks, expireCandidates } = await import('./memory-lifecycle.mjs');
        const db = await openMemory(memoryPath(home));
        try {
            const keys = projectKeys(db, project);
            const stacks = detectStacks(cwd);
            const root = repositoryRoot(cwd);
            // Life-cycle upkeep at the start of a session (plan, M3): expire undecided candidates, flag records whose
            // main-branch anchor is gone. Both only act on what the person has not; forgetting is merely offered later.
            expireCandidates(db);
            applyChecks(db, keys, stacks, root);
            records = feed(db, keys, { session, stacks, root });
            pendingSite = pendingSiteCount(db);
        } finally {
            db.close();
        }
    }
    const { line } = await import('./memory-records.mjs');
    const parts = [];
    if (records.length) {
        parts.push([
            '## KeepPlain memory of this project',
            'Records the person confirmed, newest first. They say why things are as they are and what was decided; how the code is now, only the code says. Where a record and the code disagree, trust the code and tell the person. get_memory with a record\'s number gives where it came from.',
            ...records.map((m) => `- ${line(m)}`),
        ].join('\n'));
    }
    if (tools && session) {
        // Said plainly that this is not the agent's own memory: asked to remember, Claude Code wrote a note of its own
        // and never called the tool (live run, M0).
        parts.push(`KeepPlain memory: this session is session_id=${session}. KeepPlain keeps what the person confirms about this project for every agent on this computer, which a memory of your own does not. When the person corrects you, tells you to remember something about the project, or a decision is made with its reason, call the remember tool of the keepplain server with this session_id and their words as the quote, whatever else you note for yourself; not for anything else. The record stays a candidate, given to no session, until the person types "keep N": tell them its number. When the person rejects a turn you just made — says what you did was wrong and has you undo or redo it — also call the mark_turn tool with this session_id and a short note of what was wrong (and the number of a record your turn broke, if they were repeating something already recorded). That is separate from remember and needs no confirmation: it lowers that turn when a future session recalls this work, so the next agent does not repeat the mistake.`);
    }

    return { context: parts.length ? parts.join('\n\n') : null, line: pendingSite ? `KeepPlain: ${pendingSite} rule${pendingSite === 1 ? '' : 's'} from the site ${pendingSite === 1 ? 'waits' : 'wait'} to be accepted before any session gets ${pendingSite === 1 ? 'it' : 'them'}. Review: keepplain memory review --site` : null };
}

/**
 * The records with triggers this prompt is about (plan, stage M2): active records of $cwd's project, stacks and
 * everywhere whose keyword triggers match $prompt, each once a session — the same matcher the site's rules went through
 * (lib/rule-match.mjs). Text for the agent's context, or null. This is where the site's rules, once accepted, are given.
 */
export async function memoryAtPrompt({ agent, session, cwd, prompt, home = keepplainHome() }) {
    if (!globalThis.Bun || !cwd || !session || typeof prompt !== 'string' || !MEMORY_AGENTS.includes(agent)) return null;
    const project = projectOf(cwd);
    if (!project) return null;
    const { memoryPath, openMemory, projectKeys } = await import('./memory-store.mjs');
    if (!existsSync(memoryPath(home))) return null;
    const { detectStacks } = await import('../lib/stacks.mjs');
    const { promptFeed, line } = await import('./memory-records.mjs');
    const db = await openMemory(memoryPath(home));
    let records = [];
    try {
        records = promptFeed(db, { keys: projectKeys(db, project), stacks: detectStacks(cwd), prompt, session, root: repositoryRoot(cwd) });
    } finally {
        db.close();
    }
    if (!records.length) return null;

    return ['## KeepPlain memory for this task', 'Records the person confirmed that this task is about; the code is what says how things are now.', ...records.map((m) => `- ${line(m)}`)].join('\n');
}
