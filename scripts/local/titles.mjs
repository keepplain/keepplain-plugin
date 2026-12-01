/**
 * What a turn of the person's is about in one line: the one rule for every place that names a prompt or a session by
 * the person's words. The name a list shows for a session (sessions.list's first_prompt_title: the first line that says
 * something of the first prompt that has one, kept at the index's reading in sessions.prompt_title, schema 24, so a list
 * reads it and never the turns); the line the viewer's list of prompts shows for each (sessions.get, prompts[].text); a
 * session's title where its agent gave none (the lists, the cards of tasks and memory, Blame), and a new task's name.
 *
 * The person's words only. Not the frame an agent or KeepPlain put around them: Codex's IDE context and files
 * (personRequest), a handoff brief (its task is the person's first prompt of the session handed off: briefTask), the
 * Claude app's reply to a quote (an HTML comment, then the quoted lines). Then a line that says something: not "[image]"
 * and the like (what brackets hold is left out), not a /command, not one word, not a bare link, not files named alone
 * ("@notes.md", '@"~\Downloads\a b.pdf"': Claude Code's mention of a file it attaches).
 *
 * A list's name takes no session another agent or a program started (its first message is that one's: a Codex
 * guardian's review, a script's `claude -p`), nor one another session's message or a scheduled run began (first_from).
 */
import { briefTask } from '../lib/handoff.mjs';
import { personRequest } from '../lib/turns.mjs';
import { visible } from './safety.mjs';
import { isPrompt } from './viewer.mjs';

/** A line that is an HTML comment and nothing else: "<!-- reply 1 -->", the Claude app's mark of a reply to a quote. */
const COMMENT = /^<!--[\s\S]*?-->$/;
/** A line that names files and nothing else: Claude Code's "@path", '@"a path with spaces"'. */
const MENTIONS = /^(?:@(?:"[^"\n]+"|\S+)\s*)+$/;

/**
 * The lines of a turn's text that are the person's words, trimmed, empty ones left out: without the frame, nor a reply's
 * comment and the quote right after it (the lines that open with ">"). {said, quote}: the quote's lines apart, without ">".
 */
function personLines(text) {
    const said = [];
    const quote = [];
    let quoted = false;
    for (const raw of (briefTask(text) ?? personRequest(String(text ?? ''))).split('\n')) {
        const trimmed = raw.trim();
        if (COMMENT.test(trimmed)) {
            quoted = true;
            continue;
        }
        if (quoted && trimmed.startsWith('>')) {
            const line = trimmed.replace(/^>\s*/, '');
            if (line) quote.push(line);
            continue;
        }
        quoted = false;
        if (trimmed) said.push(trimmed);
    }

    return { said, quote };
}

/** A person's line as a name has it, when it says something (the rule above), else null. */
function saying(trimmed) {
    const line = trimmed.replace(/\[[^\]\n]*\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!line || line.startsWith('/') || !/\s/.test(line) || /^(https?:\/\/|www\.)\S+$/i.test(line) || MENTIONS.test(line)) return null;

    return line;
}

/** The first line of $text that says something, as a list's name (cut at 120 characters), or null. */
export function lineTitle(text) {
    for (const line of personLines(text).said) {
        const said = saying(line);
        if (said) return visible(said.slice(0, 120));
    }

    return null;
}

/**
 * What a prompt is about in one line, whole (each caller cuts it): the line that names it (lineTitle); a prompt where no
 * line says something still has one, the first of the person's words ("ok", "/compact", "@plan.md"), else the first of
 * the quote it replies to; '' for a turn with neither. As written: each caller shows it as it shows text (visible,
 * readable).
 */
export function promptLine(text) {
    const { said, quote } = personLines(text);
    for (const line of said) {
        const named = saying(line);
        if (named) return named;
    }

    return (said[0] ?? quote[0] ?? '').replace(/\s+/g, ' ');
}

/** A session's title where its agent gave none: what its first prompt (sessions.first_prompt) is about, cut at 120. */
export const firstPromptLine = (text) => promptLine(text).slice(0, 120);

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
