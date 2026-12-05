/**
 * Rules in every session (KeepPlain plan: personal rules, stage 37). The person's own rules from KeepPlain, and in
 * a team's repository the team's when the team turns that on. Since M2 they do not go into a session from here: the
 * fetch writes them into the memory store as candidates (rules-fetch, scripts/local ingestSiteRules), and a session
 * gets the ones the person accepted, through the memory (the agent reads them like a CLAUDE.md, and nothing is written
 * into the repository). An agent with no memory store is told how many wait (hooks.mjs, rulesPointer), never the text.
 * What this file still says of the context at the start and at a prompt (rulesAtSessionStart, rulesForPrompt) is how
 * it went before M2.
 *
 * Which rules: the repository's stacks, found here from its manifests (lib/stacks.mjs), and its owner on GitHub, which
 * tells the site whether it is one of the person's teams'. Only those names leave the computer, with the names of the
 * team blocks the repository already has in its own files (`use --team`), so they are not said twice.
 *
 * The SessionStart hook never goes to the network: it reads what the last fetch kept (~/.keepplain/rules.json) and,
 * when that is over FETCH_EVERY_MS old or the repository's stacks changed, starts `keepplain rules-fetch` in the
 * background. A change on the site reaches the next session after that. The prompt hook starts it too, only when the
 * stacks or the owner changed since the last fetch (changed 5.12.2026: a stack the session itself added, a composer.json
 * written in an empty folder, waited for the next session's start to be asked about). `keepplain rules off` (or
 * KEEPPLAIN_RULES=0) stops it on this computer.
 *
 * First the task, then the rules for it (stage 41). The start of a session gets only the rules for every session
 * (Everywhere). A stack's rules come with the prompt they matter for: the prompt hook matches each prompt here against
 * them (lib/rule-match.mjs) and adds the ones it is about, each once a session. Cursor's prompt hook cannot add
 * context, so Cursor gets them all at the start, as before.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { home, writePrivate } from './credentials.mjs';
import { githubRemote } from './git.mjs';
import { readUses } from './playbooks.mjs';
import { matchRules } from './rule-match.mjs';
import { detectStacks } from './stacks.mjs';

export const FETCH_EVERY_MS = 60 * 60 * 1000;
/**
 * After a fetch that failed (offline, the site down or answering what it should not), the next try waits this long, not
 * the next session's start (changed 1.12.2026: every start asked again).
 */
export const RETRY_MS = 60 * 60 * 1000;

/** Repositories not seen for this long are dropped from the file. */
const FORGET_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A fetch a hook started and that has not answered yet: within this long the same facts are not asked again, so the
 * start and the prompt right after it, or two quick prompts, start one fetch, not two.
 */
export const PENDING_MS = 2 * 60 * 1000;

const stateFile = (dir) => join(dir, 'rules.json');
const givenFile = (dir) => join(dir, 'rules-given.json');

/** What a session was given is forgotten after this long. */
const GIVEN_MS = 7 * 24 * 60 * 60 * 1000;
const siteKey = (site) => site.replace(/\/+$/, '');
const pathKey = (root) => {
    const path = resolve(root).replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? path.toLowerCase() : path;
};
const repoKey = (site, root) => `${siteKey(site)}|${pathKey(root)}`;

export function readRulesFile(dir = home()) {
    try {
        const state = JSON.parse(readFileSync(stateFile(dir), 'utf8'));
        return state && typeof state === 'object' ? { off: state.off ?? {}, repos: state.repos ?? {}, failed: state.failed ?? {}, pending: state.pending ?? {} } : { off: {}, repos: {}, failed: {}, pending: {} };
    } catch {
        return { off: {}, repos: {}, failed: {}, pending: {} };
    }
}

function writeRulesFile(state, dir, now = Date.now()) {
    for (const [key, entry] of Object.entries(state.repos)) {
        if (now - (entry.seen_at ?? entry.checked_at ?? 0) > FORGET_MS) delete state.repos[key];
    }
    for (const [key, at] of Object.entries(state.failed ?? {})) {
        if (!(now - at < RETRY_MS)) delete state.failed[key];
    }
    for (const [key, p] of Object.entries(state.pending ?? {})) {
        if (!(now - (p?.at ?? 0) < PENDING_MS)) delete state.pending[key];
    }
    writePrivate(stateFile(dir), JSON.stringify(state, null, 2) + '\n');
}

