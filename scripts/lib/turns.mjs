// Generated from the site's resources/js/lib/transcriptTurns.ts by `npm run plugin:sync`. Do not edit here: change the site's
// file and sync again. test/generated.test.mjs checks this hash of everything below, so an edit here fails the tests.
// sha256:a7dffce8db7eb1ab290c688acc6851eaba0fca09ea1b4c0272ec246d84d82738

/**
 * The turns of a session, read in the browser for /transcript (docs/transcript-tool-brief.md): the page shows a session
 * file without an account, so nothing can be asked of the server before the person presses a button.
 *
 * The lines come slimmed (slimSession.ts) and checked (privacyScan.ts), as they would go to an import. This is the part
 * of App\Services\Import\TurnParser that makes turns of them (turnsFrom, spoken, dropFailedPatches, preferGitChanges,
 * mergeAdjacent), kept in its order so the page reads a session the way a Build's transcript will. What a Build needs
 * and a page for reading does not is left on the server: idle gaps cut out of the clock, estimated times, the effort
 * the model ran at, a fork's inherited history.
 *
 * Who wrote a turn with the role user (the contract with the plugin and the desktop app, which take this file and
 * transcriptHtml.ts as they are). A message in the person's role is the person's unless it is one of these, and then
 * the turn has origin (TurnOrigin) and its text is that message alone, without its tag, the line Claude Code puts
 * before it and the note it puts after it:
 *  - <cross-session-message> another session sent: origin {kind: 'session', name (from-name or name), id (from), session
 *    (from-session)}; also the first message of a session another one started ("Background (from the session that
 *    started this one):", origin {kind: 'session'} with no name or id, that label gone from the text);
 *  - <agent-message>, a subagent's report: {kind: 'subagent', id}, without the hand-back frame and the indent;
 *  - <side-sessions-event>, <ci-monitor-event> of the app: {kind: 'app', name: the tag};
 *  - <scheduled-task>: {kind: 'scheduled', name: the task's};
 *  - a button of the Claude app the person pressed (BUTTONS: the app sends its own words in their name, on a line with
 *    no field to tell it by, so it is told by its text alone, whole): {kind: 'app', name: 'button'}. Not on a line Claude
 *    Code says was typed (promptSource "typed": the terminal, where there are no buttons).
 * One line may carry several messages: a turn for each. Such a turn is never glued to another (mergeAdjacent). A line
 * marked isMeta is dropped as before unless it holds another session's message or a subagent's report. A line Claude
 * Code says the person typed (turnOrigin "human", promptSource "typed"; slimSession.ts keeps both) is the person's,
 * whatever it opens with. Absent origin: the person wrote it, as in every session before this rule.
 * What the person pasted (<pasted_content id>…</pasted_content id>) stays in their text, on lines of its own, without
 * the tags; pasted lists those lines. So it lists the answer of the agent a message replies to, as the Claude app writes
 * it before the person's words: the line "<!-- reply -->" ("<!-- reply 2 -->") and the lines opening with ">" right
 * after it (REPLY; not on a line said to be typed). The frame Codex Desktop puts around the person's words is not in
 * the text at all: a message that opens with "## My request:" ("## My request for Codex:"), or with one of its
 * headings ("# Files mentioned by the user", …) and has that line further on, is what follows the last such line
 * (unframed; not on a line Claude Code says the person wrote).
 * Only the person's prompts are prompts: isPrompt and transcriptStats in transcriptHtml.ts leave out every turn with an origin; isMessage is another session's message. Words of the person,
 * for whatever reads them as such (a memory of their corrections), are the text of user turns without origin, less the
 * pasted lines. App\Services\Import\TurnParser reads the same (tests/Fixtures/slim/claude-code-origins.*).
 *
 * The person stopping the agent ("[Request interrupted by user]", Codex's turn_aborted) is a turn of its own, flagged
 * interrupted, never glued to a prompt sent a moment before or after it (claude-code-stops.*). A program that keeps
 * every session asks transcriptTurns(text, { fewest: 1 }) and gets a session whose one prompt was never answered; a
 * page that shows a transcript keeps the default, two turns.
 *
 * A session sent with its subagents (slimSession.ts, SUBAGENTS: the contract) holds their heads and lines after its
 * own: transcriptTurns() reads the session's own turns only; an Agent call, or its result, carries sub (the subagent it
 * started) and a Workflow call's result run. sessionSubagents() reads the heads, each subagent with its own turns, read
 * by the same rules (its task and its lead's messages are turns of the user role, never the person's prompts).
 * TurnParser::subagents reads the same (claude-code-subagents.*).
 *
 * No imports: tests/js runs this file as it is.
 */
/** TurnParser::WRAPPERS: blocks the agents write into the person's messages. Not what the person typed. */
const WRAPPERS = 'system-reminder|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|bash-stdout|bash-stderr|user_instructions|environment_context|command-message|recommended_plugins|guardian_tool_descriptions|in-app-browser-context|external_codex_apps_open_page|image|skill|turn_aborted|fork-boilerplate';
const INTERRUPTED = '[Request interrupted by user]';
/**
 * TurnParser::ORIGIN_TAG: a block that is a message from someone else, when a message of the person's role opens with
 * it (once the WRAPPERS are out). The kinds of TurnOrigin, by tag.
 */
const ORIGIN_TAG = /^<(cross-session-message|agent-message|side-sessions-event|ci-monitor-event|scheduled-task)(\s[^<>]{0,2000})?>/;
const ORIGIN_KIND = {
    'cross-session-message': 'session',
    'agent-message': 'subagent',
    'side-sessions-event': 'app',
    'ci-monitor-event': 'app',
    'scheduled-task': 'scheduled',
};
/** The line Claude Code puts before such a block, and the notes it puts after the last one: not the message. */
const ORIGIN_LEAD = /^Another Claude session sent a message:[ \t\r\n]*/;
const ORIGIN_NOTES = ['This came from another Claude session', 'That "other Claude session"'];
/** What a subagent's report opens with before the report itself, whose every line the app indents by two spaces. */
const HAND_BACK = '[Subagent hand-back]';
/**
 * TurnParser::BUTTONS: what the Claude app sends in the person's name when they press a button of it ("Try again" under
 * a failed answer, "Commit" in the changes pane, a preview server that did not start). The whole message, to the letter.
 */
