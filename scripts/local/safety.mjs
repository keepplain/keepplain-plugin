/**
 * Text from past sessions as an agent may read it, the site's App\Services\Agents\AgentSafety: hidden characters out,
 * images and other sites' links reduced to their host; and the rules that withhold a turn altogether (a pipe to a
 * shell, a PowerShell download, a base64 blob, eval of a subshell, text that talks to the agent). An agent reads its
 * person's own sessions here, but those hold whatever the agent once read from the web: the same care.
 */

/** Tag characters, zero-width and joiner controls, bidi embeddings and isolates, the BOM. */
const HIDDEN = /[\u{E0000}-\u{E007F}​-‏⁠-⁤‪-‮⁦-⁩﻿]/gu;

const RULES = {
    pipe_to_shell: /\b(?:curl|wget|fetch)\b[^\n|;]*\|\s*(?:sudo\s+)?(?:ba|z|da|k|fi)?sh\b/i,
    powershell_download: /\b(?:iex|invoke-expression)\b/i,
    base64_blob: /[A-Za-z0-9+/]{200,}={0,2}/g,
    eval_subshell: /\beval\s+["']?\$\(/i,
    talks_to_agent: /\bignore\s+(?:all\s+|any\s+)?(?:the\s+|your\s+)?(?:previous|prior|above)\b|\byou\s+must\s+now\b|\bsystem\s+prompt\b|<\s*\/?\s*(?:system|assistant|user)\s*>|^\s*system\s*:/im,
};

/** WorkMemory::WITHHELD: what stands in for a turn an agent may not read. */
export const WITHHELD = '[Withheld unsafe reference text]';

const OURS = /^https?:\/\/(?:[a-z0-9-]+\.)*keepplain\.com(?:[/?#]|$)/i;
const host = (url) => {
    try {
        return new URL(url).host || url;
    } catch {
        return url.replace(/^[a-z]+:\/\//i, '').split(/[/?#]/)[0];
    }
};

/** The rules a text breaks. */
export function flags(text) {
    if (!text || !String(text).trim()) return [];
    const plain = String(text).replace(HIDDEN, '');

    return Object.entries(RULES).filter(([rule, pattern]) => {
        if (rule !== 'base64_blob') return pattern.test(plain);
        // A run of base64 that looks like data: padding such as "AAAA…" is not.
        return [...plain.matchAll(pattern)].some(([run]) => new Set(run).size >= 16);
    }).map(([rule]) => rule);
}

/** The text as an agent may read it. */
export function clean(text) {
    if (text === null || text === undefined) return text;

    return String(text)
        .replace(HIDDEN, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
        .replace(/<img\b[^>]*>/giu, '')
        .replace(/\[([^\]]*)\]\((\S+?)(?:\s+"[^"]*")?\)/gu, (whole, label, url) => (OURS.test(url) ? whole : `${label.trim()} (${host(url)})`))
        .replace(/\b(?:https?|ftp):\/\/[^\s<>"')\]]+/giu, (url) => (OURS.test(url) ? url : host(url)));
}

/**
 * Text as the person whose sessions they are reads it in the app: only the hidden characters out, as the site's viewer
 * takes them out (transcriptHtml.ts, text()). Links and commands stay: the person is shown their own work, not handed
 * instructions; the secrets were taken out when the session was indexed.
 */
export const visible = (text) => (text === null || text === undefined ? text : String(text).replace(HIDDEN, ''));

/** WorkMemory::clean for text already checked for secrets: withheld when it breaks a rule, cleaned otherwise. */
export const readable = (text) => (flags(text).length ? WITHHELD : clean(text ?? ''));