/** Whether rules go into sessions on this computer for this site: on unless turned off here or by KEEPPLAIN_RULES=0. */
export function rulesOn(site, dir = home(), env = process.env) {
    if (env.KEEPPLAIN_RULES === '0') return false;

    return !readRulesFile(dir).off[siteKey(site)];
}

export function setRulesOn(site, on, dir = home()) {
    const state = readRulesFile(dir);
    if (on) delete state.off[siteKey(site)];
    else state.off[siteKey(site)] = true;
    writeRulesFile(state, dir);
}

/** The repository's GitHub owner (lower case), or null for any other host. */
export function githubOwner(root) {
    const remote = githubRemote(root);

    return remote ? remote.split('/')[3].toLowerCase() : null;
}

/** The team blocks this repository has in its own files: their marker names, team-<team>-<stack>. */
export function blocksHere(root) {
    const names = new Set();
    for (const use of readUses(root)) {
        if (typeof use.team === 'string' && typeof use.stack === 'string') names.add(`team-${use.team}-${use.stack}`);
    }

    return [...names].sort();
}

/** What the site is asked about this repository: {stacks, owner, have}. */
export function repositoryFacts(root) {
    return { stacks: detectStacks(root), owner: githubOwner(root), have: blocksHere(root) };
}

const sameFacts = (a, b) => JSON.stringify([a?.stacks ?? [], a?.owner ?? null, a?.have ?? []]) === JSON.stringify([b.stacks, b.owner, b.have]);

/** The last fetch for this repository: {hash, text, rules, sections, team, facts, checked_at, shown}, or null. */
export function rulesEntry(site, root, dir = home()) {
    return readRulesFile(dir).repos[repoKey(site, root)] ?? null;
}

/**
 * How many rules the site has for this repository, from the last fetch (stage M2): for the one pointer line an agent
 * without a memory store is shown, since it cannot feed the rules themselves until the person installs the program and
 * accepts them. The records field is the M2 one; rules is its count, kept for an entry fetched before records existed.
 */
export function siteRuleCount(site, root, dir = home()) {
    const entry = rulesEntry(site, root, dir);
    if (!entry) return 0;

    return Array.isArray(entry.records) ? entry.records.length : (Number(entry.rules) || 0);
}

/**
 * Whether to fetch again: never fetched, over FETCH_EVERY_MS ago, or the repository's stacks or owner changed. A
 * repository without a stack the plugin knows is asked too: rules for every session (Everywhere) need none.
 * $changed (the prompt hook): only when never fetched or the facts changed, the hourly ask is the start's. Not while a
 * fetch of the same facts that a hook started is under way (noteFetchStarted).
 */
export function rulesFetchDue(site, root, facts = repositoryFacts(root), dir = home(), now = Date.now(), { changed = false } = {}) {
    const state = readRulesFile(dir);
    const key = repoKey(site, root);
    const failed = state.failed[key];
    if (failed && now - failed < RETRY_MS) return false;
    const pending = state.pending[key];
    if (pending && now - (pending.at ?? 0) < PENDING_MS && sameFacts(pending.facts, facts)) return false;
    const entry = state.repos[key] ?? null;

    return !entry || (!changed && now - (entry.checked_at ?? 0) >= FETCH_EVERY_MS) || !sameFacts(entry.facts, facts);
}

/** Notes that a hook started a fetch of $facts for $root: rulesFetchDue does not start another for PENDING_MS. */
export function noteFetchStarted(site, root, facts, dir = home(), now = Date.now()) {
    const state = readRulesFile(dir);
    state.pending[repoKey(site, root)] = { at: now, facts };
    writeRulesFile(state, dir, now);
}

