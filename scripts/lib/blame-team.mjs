/**
 * Team blame (the site's docs/team-blame-plan.md, owner 7.12.2026): with the local index on, `keepplain blame`, the
 * app's Blame screen and the editor read the sessions behind a file's commits from this computer, which holds the
 * person's own sessions only. In a team's repository a teammate's commit has its session on the site: this asks the
 * site (POST /api/v1/blame, BlameSessions) about the commits no session here surely made, and the site's rules alone
 * decide what comes back: sessions the person reads (team), sessions they may only see in the team's list (closed),
 * nothing at all where the team shows members only their own.
 *
 * What goes: what the blame sent the site before the local index (project key, path, and each commit's sha, path,
 * title, Agent-Session trailers, dates); never code, a line's text, uncommitted lines or a repository of no team.
 * Asked only when all hold: signed in to the site, the site over https (or this computer's own for development), the
 * repository is a team's as the kept list of teams says (lib/teams.mjs, claimants), and team blame is on (on by
 * default; `keepplain blame team off`, the app's setting, KEEPPLAIN_BLAME_TEAM=0).
 *
 * The site's answer is data from the network: only the fields below, of their types and lengths, a page of the same
 * site as its url, and no control characters in its words (a title with ESC would write into the terminal). Answers
 * are kept CACHE_MS a commit, so an editor opening file after file stays under the site's 20 asks a minute; a 429
 * pauses asking for the time the site says.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { home as credentialsHome, writePrivate } from './credentials.mjs';
import { request } from './http.mjs';
import { claimants, keptTeams, saveTeams } from './teams.mjs';

/** How a local session found by these alone may be someone else's commit: the site is asked about it too. */
export const WEAK = new Set(['edits_before', 'path']);

/** The ways the site names a session (BlameSessions::FOUND_BY). */
const FOUND_BY = new Set(['agent_session', 'commit', 'team_commit', 'path', 'edits_before']);

/** Commits one request carries (BlameSessions::MAX_COMMITS). */
const PER_REQUEST = 100;

/** Sessions of one commit kept from an answer, of each kind. */
const PER_COMMIT = 20;

const CACHE_MS = 10 * 60_000;
const CACHE_MAX = 2000;
const TIMEOUT_MS = 30_000;

const SHA = /^[0-9a-f]{40}$/;
const BUILD_ID = /^[0-9A-Za-z]{10,40}$/;
const AGENT = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SESSION_ID = /^[A-Za-z0-9_.:-]{1,100}$/;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
// C0 and C1 controls (ESC among them), zero-width marks, and the bidi overrides that turn text around on screen.
const UNSAFE = new RegExp('[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]', 'g');

const file = (dir) => join(dir, 'blame.json');
const signedAs = (token) => createHash('sha256').update(String(token)).digest('hex').slice(0, 16);

/** Whether team blame is on: on unless the person turned it off, or KEEPPLAIN_BLAME_TEAM=0. */
export function blameTeamOn(dir = credentialsHome(), env = process.env) {
    if (env.KEEPPLAIN_BLAME_TEAM === '0') return false;
    try {
        return JSON.parse(readFileSync(file(dir), 'utf8'))?.team !== false;
    } catch {
        return true;
    }
}

export function setBlameTeam(on, dir = credentialsHome()) {
    writePrivate(file(dir), JSON.stringify({ team: Boolean(on) }) + '\n');
}

/** Whether $site may be sent a sign-in: https, or plain http to this computer only (a development site). */
export function safeSite(site) {
    try {
        const url = new URL(site);
        if (url.protocol === 'https:') return true;
        return url.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost|.+\.test)$/i.test(url.hostname);
    } catch {
        return false;
    }
}

/** Words from the site as they may be shown: no control characters, spaces made one, at most $max characters. */
export function cleanText(value, max) {
    if (typeof value !== 'string') return null;
    const text = value.replace(UNSAFE, ' ').replace(/\s+/g, ' ').trim();

    return text ? text.slice(0, max) : null;
}

/** A page of $site from its answer, or null: another host, another scheme, or not a session's page (/b/…). */
export function siteUrl(value, site) {
    if (typeof value !== 'string' || value.length > 500) return null;
    try {
        const url = new URL(value);
        return url.origin === new URL(site).origin && /^\/b\/[^/]+$/.test(url.pathname) && !url.username && !url.password ? url.href : null;
    } catch {
        return null;
    }
}

const when = (value) => (typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? value : null);
const agentOf = (value) => (typeof value === 'string' && AGENT.test(value) ? value : null);

/** One session the person reads, as kept from the site's answer; null when it is not one. */
function readSession(s, site) {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !BUILD_ID.test(s.id)) return null;
    const mine = s.mine === true;

    return {
        id: s.id, remote: true, agent: agentOf(s.agent),
        agents: (Array.isArray(s.agents) ? s.agents : []).map(agentOf).filter(Boolean).slice(0, 10),
        title: cleanText(s.title, 300), url: siteUrl(s.url, site), own: s.own === true,
        found_by: FOUND_BY.has(s.found_by) ? s.found_by : null, at: when(s.at),
        author: cleanText(s.author, 64), mine,
        ...(mine ? { session_ids: (Array.isArray(s.session_ids) ? s.session_ids : []).filter((id) => typeof id === 'string' && SESSION_ID.test(id)).slice(0, 50) } : {}),
    };
}