const BUTTONS = [
    /^Try again$/,
    /^Commit the working tree changes with a sensible message\.$/,
    /^The dev server failed to start with the following error:\n[\s\S]*\nFix, then call preview_start to start the server\.$/,
];
/** TurnParser::REPLY: the line the Claude app puts before the answer a message replies to, quoted on the lines after it. */
const REPLY = /^<!-- reply(?: \d+)? -->$/;
/** TurnParser::PASTE: text the person pasted into their message (the Claude app marks it so). */
const PASTE = /<pasted_content id="([\w-]{1,64})">/g;
/** Where a paste stands while the rest of the message is read: characters of the private use area, with its number. */
const HELD = /\uE000(\d+)\uE001/g;
/**
 * The first message of a session another one started (Claude's side sessions): no block, only its opening line says
 * whose it is, and that label is not the message.
 */
const BRIEF = /^(?:Background|Task) \(from the session that started this one\):/;
/** TurnParser::SESSION_COMMANDS: Claude Code's own commands run the session, not the agent. */
const SESSION_COMMANDS = new Set([
    'add-dir', 'agents', 'bashes', 'clear', 'compact', 'config', 'context', 'copy', 'cost', 'doctor', 'effort', 'exit', 'export',
    'fast', 'feedback', 'help', 'hooks', 'ide', 'login', 'logout', 'mcp', 'memory', 'model', 'output-style', 'permissions',
    'plugin', 'privacy-settings', 'release-notes', 'resume', 'rewind', 'skills', 'status', 'statusline', 'tasks', 'terminal-setup',
    'theme', 'todos', 'upgrade', 'usage', 'vim',
]);
const METADATA = new Set(['summary', 'session_meta', 'turn_context', 'state', 'file-history-snapshot', 'reasoning']);
const OPS = new Set(['add', 'update', 'delete', 'move']);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/**
 * Whose session file this is, from the shape of its lines as slimSession.ts tells them apart (slimKept): the same
 * checks, in the same order, on the file before it is slimmed. Null for anything else.
 */
export function detectAgent(text) {
    let seen = 0;
    for (const line of text.split(/\r?\n/)) {
        if (line.trim() === '')
            continue;
        if (++seen > 200)
            break;
        let d;
        try {
            d = JSON.parse(line);
        }
        catch {
            continue;
        }
        if (!isObject(d))
            continue;
        const type = d.type;
        if (isObject(d.payload) && typeof type === 'string')
            return 'Codex';
        if (typeof d.step_index === 'number' && typeof d.source === 'string' && typeof type === 'string' && /^[A-Z][A-Z_]*$/.test(type))
            return 'Antigravity';
        // Pi opens with a session line and links every line to its parent.
        if ((type === 'session' && typeof d.cwd === 'string' && 'version' in d) || (type === 'message' && isObject(d.message) && 'parentId' in d))
            return 'Pi';
        if (isObject(d.message) && type === undefined && (d.role === 'user' || d.role === 'assistant'))
            return 'Cursor';
        if (isObject(d.message) && (type === 'user' || type === 'assistant'))
            return 'Claude Code';
        if (type === undefined && ('tool_calls' in d || 'tool_call_id' in d))
            return 'Hermes Agent';
        if (Array.isArray(d.messages) && (typeof d.session_id === 'string' || typeof d.id === 'string'))
            return 'Hermes Agent';
    }
    return null;
}
/**
 * The turns of a slimmed session; null when the text is not a structured export, or holds fewer turns than `fewest`.
 * A page that shows a transcript asks for two (the default): a lone message is no conversation to read, and most often
 * not a session file at all. A program that keeps every session of its person passes { fewest: 1 }: a prompt the agent
 * never answered is still theirs, to be shown and found.
 */
export function transcriptTurns(text, options = {}) {
    const trimmed = text.trim();
    if (trimmed === '' || (trimmed[0] !== '{' && trimmed[0] !== '['))
        return null;
    const objects = decode(trimmed);
    if (!objects || !objects.length)
        return null;
    const turns = turnsOf(objects.filter((o) => isObject(o) && !isSubagentLine(o)));
    return turns.length > 0 && turns.length >= (options.fewest ?? 2) ? turns : null;
}
/** A line of a subagent's (its head, a workflow run's head, its conversation): not the session's own turns. */
function isSubagentLine(object) {
    return typeof object.sub === 'string' || ((object.type === 'subagent' || object.type === 'workflow') && typeof object.id === 'string' && !('message' in object));
}
function turnsOf(objects) {
    let turns = [];
    // The calls waiting for their answers as pairCalls pairs them: within a run of tool turns (transcriptBlocks: it ends
    // at a turn that is not a tool's, or where rewound changes), the call a result names, else the first still waiting.
    let waiting = [];
    let runRewound = false;
    for (const object of objects) {
        const rewound = Number.isInteger(object.rewound) && object.rewound > 0;
        for (const turn of turnsFrom(object)) {
            // A diff may start with a context line's space.
            turn.text = (turn.change ? turn.text.trimEnd() : turn.text.trim()).replaceAll('\u0000', '');
            if (turn.text === '') {
                // An answer with nothing to read is no turn; its call says so (no_output), or every answer after it
                // would be drawn under the call before its own.
                const call = turn.reply ? waiting.splice(answered(waiting, turn.of), 1)[0] : undefined;
                if (call && !call.flags.includes('no_output'))
                    call.flags.push('no_output');
                continue;
            }
            if (turn.role !== 'tool' || rewound !== runRewound)
                waiting = [];
            runRewound = rewound;
            if (turn.call)
                waiting.push(turn);
            else if (turn.reply)
                waiting.splice(answered(waiting, turn.of), 1);
            if (rewound)
                turn.rewound = true;
            turns.push(turn);
        }
    }
    return mergeAdjacent(preferGitChanges(dropFailedPatches(turns)));
}
/** The headings Codex opens a turn of the person's with, around their request (personRequest). */
const CODEX_FRAMES = ['# Context from my IDE setup', '# Files mentioned by the user', '# Files pasted by the user'];
/** The headings Codex puts the person's own words under, inside such a frame. */
const CODEX_REQUEST = ['## My request for Codex:', '## My request:'];
/**
 * What the person asked in a turn of theirs, without the frame their agent put around it (WorkMemory::personRequest, the
 * same rule, tests/Fixtures/slim/requests.json): Codex's IDE context and the files mentioned or pasted ("# Context from
 * my IDE setup", "# Files mentioned by the user", "# Files pasted by the user": the request is after the last "## My
 * request for Codex:" or "## My request:"; none: ''), its AGENTS.md instructions, the environment_context and
 * user_instructions blocks before it. The text as it is otherwise. Whether what is left asks anything (a word, a
 * picture, a client's own tag) is each caller's to judge.
 */