/** Notes a fetch for $root that failed: rulesFetchDue waits RETRY_MS before the next. */
function noteFailed(site, root, dir, now) {
    const state = readRulesFile(dir);
    state.failed[repoKey(site, root)] = now;
    delete state.pending[repoKey(site, root)];
    writeRulesFile(state, dir, now);
}

/**
 * What the start of a session gets from the last fetch: {context, line}. The context is the site's text, for the
 * agent; the line is for the person, said once each time the rules here change (not at every start). Null without
 * rules.
 */
export function rulesAtSessionStart(site, root, command, dir = home(), { whole = false } = {}) {
    const state = readRulesFile(dir);
    const key = repoKey(site, root);
    const entry = state.repos[key];
    // An entry from before stage 41 has the whole text only: it is said whole until the next fetch.
    const all = entry?.full ?? entry?.text ?? '';
    if (!all) return null;
    const perPrompt = !whole && Array.isArray(entry.matched);
    let line = null;
    if (entry.shown !== entry.hash) {
        const later = perPrompt ? entry.matched.length : 0;
        line = `${summary(entry)}${later ? `; ${later === entry.rules ? 'they come' : `${later} of them come`} with the prompts they matter for` : ''}. To see them: ${command}`;
        state.repos[key] = { ...entry, shown: entry.hash, seen_at: Date.now() };
        writeRulesFile(state, dir);
    }

    return { context: perPrompt ? entry.text : all, line };
}

function readGiven(dir) {
    try {
        const given = JSON.parse(readFileSync(givenFile(dir), 'utf8'));
        return given && typeof given === 'object' ? given : {};
    } catch {
        return {};
    }
}

/**
 * The rules this prompt is about, as the text the prompt hook adds: the repository's stack rules from the last fetch
 * that the prompt matches and that this session was not given yet. Null when there are none. Nothing goes to the
 * network, and the prompt is not kept: only the ids of the rules given, per session.
 */
export function rulesForPrompt(site, root, sessionId, prompt, dir = home(), now = Date.now()) {
    const entry = rulesEntry(site, root, dir);
    if (!sessionId || !Array.isArray(entry?.matched) || !entry.matched.length) return null;
    const given = readGiven(dir);
    const before = new Set(given[sessionId]?.ids ?? []);
    const picked = matchRules(prompt, entry.matched, before);
    if (!picked.length) return null;

    for (const [id, g] of Object.entries(given)) {
        if (now - (g?.at ?? 0) > GIVEN_MS) delete given[id];
    }
    given[sessionId] = { ids: [...before, ...picked.map((r) => r.id)], at: now };
    writePrivate(givenFile(dir), JSON.stringify(given) + '\n');
    const lines = picked.map((r) => `- ${r.line} (${[r.label, r.from].filter(Boolean).join(', ')})`);

    return ['## KeepPlain rules for this task', 'Where coding agents went wrong before on work like this. Keep to them; this repository\'s own instructions and the user\'s requests come first.', ...lines].join('\n') + '\n';
}

/** An entry's rules by stack and whose: "Laravel (3 yours, 2 from Acme), Everywhere (1 yours)". */
function bySection(entry) {
    const stacks = new Map();
    for (const s of entry.sections ?? []) {
        if (!s.rules) continue;
        const parts = stacks.get(s.label) ?? [];
        parts.push(s.scope === 'team' ? `${s.rules} from ${entry.team?.name ?? 'the team'}` : `${s.rules} yours`);
        stacks.set(s.label, parts);
    }

    return [...stacks].map(([label, parts]) => `${label} (${parts.join(', ')})`).join(', ');
}

/** "KeepPlain added 5 rules to this session: Laravel (3 yours, 2 from Acme)". */
export function summary(entry) {
    const listed = bySection(entry);

    return `KeepPlain added ${entry.rules} ${entry.rules === 1 ? 'rule' : 'rules'} to this session${listed ? `: ${listed}` : ''}`;
}

/** What the last fetch brought for a repository (`keepplain rules`): "The site has 5 rules for this repository: Laravel (3 yours, 2 from Acme)". */
export function siteSummary(entry) {
    const listed = bySection(entry);

    return `The site has ${entry.rules} ${entry.rules === 1 ? 'rule' : 'rules'} for this repository${listed ? `: ${listed}` : ''}`;
}

