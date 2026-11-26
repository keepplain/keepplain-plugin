// Generated from the site's resources/js/lib/transcriptTurns.ts by `npm run plugin:sync`. Do not edit here: change the site's
// file and sync again. test/generated.test.mjs checks this hash of everything below, so an edit here fails the tests.
// sha256:e08244df64c0cfe994c3bc5470eb68ede8ae866e3bade5407fd554513614ef97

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
 * No imports: tests/js runs this file as it is.
 */
/** TurnParser::WRAPPERS: blocks the agents write into the person's messages. Not what the person typed. */
const WRAPPERS = 'system-reminder|local-command-stdout|local-command-stderr|local-command-caveat|task-notification|bash-stdout|bash-stderr|user_instructions|environment_context|command-message|recommended_plugins|guardian_tool_descriptions|in-app-browser-context|external_codex_apps_open_page|image|skill|turn_aborted';
const INTERRUPTED = '[Request interrupted by user]';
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
    // Written by Claude Code in the person's name: skill bodies, "Caveat: …" notes.
    if (object.isMeta === true)
        return [];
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
    if (typeof content === 'string') {
        const [said, flags] = spoken(who, content);
        return [{ role: who, text: said, at, flags }, ...calls];
    }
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
    if (text.trim() !== '') {
        const [said, flags] = spoken(who, text);
        turns.unshift({ role: who, text: said, at, flags });
    }
    return [...turns, ...calls];
}
/** What a speaker said, and its flags: for the person, without the blocks the agents add to their messages. */
function spoken(who, input) {
    if (who !== 'user')
        return [input, []];
    let text = input.replace(new RegExp(`<(${WRAPPERS})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`, 'g'), '');
    // A slash command reads as it was typed: "/review the order scope".
    const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text);
    if (name) {
        if (SESSION_COMMANDS.has(name[1].trim().replace(/^\/+/, '')))
            return ['', []];
        const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
        text = `${name[1]} ${args?.[1] ?? ''}`;
    }
    text = text.replace(/<bash-input>([\s\S]*?)<\/bash-input>/g, '! $1').trim();
    return [text, /^\[Request interrupted by user[^\]]*\]$/.test(text) ? ['interrupted'] : []];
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
    return Number.isFinite(at) ? at : null;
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
/** TurnParser::mergeAdjacent. Streaming exports split one reply into many objects; glue consecutive turns of one speaker. */
function mergeAdjacent(turns) {
    const merged = [];
    for (const turn of turns) {
        const last = merged[merged.length - 1];
        if (last && last.role === turn.role && turn.role !== 'tool' && !!last.rewound === !!turn.rewound && (turn.at === null || last.at === null || turn.at - last.at < 5000)) {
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
