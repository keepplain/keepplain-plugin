import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookUp, renderBlame } from '../scripts/lib/blame.mjs';
import { blameTeamOn, cleanAnswer, cleanText, forgetTeamAnswers, safeSite, setBlameTeam, siteUrl, teamAsker } from '../scripts/lib/blame-team.mjs';
import { saveTeams } from '../scripts/lib/teams.mjs';

const SITE = 'https://keepplain.com';
const TOKEN = 'kp_test_token';
const REMOTE = 'https://github.com/acme/shop';
const sha = (c) => c.repeat(40 / c.length);
const [A, B, C] = [sha('a1'), sha('b2'), sha('c3')];

let dir;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kp-blame-team-'));
    forgetTeamAnswers();
});

const me = (teams = [{ slug: 'acme', github_owners: ['acme'], repositories: [] }]) => ({ username: 'olga', teams });

/** A site that answers $routes ({'POST /api/v1/blame': (body) => [status, json, headers]}) and keeps what it was sent. */
function site(routes) {
    const sent = [];
    const send = async (url, init) => {
        const path = new URL(url).pathname;
        sent.push({ url, path, init, body: init.body ? JSON.parse(init.body) : null });
        const route = routes[`${init.method} ${path}`];
        const [status, json, headers = {}] = route ? route(init.body ? JSON.parse(init.body) : null) : [404, {}];
        return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json', ...headers } });
    };
    return { send, sent };
}

const teamSession = (over = {}) => ({ id: '01JTEAMSESSION0000000000AB', agent: 'codex', agents: ['codex'], title: 'Retry the webhook', url: `${SITE}/b/retry-the-webhook?turn=4`,
    own: true, found_by: 'commit', at: '2026-12-01T10:00:00+00:00', author: 'maya', mine: false, ...over });

test('the site is asked only when signed in, over https, in a team repository, with team blame on', async () => {
    saveTeams(SITE, TOKEN, me(), dir);
    const { send, sent } = site({});
    const ask = (over) => teamAsker({ site: SITE, token: TOKEN, remote: REMOTE, dir, env: {}, send, ...over });

    assert.equal((await ask({ token: '' })).status, 'not_signed_in');
    assert.equal((await ask({ site: 'http://keepplain.com' })).status, 'unsafe_site');
    assert.equal((await ask({ remote: 'https://github.com/someone/else' })).status, 'not_team');
    assert.equal((await ask({ remote: null })).status, 'not_team');
    assert.equal((await ask({ env: { KEEPPLAIN_BLAME_TEAM: '0' } })).status, 'off');
    setBlameTeam(false, dir);
    assert.equal(blameTeamOn(dir, {}), false);
    assert.equal((await ask()).status, 'off');
    setBlameTeam(true, dir);
    const on = await ask();
    assert.equal(on.status, 'ok');
    assert.equal(typeof on.ask, 'function');
    // None of that went to the network: the teams were kept.
    assert.deepEqual(sent, []);
    assert.ok(safeSite('http://localhost:8000') && safeSite('http://coders.test') && !safeSite('ftp://keepplain.com') && !safeSite('not a url'));
});

test('teams not kept are asked for once; a rejected sign-in says so', async () => {
    const { send, sent } = site({ 'GET /api/v1/me': () => [200, me()] });
    assert.equal((await teamAsker({ site: SITE, token: TOKEN, remote: REMOTE, dir, env: {}, send })).status, 'ok');
    assert.equal((await teamAsker({ site: SITE, token: TOKEN, remote: REMOTE, dir, env: {}, send })).status, 'ok');
    assert.deepEqual(sent.map((s) => s.path), ['/api/v1/me']);
    assert.equal(sent[0].init.redirect, 'error');
    assert.equal(sent[0].init.headers.Authorization, `Bearer ${TOKEN}`);

    const refused = site({ 'GET /api/v1/me': () => [401, {}] });
    assert.equal((await teamAsker({ site: SITE, token: 'other', remote: REMOTE, dir: mkdtempSync(join(tmpdir(), 'kp-bt-')), env: {}, send: refused.send })).status, 'signed_out');
});