export function personRequest(text) {
    if (CODEX_FRAMES.some((frame) => text.startsWith(frame))) {
        const [at, heading] = CODEX_REQUEST.map((h) => [text.lastIndexOf(h), h]).reduce((a, b) => (b[0] > a[0] ? b : a));
        text = at < 0 ? '' : text.slice(at + heading.length);
    }
    // Codex writes its AGENTS.md instructions and environment right before the first prompt, merged into one turn: the
    // request is what follows them.
    if (text.startsWith('# AGENTS.md instructions')) {
        const at = text.indexOf('</INSTRUCTIONS>');
        text = at < 0 ? '' : text.slice(at + '</INSTRUCTIONS>'.length);
    }
    return text.replace(/^(?:\s*<(environment_context|user_instructions)>[\s\S]*?<\/\1>)+/u, '');
}
/** The head of a handoff brief the program writes (its buildBrief): "# Handoff from Claude Code". */
const BRIEF_HEAD = /^# Handoff from [^\n]+\n/;
/**
 * The person's task in a handoff brief the program wrote, as the session the brief started has it for its first prompt:
 * the text under its "## Task" heading ('' when the brief found no prompt in the session handed off); null when the
 * text is no brief.
 */
export function briefTask(text) {
    const s = text.replace(/\r\n/g, '\n');
    if (!BRIEF_HEAD.test(s))
        return null;
    const task = /\n## Task\n\n([\s\S]*?)(?:\n## |$)/.exec(s);
    return task && task[1].trim() !== '(no prompt found in the session)' ? task[1].trim() : '';
}
/** A line that is an HTML comment and nothing else: "<!-- reply 1 -->", the Claude app's mark of a reply to a quote. */
const REPLY_MARK = /^<!--[\s\S]*?-->$/;
/** A line that names files and nothing else: Claude Code's "@path", '@"a path with spaces"' for a file it attaches. */
const MENTIONS = /^(?:@(?:"[^"\n]+"|\S+)\s*)+$/;
/**
 * The lines of a prompt that are the person's words, trimmed, empty ones left out: without the frame (briefTask,
 * personRequest), nor a reply's mark and the quote right after it (its lines open with ">"), kept apart in `quote`
 * without the ">".
 */
function personLines(text) {
    const said = [];
    const quote = [];
    let quoted = false;
    for (const raw of (briefTask(text) ?? personRequest(text)).split('\n')) {
        const trimmed = raw.trim();
        if (REPLY_MARK.test(trimmed)) {
            quoted = true;
            continue;
        }
        if (quoted && trimmed.startsWith('>')) {
            const line = trimmed.replace(/^>\s*/, '');
            if (line)
                quote.push(line);
            continue;
        }
        quoted = false;
        if (trimmed)
            said.push(trimmed);
    }
    return { said, quote };
}
/** A line of the person's as a name has it, when it says something (promptTitle), else null. */
function saying(trimmed) {
    const line = trimmed.replace(/\[[^\]\n]*\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!line || line.startsWith('/') || !/\s/.test(line) || /^(https?:\/\/|www\.)\S+$/i.test(line) || MENTIONS.test(line))
        return null;
    return line;
}
/**
 * The first line of a prompt that says something, whole, or null (WorkMemory::promptTitle, the same rule,
 * tests/Fixtures/slim/prompt-lines.json). The person's words only (personLines): not Codex's frame, not a handoff
 * brief around its task, not the Claude app's reply mark and the quote after it. A line says something when it is more
 * than one word once what brackets hold is left out ("[image]", "[Pasted text #1]"), and is not a /command, a bare link
 * or files named alone ("@notes.md"). Spaces in it run together into one.
 */
export function promptTitle(text) {
    for (const line of personLines(text).said) {
        const said = saying(line);
        if (said)
            return said;
    }
    return null;
}
/**
 * What a prompt is about in one line, whole (each caller cuts it): the line that says something (promptTitle); in a
 * prompt where none does, the first line of the person's words ("ok", "/compact", "@plan.md"), else the first line of
 * the quote it replies to; '' for a prompt with neither. The label of a prompt in the viewer's list of them and the
 * session's title from its first prompt (transcriptHtml.ts, a copy there, since that file stands alone in the desktop
 * app), a draft's name before it has a title (SessionParts::firstPrompt through WorkMemory::promptLine), and the
 * program's labels and names of prompts and sessions. A message from another session is not a prompt: its first line
 * is its label.
 */
export function promptLine(text) {
    const { said, quote } = personLines(text);
    for (const line of said) {
        const named = saying(line);
        if (named)
            return named;
    }
    return (said[0] ?? quote[0] ?? '').replace(/\s+/g, ' ');
}
/** Which of the waiting calls a result answers: the one its `of` names, else the first (pairCalls). */
function answered(waiting, of) {
    const named = of === undefined ? -1 : waiting.findIndex((c) => c.id === of);
    return named >= 0 ? named : 0;
}
/**
 * Which call each result answers, as every view pairs them (transcriptHtml.ts toolItems, a copy there, since that file
 * stands alone in the desktop app; SessionTools::runs through TurnParser::pairCalls; the program's sessions.calls and
 * its handoff brief): within a run of tool turns (transcriptBlocks: it ends at a turn that is not a tool's, or where
 * rewound changes), a result whose `of` names a call still waiting answers that call; a result without `of`, or naming
 * none waiting, answers the first call still waiting — the order the file wrote them in, so files without ids, and
 * agents that have none, pair as they always did. A call flagged no_output waits for none (turnsOf). Claude Code writes
 * the results of calls made together in the order they finished, so a quick Read made second is often answered first.
 * Returns, for the index of each result that has a call, the index of that call.
 */
export function pairCalls(turns) {
    const pairs = new Map();
    let waiting = [];
    for (let i = 0; i < turns.length; i++) {
        const turn = turns[i];
        if (turn.role !== 'tool' || (i > 0 && turns[i - 1].role === 'tool' && !!turns[i - 1].rewound !== !!turn.rewound))
            waiting = [];
        if (turn.role !== 'tool')
            continue;
        if (turn.call) {
            if (!turn.flags.includes('no_output'))
                waiting.push(i);
        }
        else if (turn.reply && waiting.length) {
            pairs.set(i, waiting.splice(answered(waiting.map((w) => turns[w]), turn.of), 1)[0]);
        }
    }
    return pairs;
}
const STATUSES = new Set(['done', 'failed', 'stopped', 'running', 'no_report']);
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const idOf = (v) => (typeof v === 'string' && ID.test(v) ? v : null);
const textOf = (v, max) => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null);
const idOfCall = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(v) ? v : null);
/** A call's id as slimSession.ts callId keeps it; undefined for anything else. */
const callIdOf = (v) => (typeof v === 'string' && /^[\x21-\x7E]{1,200}$/.test(v) ? v : undefined);
const countOf = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
/**
 * The session's subagents and workflow runs (TurnParser::subagents, the same rule): the heads in their order, each with
 * its conversation's turns. A subagent's turns are read like the session's: its first message, the task, is a turn of
 * the user role, and so is whatever its lead sent it later; none of them is the person's.
 */
