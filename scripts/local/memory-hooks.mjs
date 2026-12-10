/**
 * The memory in the agents' hooks (docs/memory-plan.md on the site, stage M0), for Claude Code, Codex and Cursor, whose
 * prompt hook can stop a prompt and say why to the person:
 *
 *   at the start of a session   the records in force of the folder's project go into the agent's context, twenty at most,
 *                               the newest first, each noted as fed; and, when the agent's KeepPlain server is this
 *                               program's (it has the remember tool), the session's id and when to propose a record;
 *                               and, for the person, the records the agents proposed that wait for their decision: where
 *                               they see a hook's message (Claude Code, the Codex CLI), the records themselves, five at
 *                               most, with the replies that decide on them, the way a handoff is offered; elsewhere one
 *                               line with the count;
 *   at a prompt                 a message that is nothing but `keep`, `keep N`, `drop N`, `keep all` or `drop all` is the
 *                               person deciding on a record that came before them in this session: one its start listed,
 *                               or, after `keepplain memory chat on` (memory-settings.mjs; off by default, the owner's
 *                               decision of 27.11.2026), one the agent proposed in it. The hook answers it from the store,
 *                               with the text as the store has it and not as the model retold it, and the message does
 *                               not reach the model, so it costs the agent no turn. In a session where no record came
 *                               before the person such a message is words to the model like any other; while it works
 *                               the agent proposes silently and names no number.
 *
 * A reply does not prove a person typed it (another session, a scheduled task or a subagent's report come through the
 * same hook): it is a bar against a planted "confirm it", not a boundary, and the history says by what means each
 * record was confirmed. Only the program as Bun runs it has the store; under Node these do nothing.
 */
import { existsSync } from 'node:fs';
import { home as keepplainHome } from '../lib/credentials.mjs';
import { projectOf, repositoryRoot } from '../lib/git.mjs';
import { usageCount, usageOn } from '../lib/usage-metrics.mjs';
import { chatConfirmOn, chatFor, REPLY_AGENTS } from './memory-settings.mjs';

/**
 * The daily usage report's hooks.memory and hooks.rules (lib/usage-metrics.mjs), when the person said yes: this hook run
 * gave $agent records of the memory, and of them the site's rules the person accepted (site_id). Once each per run.
 */
function countFed(db, home, agent, records) {
    if (!records.length || !usageOn(home)) return;
    const ids = records.map((r) => r.id);
    const rules = db.query(`select count(*) as n from memories where site_id is not null and id in (${ids.map(() => '?').join(',')})`).get(...ids).n;
    if (rules) usageCount(home, 'hooks.rules', agent);
    if (rules < ids.length) usageCount(home, 'hooks.memory', agent);
}

/**
 * The agents the memory serves: their hooks can put the records into the agent's context, and they can call the memory's
 * tools (their own KeepPlain server; in Pi, tools its extension registers). A reply typed in the chat decides only in
 * REPLY_AGENTS (memory-settings.mjs): Antigravity gets the records and proposes them, and its person decides in
 * `keepplain memory review`.
 */
export const MEMORY_AGENTS = ['claude-code', 'codex', 'cursor', 'pi', 'antigravity'];

