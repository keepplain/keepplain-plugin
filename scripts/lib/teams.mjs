/**
 * The person's teams as /api/v1/me lists them, kept on this computer (~/.keepplain/teams.json, private like the
 * sign-in), for auto mode "team" to decide here whether a session's repository is a team's (changed 1.12.2026: each
 * sync asked the site with the repository's address, ?remote=, for repositories of no team too).
 *
 * Kept whenever /api/v1/me is asked anyway (login, whoami, auto on, share auto, the import of past sessions), and asked
 * again by auto mode when older than TEAMS_MS: at most once an hour, with no repository named. An hour, not a day: a
 * session held as not a team's is looked at again as it grows and when it ends, so a repository just added to a team is
 * picked up within the hour, the session going on included; `keepplain whoami` or `keepplain auto on` take it at once.
 * A list of another site or sign-in (a hash of the token), or of a format this program does not know, is not used: it
 * is asked for again.
 *
 * What a team's repositories are (TeamRouter::byRepository on the site): its GitHub owners', and beyond them the names
 * the site lists for the person (`repositories`: the team's own repositories with the names they had, for a member who
 * sees every session of the team, and the names the person's own sessions gave; never one only another member's
 * session knows). So a repository the site knows of only from someone else's session is not a team's here: its session
 * stays with the person, the safe side. A list the site cut short (`repositories_truncated`) is told in the log.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { home, writePrivate } from './credentials.mjs';

export const TEAMS_MS = 3600_000;
/** The shape of teams.json; another one is asked for again. */
const FORMAT = 1;

const file = (dir) => join(dir, 'teams.json');
const signedAs = (token) => (token ? createHash('sha256').update(token).digest('hex').slice(0, 16) : null);
const lower = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string').map((x) => x.toLowerCase()) : null);

/** The teams of /api/v1/me's answer $me as this program keeps and decides by them; [] for none. */
export function teamsOf(me) {
    return (Array.isArray(me?.teams) ? me.teams : []).map((t) => ({
        slug: t.slug,
        name: t.name ?? null,
        auto_capture: Boolean(t.auto_capture),
        // The team changed what it sees and waits for the person to agree (TeamConsent): its sessions wait too.
        consent_pending: Boolean(t.consent_pending),
        consent_url: typeof t.consent_url === 'string' ? t.consent_url : null,
        owners: lower(t.github_owners) ?? [],
        // The full names a team has beyond its owners: null from a site that does not say them, so the owners decide.
        repositories: lower(t.repositories),
        truncated: Boolean(t.repositories_truncated ?? me.repositories_truncated),
        // Whether a member may keep a session of the team's repositories private (the team's settings, 2.12.2026). A
        // site that does not say it let everyone keep one: true, as it was.
        members_keep_private: t.members_keep_private !== false,
    }));
}

/** Keeps the teams of /api/v1/me's answer $me for $site and the sign-in $token. */
export function saveTeams(site, token, me, dir = home(), now = Date.now()) {
    if (!token || !me || !Array.isArray(me.teams)) return;
    const teams = teamsOf(me);
    try {
        writePrivate(file(dir), JSON.stringify({ format: FORMAT, site: site.replace(/\/+$/, ''), signed: signedAs(token), user: me.username ?? null, at: now, teams }, null, 2) + '\n');
    } catch {
        // Not written: auto mode asks again.
    }
}

/** The teams kept for $site and the sign-in $token, when younger than TEAMS_MS: [{slug, name, auto_capture, …}], else null. */
export function keptTeams(site, token, dir = home(), now = Date.now()) {
    try {
        const kept = JSON.parse(readFileSync(file(dir), 'utf8'));
        if (kept?.format !== FORMAT || !token || kept.site !== site.replace(/\/+$/, '') || kept.signed !== signedAs(token) || !Array.isArray(kept.teams)) return null;
        return now - kept.at >= 0 && now - kept.at < TEAMS_MS ? kept.teams : null;
    } catch {
        return null;
    }
}

/**
 * The one team among $teams whose repository $remote is (https://github.com/<owner>/<name>), as the site decides it
 * (TeamRouter::byRepository): a team claiming its owner; none claiming it, a team naming the repository itself; none when
 * no team or several do.
 */
export function teamOf(teams, remote) {
    const matches = claimants(teams, remote);

    return matches.length === 1 ? matches[0] : null;
}

/**
 * The teams among $teams whose repository $remote is (TeamRouter::claimants on the site): those claiming its GitHub
 * owner; none of them, those naming the repository itself. [] for a session outside a GitHub repository.
 */
export function claimants(teams, remote) {
    const owner = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\//.exec(remote ?? '')?.[1]?.toLowerCase();
    if (!owner) return [];
    const matches = teams.filter((t) => t.owners.includes(owner));
    const name = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)$/.exec(remote)?.[1]?.toLowerCase();

    return matches.length || !name ? matches : teams.filter((t) => t.repositories?.includes(name));
}

/**
 * Whether a session of $team's repository may stay with the person (TeamRouter::mayKeep): the team lets its members
 * keep one, or it waits for the person to agree to its settings, and until then the old terms hold.
 */