export function sessionSubagents(text) {
    const none = { subagents: [], workflows: [] };
    const trimmed = text.trim();
    if (trimmed === '' || trimmed[0] !== '{')
        return none;
    const objects = decode(trimmed);
    if (!objects)
        return none;
    const subagents = [];
    const workflows = [];
    const lines = new Map();
    for (const o of objects) {
        if (!isObject(o))
            continue;
        const sub = idOf(o.sub);
        if (sub) {
            if (!lines.has(sub))
                lines.set(sub, []);
            lines.get(sub).push(o);
            continue;
        }
        if (!isSubagentLine(o))
            continue;
        const id = idOf(o.id);
        if (!id)
            continue;
        const status = (STATUSES.has(o.status) ? o.status : 'no_report');
        // Once each: a head sent twice is the first.
        if (o.type === 'workflow' ? workflows.some((w) => w.id === id) : subagents.some((s) => s.id === id))
            continue;
        if (o.type === 'workflow') {
            workflows.push({ id, name: textOf(o.name, 300), summary: textOf(o.summary, 300), started: time(o.started), status });
            continue;
        }
        const stats = isObject(o.stats) ? o.stats : {};
        const omitted = isObject(o.omitted) ? { reason: textOf(o.omitted.reason, 32) ?? 'limit', bytes: countOf(o.omitted.bytes) } : null;
        subagents.push({
            id,
            parent: idOf(o.parent),
            run: idOf(o.run),
            label: textOf(o.label, 120),
            phase: textOf(o.phase, 80),
            description: textOf(o.description, 200) ?? '',
            agentType: textOf(o.agent_type, 64),
            model: textOf(o.model, 64),
            background: typeof o.background === 'boolean' ? o.background : null,
            started: time(o.started),
            ended: time(o.ended),
            status,
            ...(status === 'stopped' && time(o.stopped) !== null ? { stopped: { at: time(o.stopped), prompt: null } } : {}),
            task: textOf(o.task, 2000),
            report: textOf(o.report, 4000),
            stats: { calls: countOf(stats.calls), files: countOf(stats.files), lines: countOf(stats.lines) },
            usage: isObject(o.usage) ? o.usage : null,
            omitted,
            ...(isObject(o.fork) && idOfCall(o.fork.call) ? { fork: { call: idOfCall(o.fork.call), copied: countOf(o.fork.copied) } } : {}),
            turns: [],
        });
    }
    for (const subagent of subagents) {
        // Lines without the mark: the same reading as the session's own.
        const own = (lines.get(subagent.id) ?? []).map(({ sub: _sub, ...line }) => line);
        subagent.turns = own.length ? turnsOf(own) : [];
    }
    return { subagents, workflows };
}
/**
 * How many turns a subagent's conversation has, as its block says ("12 turns"): what it was told and what it said; its
 * tool calls and their results (its hand-back among them) are not turns. The program counts it over a subagent's whole
 * conversation when it indexes it and gives it in the head, for a view that reads the conversation later
 * (SubagentView.turnCount). transcriptHtml.ts counts the same when it has the turns and no turnCount.
 */
export function subagentTurnCount(turns) {
    return turns.filter((t) => t.role !== 'tool').length;
}
const HAND_BACK_CALL = 'SubagentHandback';
const SPAWN_CALLS = new Set(['Agent', 'Task']);
/**
 * What each run of tool turns starts, as transcriptHtml.ts draws it (renderTools, spawnPlaces — a copy there, since that
 * file stands alone in the desktop app): a subagent's block goes at the Agent or Task call that names it or whose answer
 * does, a workflow run's at the Workflow call whose answer names it (spawnPlaces pairs them by kind). The sender names a
 * run on the first answer in the session that gives its id only (slimSession.ts) — the call that started it, or the one
 * that resumed it (input resumeFromRunId) in a session where it did not start, drawn "resumed".
 */
function spawnedIn(turns, subs, runs) {
    for (let i = 0; i < turns.length; i++) {
        if (turns[i].role !== 'tool')
            continue;
        let end = i;
        while (end + 1 < turns.length && turns[end + 1].role === 'tool' && !!turns[end + 1].rewound === !!turns[i].rewound)
            end++;
        for (const spawn of spawnPlaces(turns.slice(i, end + 1)).values()) {
            if (spawn.sub)
                subs.add(spawn.sub);
            if (spawn.run)
                runs.add(spawn.run);
        }
        i = end;
    }
}
/**
 * In one run of tool turns, which call starts what (transcriptHtml.ts draws by a copy of this). Answers carry no call's
 * id once slimmed, and a call may have no answer at all (a ToolSearch's), so an answer is not paired with "the next call
 * waiting" here: by its kind instead. A subagent named on its Agent or Task call is placed there. An answer naming a
 * subagent no call names goes to the earliest Agent or Task call before it not yet given one and naming none; an
 * answer naming a run, to the earliest Workflow call before it not yet given one whose input does not name the run but
 * to resume it (the sender names a run on the first answer that gives its id only; a call about a run, its status,
 * names it in its input).
 */
export function spawnPlaces(turns) {
    const places = new Map();
    const named = new Set();
    for (const t of turns) {
        if (t.call && t.sub && SPAWN_CALLS.has(t.call) && !named.has(t.sub)) {
            places.set(t, { sub: t.sub });
            named.add(t.sub);
        }
    }
    turns.forEach((t, j) => {
        if (!t.reply || t.commit || t.call)
            return;
        if (t.sub && !named.has(t.sub)) {
            const call = turns.slice(0, j).find((c) => c.call && SPAWN_CALLS.has(c.call) && !c.sub && !places.has(c));
            if (call) {
                places.set(call, { sub: t.sub });
                named.add(t.sub);
            }
        }
        else if (t.run && !named.has(`run:${t.run}`)) {
            const resumes = (c) => c.text.includes(`"resumeFromRunId":"${t.run}"`);
            const call = turns.slice(0, j).find((c) => c.call === 'Workflow' && !places.has(c) && (!c.text.includes(t.run) || resumes(c)));
            if (call) {
                places.set(call, resumes(call) ? { run: t.run, resumed: true } : { run: t.run });
                named.add(`run:${t.run}`);
            }
        }
    });
    return places;
}
/**
 * The subagents and workflow runs no call starts, so no block of theirs is drawn where it was called: a session written
 * before Claude Code said which call started which, a call in a part of the chain not sent, a nested one whose call is
 * not in its parent's conversation (that conversation was left out by the limit). Over the session's turns and every
 * subagent's (their hand-back aside); a workflow's agents go with their run. They are drawn after the session's last
 * turn (transcriptHtml.ts renderUnplacedSubagents). The program decides this over all of a session's turns when it
 * indexes it and marks the heads; a view that reads in parts draws the list it is given.
 */
