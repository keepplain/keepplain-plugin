// Auto mode "team" decided on this computer (lib/teams.mjs): the teams /api/v1/me lists, kept an hour per site and
// sign-in, and the site's rule for whose repository a remote is (TeamRouter::byRepository).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { keptTeams, saveTeams, teamDecision, teamOf } from '../scripts/lib/teams.mjs';

const SITE = 'https://keepplain.test';
const me = (teams, extra = {}) => ({ username: 'mara', teams, ...extra });
const acme = { slug: 'acme', name: 'Acme', github_owners: ['Acme-Inc'], repositories: ['old-acme/billing'], auto_capture: true };
const kept = (answer, token = 'kp_a') => {
    const dir = mkdtempSync(join(tmpdir(), 'kp-teams-'));
    saveTeams(SITE, token, answer, dir, 1000);
    return { dir, teams: keptTeams(SITE, token, dir, 2000) };
};
const gh = (name) => `https://github.com/${name}`;

test('a team repository by its owner, or by a name the site lists for it (renamed, moved); anything else is not', () => {
    const { teams } = kept(me([acme]));
    assert.equal(teamOf(teams, gh('acme-inc/shop'))?.slug, 'acme', 'by the owner, any case');
    assert.equal(teamOf(teams, gh('Old-Acme/Billing'))?.slug, 'acme', 'a clone made before the move');
    assert.equal(teamOf(teams, gh('old-acme/other')), null, 'another repository of that old owner');
    assert.equal(teamOf(teams, gh('mara/notes')), null);
    assert.equal(teamOf(teams, 'https://gitlab.com/acme-inc/shop'), null);
    assert.equal(teamOf(teams, null), null);
    assert.deepEqual(teamDecision(teams, gh('acme-inc/shop')).team.slug, 'acme');
    assert.equal(teamDecision(teams, gh('mara/notes')).why, 'not a team repository');
});

test('two teams claiming it: neither, as the site decides', () => {
    const { teams } = kept(me([acme, { ...acme, slug: 'acme-ops', name: 'Acme Ops' }]));
    assert.equal(teamOf(teams, gh('acme-inc/shop')), null);
    assert.equal(teamDecision(teams, gh('acme-inc/shop')).why, 'not a team repository');
});

test('a team that does not ask, or waits for the person to agree: held, with where to agree', () => {
    assert.equal(teamDecision(kept(me([{ ...acme, auto_capture: false }])).teams, gh('acme-inc/shop')).why, 'not a team repository');
    const waiting = teamDecision(kept(me([{ ...acme, consent_pending: true, consent_url: 'https://keepplain.test/teams/acme/consent' }])).teams, gh('acme-inc/shop'));
    assert.equal(waiting.why, 'waiting for your consent');
    assert.match(waiting.log, /the Acme team changed what it sees and waits for you to agree: https:\/\/keepplain\.test\/teams\/acme\/consent/);
});

test('a list the site cut short is said so; a repository outside it and its owners is not a team\'s', () => {
    const { teams } = kept(me([{ ...acme, repositories: [], repositories_truncated: true }]));
    const d = teamDecision(teams, gh('old-acme/billing'));
    assert.equal(d.why, 'not a team repository');
    assert.match(d.log, /cut the list of a team's repositories short: one under the team's GitHub owners always counts/);
    assert.equal(teamDecision(teams, gh('acme-inc/shop')).team.slug, 'acme');
});

test('a site that does not list repositories: the owners alone', () => {
    const { teams } = kept(me([{ slug: 'acme', name: 'Acme', github_owners: ['acme-inc'], auto_capture: true }]));
    assert.equal(teamOf(teams, gh('acme-inc/shop'))?.slug, 'acme');
    assert.equal(teamOf(teams, gh('old-acme/billing')), null);
});

test('kept an hour, for this site and this sign-in only; another format is asked for again', () => {
    const { dir } = kept(me([acme]));
    assert.ok(keptTeams(SITE, 'kp_a', dir, 1000 + 3599_000));
    assert.equal(keptTeams(SITE, 'kp_a', dir, 1000 + 3600_000), null, 'an hour old');
    assert.equal(keptTeams(SITE, 'kp_b', dir, 2000), null, 'another account signed in');
    assert.equal(keptTeams('https://other.test', 'kp_a', dir, 2000), null, 'another site');
    assert.equal(keptTeams(SITE, null, dir, 2000), null, 'signed out');
    assert.ok(!readFileSync(join(dir, 'teams.json'), 'utf8').includes('kp_a'), 'the token itself is not kept');
    const file = JSON.parse(readFileSync(join(dir, 'teams.json'), 'utf8'));
    writeFileSync(join(dir, 'teams.json'), JSON.stringify({ ...file, format: 2 }));
    assert.equal(keptTeams(SITE, 'kp_a', dir, 2000), null, 'a format it does not know');
    writeFileSync(join(dir, 'teams.json'), '{not json');
    assert.equal(keptTeams(SITE, 'kp_a', dir, 2000), null);
});
