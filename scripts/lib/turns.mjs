// Generated from the site's resources/js/lib/transcriptTurns.ts by `npm run plugin:sync`. Do not edit here: change the site's
// file and sync again. test/generated.test.mjs checks this hash of everything below, so an edit here fails the tests.
// sha256:5cab90b074399a3f710853062682378823419ab401836dc60769ca21459f434b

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
 *  - <scheduled-task>: {kind: 'scheduled', name: the task's}.
 * One line may carry several messages: a turn for each. Such a turn is never glued to another (mergeAdjacent). A line
 * marked isMeta is dropped as before unless it holds another session's message or a subagent's report. A line Claude
 * Code says the person typed (turnOrigin "human", promptSource "typed"; slimSession.ts keeps both) is the person's,
 * whatever it opens with. Absent origin: the person wrote it, as in every session before this rule.
 * What the person pasted (<pasted_content id>…</pasted_content id>) stays in their text, on lines of its own, without
 * the tags; pasted lists those lines. Only the person's prompts are prompts: isPrompt and transcriptStats in
 * transcriptHtml.ts leave out every turn with an origin; isMessage is another session's message. Words of the person,
 * for whatever reads them as such (a memory of their corrections), are the text of user turns without origin, less the
 * pasted lines. App\Services\Import\TurnParser reads the same (tests/Fixtures/slim/claude-code-origins.*).
 *
 * No imports: tests/js runs this file as it is.
 */
/** TurnParser::WRAPPERS: blocks the agents write into the person's messages. Not what the person typed. */
const WRAPPERS = 'system-reminder|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|bash-stdout|bash-stderr|user_instructions|environment_context|command-message|recommended_plugins|guardian_tool_descriptions|in-app-browser-context|external_codex_apps_open_page|image|skill|turn_aborted';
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
/** The turns of a slimmed session; null when the text is not a structured export or holds less than two turns. */
export function transcriptTurns(text) {
    const trimmed = text.trim();
    if (trimmed === '' || (trimmed[0] !== '{' && trimmed[0] !== '['))
        return null;
    const objects = decode(trimmed);
    if (!objects || !objects.length)
        return null;
    let turns = [];
    for (const object of objects) {
        if (!isObject(object))
            continue;
        const rewound = Number.isInteger(object.rewound) && object.rewound > 0;
        for (const turn of turnsFrom(object)) {
            // A diff may start with a context line's space.
            turn.text = (turn.change ? turn.text.trimEnd() : turn.text.trim()).replaceAll('\u0000', '');
            if (turn.text === '')
                continue;
            if (rewound)
                turn.rewound = true;
            turns.push(turn);
        }
    }
    turns = mergeAdjacent(preferGitChanges(dropFailedPatches(turns)));
    return turns.length >= 2 ? turns : null;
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
        return [
            { role: 'tool', text: `${name} ${stringify(payload.arguments ?? payload.input ?? '')}`, at, flags: [], call: name },
            ...changes.map((c) => changeTurn(c, at, true)).filter((t) => t !== null),
        ];
    }
    if (type === 'function_call_output' || type === 'custom_tool_call_output') {
        // Slimmed files carry exit_code next to the cut output.
        const code = payload.exit_code;
        return [{ role: 'tool', text: stringify(payload.output ?? ''), at, flags: typeof code === 'number' && code !== 0 ? ['tool_error'] : [], reply: true }];
    }
    // OpenAI chat messages that did not go through slimming: the calls ride on the assistant's message, each answered
    // by a role "tool" message.
    if (who === 'tool' && 'tool_call_id' in message)
        return [{ role: 'tool', text: stringify(content ?? ''), at, flags: [], reply: true }];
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
        calls.push({ role: 'tool', text: `${name} ${stringify(fn.arguments ?? '')}`, at, flags: [], call: name });
    }
    if (typeof content === 'string')
        return [...spoken(who, content, object).map((said) => ({ role: who, text: said.text, at, ...said })), ...calls];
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
            turns.push({ role: 'tool', text: `${name} ${stringify(block.input ?? block.arguments ?? '')}`, at, flags: [], call: name });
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
            if (changes.length) {
                turns.push({ ...changes[0], reply: true }, ...changes.slice(1));
            }
            else {
                turns.push({ role: 'tool', text: stringify(block.content ?? ''), at, flags: block.is_error === true ? ['tool_error'] : [], reply: true });
            }
        }
    }
    // Claude Code sends tool results as "user" messages; those are tool turns, not the person typing.
    if (text.trim() !== '')
        turns.unshift(...spoken(who, text, object).map((said) => ({ role: who, text: said.text, at, ...said })));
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
    const others = line.turnOrigin === 'human' || line.promptSource === 'typed' ? null : origins(text);
    if (others)
        return others.map(({ origin, body }) => ({ text: body.replace(HELD, (_, n) => pastes[Number(n)]?.raw ?? ''), flags: [], origin }));
    // A slash command reads as it was typed: "/review the order scope".
    const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text);
    if (name) {
        if (SESSION_COMMANDS.has(name[1].trim().replace(/^\/+/, '')))
            return [{ text: '', flags: [] }];
        const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
        text = `${name[1]} ${args?.[1] ?? ''}`;
    }
    text = replaceBlocks(text, /<(bash-input)>/g, (body) => `! ${body}`).trim();
    const pasted = [];
    if (pastes.length)
        text = putPastesBack(text, pastes, pasted);
    return [{ text, flags: /^\[Request interrupted by user[^\]]*\]$/.test(text) ? ['interrupted'] : [], ...(pasted.length ? { pasted } : {}) }];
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
 * A message from someone else is a turn of its own: nothing is glued to it, nor it to anything.
 */
function mergeAdjacent(turns) {
    const merged = [];
    for (const turn of turns) {
        const last = merged[merged.length - 1];
        if (last && last.role === turn.role && turn.role !== 'tool' && !!last.rewound === !!turn.rewound && !last.origin && !turn.origin && (turn.at === null || last.at === null || turn.at - last.at < 5000)) {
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
