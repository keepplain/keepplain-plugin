/**
 * What the site's viewer of a session (resources/js/lib/transcriptHtml.ts) decides about its turns, for the answers that
 * must agree with what it draws: the app draws the turns serve gives with that code, so a prompt's number here is the
 * one its anchor (kt-p-<n>) and its "n of N" have there, a message's from another session the one of its kt-m-<n>, and
 * the session's numbers are the ones of its head. That file is not synced to the plugin (`npm run plugin:sync` brings
 * transcriptTurns.ts only); spec/local/viewer.spec.mjs checks these against it.
 *
 * A user turn someone else wrote has origin (lib/turns.mjs: another session, a subagent, the app, a scheduled task);
 * without it the person wrote it.
 */

/**
 * isPrompt: a turn of the person's own, not an earlier version an edit went back on (rewound), not a stop (interrupted),
 * not written by someone else (origin).
 */
export const isPrompt = (turn) => turn?.role === 'user' && !turn.rewound && !(turn.flags ?? []).includes('interrupted') && !turn.origin;

/** isMessage: a message another session sent (origin.kind session): listed with the prompts, not numbered among them. */
export const isMessage = (turn) => turn?.role === 'user' && !turn.rewound && turn.origin?.kind === 'session';

/**
 * transcriptStats: the session's prompts, messages from other sessions, replies, calls, files changed and its first and
 * last time, as {prompts, messages, replies, calls, files, started_at, ended_at} (times in ms). A version an edit went
 * back on counts for nothing.
 */
export function transcriptStats(turns, subagents = []) {
    const files = new Set();
    const stats = { prompts: 0, messages: 0, replies: 0, calls: 0, files: 0, started_at: null, ended_at: null };
    for (const turn of turns) {
        if (turn.rewound) continue;
        if (isPrompt(turn)) stats.prompts++;
        else if (isMessage(turn)) stats.messages++;
        else if (turn.role === 'assistant') stats.replies++;
        else if (turn.call) stats.calls++;
        if (turn.change) files.add(`${turn.change.root ?? ''}/${turn.change.path}`);
        if (typeof turn.at === 'number') {
            stats.started_at = stats.started_at === null ? turn.at : Math.min(stats.started_at, turn.at);
            stats.ended_at = stats.ended_at === null ? turn.at : Math.max(stats.ended_at, turn.at);
        }
    }
    stats.files = files.size;
    if (!subagents.length) return stats;

    // With its subagents (sessionSubagents): the session's calls and files with theirs, a file both changed once; a
    // subagent whose conversation did not come, by its head's counts. The prompts stay the person's.
    const theirs = new Set();
    let calls = 0;
    let unseen = 0;
    for (const sub of subagents) {
        if (!sub.turns.length) {
            calls += sub.stats.calls;
            unseen += sub.stats.files;
            continue;
        }
        for (const turn of sub.turns) {
            if (turn.rewound) continue;
            if (turn.call && turn.call !== HAND_BACK) calls++;
            if (turn.change) theirs.add(`${turn.change.root ?? ''}/${turn.change.path}`);
        }
    }
    for (const file of theirs) files.add(file);

    return { ...stats, calls: stats.calls + calls, files: files.size + unseen, subagents: subagents.length, subagent_calls: calls, subagent_files: theirs.size + unseen };
}

/** The tool a subagent hands its report back with: drawn as its report, not a call. */
const HAND_BACK = 'SubagentHandback';

/**
 * renderTranscript's title of a session: its first prompt; in a session another one ran, the first message it was sent;
 * else a scheduled task's name ("Scheduled run · <name>"). {text, from: prompt|message|scheduled}, or null.
 */
export function sessionTitle(turns) {
    const prompt = turns.find(isPrompt);
    if (prompt) return { text: prompt.text, from: 'prompt' };
    const message = turns.find(isMessage);
    if (message) return { text: message.text, from: 'message' };
    const scheduled = turns.find((t) => t.role === 'user' && t.origin?.kind === 'scheduled');
    if (scheduled) return { text: scheduled.origin.name ? `Scheduled run · ${scheduled.origin.name}` : 'Scheduled run', from: 'scheduled' };

    return null;
}

/** transcriptBlocks' rule: two tool turns are drawn in one block when both are, or neither is, a version edited away. */
export const sameBlock = (a, b) => a?.role === 'tool' && b?.role === 'tool' && !!a.rewound === !!b.rewound;

/**
 * The words of the person in a turn (transcriptTurns.ts: the text of user turns without origin, less the lines they
 * pasted), for what reads them as theirs: a quote they said, a correction. Null for a turn that is not theirs: another
 * speaker's, a tool's, a version an edit went back on.
 */
export function personWords(turn) {
    if (turn?.role !== 'user' || turn.origin || turn.rewound || turn.change) return null;
    const text = String(turn.text ?? '');
    if (!Array.isArray(turn.pasted) || !turn.pasted.length) return text;
    const pasted = (i) => turn.pasted.some(([from, to]) => i >= from && i < to);

    return text.split('\n').filter((_, i) => !pasted(i)).join('\n');
}

/**
 * What a session was asked to do, for what reads its requests (the request a commit answered, a task's signals): the
 * person's prompts, another session's messages and a scheduled task's prompt; not a subagent's report nor the app's
 * event, which only tell the agent something.
 */
export const isRequest = (turn) => turn?.role === 'user' && !turn.rewound && !turn.change && (!turn.origin || turn.origin.kind === 'session' || turn.origin.kind === 'scheduled');