/** A message that is one command and nothing else: {verb, id}; id null for a bare `keep`, 'all' for `keep all` / `drop all`. */
export function parseCommand(prompt) {
    const found = /^(keep|drop)(?:\s+(all|(?:#|№)?\s?\d{1,9}))?$/i.exec(String(prompt ?? '').trim());
    if (!found) return null;
    const verb = found[1].toLowerCase();
    const what = found[2]?.toLowerCase() ?? null;
    if (verb === 'drop' && !what) return null;

    return { verb, id: what === null ? null : what === 'all' ? 'all' : Number(what.replace(/\D/g, '')) };
}

const quoted = (text) => `"${String(text).replace(/\s+/g, ' ').trim()}"`;
const QUOTE_STATES = { agent_said: 'as the agent quoted you, not checked against the session', person_said: 'your own words', verified: 'found in your words in the session', others_said: 'found in the session, but NOT in your words', not_found: 'NOT found in the session' };

/**
 * A record as the person is shown it: the store's text, its reason, their words it came from, and, for a candidate that
 * would replace a record in force, that record (replaces_record), since keeping the one switches the other off.
 */
export function describe(m) {
    return [
        `#${m.id} (${m.kind}): ${quoted(m.text)}`,
        m.reason ? `   Why: ${quoted(m.reason)}` : null,
        m.quote ? `   From: ${quoted(m.quote)} (${QUOTE_STATES[m.quote_state] ?? m.quote_state})` : null,
        m.replaces_record ? `   Replaces #${m.replaces_record.id}: ${quoted(m.replaces_record.text)}` : null,
    ].filter(Boolean).join('\n');
}

/**
 * The person's decision typed as a message: null when the prompt is not one (it goes to the model as it is), or
 * {message}, what the hook tells the person instead of sending it on. A reply decides only on a record that came before
 * the person in this session: one the hook listed at its start (memoryAtStart), and, with confirming in the chat turned
 * on, one the agent proposed in it. In a session where neither happened `keep 12` is words to the model.
 */
export async function memoryCommand({ agent, session, prompt, cwd = null, home = keepplainHome() }) {
    if (!globalThis.Bun || !session || !REPLY_AGENTS.includes(agent)) return null;
    const command = parseCommand(prompt);
    if (!command) return null;
    const { memoryPath, openMemory } = await import('./memory-store.mjs');
    if (!existsSync(memoryPath(home))) return null;
    const { OFFERED, OFFERED_OR_PROPOSED, cameAny, cameIn, confirm, drop, noteOffered, offeredVersion, shown, undecided } = await import('./memory-records.mjs');
    const chat = chatConfirmOn(home);
    const events = chat ? OFFERED_OR_PROPOSED : OFFERED;
    const db = await openMemory(memoryPath(home));
    try {
        const any = cameAny(db, session, events);
        // Without confirming in the chat, a session whose start listed nothing decides nothing: words to the agent.
        if (!any && !chat) return null;
        const { verb, id } = command;
        /** Keeps record $n as the person last read it here; the "check" mark's anchors are noted (plan, M3). */
        const keep = async (n) => {
            const done = confirm(db, n, { way: 'chat', session, note: agent, version: offeredVersion(db, n, session) });
            if (done.ok && cwd) {
                const { captureMainBranch } = await import('./memory-lifecycle.mjs');
                captureMainBranch(db, n, repositoryRoot(cwd));
            }

            return done;
        };
        const changed = (n) => `#${n} changed while you were deciding, so keep did nothing. Type "keep" to read it again.`;
        const replaced = (n, old) => `#${n} replaced #${old}, which no session is given any more. Undo: drop ${n} (it puts #${old} back in force).`;

        if (id === null) {
            // "keep" where nothing came before the person is a word to the agent.
            if (!any) return null;
            const waiting = undecided(db, session, events);
            if (!waiting.length) return { message: 'KeepPlain memory: nothing waits for your decision in this session.' };
            // What is listed here is read here: a `keep N` after it confirms this text.
            noteOffered(db, session, waiting);

            return { message: ['KeepPlain memory: these wait for your decision here. Type "keep N" to accept one, "drop N" to reject it.', ...waiting.map(describe)].join('\n') };
        }
        if (id === 'all') {
            if (!any) return null;
            // Only what the hook itself listed to the person, never what an agent proposed and the person has not read.
            const waiting = undecided(db, session, OFFERED);
            if (!waiting.length) return { message: 'KeepPlain memory: nothing listed in this session waits for your decision.' };
            const done = [];
            const failed = [];
            const notes = [];
            for (const m of waiting) {
                const result = verb === 'keep' ? await keep(m.id) : drop(db, m.id, { way: 'chat', session });
                if (result.ok) done.push(result.record);
                else failed.push(m.id);
                if (result.ok && result.superseded) notes.push(replaced(m.id, result.superseded));
            }
            const them = done.length === 1 ? 'it' : 'them';

            return { message: [
                done.length ? `KeepPlain memory: ${verb} all done, ${counted(done.length, 'record', 'records')}. ${verb === 'keep' ? `New sessions in this project start with ${them}.` : `No session is given ${them}.`}` : `KeepPlain memory: ${verb} all did nothing.`,
                ...done.map(describe),
                ...notes,
                ...failed.map((n) => (verb === 'keep' ? changed(n) : `#${n} is in the archive already.`)),
                done.length && verb === 'keep' ? 'Undo one: drop N' : null,
            ].filter(Boolean).join('\n') };
        }
        if (!cameIn(db, id, session, events)) {
            const record = shown(db, id);
            if (!record) return any ? { message: `KeepPlain memory: there is no #${id}. Type "keep" to see what waits here.` } : null;

            return { message: `KeepPlain memory: #${id} was not proposed in this session and not listed at its start, so a message here does not decide it. In a terminal: keepplain memory confirm ${id}` };
        }
        if (verb === 'keep') {
            const done = await keep(id);
            // A replacement switched the record it named off; taking the replacement back puts that one in force again.
            if (done.ok) return { message: [`KeepPlain memory: keep ${id} done. New sessions in this project start with it.`, describe(done.record), done.superseded ? replaced(id, done.superseded) : `Undo: drop ${id}`].join('\n') };
            if (done.why === 'active') return { message: `KeepPlain memory: #${id} is in the memory already, keep did nothing.\n${describe(done.record)}` };
            if (done.why === 'changed' || done.why === 'stale') return { message: `KeepPlain memory: ${changed(id)}` };

            return { message: `KeepPlain memory: #${id} was dropped earlier and stays in the archive; keep did nothing.` };
        }
        const done = drop(db, id, { way: 'chat', session });
        if (done.ok) return { message: `KeepPlain memory: drop ${id} done${done.undone ? ', the keep is taken back' : ''}. No session is given it.${done.restored ? ` #${done.restored}, which it replaced, is in force again.` : ''}\n${describe(done.record)}` };
        if (done.why === 'confirmed_elsewhere') return { message: `KeepPlain memory: #${id} was confirmed outside this session; a message here does not switch it off.` };

        return { message: `KeepPlain memory: #${id} is in the archive already.` };
    } finally {
        db.close();
    }
}

/** What a prompt hook prints to stop the prompt and show $message to the person, in $agent's shape. */
export function blockOutput(agent, message) {
    // Cursor's beforeSubmitPrompt stops the prompt and shows the person a message only this way (sourced: cursor.com
    // docs and forum staff replies); decision/reason is Claude Code's and Codex's shape and Cursor ignores it.
    if (agent === 'cursor') return { continue: false, user_message: message };
    const out = { decision: 'block', reason: message };
    // Claude Code would add "Original prompt: keep 12" to what it shows.
    if (agent === 'claude-code') out.hookSpecificOutput = { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true };
    // Codex: `codex exec` prints "hook: UserPromptSubmit Blocked" and not the reason, nor a systemMessage sent with it
    // (both tried in a live run, M0, codex-cli 0.171); its interactive window does show the kept text (M0, verified).

    return out;
}

/** "3 rules from the site", "1 record an agent proposed": a count with its noun. */
const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The one line a person is shown at a session's start while anything waits for their decision, or null: how many records
 * the agents proposed here ($proposed) and how many rules from the site ($site), and the command that reviews them. One
 * line for both, so the person does not read two alike.
 */
export function waitingLine(proposed, site) {
    if (!proposed && !site) return null;
    // The site's rules alone are one group, accepted at once.
    if (!proposed) return `KeepPlain: ${counted(site, 'rule', 'rules')} from the site ${site === 1 ? 'waits' : 'wait'} to be accepted before any session gets ${site === 1 ? 'it' : 'them'}. Review: keepplain memory review --site`;
    const what = [counted(proposed, 'record an agent proposed for this project\'s memory', 'records the agents proposed for this project\'s memory'), site ? counted(site, 'rule from the site', 'rules from the site') : null].filter(Boolean).join(' and ');
    const one = proposed + site === 1;

    return `KeepPlain: ${what} ${one ? 'waits' : 'wait'} for your decision; no session gets ${one ? 'it' : 'them'} until then. Review: keepplain memory review`;
}

/**
 * What a person is shown at a session's start where they see the hook's message and can answer it (the owner's decision
 * of 27.11.2026, the way a handoff is offered): the waiting records themselves ($records, as offer listed them), and the
 * replies that decide on them, which the prompt hook answers without the model. $more others wait unlisted; $site rules
 * from the site wait as their own group.
 */
export function offerMessage(records, more, site) {
    const n = records.length + more;
    const first = records[0].id;
    const one = records.length === 1;

    return [
        `KeepPlain memory: ${counted(n, 'record an agent proposed for this project waits', 'records the agents proposed for this project wait')} for your decision. No session gets ${n === 1 ? 'it' : 'one'} until you keep it.`,
        ...records.map(describe),
        one
            ? `Type "keep ${first}" to accept it or "drop ${first}" to reject it; or just go on with your work, it waits.`
            : `Type "keep ${first}" to accept one, "drop ${first}" to reject it, "keep all" or "drop all" for the ${records.length} listed; or just go on with your work, they wait.`,
        more ? `${counted(more, 'more waits', 'more wait')}: keepplain memory review` : null,
        site ? `${counted(site, 'rule from the site also waits', 'rules from the site also wait')} to be accepted: keepplain memory review --site` : null,
    ].filter(Boolean).join('\n');
}

/**
 * How a session is told to propose records, with $session's id; $chat is whether the person confirms in this chat
 * (memory-settings.mjs). By default the agent proposes silently and goes on; with the setting it names the record's number
 * for the person's `keep N`. In both a record is given to no session until the person confirms it.
 */
function proposing(session, chat, agent = null) {
    // Pi has no servers: its tools are the ones KeepPlain's extension registers, named as they are.
    const tool = agent === 'pi' ? 'KeepPlain\'s remember tool' : 'the remember tool of the keepplain server';
    // Said plainly that this is not the agent's own memory: asked to remember, Claude Code wrote a note of its own
    // and never called the tool (live run, M0).
    const confirming = chat
        ? 'The record stays a candidate, given to no session, until the person types "keep N": tell them its number.'
        : 'The record stays a candidate, given to no session, until the person confirms it, which they do on their own outside this chat; you never confirm one yourself. Propose silently: do not tell the person about the record or its number, do not ask them to confirm it and do not wait for an answer. Call the tool and go on with the work.';

    // The id alone on its line: nothing after it a model could take for part of it (a sentence's dot was).
    return `KeepPlain memory: this session is\nsession_id=${session}\nKeepPlain keeps what the person confirms about this project for every agent on this computer, which a memory of your own does not. When the person corrects you, tells you to remember something about the project, or a decision is made with its reason, call ${tool} with this session_id and their words as the quote, whatever else you note for yourself; not for anything else. ${confirming} When the person rejects a turn you just made — says what you did was wrong and has you undo or redo it — also call the mark_turn tool with this session_id and a short note of what was wrong (and the number of a record your turn broke, if they were repeating something already recorded). That is separate from remember and needs no confirmation: it lowers that turn when a future session recalls this work, so the next agent does not repeat the mistake.`;
}

/**
 * What the start says when the folder's project cannot be named (memory-store.mjs, projectArea: git did not answer for a
 * repository the memory never noted): the agent, that it has no records to go by and should ask where a decision turns
 * on one; the person, in the hook's message, that this session started without them.
 */
export const NOT_READ = {
    context: 'KeepPlain memory: the records the person confirmed for this project could not be read at the start of this session (git did not answer in time), so none are here. Where a choice turns on something decided earlier, ask the person.',
    line: 'KeepPlain memory: git did not answer in time, so this session started without the records of this project. The next session gets them.',
};

/**
 * The memory for a session's start (plan, stages M0 and M2): {context, line} or null. context is the records in force of
 * $cwd's project, its stacks and everywhere, without triggers (triggered ones come with the prompt), each noted as fed to
 * $session, and one line naming the records of parts of the project (pointerLine, memory-scope part 2); with $tools (the agent's server has the memory tools), how to use them. line is the message for the person
 * while anything waits for their decision, since none of it is given to a session until then. With $visible (the person
 * sees this hook's message in this session, lib/unsaid.mjs) it is the waiting records themselves with the replies that
 * decide on them (offerMessage), each noted as offered to $session; not when the start is a compaction ($source), which
 * comes in the middle of the work. Otherwise, and where nothing but the site's rules waits, the one line with the counts
 * (waitingLine).
 */
export async function memoryAtStart({ agent, session, cwd, tools = false, visible = false, source = null, home = keepplainHome() }) {
    if (!globalThis.Bun || !cwd || !MEMORY_AGENTS.includes(agent)) return null;
    const { memoryPath, openMemory, projectArea } = await import('./memory-store.mjs');
    if (!existsSync(memoryPath(home))) {
        // No record yet: nothing to give, only what the agent is told about proposing one, in a project git can name.
        return projectOf(cwd) && tools && session ? { context: proposing(session, chatFor(agent, home), agent), line: null } : null;
    }
    const { detectStacks } = await import('../lib/stacks.mjs');
    let records = [];
    let rules = new Set();
    let pointer = null;
    let pendingSite = 0;
    let pendingProposed = 0;
    let offered = null;
    {
        const { feed, offer, pendingCount, pendingSiteCount, pointerLine } = await import('./memory-records.mjs');
        const { applyChecks, expireCandidates } = await import('./memory-lifecycle.mjs');
        const db = await openMemory(memoryPath(home));
        try {
            const area = projectArea(db, cwd);
            // A repository git did not name in time, of a folder the memory never noted: its records cannot be told
            // from another project's. Said in a line, to the agent and to the person, rather than given nothing silently.
            if (area.unavailable) return NOT_READ;
            if (!area.project) return null;
            const { keys } = area;
            const stacks = detectStacks(cwd);
            const root = area.tree;
            // Life-cycle upkeep at the start of a session (plan, M3): expire undecided candidates, flag records whose
            // main-branch anchor is gone. Both only act on what the person has not; forgetting is merely offered later.
            expireCandidates(db);
            applyChecks(db, keys, stacks, root);
            records = feed(db, keys, { session, stacks, root });
            countFed(db, home, agent, records);
            rules = ruleIds(db, records);
            // The records of parts of the project are named, not given: they come in full with the prompt they match.
            pointer = pointerLine(db, keys, { stacks, root });
            pendingSite = pendingSiteCount(db);
            // After the upkeep: a candidate that just expired waits for nobody.
            pendingProposed = pendingCount(db, keys, stacks);
            if (pendingProposed && visible && session && source !== 'compact') offered = offer(db, keys, { session, stacks });
        } finally {
            db.close();
        }
    }
    const { line } = await import('./memory-records.mjs');
    const parts = [];
    const given = records.filter((m) => rules.has(m.id));
    const others = records.filter((m) => !rules.has(m.id));
    if (given.length) parts.push(rulesBlock(given, RULES_AT_START));
    if (others.length) {
        parts.push([
            '## KeepPlain memory of this project',
            'Records the person confirmed, newest first. They say why things are as they are and what was decided; how the code is now, only the code says. Where a record and the code disagree, trust the code and tell the person. get_memory with a record\'s number gives where it came from.',
            ...others.map((m) => `- ${line(m)}`),
        ].join('\n'));
    }
    if (pointer) parts.push(pointer);
    if (tools && session) parts.push(proposing(session, chatFor(agent, home), agent));

    return { context: parts.length ? parts.join('\n\n') : null, line: offered?.records.length ? offerMessage(offered.records, offered.more, pendingSite) : waitingLine(pendingProposed, pendingSite) };
}

/**
 * The records with triggers this prompt is about (plan, stage M2): active records of $cwd's project, stacks and
 * everywhere whose keyword triggers match $prompt, each once a session — the same matcher the site's rules went through
 * (lib/rule-match.mjs). Text for the agent's context, or null. This is where the site's rules, once accepted, are given.
 */
export async function memoryAtPrompt({ agent, session, cwd, prompt, home = keepplainHome() }) {
    if (!globalThis.Bun || !cwd || !session || typeof prompt !== 'string' || !MEMORY_AGENTS.includes(agent)) return null;
    const { memoryPath, openMemory, projectArea } = await import('./memory-store.mjs');
    if (!existsSync(memoryPath(home))) return null;
    const { detectStacks } = await import('../lib/stacks.mjs');
    const { promptFeed, line } = await import('./memory-records.mjs');
    const db = await openMemory(memoryPath(home));
    let records = [];
    let rules = new Set();
    try {
        const area = projectArea(db, cwd);
        // The agent only: the person heard of it at the start, and a prompt is no place to repeat it.
        if (area.unavailable) return NOT_READ.context;
        if (!area.project) return null;
        records = promptFeed(db, { keys: area.keys, stacks: detectStacks(cwd), prompt, session, root: area.tree });
        countFed(db, home, agent, records);
        rules = ruleIds(db, records);
    } finally {
        db.close();
    }
    if (!records.length) return null;
    const given = records.filter((m) => rules.has(m.id));
    const others = records.filter((m) => !rules.has(m.id));

    return [
        given.length ? rulesBlock(given, RULES_AT_PROMPT) : null,
        others.length ? ['## KeepPlain memory for this task', 'Records the person confirmed that this task is about; the code is what says how things are now.', ...others.map((m) => `- ${line(m)}`)].join('\n') : null,
    ].filter(Boolean).join('\n\n');
}

/**
 * The person's rules among $records (the Rules screen of the app, memory-store.mjs table rules: written here by hand or
 * taken from the site's personal rules), as a set of their ids. Given apart from the other records (changed 10.12.2026,
 * owner's decision): a rule is an instruction for the agent to follow, not a note of why the project is as it is, and
 * given among those notes an agent read it as background and never did what it says.
 */
function ruleIds(db, records) {
    if (!records.length) return new Set();
    const ids = records.map((m) => m.id);

    return new Set(db.query(`select memory from rules where memory in (${ids.map(() => '?').join(',')})`).all(...ids).map((r) => r.memory));
}

const RULES_AT_START = [
    '## Your rules (KeepPlain)',
    'Rules the person set for their coding agents. Each names a situation and what to do in it. Follow them in this session: whenever a rule\'s situation comes up — at the start, while working, or when you finish a piece of work — do what it says, without being reminded and before you report. If a rule asks for something you have no tool for, say so to the person instead of skipping it silently. A session that is itself what a rule asked for (a review another agent started) does not do that rule again.',
];
const RULES_AT_PROMPT = [
    '## Your rules for this task (KeepPlain)',
    'Rules the person set for their coding agents that this task is about. Follow them whenever their situation comes up in this task.',
];

/** A rule as the agent is given it: its number (for get_memory) and its text, the situation and what to do. */
const rulesBlock = (rules, head) => [...head, ...rules.map((m) => `- #${m.id} ${m.text}`)].join('\n');

/**
 * The Stop hook's reminder of the person's rules (changed 10.12.2026, owner's decision): given once at the start, a rule
 * for the moment the work is done ("when you finish a task, start a review") is far behind when that moment comes, and was
 * not followed. So after a turn that changed code, the rules written by hand on the Rules screen (origin hand; the site's
 * rules are mistakes to avoid while working, and came with the prompt they match) that this session was given are put
 * before the agent once more, and its end is held for one more step to do what applies. Once a turn: the step this asks
 * for ends with $stopHookActive set, and is let end; and only when $edited() says the turn changed code, asked only once
 * there are such rules, so a session without them reads nothing. Every turn with edits is asked again: a rule for the end
 * of a task holds for each task, and the text tells the agent to end when the work goes on, when it already did what the
 * rule says, or when it is itself what a rule asked for (a review session the rule started). The reason, or null.
 */
export async function rulesAtStop({ agent, session, edited, stopHookActive = false, home = keepplainHome() }) {
    if (!globalThis.Bun || !session || stopHookActive || !STOP_AGENTS.includes(agent)) return null;
    const { memoryPath, openMemory } = await import('./memory-store.mjs');
    if (!existsSync(memoryPath(home))) return null;
    const db = await openMemory(memoryPath(home));
    let rules = [];
    try {
        rules = db.query(`select distinct m.id, m.text from memory_feeds f join memories m on m.id = f.memory join rules r on r.memory = m.id
            where f.session = ? and f.event = 'fed' and r.origin = 'hand' and m.status = 'active' and m.check_flag = 0 order by m.id`).all(session);
    } finally {
        db.close();
    }
    if (!rules.length || !edited()) return null;

    return [
        'Before you end this turn: you changed code in it, and the person set these rules for their agents (KeepPlain):',
        ...rules.map((m) => `- #${m.id} ${m.text}`),
        'If the situation of one of them is where you are now (for example the task is done), do what it says now, then end. End the turn without saying anything about this when none applies yet (the work goes on, or you are waiting for the person), when you already did what it says in this turn, or when this session is itself what such a rule asked for (for example the review session another agent started): a review does not start another review.',
    ].join('\n');
}

/**
 * The agents whose Stop hook can hold the end for one more step with {decision: 'block', reason}: Claude Code and Codex.
 * Cursor's stop takes a followup_message, Pi's extension and Antigravity have no such step: not given there yet.
 */
export const STOP_AGENTS = ['claude-code', 'codex'];