export function unplacedSubagents(turns, subagents) {
    const subs = new Set();
    const runs = new Set();
    spawnedIn(turns, subs, runs);
    for (const s of subagents)
        spawnedIn(s.turns.filter((t, i, all) => t.call !== HAND_BACK_CALL && !(t.reply && all[i - 1]?.call === HAND_BACK_CALL)), subs, runs);
    return {
        subagents: subagents.filter((s) => !s.run && !subs.has(s.id)).map((s) => s.id),
        runs: [...new Set(subagents.filter((s) => s.run && !runs.has(s.run)).map((s) => s.run))],
    };
}
/** TurnParser::decode: one JSON document (a chat array, a Hermes session), or JSON lines. */
function decode(text) {
    try {
        const d = JSON.parse(text);
        if (Array.isArray(d))
            return d;
        if (isObject(d)) {
            const list = d.messages ?? d.conversation ?? d.items;
            return Array.isArray(list) ? list : [d];
        }
    }
    catch {
        // JSON lines fail here after their first line.
    }
    const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
    const objects = [];
    for (const line of lines) {
        try {
            const d = JSON.parse(line);
            if (d && typeof d === 'object')
                objects.push(d);
        }
        catch {
            // counted as a line that is not JSON
        }
    }
    // Mostly JSON lines, or it is not a JSONL export.
    return objects.length >= Math.max(2, Math.floor(lines.length * 0.8)) ? objects : null;
}
function turnsFrom(object) {
    // Written by Claude Code in the person's name: skill bodies, "Caveat: …" notes. Of these only a message from another
    // session and a subagent's report stay, as theirs.
    if (object.isMeta === true)
        return lineTurns(object).filter((t) => t.origin?.kind === 'session' || t.origin?.kind === 'subagent');
    return lineTurns(object);
}
function lineTurns(object) {
    // Added by the plugin from its git snapshots, not written by the agent.
    if (object.type === 'git-changes')
        return gitTurns(object);
    // The session's folders: not a turn.
    if (object.type === 'folders')
        return [];
    const wrapped = isObject(object.payload);
    const payload = wrapped ? object.payload : object; // Codex rollout wraps items in payload
    const message = isObject(payload.message) ? payload.message : payload; // Claude Code wraps them in message
    const type = str(wrapped ? (payload.type ?? object.type) : object.type);
    // Codex event_msg lines repeat what response_item lines carry, except the person stopping a turn.
    if (object.type === 'event_msg') {
        return type === 'turn_aborted' && payload.reason === 'interrupted' ? [{ role: 'user', text: INTERRUPTED, at: time(object.timestamp), flags: ['interrupted'] }] : [];
    }
    if (type !== null && METADATA.has(type))
        return [];
    const who = role(str(message.role) ?? str(payload.role) ?? str(object.role) ?? type);
    if (!who)
        return [];
    const at = time(object.timestamp ?? payload.timestamp ?? object.ts ?? object.created_at);
    const content = message.content ?? payload.content ?? object.text ?? payload.output ?? null;
    if (type === 'function_call' || type === 'custom_tool_call') {
        const name = toolName(payload.name);
        const changes = Array.isArray(payload.changes) ? payload.changes : [];
        const id = callIdOf(payload.call_id);
        return [
            { role: 'tool', text: `${name} ${stringify(payload.arguments ?? payload.input ?? '')}`, at, flags: [], call: name, ...(id ? { id } : {}) },
            ...changes.map((c) => changeTurn(c, at, true)).filter((t) => t !== null),
        ];
    }
    if (type === 'function_call_output' || type === 'custom_tool_call_output') {
        // Slimmed files carry exit_code next to the cut output; a shell call's answer kept as JSON has it inside.
        const shell = shellAnswer(payload.output);
        const code = payload.exit_code ?? shell?.code;
        const of = callIdOf(payload.call_id);
        return [{ role: 'tool', text: shell ? shell.output : stringify(payload.output ?? ''), at, flags: typeof code === 'number' && code !== 0 ? ['tool_error'] : [], reply: true, ...(of ? { of } : {}) }];
    }
    // OpenAI chat messages that did not go through slimming: the calls ride on the assistant's message, each answered
    // by a role "tool" message.
    if (who === 'tool' && 'tool_call_id' in message) {
        const of = callIdOf(message.tool_call_id);
        return [{ role: 'tool', text: stringify(content ?? ''), at, flags: [], reply: true, ...(of ? { of } : {}) }];
    }
    const calls = [];
    let toolCalls = message.tool_calls;
    if (typeof toolCalls === 'string') {
        try {
            toolCalls = JSON.parse(toolCalls);
        }
        catch {
            toolCalls = null;
        }
    }
    for (const call of Array.isArray(toolCalls) ? toolCalls : []) {
        const fn = isObject(call) && isObject(call.function) ? call.function : call;
        if (!isObject(fn))
            continue;
        const name = toolName(fn.name);
        const id = callIdOf(call.id);
        calls.push({ role: 'tool', text: `${name} ${stringify(fn.arguments ?? '')}`, at, flags: [], call: name, ...(id ? { id } : {}) });
    }
    if (typeof content === 'string')
        return [...spoken(who, content, object).map(({ text: words, ...rest }) => ({ role: who, text: words, at, ...rest })), ...calls];
    if (!Array.isArray(content))
        return calls;
    // Content blocks: text goes to the speaker, tool use and results become tool turns.
    const turns = [];
    let text = '';
    for (const block of content) {
        if (typeof block === 'string') {
            text += `${block}\n`;
            continue;
        }
        if (!isObject(block))
            continue;
        const blockType = block.type ?? 'text';
        if (blockType === 'text' || blockType === 'input_text' || blockType === 'output_text') {
            text += `${typeof block.text === 'string' ? block.text : ''}\n`;
        }
        else if (blockType === 'tool_use' || blockType === 'toolCall') {
            const name = toolName(block.name);
            const sub = idOf(block.agent);
            const id = callIdOf(block.id);
            turns.push({ role: 'tool', text: `${name} ${stringify(block.input ?? block.arguments ?? '')}`, at, flags: [], call: name, ...(id ? { id } : {}), ...(sub ? { sub } : {}) });
            // A call that carries the changes it makes (Cursor's transcript has no results to put them on).
            const callChanges = Array.isArray(block.changes) ? block.changes : 'change' in block ? [block.change] : [];
            for (const c of callChanges) {
                const turn = changeTurn(c, at);
                if (turn)
                    turns.push(turn);
            }
        }
        else if (blockType === 'tool_result') {
            // An edit's result only says "updated successfully": the change it made is what the turn shows.
            const changes = (Array.isArray(block.changes) ? block.changes : [block.change]).map((c) => changeTurn(c, at)).filter((t) => t !== null);
            const of = callIdOf(block.tool_use_id);
            if (changes.length) {
                turns.push({ ...changes[0], reply: true, ...(of ? { of } : {}) }, ...changes.slice(1));
            }
            else {
                const sub = idOf(block.agent);
                const run = idOf(block.run);
                turns.push({ role: 'tool', text: stringify(block.content ?? ''), at, flags: block.is_error === true ? ['tool_error'] : [], reply: true, ...(of ? { of } : {}), ...(sub ? { sub } : {}), ...(run ? { run } : {}) });
            }
        }
    }
    // Claude Code sends tool results as "user" messages; those are tool turns, not the person typing.
    if (text.trim() !== '')
        turns.unshift(...spoken(who, text, object).map(({ text: words, ...rest }) => ({ role: who, text: words, at, ...rest })));
    return [...turns, ...calls];
}
/**
 * What a speaker said, and its flags: for the person, without the blocks the agents add to their messages. A message
 * in the person's role may carry other speakers' messages instead (origins): a turn for each of them.
 */