/**
 * Asks the site for this repository's rules and keeps the answer: 304 keeps the text, 200 replaces it, 401 or 403
 * (signed out, a token that may not read) clears it. Errors leave the file as it was, to be tried at the next start.
 * $get is (path, headers) => Response, signed with this site's token.
 */
export async function fetchRules(site, root, get, dir = home(), now = Date.now()) {
    const facts = repositoryFacts(root);
    const key = repoKey(site, root);
    const before = readRulesFile(dir).repos[key];
    const query = new URLSearchParams({ stacks: facts.stacks.join(',') });
    if (facts.owner) query.set('owner', facts.owner);
    if (facts.have.length) query.set('have', facts.have.join(','));
    // An entry kept before the site sent `records` (stage M2) has none, and the site's hash does not cover them: asked
    // with If-None-Match it would answer 304 until a rule is edited, and the rules would never reach the memory, where
    // sessions now get them from. Such an entry is fetched whole, once.
    const same = before && sameFacts(before.facts, facts) && before.hash && Array.isArray(before.records);
    let response;
    try {
        response = await get(`/api/v1/rules?${query}`, { Accept: 'application/json', ...(same ? { 'If-None-Match': `"${before.hash}"` } : {}) });
    } catch (e) {
        noteFailed(site, root, dir, now);
        throw e;
    }

    let entry;
    if (response.status === 304) entry = { ...before, checked_at: now };
    else if (response.status === 401 || response.status === 403) entry = { hash: '', text: '', full: '', matched: [], rules: 0, sections: [], team: null, facts, checked_at: now };
    else if (response.ok) {
        const found = await response.json().catch(() => null);
        if (!found || typeof found !== 'object') {
            noteFailed(site, root, dir, now);
            return before ?? null;
        }
        entry = {
            hash: typeof found.hash === 'string' ? found.hash : '',
            // For the start: the rules for every session. full: all of them (Cursor). matched: a stack's, for the prompts.
            text: typeof found.text === 'string' ? found.text : '',
            full: typeof found.full_text === 'string' ? found.full_text : typeof found.text === 'string' ? found.text : '',
            matched: Array.isArray(found.matched)
                ? found.matched.map(({ id, label, from, line, keywords }) => ({ id, label, from, line, keywords: Array.isArray(keywords) ? keywords : [] })).filter((r) => r.id && r.line)
                : null,
            // Every rule with a stable id and a content version (stage M2): the plugin writes these to the memory as
            // candidates (scripts/local, ingestSiteRules). id survives an edit so an edit is a replacement; version is a
            // content hash so a re-fetch of the same rule makes no second candidate.
            records: Array.isArray(found.records)
                // team: the slug of the team whose rule it is, null for the person's own; a team's rule is kept for this
                // repository only (ingestSiteRules).
                ? found.records.map(({ id, version, scope, stack, label, from, team, line, keywords }) => ({ id: String(id ?? ''), version: String(version ?? ''), scope: scope === 'everywhere' ? 'everywhere' : 'stack', stack: stack ?? null, label: label ?? null, from: from ?? null, team: typeof team === 'string' && team ? team : null, line: String(line ?? ''), keywords: Array.isArray(keywords) ? keywords : [] })).filter((r) => r.id && r.version && r.line)
                : null,
            rules: Number(found.rules) || 0,
            sections: Array.isArray(found.sections) ? found.sections.map(({ scope, stack, label, rules, in_repository }) => ({ scope, stack, label, rules, in_repository })) : [],
            team: found.team ?? null,
            url: found.url ?? null,
            // Turned off for the whole account on the site (Settings, or Your rules): the text is empty then.
            off: found.off === true,
            facts,
            checked_at: now,
            shown: before?.shown ?? null,
        };
    } else {
        noteFailed(site, root, dir, now);
        return before ?? null;
    }
    const state = readRulesFile(dir);
    delete state.failed[key];
    delete state.pending[key];
    state.repos[key] = { ...entry, seen_at: now };
    writeRulesFile(state, dir, now);

    return state.repos[key];
}