export const mayKeep = (team) => team.members_keep_private !== false || Boolean(team.consent_pending);

/** A team as the site's words name it. */
const called = (team) => team.name ?? team.slug;

/**
 * Where a session of $remote goes when $space is asked ('personal', a team's slug, or null for the site to decide), by
 * the site's rule (TeamRouter::route, 2.12.2026): a session goes to the team whose repository it is, and stays with the
 * person only where that team lets it. One rule for the preview, the send, auto mode and the import of past sessions.
 *
 *   {space: 'team', team}            to that team: named, or the one team of the repository
 *   {space: 'personal'}              the person's own: asked, or no team's repository, or several teams' that all let it
 *   {space: 'choose'}                several teams' repository, one of which keeps its sessions: the team must be named
 *   {refused: reason, message}       what the site would refuse, in its words: not_your_team, not_this_teams_repository,
 *                                    no_repository, team_keeps_sessions; name_the_team for 'choose' at the send
 *
 * With each: claimants (the repository's teams), keep_private (whether it may stay with the person here).
 */
export function routeSession(teams, remote, space = null) {
    const claim = claimants(teams, remote);
    const holding = claim.filter((t) => !mayKeep(t));
    const facts = { claimants: claim, keep_private: holding.length === 0 };
    const refuse = (reason, message) => ({ ...facts, refused: reason, message });
    if (space === 'personal') {
        // Every team that keeps them, as the site names them (checked against the site, 2.12.2026).
        const names = holding.map(called).join(', ');
        if (holding.length) return refuse('team_keeps_sessions', `This session is from ${names}'s repository, and ${names} does not let its sessions stay private: it goes to the team, and who there sees it is up to the team's settings.`);
        return { ...facts, space: 'personal' };
    }
    if (space) {
        const team = teams.find((t) => t.slug === space);
        if (!team) return refuse('not_your_team', `You are not in a team called "${space}". Your teams: ${teams.map((t) => t.slug).join(', ') || 'none'}.`);
        if (!claim.includes(team)) {
            if (!/^https:\/\/github\.com\//.test(remote ?? '')) return refuse('no_repository', `A session outside a GitHub repository stays private: it cannot go to ${called(team)}.`);
            return refuse('not_this_teams_repository', `This repository is not ${called(team)}'s: only sessions from ${called(team)}'s repositories go to it.`);
        }
        return { ...facts, space: 'team', team };
    }
    // The repository's one team, unless it waits for the person to agree to what it sees now: until then the session
    // stays with them (TeamRouter::agreed, heldBack; the site made such a draft private where the preview said the team,
    // checked against the site 3.12.2026). A team named by hand takes it all the same.
    if (claim.length === 1) return claim[0].consent_pending ? { ...facts, space: 'personal', held: claim[0] } : { ...facts, space: 'team', team: claim[0] };
    if (holding.length) return { ...facts, space: 'choose' };

    return { ...facts, space: 'personal' };
}

/** The site's refusal of a session of several teams' repository sent with no team named (routeSession's 'choose'). */
export function nameTheTeam(route) {
    const holding = route.claimants.filter((t) => !mayKeep(t)).map(called).join(', ');

    return { refused: 'name_the_team', message: `This repository belongs to several of your teams (${route.claimants.map((t) => t.slug).join(', ')}), and ${holding} does not let its sessions stay private: name the team the session goes to.` };
}

/** The reasons the site refuses a space for (error.reason of a 422 from POST /api/v1/imports). */
export const SPACE_REFUSALS = ['not_your_team', 'not_this_teams_repository', 'no_repository', 'team_keeps_sessions', 'name_the_team'];

/**
 * Auto mode "team" for a session of $remote: {team} to send it there, or {why, log} to hold it — not a team's repository
 * that asks for its sessions (with a word when a list was cut short), or a team that waits for the person's consent.
 */
export function teamDecision(teams, remote) {
    const route = routeSession(teams, remote);
    // Several teams' repository, one of which keeps its sessions: the person names the team, auto mode does not choose.
    if (route.space === 'choose') return { why: 'name the team', log: `skipped: ${nameTheTeam(route).message} Auto mode does not choose: send it with --team=<slug> (looked at again when the session grows).` };
    // A team that waits for the person's consent holds its sessions back (route.held): said so below, not as no team's.
    const team = route.space === 'team' ? route.team : (route.held ?? null);
    if (!team?.auto_capture) {
        const cut = teams.some((t) => t.truncated) ? ' The site cut the list of a team\'s repositories short: one under the team\'s GitHub owners always counts.' : '';
        return { why: 'not a team repository', log: `skipped: not a repository of a team that asks for automatic sending (looked at again when the session grows).${cut}` };
    }
    if (team.consent_pending) {
        return { why: 'waiting for your consent', log: `skipped: the ${team.name ?? team.slug} team changed what it sees and waits for you to agree${team.consent_url ? `: ${team.consent_url}` : ''} (looked at again when the session grows; keepplain whoami takes your answer at once)` };
    }

    return { team };
}
