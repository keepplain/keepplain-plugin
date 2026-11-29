/**
 * What a session changed, at its turn, with the last request before it (the person's, or the message of another session
 * that ran this one): the files its agent edited and the commits it made. The part of the site's WorkMemory::rebuild
 * (and its changeOf, gitCommitOf, subjectOf, requestOf) that reads a session's turns alone; blame and "why did this
 * change" search by it (docs/local-app-plan.md, L2).
 *
 * Left for later, as the site has them from what the plugin sends beside the session: the commits of its git summary
 * that no turn shows (a commit made by hand after the session), and the folder's prefix in its repository.
 */

import { isRequest } from './viewer.mjs';

/** SessionSlimmer::SHELL_TOOLS: the tools that run a shell command. */
const SHELL_TOOLS = new Set(['bash', 'shell', 'sh', 'zsh', 'powershell', 'pwsh', 'cmd', 'exec', 'exec_command', 'local_shell', 'shell_command', 'container.exec', 'run_terminal_cmd', 'run_shell_command', 'terminal', 'execute_command', 'run_command']);

/** WorkMemory::GIT_COMMIT: a git commit in a shell command, not a dry run. */
const GIT_COMMIT = /(?:^|[;&|(\n]|\$\()\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:\S*[/\\])?git(?:\.exe)?(?:\s+(?:(?:-[cC]|--git-dir|--work-tree|--namespace)(?:\s+|=)(?:[^\s"']|"[^"]*"|'[^']*')+|--?[\w.-]+(?:=(?:[^\s"']|"[^"]*"|'[^']*')+)?))*\s+commit(?![\w-])(?![^;&|\n]*\s--dry-run\b)/;

/** WorkMemory::GIT_COMMITTED: what git commit prints first, "[main abc1234] …". */
const GIT_COMMITTED = /^\[[^\]\n]* ([0-9a-f]{7,40})\]/gm;

const REQUEST_CHARS = 400;
const REQUEST_MIN = 20;
const IMAGE = String.raw`\[image\]\s*(?:<image_files>[\s\S]*?</image_files>)?`;
const CLIENT_TEXT = /^(<(?:command-|local-command|system-reminder|environment_context|user_instructions|user_shell_command|turn_aborted|bash-|task-notification)|# AGENTS\.md instructions|\[Request interrupted|\[Withheld unsafe|Caveat: The messages below|This session is being continued from a previous conversation)/u;

/** A path as git names it in its repository: forward slashes, no leading "./" or "/". */
export const gitPath = (path) => String(path).trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').slice(0, 500);

/**
 * {kind: file|commit|call, value, op, own, cursor, request_cursor, request, turn_at} for each change of the turns. A
 * file: its path, own unless only a git snapshot saw it. A commit: its sha, own when the agent's git commit made it. A
 * call: the title of a git commit the agent ran whose commit the session never learnt (a trailer naming the session
 * finds it by the title).
 */
export function changesOf(turns) {
    const changes = [];
    let request = [null, null];
    let committing = false;
    let printed = [];
    let calls = [];
    const settle = () => {
        for (const call of calls) if (!call.printed) changes.push({ kind: 'call', value: call.subject, op: null, own: true, cursor: call.cursor, request_cursor: call.request_cursor, request: call.request, turn_at: call.turn_at });
        calls = [];
    };
    turns.forEach((turn, cursor) => {
        // A version an edit went back on: what it changed is the earlier session's, found there.
        if (turn.rewound) return;
        const at = typeof turn.at === 'number' ? Math.floor(turn.at / 1000) : null;
        if (turn.role === 'user') {
            committing = false;
            printed = [];
            settle();
            // A subagent's report or the app's event asks nothing (viewer.mjs, isRequest): the request stays the last one.
            const asked = isRequest(turn) ? requestOf(String(turn.text ?? '')) : null;
            if (asked !== null) request = [cursor, asked.slice(0, REQUEST_CHARS)];
        }
        const command = gitCommitOf(turn);
        if (command !== null) {
            committing = true;
            const subject = subjectOf(command);
            if (subject) calls.push({ cursor, subject, printed: false, request_cursor: request[0], request: request[1], turn_at: at });
        }
        // What git printed for the agent's commit.
        if (committing && turn.role === 'tool' && !turn.call && !turn.change && !turn.commit) {
            const shas = [...String(turn.text ?? '').matchAll(GIT_COMMITTED)].map((m) => m[1].toLowerCase());
            if (shas.length) {
                printed.push(...shas);
                if (calls.length) calls[calls.length - 1].printed = true;
                for (const sha of shas) changes.push({ kind: 'commit', value: sha, op: null, own: true, cursor, request_cursor: request[0], request: request[1], turn_at: at });
            }
        }
        const change = changeOf(turn, committing, printed);
        if (change) changes.push({ ...change, cursor, request_cursor: request[0], request: request[1], turn_at: at });
    });
    settle();

    // One row per file and turn, and per commit: a short sha git printed gives way to the full one a snapshot saw.
    const seen = new Set();
    const full = changes.filter((c) => c.kind === 'commit' && c.value.length === 40).map((c) => c.value);

    return changes.filter((c) => {
        if (c.kind === 'commit' && c.value.length < 40 && full.some((sha) => sha.startsWith(c.value))) return false;
        const key = `${c.kind}\0${c.value}\0${c.kind === 'file' ? c.cursor : ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/**
 * What a subagent changed (its own turns, changesOf), as the session's: at the session's turn that started it ($cursor),
 * with the session's last request before that turn, by $agent.
 */
export function subagentChanges(turns, sessionTurns, cursor, agent) {
    let request = [null, null];
    for (let i = 0; cursor !== null && i <= cursor && i < sessionTurns.length; i++) {
        const turn = sessionTurns[i];
        if (turn.rewound || turn.role !== 'user') continue;
        const asked = isRequest(turn) ? requestOf(String(turn.text ?? '')) : null;
        if (asked !== null) request = [i, asked.slice(0, REQUEST_CHARS)];
    }

    return changesOf(turns).map((c) => ({ ...c, cursor, request_cursor: request[0], request: request[1], agent }));
}

/**
 * The last request at or before turn $cursor, by the rules of changesOf: [cursor, text] or [null, null]. For what the
 * index reads beside the turns (the git snapshots: index.mjs, readTree).
 */
export function requestBefore(turns, cursor) {
    let request = [null, null];
    for (let i = 0; i <= cursor && i < turns.length; i++) {
        const turn = turns[i];
        if (turn.rewound || turn.role !== 'user') continue;
        const asked = isRequest(turn) ? requestOf(String(turn.text ?? '')) : null;
        if (asked !== null) request = [i, asked.slice(0, REQUEST_CHARS)];
    }

    return request;
}

/** WorkMemory::changeOf: the file a turn changed, or the commit a snapshot saw at it. */
function changeOf(turn, committing, printed) {
    const change = turn.change;
    if (change && typeof change.path === 'string' && change.path) {
        const path = gitPath(change.path);
        // Outside the session's folders, above them, or in another repository whose key this reading does not have.
        if (change.outside || path.startsWith('…') || `/${path}`.includes('/../') || change.root) return null;
        // Its marks as the site's FileChange has them: taken from the call's input (a subagent's), the old content not
        // known (a file written over), not confirmed by the tool's answer.
        const count = (n) => (Number.isInteger(n) && n >= 0 ? n : null);
        return {
            kind: 'file', value: path, op: typeof change.op === 'string' ? change.op.slice(0, 16) : null, own: change.source !== 'git',
            // The lines it added and removed, as its diff counts them (lib/turns.mjs, changeTurn).
            additions: count(change.additions), deletions: count(change.deletions),
            ...(change.basis === 'call' ? { basis: 'call' } : {}), ...(change.before === 'unknown' ? { before: 'unknown' } : {}), ...(change.unconfirmed === true ? { unconfirmed: true } : {}),
        };
    }
    const sha = turn.commit?.sha;
    if (typeof sha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(sha)) return null;
    const lower = sha.toLowerCase();
    const own = committing && (turn.commit.by ?? 'agent') === 'agent' && (printed.length === 0 || printed.some((short) => lower.startsWith(short)));

    return { kind: 'commit', value: lower, op: null, own };
}

/** Whether a turn is the agent's call of a tool that runs a shell command (SHELL_TOOLS). */
export const isShellCall = (turn) => Boolean(turn?.call) && SHELL_TOOLS.has(String(turn.call).toLowerCase().split(/__|[/:]/).pop());

/** WorkMemory::gitCommitOf: the command of the agent's shell call running git commit, or null. */
export function gitCommitOf(turn) {
    if (!turn.call) return null;
    const tool = String(turn.call).toLowerCase().split(/__|[/:]/).pop();
    if (!SHELL_TOOLS.has(tool)) return null;
    const text = String(turn.text ?? '');
    let command = text;
    const brace = text.indexOf('{');
    if (brace >= 0) {
        try {
            const input = JSON.parse(text.slice(brace));
            const value = input?.command ?? input?.cmd ?? input?.CommandLine ?? '';
            command = Array.isArray(value) ? value.filter((v) => typeof v === 'string').join(' ') : String(value);
        } catch {
            // input cut short: the raw text
        }
    }

    return GIT_COMMIT.test(command) ? command : null;
}

/** WorkMemory::subjectOf: the title a git commit command gives its commit, or '' when it does not say. */
export function subjectOf(command) {
    const after = /\bgit(?:\.exe)?\b[^\n;&|]{0,200}?\scommit\b/i.exec(command);
    const rest = after ? command.slice(after.index + after[0].length) : command;
    let subject = null;
    const m = /(?:^|\s)(?:-[a-zA-Z]*m|--message)(?:=|\s*)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/u.exec(rest);
    if (m) {
        subject = m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2] !== undefined ? m[2] : m[3];
        if (/^["']?\$\(\s*cat\b[^\n]*<</.test(subject)) subject = null;
    }
    if (subject === null) {
        const h = /(?:<<-?\s*(["']?)\w+\1[^\n]*|@["'])\n\s*([^\n]*\S[^\n]*)/u.exec(rest);
        if (!h) return '';
        subject = h[2];
    }

    return subject.split('\n')[0].slice(0, 200).trim();
}

/** WorkMemory::requestOf: what the person asked in a user turn, or null when it asks nothing new. */
export function requestOf(input) {
    let text = input;
    if (text.startsWith('# Context from my IDE setup')) {
        const at = text.indexOf('## My request for Codex:');
        text = at < 0 ? '' : text.slice(at + '## My request for Codex:'.length);
    }
    if (text.startsWith('# AGENTS.md instructions')) {
        const at = text.indexOf('</INSTRUCTIONS>');
        text = at < 0 ? '' : text.slice(at + '</INSTRUCTIONS>'.length);
    }
    text = text.replace(/^(?:\s*<(environment_context|user_instructions)>[\s\S]*?<\/\1>)+/u, '');
    text = text.trim().replace(new RegExp(`^(?:\\s*${IMAGE})+|(?:\\s*${IMAGE})+\\s*$`, 'giu'), '').trim();
    if (CLIENT_TEXT.test(text)) return null;

    return text.replace(new RegExp(IMAGE, 'giu'), '').trim().length >= REQUEST_MIN ? text : null;
}
