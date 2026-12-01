/**
 * The name a list shows for a session from the person's own words (sessions.list's first_prompt_title): the first line
 * that says something of the first prompt that has one. Kept at the index's reading (sessions.prompt_title, schema 24),
 * so a list reads it and never the turns.
 *
 * The person's words only. Not a session another agent or a program started (its first message is that one's: a Codex
 * guardian's review, a script's `claude -p`), nor one another session's message or a scheduled run began (first_from).
 * Not the frame an agent or KeepPlain put around the person's words: Codex's IDE context and files (personRequest), a
 * handoff brief (its task is the person's first prompt of the session handed off: briefTask), the Claude app's reply to
 * a quote (an HTML comment, then the quoted lines). Then a line that says something: not "[image]" and the like (what
 * brackets hold is left out), not a /command, not one word, not a bare link; cut at 120 characters.
 */
import { briefTask } from '../lib/handoff.mjs';
import { personRequest } from '../lib/turns.mjs';
import { visible } from './safety.mjs';
import { isPrompt } from './viewer.mjs';

/** A line that is an HTML comment and nothing else: "<!-- reply 1 -->", the Claude app's mark of a reply to a quote. */
const COMMENT = /^<!--[\s\S]*?-->$/;

/** The first line of $text that says something, as a list's name, or null. */
export function lineTitle(text) {
    const said = briefTask(text) ?? personRequest(text);
    let quoted = false;
    for (const raw of said.split('\n')) {
        const trimmed = raw.trim();
        // A comment, and the quote right after it (the lines that open with ">"), are not the person's words.
        if (COMMENT.test(trimmed)) {
            quoted = true;
            continue;
        }
        if (quoted && trimmed.startsWith('>')) continue;
        quoted = false;
        const line = trimmed.replace(/\[[^\]\n]*\]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!line || line.startsWith('/') || !/\s/.test(line) || /^(https?:\/\/|www\.)\S+$/i.test(line)) continue;
        return visible(line.slice(0, 120));
    }

    return null;
}

/**
 * The name of a session from the person's prompts ($turns as the index reads them), or null: the first prompt's line
 * that says something, else the next prompt's (changed 1.12.2026: only the first was looked at). None for a session
 * with no prompt of the person's ($firstFrom: sessionTitle's from), whose first message was another speaker's (another
 * session's, a scheduled run's: a later prompt of the person's does not name it; sessionTitle takes any prompt first),
 * or that an agent or program started ($launcherKind: subagent or program, children.mjs).
 */
export function promptTitleOf(turns, { firstFrom = null, launcherKind = null } = {}) {
    if (firstFrom !== 'prompt' || launcherKind === 'subagent' || launcherKind === 'program') return null;
    if (turns.find((t) => t.role === 'user' && !t.rewound)?.origin) return null;
    for (const turn of turns) {
        if (!isPrompt(turn)) continue;
        const title = lineTitle(turn.text);
        if (title) return title;
    }

    return null;
}