function spoken(who, input, line) {
    if (who !== 'user')
        return [{ text: input, flags: [] }];
    // What the person pasted is not read for blocks: it waits aside until the rest is read.
    const pastes = [];
    let text = replaceBlocks(holdPastes(input, pastes), new RegExp(`<(${WRAPPERS})(?:\\s[^>]{0,2000})?>`, 'g'), () => '');
    // A line Claude Code says the person typed is theirs, whatever it opens with: they may have written such a block.
    const human = line.turnOrigin === 'human' || line.promptSource === 'typed';
    const others = human ? null : origins(text);
    if (others)
        return others.map(({ origin, body }) => ({ text: body.replace(HELD, (_, n) => pastes[Number(n)]?.raw ?? ''), flags: [], origin }));
    // A button of the app, pressed: the app's words, not the person's.
    const button = line.promptSource === 'typed' ? '' : text.trim();
    if (button !== '' && BUTTONS.some((b) => b.test(button)))
        return [{ text: button, flags: [], origin: { kind: 'app', name: 'button' } }];
    // A slash command reads as it was typed: "/review the order scope".
    const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text);
    if (name) {
        if (SESSION_COMMANDS.has(name[1].trim().replace(/^\/+/, '')))
            return [{ text: '', flags: [] }];
        const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
        text = `${name[1]} ${args?.[1] ?? ''}`;
    }
    text = replaceBlocks(text, /<(bash-input)>/g, (body) => `! ${body}`).trim();
    if (!human)
        text = unframed(text);
    const pasted = [];
    if (pastes.length)
        text = putPastesBack(text, pastes, pasted);
    if (line.promptSource !== 'typed')
        quoted(text, pasted);
    return [{ text, flags: /^\[Request interrupted by user[^\]]*\]$/.test(text) ? ['interrupted'] : [], ...(pasted.length ? { pasted } : {}) }];
}
/**
 * TurnParser::unframed: the person's words out of the frame Codex Desktop puts around them: after "## My request:" when
 * the message opens with it (the browser's state before it is a block, gone by now), or after the last such line when it
 * opens with a heading of the frame. A frame with no such line stays as it is.
 */
function unframed(text) {
    const opens = CODEX_REQUEST.find((h) => text.startsWith(h));
    if (opens)
        return text.slice(opens.length).trim();
    if (!CODEX_FRAMES.some((frame) => text.startsWith(frame)))
        return text;
    const [at, heading] = CODEX_REQUEST.map((h) => [text.lastIndexOf(h), h]).reduce((a, b) => (b[0] > a[0] ? b : a));
    return at < 0 ? text : text.slice(at + heading.length).trim();
}
/**
 * TurnParser::quoted: the answer a message replies to (REPLY and the lines opening with ">" right after it), added to
 * pasted, kept in the order of the text. Not looked for inside a paste.
 */
function quoted(text, pasted) {
    if (!text.includes('<!-- reply'))
        return;
    const lines = text.split('\n');
    const inPaste = (i) => pasted.some(([from, to]) => i >= from && i < to);
    let found = false;
    for (let i = 0; i < lines.length; i++) {
        if (inPaste(i) || !REPLY.test(lines[i].trim()))
            continue;
        let end = i + 1;
        while (end < lines.length && !inPaste(end) && lines[end].startsWith('>'))
            end++;
        if (end === i + 1)
            continue;
        pasted.push([i, end]);
        found = true;
        i = end - 1;
    }
    if (found)
        pasted.sort((a, b) => a[0] - b[0]);
}
/**
 * TurnParser::holdPastes: each <pasted_content id="…">…</pasted_content id="…"> (the closing tag names the same id) as
 * a mark of where it stood, its inside kept in pastes without the blank lines around it. Read like replaceBlocks: an
 * opening tag whose closing one is not ahead stays as text, and that closing tag is not looked for again.
 */