test("the site's answer keeps only what it may: its own pages, plain words, the commits asked about", () => {
    const answer = cleanAnswer({ commits: {
        [A]: { sessions: [
            teamSession({ title: 'Retry\u001b[2J\u001b]8;;https://evil.example\u0007 the \u202ewebhook', extra: 'dropped' }),
            teamSession({ id: 'x', title: 'not an id' }),
            teamSession({ id: '01JOTHER000000000000000000', url: 'https://evil.example/b/x', agent: 'Codex; rm -rf', found_by: 'magic' }),
            teamSession({ id: '01JMINE0000000000000000000', mine: true, session_ids: ['olga-1', 'bad id with spaces', 7] }),
        ], closed: [{ agent: 'pi', author: 'kai', team: 'acme', url: `${SITE}/b/kai-work`, found_by: 'commit' }, { agent: 'pi', url: 'javascript:alert(1)' }], none: null },
        [sha('d4')]: { sessions: [teamSession()], closed: [], none: null },
        'not-a-sha': { sessions: [teamSession()] },
    } }, new Set([A]), SITE);

    assert.deepEqual(Object.keys(answer), [A]);
    const [first, other, mine] = answer[A].team;
    assert.equal(first.title, 'Retry [2J ]8;;https://evil.example the webhook');
    assert.ok(!/[\u0000-\u001f\u202e]/.test(first.title));
    assert.equal(first.extra, undefined);
    assert.equal(first.session_ids, undefined);
    assert.equal(first.remote, true);
    assert.deepEqual([other.url, other.agent, other.found_by], [null, null, null]);
    assert.deepEqual(mine.session_ids, ['olga-1']);
    assert.equal(answer[A].team.length, 3);
    assert.deepEqual(answer[A].closed, [{ agent: 'pi', author: 'kai', team: 'acme', url: `${SITE}/b/kai-work`, found_by: 'commit' }]);
    assert.equal(siteUrl(`${SITE}/b/x/../../admin`, SITE), null);
    assert.equal(siteUrl('https://user:pw@keepplain.com/b/x', SITE), null);
    assert.equal(cleanText('  a\n\tb  ', 10), 'a b');
});

/** A blame read from git, as lookUp gets it: commits $shas, one line each, with the local sessions $local. */
function read(local = {}) {
    const commits = {};
    const lines = [];
    [A, B, C].forEach((s, i) => {
        commits[s] = { short: s.slice(0, 7), subject: `Commit ${i}`, author: 'git author', author_time: `2026-12-0${i + 1}T10:00:00Z`, path: 'src/webhook.ts', sessions: [], team: [], closed: [], none: 'unknown', local: null };
        lines.push({ n: i + 1, commit: s, text: `line ${i}` });
    });
    const dated = Object.fromEntries([A, B, C].map((s, i) => [s, { committed_at: `2026-12-0${i + 1}T10:00:00Z`, agent_sessions: [] }]));

    return {
        result: { file: 'src/webhook.ts', root: 'F:/shop', rev: 'HEAD', lines, commits },
        context: { pending: Promise.resolve([dated, { after: {}, names: [], last: null }]), projectKey: () => 'project-key', path: 'src/webhook.ts' },
        local,
    };
}

const localAsk = (local) => async (body) => ({ commits: Object.fromEntries(body.commits.map((c) => [c.sha, { sessions: local[c.sha] ?? [], closed: [], none: local[c.sha] ? null : 'not_found' }])) });

