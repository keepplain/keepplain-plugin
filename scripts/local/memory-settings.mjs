/**
 * How a person confirms what an agent proposed for the memory (docs/memory-plan.md on the site, section 3; the owner's
 * decision of 27.11.2026). By default outside the agent's chat: the agent proposes silently and goes on with the work,
 * and the person reviews what waits in the app or with `keepplain memory review`. `keepplain memory chat on` brings back
 * the reply typed in the chat (`keep N`, `drop N`) for the agents whose prompt hook can stop a prompt; memory.json in
 * KeepPlain's folder keeps it. Off until the person turns it on.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { home as keepplainHome, writePrivate } from '../lib/credentials.mjs';

const settingsFile = (home) => join(home, 'memory.json');

function read(home) {
    try {
        return JSON.parse(readFileSync(settingsFile(home), 'utf8')) ?? {};
    } catch {
        return {};
    }
}

/** Whether a `keep N` or `drop N` typed in an agent's chat decides on a record: only after `keepplain memory chat on`. */
export function chatConfirmOn(home = keepplainHome()) {
    return read(home).chat === true;
}

/**
 * The agents where a reply typed in the chat can decide at all: their prompt can be stopped and answered to the person
 * before the model gets it (Claude Code, Codex and Cursor by their prompt hook; Pi by its extension's input event). In
 * the others (Antigravity, whose hooks only add context) a reply would decide and still reach the model, so none does.
 */
export const REPLY_AGENTS = ['claude-code', 'codex', 'cursor', 'pi'];

/**
 * Whether the texts an agent reads tell it to name a proposed record's number for the person's `keep N`: the setting,
 * and only for an agent whose chat can take that reply. $agent null: a server that was not told which agent started it
 * (Claude Code's, Codex's and Cursor's), where the setting alone decides.
 */
export function chatFor(agent, home = keepplainHome()) {
    return chatConfirmOn(home) && (agent === null || agent === undefined || REPLY_AGENTS.includes(agent));
}

export function setChatConfirm(on, home = keepplainHome()) {
    writePrivate(settingsFile(home), JSON.stringify({ ...read(home), chat: Boolean(on) }));
}