function holdPastes(input, pastes) {
    if (!input.includes('<pasted_content id="'))
        return input;
    const missing = new Set();
    let out = '';
    let from = 0;
    PASTE.lastIndex = 0;
    for (let m = PASTE.exec(input); m; m = PASTE.exec(input)) {
        const close = `</pasted_content id="${m[1]}">`;
        const end = missing.has(close) ? -1 : input.indexOf(close, PASTE.lastIndex);
        if (end === -1) {
            missing.add(close);
            continue;
        }
        const body = input.slice(PASTE.lastIndex, end).replace(/^(?:[ \t]*\r?\n)+/, '').replace(/[ \t\r\n]+$/, '');
        out += `${input.slice(from, m.index)}\uE000${pastes.push({ body, raw: input.slice(m.index, end + close.length) }) - 1}\uE001`;
        from = PASTE.lastIndex = end + close.length;
    }
    return out + input.slice(from);
}
/** TurnParser::putPastesBack: the pastes where they stood, each on lines of its own, and those lines in pasted. */
function putPastesBack(text, pastes, pasted) {
    let out = '';
    let from = 0;
    for (const m of text.matchAll(HELD)) {
        out += text.slice(from, m.index);
        from = m.index + m[0].length;
        const body = pastes[Number(m[1])]?.body ?? '';
        if (body === '')
            continue;
        if (out !== '' && !out.endsWith('\n'))
            out += '\n';
        const start = out.split('\n').length - 1;
        out += body;
        pasted.push([start, start + body.split('\n').length]);
        if (from < text.length && text[from] !== '\n')
            out += '\n';
    }
    return out + text.slice(from);
}
/**
 * TurnParser::origins: the messages of other speakers a message in the person's role is, when it is nothing else (once
 * the WRAPPERS are out): Claude Code's line before them and its notes after the last one aside. Null when it is not.
 */
function origins(text) {
    let rest = text.replace(/^[ \t\r\n]+/, '').replace(ORIGIN_LEAD, '');
    const brief = BRIEF.exec(rest);
    if (brief)
        return [{ origin: { kind: 'session' }, body: rest.slice(brief[0].length).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '') }];
    const found = [];
    for (let m = ORIGIN_TAG.exec(rest); m; m = ORIGIN_TAG.exec(rest)) {
        const close = `</${m[1]}>`;
        const end = rest.indexOf(close, m[0].length);
        if (end === -1)
            return null;
        found.push({ origin: originOf(m[1], m[2] ?? ''), body: originBody(m[1], rest.slice(m[0].length, end)) });
        rest = rest.slice(end + close.length).replace(/^[ \t\r\n]+/, '');
    }
    return found.length && (rest === '' || ORIGIN_NOTES.some((note) => rest.startsWith(note))) ? found : null;
}
function originOf(tag, attributes) {
    const attrs = new Map();
    for (const [, key, value] of attributes.matchAll(/([\w-]+)="([^"]*)"/g))
        if (!attrs.has(key) && value !== '')
            attrs.set(key, value);
    const kind = ORIGIN_KIND[tag];
    // A session's title: from-name, or name in the tag's other form.
    const name = kind === 'session' ? (attrs.get('from-name') ?? attrs.get('name')) : kind === 'scheduled' ? attrs.get('name') : kind === 'app' ? tag : undefined;
    const id = kind === 'session' || kind === 'subagent' ? attrs.get('from') : undefined;
    const session = kind === 'session' ? attrs.get('from-session') : undefined;
    return { kind, ...(name !== undefined ? { name } : {}), ...(id !== undefined ? { id } : {}), ...(session !== undefined ? { session } : {}) };
}
/** A subagent's report without the frame the app puts around it: its opening line, and the two spaces before each line. */
function originBody(tag, inside) {
    let body = inside.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
    if (tag !== 'agent-message' || !body.startsWith(HAND_BACK))
        return body;
    body = body.includes('\n') ? body.slice(body.indexOf('\n') + 1) : '';
    const lines = body.split('\n');
    if (lines.every((l) => l.startsWith('  ') || /^[ \t\r]*$/.test(l)))
        body = lines.map((l) => (l.startsWith('  ') ? l.slice(2) : '')).join('\n');
    return body.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
}
function role(raw) {
    switch ((raw ?? '').toLowerCase()) {
        case 'user':
        case 'human':
        case 'you':
            return 'user';
        case 'assistant':
        case 'ai':
        case 'model':
        case 'agent':
        case 'claude':
        case 'bot':
            return 'assistant';
        case 'tool':
        case 'function':
        case 'tool_result':
        case 'toolresult':
        case 'function_call':
        case 'function_call_output':
        case 'custom_tool_call':
        case 'custom_tool_call_output':
            return 'tool';
        default:
            return null;
    }
}
function str(value) {
    return typeof value === 'string' ? value : null;
}
function toolName(name) {
    return typeof name === 'string' && name !== '' ? name.slice(0, 64) : 'tool';
}
function time(value) {
    if (!value)
        return null;
    const numeric = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : null;
    // Seconds or milliseconds since the epoch (Hermes keeps seconds).
    const at = numeric !== null ? (numeric > 1e12 ? numeric : numeric * 1000) : typeof value === 'string' ? Date.parse(value) : NaN;
    // Within what a Date can hold: a time past it cannot be written out.
    return Number.isFinite(at) && Math.abs(at) <= 8.64e15 ? at : null;
}
/**
 * Every block an opening tag starts and its closing tag ends, replaced. Not one regular expression: with thousands of
 * tags left open, a lazy match looks to the end of the text for each of them. Here a name with no closing tag ahead
 * is looked for once.
 */
function replaceBlocks(input, open, replace) {
    const unclosed = new Set();
    let out = '';
    let from = 0;
    open.lastIndex = 0;
    for (let m = open.exec(input); m; m = open.exec(input)) {
        if (unclosed.has(m[1]))
            continue;
        const close = `</${m[1]}>`;
        const end = input.indexOf(close, open.lastIndex);
        if (end === -1) {
            unclosed.add(m[1]);
            continue;
        }
        out += input.slice(from, m.index) + replace(input.slice(open.lastIndex, end));
        from = open.lastIndex = end + close.length;
    }
    return out + input.slice(from);
}
/**
 * TurnParser::shellAnswer: a Codex shell call's answer as its older rollouts keep it, a JSON text
 * {"output": "<what the command printed>", "metadata": {"exit_code": n, "duration_seconds": s}}: what the command printed,
 * and its exit code. Null for anything else (newer rollouts' "Exit code: …\nOutput:\n…" text, another tool's JSON, a
 * wrapper the slimming cut short), which is read as it is.
 */
