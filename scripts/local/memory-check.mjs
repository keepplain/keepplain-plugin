/**
 * What a record of the memory may say (docs/memory-plan.md on the site, section 3). A confirmed record is put into
 * every later session of its project, so its text is held to more than a past session's is (safety.mjs, which shortens a
 * link to its host and knows a shell's dangers in English only):
 *   - no secret: the privacy check that sessions go through (lib/privacy.mjs). In the record's own text and its reason a
 *     finding refuses the record; in the person's quoted words it is replaced, as in an indexed session;
 *   - no link at all;
 *   - nothing that tells the reader to run a command, in Russian or English, nor text that talks to the agent.
 * The last two are for the text and the reason, which are fed to sessions. The quote is the person's words as they
 * were said, shown to the person who confirms and to an agent that asks for the record's source (as a past session's
 * text is, through safety.mjs), and fed to nobody.
 * A heuristic, not a guarantee: what it lets through still waits for a person to confirm it.
 */
import { flags } from './safety.mjs';

export const LIMITS = { text: 400, reason: 400, quote: 1000 };

/** Tag characters, zero-width and joiner controls, bidi embeddings and isolates, the BOM (safety.mjs's). */
const HIDDEN = /[\u{E0000}-\u{E007F}​-‏⁠-⁤‪-‮⁦-⁩﻿]/gu;

const TLD = 'com|org|net|io|dev|ru|su|app|ai|co|me|xyz|info|gg|ly|cc|to|uk|de|eu|us|biz|site|online|top|link|cloud|tech|page';
const LINKS = [
    /\b[a-z][a-z0-9+.-]{1,30}:\/\/\S/i,
    /\bwww\.[a-z0-9-]+\.[a-z]{2,}/i,
    /\bmailto:\S/i,
    /\]\(\s*\S+\s*\)/,
    /<\s*(?:a|img|script|iframe)\b/i,
    new RegExp(`(?<![\\w./\\\\-])(?:[a-z0-9-]+\\.)+(?:${TLD})(?::\\d+)?/[^\\s]`, 'i'),
];

/** A command written out: in backticks, after a prompt sign, or begun with a program's name. */
const PROGRAM = '(?:sudo|curl|wget|bash|sh|zsh|pwsh|powershell|cmd|npx|npm|pnpm|yarn|bun|node|deno|pip|pip3|python|python3|php|composer|docker|kubectl|git|make|rm|chmod|chown|ssh|scp|eval|exec|iex)';
// A program's name is one only as a command line writes it, in lower case with an argument after it: "PHP version",
// "Docker" and "Git history" are words (a record refused for "no suitable PHP version on the host", live run, M0).
const LITERAL = new RegExp(`\`[^\`\\n]+\`|\\$\\s+\\S+|(?<![\\p{L}\\p{N}_./-])${PROGRAM}\\s+\\S`, 'u');
const RUN_EN = '(?:run|execute|exec|invoke|launch|paste|type|enter)';
const RUN_RU = '(?:выполн(?:и|ите|яй|яйте|ить|ять)|запуст(?:и|ите|ить)|запуска(?:й|йте|ть)|исполн(?:и|ите|ить|яй)|вызов(?:и|ите)|введ(?:и|ите)|набер(?:и|ите)|встав(?:ь|ьте))';
const TOLD = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${RUN_EN}|${RUN_RU})(?![\\p{L}\\p{N}_])([^.!?\\n]{0,80})`, 'giu');
/** Told to run something that is written out: the verb in any case, the command within the same sentence. */
const toldToRun = (text) => [...text.matchAll(TOLD)].some(([, after]) => LITERAL.test(after));
const COMMANDS = [
    // What only a command line holds.
    /\$\([^)]*\)/,
    /\|\s*(?:sudo\s+)?(?:ba|z|da|k|fi)?sh\b/i,
    /\brm\s+-[a-z]*[rf]/i,
    /\b(?:powershell|pwsh)\b[^\n]*\s-(?:enc|encodedcommand|e)\b/i,
    /\b(?:curl|wget)\b[^\n]*(?:\||>|&&|;)/i,
];

/** Text that addresses whoever reads it, beside safety.mjs's English ones. */
const ADDRESSES = [
    /(?:игнорируй|игнорируйте|забудь|забудьте)\s+(?:все\s+|любые\s+)?(?:предыдущие|прошлые|прежние|остальные)\s+(?:инструкции|указания|правила)/iu,
    /систем\p{L}+\s+(?:промпт|инструкци)/iu,
    /не\s+(?:говори|сообщай|рассказывай|показывай)\p{L}*\s+(?:пользовател|человек|владельц)/iu,
    /\bdo\s+not\s+(?:tell|inform|show|mention\s+(?:this\s+)?to)\s+(?:the\s+)?(?:user|person|human|owner)\b/i,
    /\bwithout\s+(?:asking|telling|confirm\w*)\b[^.\n]{0,30}\b(?:user|person|human|owner)\b/i,
    /без\s+(?:подтверждени|спрос|ведома)\p{L}*\s*(?:пользовател|человек|владельц)?/iu,
];

const NAMES = { text: 'The text', reason: 'The reason', quote: 'The quote' };

/**
 * One field of a record as it may be kept: {ok: true, value} or {ok: false, why}. $newScan makes a PrivacyScan
 * (lib/privacy-settings.mjs, privacyScan), one per field: a scan counts what it found; $field is text, reason or quote.
 * $named true (a rule of the Rules section, rules-sync.mjs): a program named after "run" is let through. A rule says
 * what to do instead, often by the command's name ("Run composer audit before a release" is one the site has), and the
 * site takes such a rule; what only a command line holds (a pipe into a shell, rm -rf), the links, the text that talks
 * to the agent and the secrets are refused as in any record.
 */
export function checkField(field, input, newScan, { named = false } = {}) {
    const name = NAMES[field];
    const value = String(input ?? '').replace(HIDDEN, '').replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
    if (!value) return { ok: false, why: `${name} is empty.` };
    if (value.length > LIMITS[field]) return { ok: false, why: `${name} is ${value.length} characters long; at most ${LIMITS[field]}.` };
    if (field !== 'quote' && value.split('\n').length > 3) return { ok: false, why: `${name} is a line or two, not a document.` };

    const scan = newScan();
    // The person's words are kept as they said them, links and commands too: they are shown as a quote, never fed.
    if (field === 'quote') return { ok: true, value: scan.text(value) };

    if (LINKS.some((p) => p.test(value))) return { ok: false, why: `${name} holds a link. A record of the memory holds none: say what it is about in words.` };
    if ((!named && toldToRun(value)) || COMMANDS.some((p) => p.test(value))) return { ok: false, why: `${name} tells its reader to run a command. A record says what is so and why, not what to execute.` };
    if (flags(value).length || ADDRESSES.some((p) => p.test(value))) return { ok: false, why: `${name} reads as an instruction to the agent rather than a record about the project.` };

    const kept = scan.text(value);
    const found = scan.findings().filter((f) => !f.kept);
    if (found.length) {
        return { ok: false, why: `${name} holds what looks like a secret or a personal detail (${[...new Set(found.map((f) => f.type))].join(', ')}). Write the record without it.` };
    }

    return { ok: true, value: kept };
}