/** One session the person may only see in the team's list: whose, in which team, its page. */
function closedSession(s, site) {
    if (!s || typeof s !== 'object') return null;
    const url = siteUrl(s.url, site);
    if (!url) return null;

    return { agent: agentOf(s.agent), author: cleanText(s.author, 64), team: typeof s.team === 'string' && SLUG.test(s.team) ? s.team : null, url, found_by: FOUND_BY.has(s.found_by) ? s.found_by : null };
}

/**
 * The site's answer as kept: for each commit asked about, {team, closed, none}. A commit not asked about, or not a
 * commit, is left out; so is everything the fields above do not name.
 */
export function cleanAnswer(raw, asked, site) {
    const out = {};
    const commits = raw && typeof raw === 'object' && raw.commits && typeof raw.commits === 'object' ? raw.commits : {};
    for (const [key, found] of Object.entries(commits)) {
        const sha = key.toLowerCase();
        if (!SHA.test(sha) || !asked.has(sha) || !found || typeof found !== 'object') continue;
        out[sha] = {
            team: (Array.isArray(found.sessions) ? found.sessions : []).slice(0, PER_COMMIT).map((s) => readSession(s, site)).filter(Boolean),
            closed: (Array.isArray(found.closed) ? found.closed : []).slice(0, PER_COMMIT).map((s) => closedSession(s, site)).filter(Boolean),
            none: ['not_found', 'not_sent'].includes(found.none) ? found.none : null,
        };
    }

    return out;
}

/** Whether the site is asked about $commit: none of this computer's sessions surely made it. */
export function needsTeam(commit) {
    return !commit.sessions?.length || commit.sessions.every((s) => WEAK.has(s.found_by));
}

/**
 * The site's $found put on $commit: the sessions the person reads that this computer does not hold ($isLocal: an agent
 * session id the local index has), and those they may only see. A commit someone's session made has a session.
 */
export function mergeTeam(commit, found, isLocal = () => false) {
    commit.team = found.team.filter((s) => !(s.mine && s.session_ids?.some((id) => isLocal(id))));
    commit.closed = found.closed;
    if (commit.team.length || commit.closed.length) commit.none = null;
}

// Answers kept a while, and the pause a 429 asks for: per site and sign-in, for this process (serve lives long).
const cache = new Map();
const paused = new Map();

function remember(key, value, now) {
    cache.delete(key);
    cache.set(key, { at: now, value });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

/** Forgets every kept answer (a sign-in changed, a test). */
export function forgetTeamAnswers() {
    cache.clear();
    paused.clear();
}

/** One request to the site with the sign-in: JSON back, or an Error with its status. No redirect is followed. */
async function call(site, token, method, path, json, send = request) {
    const response = await send(site.replace(/\/+$/, '') + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
        ...(json ? { body: JSON.stringify(json) } : {}),
    });
    if (response.ok) return response.json();
    const seconds = Number(response.headers.get('retry-after'));
    // The status only: the site's words are not shown as they are, and the sign-in is never in a message.
    throw Object.assign(new Error(`The site answered ${response.status}.`), { status: response.status, retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000 });
}

/**
 * Whether and how the site is asked for $root's commits: {status, ask?}. status: ok (ask is there), off,
 * not_signed_in, signed_out (the sign-in was not accepted), unsafe_site, not_team, unreachable (the list of teams could
 * not be had), rate_limited; lookUp adds no_project.
 */
export async function teamAsker({ site, token, remote, dir = credentialsHome(), env = process.env, send = request, now = Date.now }) {
    if (!blameTeamOn(dir, env)) return { status: 'off' };
    // Not signed in: nothing to ask with, and nothing to say (the local app needs no account).
    if (!token) return { status: 'not_signed_in' };
    if (!site || !safeSite(site)) return { status: 'unsafe_site' };
    const signed = `${site}|${signedAs(token)}`;
    let teams = keptTeams(site, token, dir, now());
    if (!teams) {
        try {
            saveTeams(site, token, await call(site, token, 'GET', '/api/v1/me', null, send), dir, now());
        } catch (e) {
            return { status: e.status === 401 ? 'signed_out' : 'unreachable' };
        }
        teams = keptTeams(site, token, dir, now());
        if (!teams) return { status: 'unreachable' };
    }
    if (!claimants(teams, remote).length) return { status: 'not_team' };
    if ((paused.get(signed) ?? 0) > now()) return { status: 'rate_limited' };

    /** The site's answer for these commits of $body ({project_key, path, commits}), from the kept answers where it can. */
    const ask = async (body) => {
        const key = (c) => `${signed}|${body.project_key}|${c.path ?? body.path}|${c.sha}`;
        const out = {};
        const wanted = [];
        for (const c of body.commits) {
            const kept = cache.get(key(c));
            if (kept && now() - kept.at < CACHE_MS) out[c.sha] = kept.value;
            else wanted.push(c);
        }
        for (let i = 0; i < wanted.length; i += PER_REQUEST) {
            if ((paused.get(signed) ?? 0) > now()) throw Object.assign(new Error('Asked too often: the site asks to wait.'), { status: 429 });
            const part = wanted.slice(i, i + PER_REQUEST);
            let raw;
            try {
                raw = await call(site, token, 'POST', '/api/v1/blame', { project_key: body.project_key, path: body.path, commits: part }, send);
            } catch (e) {
                if (e.status === 429) paused.set(signed, now() + e.retryAfterMs);
                throw e;
            }
            const answer = cleanAnswer(raw, new Set(part.map((c) => c.sha)), site);
            for (const c of part) {
                if (!answer[c.sha]) continue;
                out[c.sha] = answer[c.sha];
                remember(key(c), answer[c.sha], now());
            }
        }

        return out;
    };

    return { status: 'ok', ask, site: new URL(site).origin };
}