test("a commit no session here surely made is asked of the site; the person's own found here is not repeated", async () => {
    saveTeams(SITE, TOKEN, me(), dir);
    const { send, sent } = site({ 'POST /api/v1/blame': (body) => [200, { commits: Object.fromEntries(body.commits.map((c) => [c.sha, c.sha === B
        ? { sessions: [teamSession()], closed: [], none: null }
        : c.sha === C ? { sessions: [teamSession({ id: '01JMINE0000000000000000000', mine: true, author: 'olga', session_ids: ['olga-here'] })], closed: [], none: null }
            : { sessions: [], closed: [], none: 'not_found' }])) }] });
    // A: made here (commit); B: only an edit of mine before it (edits_before), a teammate's on the site; C: nothing here.
    const local = { [A]: [{ id: 'olga-a', agent: 'claude-code', title: 'Mine', found_by: 'commit', own: true }], [B]: [{ id: 'olga-b', agent: 'claude-code', title: 'Earlier edit', found_by: 'edits_before', own: true }] };
    const blame = read(local);
    const out = await lookUp(blame, { ask: localAsk(local), team: () => teamAsker({ site: SITE, token: TOKEN, remote: REMOTE, dir, env: {}, send }), isLocal: (id) => id === 'olga-here' });

    // A was not asked; the request carries no line of code.
    assert.deepEqual(sent[0].body.commits.map((c) => c.sha), [C, B]);
    assert.ok(!JSON.stringify(sent[0].body).includes('line '));
    assert.deepEqual(out.team, { status: 'ok', asked: 2, site: SITE });
    assert.deepEqual(out.commits[A].team, []);
    assert.deepEqual(out.commits[B].sessions.map((s) => s.id), ['olga-b']);
    assert.deepEqual(out.commits[B].team.map((s) => [s.id, s.author]), [['01JTEAMSESSION0000000000AB', 'maya']]);
    assert.equal(out.commits[B].none, null);
    // The teammate's session shows on its commit, before my earlier edit.
    assert.match(out.commits[B].shown.text, /^Codex · maya · Retry the webhook$/);
    // My own session sent from here is the index's, not the site's again.
    assert.deepEqual(out.commits[C].team, []);
    assert.match(renderBlame(out), /Teammates' sessions: asked the site about 2 commits/);

    // Asked again: the kept answers, no request.
    await lookUp(read(local), { ask: localAsk(local), team: () => teamAsker({ site: SITE, token: TOKEN, remote: REMOTE, dir, env: {}, send }) });
    assert.equal(sent.length, 1);
});

test('a site that asks to wait, or is away, leaves the local blame as it was', async () => {
    saveTeams(SITE, TOKEN, me(), dir);
    const busy = site({ 'POST /api/v1/blame': () => [429, { error: { code: 'too_many' } }, { 'retry-after': '30' }] });
    const team = () => teamAsker({ site: SITE, token: TOKEN, remote: REMOTE, dir, env: {}, send: busy.send });
    const out = await lookUp(read(), { ask: localAsk({}), team });
    assert.equal(out.team.status, 'rate_limited');
    assert.equal(out.status, 'ok');
    assert.deepEqual(Object.values(out.commits).map((c) => c.none), ['not_found', 'not_found', 'not_found']);
    // Paused: the next blame does not ask.
    assert.equal((await lookUp(read(), { ask: localAsk({}), team })).team.status, 'rate_limited');
    assert.equal(busy.sent.length, 1);

    forgetTeamAnswers();
    const away = await lookUp(read(), { ask: localAsk({}), team: () => teamAsker({ site: SITE, token: TOKEN, remote: REMOTE, dir, env: {}, send: async () => { throw new TypeError('fetch failed'); } }) });
    assert.equal(away.team.status, 'unreachable');
    assert.equal(away.status, 'ok');

    // A repository of no team: no request at all, and nothing said.
    const none = site({});
    const mine = await lookUp(read(), { ask: localAsk({}), team: () => teamAsker({ site: SITE, token: TOKEN, remote: 'https://github.com/olga/own', dir, env: {}, send: none.send }) });
    assert.equal(mine.team.status, 'not_team');
    assert.deepEqual(none.sent, []);
    assert.ok(!/Teammates/.test(renderBlame(mine)));
});