function shellAnswer(output) {
    if (typeof output !== 'string' || !output.trimStart().startsWith('{'))
        return null;
    let parsed;
    try {
        parsed = JSON.parse(output);
    }
    catch {
        return null;
    }
    if (!isObject(parsed) || typeof parsed.output !== 'string' || !isObject(parsed.metadata) || Object.keys(parsed).some((k) => k !== 'output' && k !== 'metadata'))
        return null;
    const code = parsed.metadata.exit_code;
    return { output: parsed.output, code: typeof code === 'number' ? code : null };
}
function stringify(value) {
    if (typeof value === 'string')
        return value;
    if (Array.isArray(value)) {
        return value.map((v) => (!isObject(v) ? String(v) : v.type === 'image' || v.type === 'input_image' ? '[image]' : typeof v.text === 'string' ? v.text : JSON.stringify(v))).join('\n');
    }
    return JSON.stringify(value ?? '');
}
/** TurnParser::changeNote: what a change turn says when it has no diff to show. */
function changeNote(change) {
    const path = change.root ? `${change.root}/${change.path}` : change.path;
    if (change.withheld === 'sensitive')
        return `${path}: content not shown, the file may hold secrets`;
    if (change.withheld === 'generated')
        return `${path}: generated file, content not shown`;
    if (change.withheld === 'limit')
        return `${path}: content not kept, the session changed too much code`;
    return `${path}: ${change.op === 'delete' ? 'deleted' : change.op}`;
}
/**
 * The tool turn for one changed file. The lines were slimmed here a moment ago, so a key or a lock file already comes
 * withheld (slimSession.ts, withheldReason); the server checks again because its clients may not have.
 */
function changeTurn(change, at, pending = false) {
    if (!isObject(change) || typeof change.path !== 'string' || typeof change.op !== 'string' || !OPS.has(change.op))
        return null;
    const withheld = change.withheld === 'sensitive' || change.withheld === 'generated' || change.withheld === 'limit' ? change.withheld : undefined;
    const meta = {
        path: change.path.slice(0, 400),
        ...(typeof change.root === 'string' && change.root !== '' ? { root: change.root.slice(0, 80) } : {}),
        ...(typeof change.from === 'string' ? { from: change.from.slice(0, 400) } : {}),
        op: change.op,
        additions: Math.max(0, Math.trunc(Number(change.additions) || 0)),
        deletions: Math.max(0, Math.trunc(Number(change.deletions) || 0)),
        ...(change.outside === true ? { outside: true } : {}),
        // Read from the call, not from what the tool reported (slimSession.ts callChange, a subagent's edit).
        ...(change.basis === 'call' ? { basis: 'call' } : {}),
        ...(change.before === 'unknown' ? { before: 'unknown' } : {}),
        ...(change.unconfirmed === true ? { unconfirmed: true } : {}),
        ...(withheld ? { withheld } : change.truncated === true ? { truncated: true } : {}),
    };
    const diff = typeof change.diff === 'string' ? change.diff : '';
    return { role: 'tool', text: !withheld && diff.trim() !== '' ? diff : changeNote(meta), at, flags: [], change: meta, ...(pending ? { pending: true } : {}) };
}
/** TurnParser::gitTurns: the files changed between two of the plugin's git snapshots, and the commits made in between. */
function gitTurns(object) {
    const at = time(object.timestamp);
    const by = object.by === 'human' ? 'human' : 'agent';
    const list = (key, max) => (Array.isArray(object[key]) ? object[key].slice(0, max) : []);
    const turns = [];
    for (const change of list('changes', 500)) {
        const turn = changeTurn(change, at);
        if (turn?.change)
            turns.push({ ...turn, change: { ...turn.change, source: 'git', by } });
    }
    for (const commit of list('commits', 50)) {
        if (!isObject(commit) || typeof commit.sha !== 'string' || !/^[0-9a-f]{40}$/.test(commit.sha))
            continue;
        const subject = String(commit.subject ?? '').trim().slice(0, 200);
        turns.push({ role: 'tool', text: `commit ${commit.sha.slice(0, 7)} ${subject}`.trim(), at, flags: [], commit: { sha: commit.sha, subject, by } });
    }
    return turns;
}
/**
 * TurnParser::dropFailedPatches. Codex reports a patch on the call, before it runs: when the output that follows the
 * call failed, nothing was applied.
 */
function dropFailedPatches(turns) {
    const kept = [];
    let pending = [];
    for (const turn of turns) {
        if (turn.pending) {
            const { pending: _, ...rest } = turn;
            pending.push(rest);
            continue;
        }
        if (pending.length && turn.role === 'tool') {
            if (!turn.flags.includes('tool_error'))
                kept.push(...pending);
            pending = [];
        }
        kept.push(turn);
    }
    // No output at all: the session ended with the call, so the patch most likely went through.
    return [...kept, ...pending];
}
/**
 * TurnParser::preferGitChanges. The plugin's git snapshots see every change of a turn: between two prompts that have
 * them, the changes read from the agent's edits would show the same files twice, so they go.
 */
function preferGitChanges(turns) {
    const segments = [[]];
    for (const turn of turns) {
        if (turn.role === 'user')
            segments.push([]);
        segments[segments.length - 1].push(turn);
    }
    const kept = [];
    for (const segment of segments) {
        const fromGit = segment.some((t) => t.change?.source === 'git' && t.change.by === 'agent');
        for (const turn of segment) {
            if (!fromGit || !turn.change || turn.change.source || turn.change.root)
                kept.push(turn);
            else if (turn.reply) {
                // Still the result of its Edit call, without the diff git already has.
                const { change, ...rest } = turn;
                kept.push({ ...rest, text: `${change.path}: ${change.op}` });
            }
        }
    }
    return kept;
}
/**
 * TurnParser::mergeAdjacent. Streaming exports split one reply into many objects; glue consecutive turns of one speaker.
 * A message from someone else is a turn of its own: nothing is glued to it, nor it to anything. So is the person
 * stopping the agent: glued to the prompt sent a moment before it, or after it, the stop's flag took the prompt with it
 * (no longer a prompt, drawn as "Stopped by the user").
 */
function mergeAdjacent(turns) {
    const merged = [];
    const stop = (turn) => turn.flags.includes('interrupted');
    for (const turn of turns) {
        const last = merged[merged.length - 1];
        if (last &&
            last.role === turn.role &&
            turn.role !== 'tool' &&
            !!last.rewound === !!turn.rewound &&
            !last.origin &&
            !turn.origin &&
            !stop(last) &&
            !stop(turn) &&
            (turn.at === null || last.at === null || turn.at - last.at < 5000)) {
            // The pasted lines of the turn glued on, counted from where its text starts.
            const shift = last.text.split('\n').length;
            if (turn.pasted)
                last.pasted = [...(last.pasted ?? []), ...turn.pasted.map(([from, to]) => [from + shift, to + shift])];
            last.text += `\n${turn.text}`;
            for (const flag of turn.flags)
                if (!last.flags.includes(flag))
                    last.flags.push(flag);
            continue;
        }
        merged.push({ ...turn, flags: [...turn.flags] });
    }
    return merged;
}
