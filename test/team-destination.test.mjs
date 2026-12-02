// Where a sent session goes (the owner's decision, 2.12.2026; lib/teams.mjs routeSession): to the team whose repository
// it is, not where the person likes; kept private only where that team lets it (members_keep_private). The same rule as
// the site (TeamRouter), against a stand-in for it that answers by the contract: /api/v1/me's teams with
// members_keep_private, a 422 with error.reason for a space it refuses, and the import of past sessions skipped.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { teamOffers } from '../scripts/lib/past.mjs';
import { nameTheTeam, routeSession, teamsOf } from '../scripts/lib/teams.mjs';
import { coders, makeRepo } from './helpers.mjs';

const run = promisify(execFile);
const TOKEN = 'ct_' + 't'.repeat(48);
const home = mkdtempSync(join(tmpdir(), 'ct-teams-'));
const temp = join(home, 'tmp');
mkdirSync(temp);
mkdirSync(join(home, 'projects', 'C--code-shop'), { recursive: true });
mkdirSync(join(home, 'ct', 'sessions'), { recursive: true });
const fixture = fileURLToPath(new URL('./fixtures/slim/claude-code.jsonl', import.meta.url));

const team = (slug, owners, extra = {}) => ({ slug, name: slug === 'labs' ? 'Acme Labs' : slug[0].toUpperCase() + slug.slice(1), github_owners: owners, repositories: [], auto_capture: true, consent_pending: false, ...extra });

/* ---- the rule itself ---- */

test('the rule: the repository\'s team, kept private where it lets it, a team named only among the repository\'s', () => {
    const route = (teams, remote, space = null) => routeSession(teamsOf({ teams }), remote, space);
    const acme = 'https://github.com/acme-inc/billing';
    const lets = team('acme', ['acme-inc']);
    const keeps = team('acme', ['acme-inc'], { members_keep_private: false });

    // One team's repository: to it; --private where the team lets it.
    assert.equal(route([lets], acme).team.slug, 'acme');
    assert.equal(route([lets], acme, 'personal').space, 'personal');
    assert.equal(route([keeps], acme, 'personal').refused, 'team_keeps_sessions');
    // While the person has not agreed to the team's new setting, the old terms hold.
    assert.equal(route([{ ...keeps, consent_pending: true }], acme, 'personal').space, 'personal');
    // ...and the session stays with the person when no team is named (TeamRouter::agreed holds it back: the site made
    // such a draft private, checked against it 3.12.2026); a team named by hand takes it all the same.
    const pending = route([{ ...keeps, consent_pending: true }], acme);
    assert.deepEqual([pending.space, pending.held?.slug, pending.keep_private], ['personal', 'acme', true]);
    assert.equal(route([{ ...lets, consent_pending: true }], acme).space, 'personal');
    assert.equal(route([{ ...keeps, consent_pending: true }], acme, 'acme').team.slug, 'acme');
    // The site's words, joined as it joins them: every team that keeps the sessions, and "none" for no teams.
    const two = [keeps, team('labs', ['acme-inc'], { members_keep_private: false })];
    assert.equal(route(two, acme, 'personal').message, 'This session is from Acme, Acme Labs\'s repository, and Acme, Acme Labs does not let its sessions stay private: it goes to the team, and who there sees it is up to the team\'s settings.');
    assert.equal(route([], acme, 'acme').message, 'You are not in a team called "acme". Your teams: none.');
    assert.equal(nameTheTeam(route(two, acme)).message, 'This repository belongs to several of your teams (acme, labs), and Acme, Acme Labs does not let its sessions stay private: name the team the session goes to.');
    // A site that does not say the setting (before 2.12.2026): it may stay private, as it could.
    const { members_keep_private: _, ...old } = keeps;
    assert.equal(route([{ ...old, members_keep_private: undefined }], acme, 'personal').space, 'personal');
    assert.equal(route([old], acme, 'personal').space, 'personal');

    // A team named: only one of the repository's, and the person's.
    assert.equal(route([lets, team('globex', ['globex'])], acme, 'globex').refused, 'not_this_teams_repository');
    assert.equal(route([lets], null, 'acme').refused, 'no_repository');
    assert.equal(route([lets], acme, 'initech').refused, 'not_your_team');

    // The repository by its name where no team claims its owner (a move, another owner).
    const named = team('acme', ['acme-inc'], { repositories: ['old-acme/billing'] });
    assert.equal(route([named], 'https://github.com/old-acme/billing').team.slug, 'acme');
    assert.equal(route([named], 'https://github.com/old-acme/other').space, 'personal');

    // Several teams': private unless one keeps its sessions, then the team must be named; either may be named.
    const labs = team('labs', ['acme-inc']);
    assert.deepEqual(pick(route([lets, labs], acme)), { space: 'personal', keep_private: true, claimants: ['acme', 'labs'] });
    const holding = team('labs', ['acme-inc'], { members_keep_private: false });
    assert.deepEqual(pick(route([lets, holding], acme)), { space: 'choose', keep_private: false, claimants: ['acme', 'labs'] });
    assert.equal(route([lets, holding], acme, 'personal').refused, 'team_keeps_sessions');
    assert.equal(route([lets, holding], acme, 'acme').team.slug, 'acme');

    // The import of past sessions offers a team the sessions of its repositories, by name too, and none of a team that
    // keeps its sessions: those it leaves out.
    const past = [{ id: 's1', agent: 'claude-code', remote: acme }, { id: 's2', agent: 'claude-code', remote: 'https://github.com/old-acme/billing' }];
    assert.deepEqual(teamOffers(past, [named], () => 'all').map((o) => [o.slug, o.sessions.map((s) => s.id)]), [['acme', ['s1', 's2']]]);
    assert.deepEqual(teamOffers(past, [{ ...named, members_keep_private: false }], () => 'all'), []);
});

const pick = (r) => ({ space: r.space, keep_private: r.keep_private, claimants: r.claimants.map((t) => t.slug) });

/* ---- the program against a stand-in site ---- */

let teams = [];
/** What the next import answers, instead of taking it: {status, body}. */
let answer = null;
const imports = [];
const server = createServer((req, res) => {
    const reply = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return reply(401, { error: { code: 'invalid_token', message: 'No.' } });
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
        const base = `http://127.0.0.1:${server.address().port}`;
        const links = { build_slug: 'draft-x', edit_url: `${base}/b/draft-x/edit`, status_url: `${base}/api/v1/imports/imp1` };
        if (req.method === 'GET' && req.url.split('?')[0] === '/api/v1/me') return reply(200, { username: 'mara', teams });
        if (req.method === 'POST' && req.url === '/api/v1/imports') {
            const body = Buffer.concat(chunks).toString('latin1');
            const space = body.match(/name="space"\r\n\r\n([^\r]+)/)?.[1] ?? null;
            imports.push({ space, trigger: body.match(/name="trigger"\r\n\r\n([^\r]+)/)?.[1] ?? null });
            if (answer) {
                const { status, body: said } = answer;
                answer = null;
                return reply(status, said);
            }
            const to = space && space !== 'personal' ? { type: 'team', slug: space, name: space } : { type: 'personal', slug: null, name: 'Private' };
            return reply(202, { status: 'queued', stage: null, reused: false, space: to, ...links });
        }
        if (req.method === 'GET' && req.url === '/api/v1/imports/imp1') return reply(200, { status: 'done', stage: null, result: { turns: 3 }, ...links });
        reply(404, { error: { code: 'not_found', message: 'Not found.' } });
    });
});

let env;
before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    env = { ...process.env, CLAUDE_CONFIG_DIR: home, TMPDIR: temp, TEMP: temp, TMP: temp, KEEPPLAIN_URL: `http://127.0.0.1:${server.address().port}`, KEEPPLAIN_POLL_MS: '10', KEEPPLAIN_HOME: join(home, 'ct'), KEEPPLAIN_NO_BROWSER: '1', KEEPPLAIN_TOKEN: TOKEN, KEEPPLAIN_NO_UPDATE_CHECK: '1' };
    delete env.CLAUDE_PLUGIN_OPTION_TOKEN;
    for (const name of ['CLAUDECODE', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']) delete env[name];
});
after(() => server.close());

const cli = (args) => run(...coders(args), { env }).then(({ stdout }) => ({ ok: true, out: stdout }), (e) => ({ ok: false, out: e.stdout + e.stderr }));
/** The one JSON line --json printed: an event, or {error, code, reason}. */
const json = async (args) => {
    const r = await cli([...args, '--json']);
    return { ok: r.ok, ...JSON.parse(r.out.trim().split('\n').pop()) };
};

let n = 0;
/** A Claude Code session that ran in a new repository of $remote: its id. */
function session(remote) {
    const id = `a1b2c3d4-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    const repo = makeRepo(remote);
    copyFileSync(fixture, join(home, 'projects', 'C--code-shop', `${id}.jsonl`));
    writeFileSync(join(home, 'ct', 'sessions', `${id}.json`), JSON.stringify({ session_id: id, cwd: repo.dir, head: repo.hashes[0] }));
    return id;
}
/** goes_to without its words; the text has no flag in it (3.12.2026: the app shows it as it is), the hint is the terminal's. */
const where = (p) => {
    const { text, hint, ...rest } = p.goes_to;
    assert.equal(typeof text, 'string');
    assert.doesNotMatch(text, /--[a-z]/, `no flag in goes_to.text: ${text}`);
    assert.doesNotMatch(text, /nobody else/, 'who in a team sees the draft is the team\'s settings\'');
    assert.ok(hint === null || /--(private|team)/.test(hint), `hint: ${hint}`);
    return rest;
};
const ACME = { slug: 'acme', name: 'Acme' };
const LABS = { slug: 'labs', name: 'Acme Labs' };

test('a team that keeps its sessions: the session goes to it, and --private is refused here in the site\'s words', async () => {
    teams = [team('acme', ['acme-inc'], { members_keep_private: false })];
    const id = session('git@github.com:acme-inc/billing.git');

    const keeps = await json(['preview', id, '--whole']);
    assert.deepEqual(where(keeps), { space: 'team', team: ACME, repository_teams: [ACME], keep_private: false, choices: null });
    assert.equal(keeps.goes_to.text, "the Acme team, because acme-inc/* is the team's: who there sees the draft is up to the team's settings. Acme does not let its sessions stay private.");
    assert.equal(keeps.goes_to.hint, null);
    const text = await cli(['preview', id, '--whole']);
    assert.match(text.out, /Goes to: +the Acme team, because acme-inc\/\* is the team's: who there sees the draft is up to the team's settings\. Acme does not let its sessions stay private\.\n/);
    assert.doesNotMatch(text.out, /Add --private/);

    const before = imports.length;
    const refused = await json(['preview', id, '--whole', '--private']);
    assert.equal(refused.ok, false);
    assert.deepEqual({ code: refused.code, reason: refused.reason }, { code: 'space_refused', reason: 'team_keeps_sessions' });
    assert.equal(refused.error, "This session is from Acme's repository, and Acme does not let its sessions stay private: it goes to the team, and who there sees it is up to the team's settings.");
    assert.equal(imports.length, before, 'nothing was sent');
    // What the preview before it prepared (to the team) does not go in its place.
    assert.match((await cli(['send', id])).out, /Nothing prepared to send/);
    assert.equal(imports.length, before);

    // The team lets it: --private is said to be there, and goes.
    teams = [team('acme', ['acme-inc'])];
    const lets = await json(['preview', id, '--whole']);
    assert.equal(where(lets).keep_private, true);
    assert.equal(lets.goes_to.hint, 'Add --private to keep it to yourself.');
    assert.match((await cli(['preview', id, '--whole'])).out, /settings\. Add --private to keep it to yourself\.\n/);
    // Kept to the person: the team it is kept from is still named (repository_teams), in the words too.
    const kept = await json(['preview', id, '--whole', '--private']);
    assert.deepEqual(where(kept), { space: 'personal', team: null, repository_teams: [ACME], keep_private: true, choices: null });
    assert.equal(kept.goes_to.text, "your private Builds: only you see the draft. The repository is Acme's, and Acme lets its sessions stay private.");
    assert.equal(kept.goes_to.hint, 'Without --private it goes to Acme.');
    assert.equal((await cli(['send', id])).ok, true);
    assert.equal(imports.at(-1).space, 'personal');
});

test('a team that waits for the person\'s consent: the preview says the session stays with them, as the site keeps it', async () => {
    teams = [team('acme', ['acme-inc'], { members_keep_private: false, consent_pending: true, consent_url: 'https://keepplain.test/t/acme/consent' })];
    const id = session('git@github.com:acme-inc/billing.git');

    const held = await json(['preview', id, '--whole']);
    assert.deepEqual(where(held), { space: 'personal', team: null, repository_teams: [ACME], keep_private: true, choices: null });
    assert.equal(held.goes_to.text, 'your private Builds: only you see the draft. The Acme team changed what it sees and waits for you to agree: https://keepplain.test/t/acme/consent; until you do, its sessions stay with you.');
    assert.equal(held.goes_to.hint, '--team=acme sends this one to it all the same.');
    const text = await cli(['preview', id, '--whole']);
    assert.match(text.out, /Goes to: +your private Builds: only you see the draft\. The Acme team changed what it sees and waits for you to agree: https:\/\/keepplain\.test\/t\/acme\/consent; until you do, its sessions stay with you\. --team=acme sends this one to it all the same\./);
    // Sent with no space named: the site decides, and holds it back.
    assert.equal((await cli(['send', id])).ok, true);
    assert.equal(imports.at(-1).space, null);
    // Named by hand, it goes to the team.
    assert.deepEqual(where(await json(['preview', id, '--whole', '--team=acme'])).team, { slug: 'acme', name: 'Acme' });
});

test('a repository of several teams, one of which keeps its sessions: the team is named, and the send refuses until it is', async () => {
    teams = [team('acme', ['acme-inc']), team('labs', ['acme-inc'], { members_keep_private: false })];
    const id = session('git@github.com:acme-inc/billing.git');

    const choose = await json(['preview', id, '--whole']);
    assert.deepEqual(where(choose), { space: 'choose', team: null, repository_teams: [ACME, LABS], keep_private: false, choices: [ACME, LABS] });
    assert.equal(choose.goes_to.hint, 'Preview it again with --team=acme or --team=labs.');
    assert.match((await cli(['preview', id, '--whole'])).out, /Goes to: +no space yet: .*name the team the session goes to\. Preview it again with --team=acme or --team=labs\./);
    const before = imports.length;
    const send = await json(['send', id]);
    assert.equal(send.ok, false);
    assert.deepEqual({ code: send.code, reason: send.reason }, { code: 'space_refused', reason: 'name_the_team' });
    assert.equal(send.error, 'This repository belongs to several of your teams (acme, labs), and Acme Labs does not let its sessions stay private: name the team the session goes to.');
    assert.equal(imports.length, before, 'refused here, nothing uploaded');

    // Named: it goes there, the other team still offered to switch to.
    const named = await json(['preview', id, '--whole', '--team=labs']);
    assert.deepEqual(where(named), { space: 'team', team: LABS, repository_teams: [ACME, LABS], keep_private: false, choices: [ACME, LABS] });
    assert.equal(named.goes_to.text, "the Acme Labs team: who there sees the draft is up to the team's settings. Acme Labs does not let its sessions stay private. The repository is also another of your teams'.");
    assert.equal(named.goes_to.hint, '--team=acme or --team=labs names the team.');
    assert.equal((await cli(['send', id])).ok, true);
    assert.equal(imports.at(-1).space, 'labs');

    // Both let it: it stays private, either may be named.
    teams = [team('acme', ['acme-inc']), team('labs', ['acme-inc'])];
    const both = await json(['preview', id, '--whole']);
    assert.deepEqual(where(both), { space: 'personal', team: null, repository_teams: [ACME, LABS], keep_private: true, choices: [ACME, LABS] });
    assert.equal(both.goes_to.text, "your private Builds: only you see the draft. The repository is several of your teams' (Acme, Acme Labs), each of which lets its sessions stay private.");
    assert.equal(both.goes_to.hint, '--team=acme or --team=labs sends it to one of them.');
});

test('a site that does not say the setting: kept private as before; a refusal of its own comes with its reason and words', async () => {
    teams = [team('acme', ['acme-inc'])];
    delete teams[0].members_keep_private;
    const id = session('git@github.com:acme-inc/billing.git');
    assert.equal(where(await json(['preview', id, '--whole', '--private'])).keep_private, true);

    const message = "This session is from Acme's repository, and Acme does not let its sessions stay private: it goes to the team, and who there sees it is up to the team's settings.";
    answer = { status: 422, body: { error: { code: 'invalid_request', message, fields: { space: [message] }, reason: 'team_keeps_sessions' } } };
    const send = await json(['send', id]);
    assert.equal(send.ok, false);
    assert.deepEqual({ code: send.code, reason: send.reason, status: send.status, site_code: send.site_code, error: send.error }, { code: 'space_refused', reason: 'team_keeps_sessions', status: 422, site_code: 'invalid_request', error: message });
});

test('past sessions: one of a team that keeps its sessions is left out with words, here or by the site, and the rest go', async () => {
    const log = () => (existsSync(join(home, 'ct', 'auto.log')) ? readFileSync(join(home, 'ct', 'auto.log'), 'utf8') : '');
    const words = "skipped: its repository is a team's that does not let its sessions stay private, and past sessions go only to your private drafts";

    // Known here: not sent at all.
    teams = [team('acme', ['acme-inc'], { members_keep_private: false })];
    writeFileSync(join(home, 'ct', 'teams.json'), '{}');
    const held = session('git@github.com:acme-inc/billing.git');
    const before = imports.length;
    await cli(['auto-send', held, '--past']);
    assert.equal(imports.length, before, 'not sent');
    assert.match(log(), new RegExp(`${held} ${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

    // A site that does not say the setting here, and skips it itself (200 skipped): the same words.
    teams = [team('acme', ['acme-inc'])];
    writeFileSync(join(home, 'ct', 'teams.json'), '{}');
    const skipped = session('git@github.com:acme-inc/billing.git');
    answer = { status: 200, body: { status: 'skipped', reason: 'team_keeps_sessions' } };
    await cli(['auto-send', skipped, '--past']);
    assert.equal(imports.at(-1).trigger, 'backfill');
    assert.match(log(), new RegExp(`${skipped} ${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

    // A 422 for one past session leaves it, with the site's words, as skipped, not failed: the import goes on.
    const refused = session('git@github.com:acme-inc/billing.git');
    answer = { status: 422, body: { error: { code: 'invalid_request', message: 'Refused for a reason.', reason: 'team_keeps_sessions' } } };
    await cli(['auto-send', refused, '--past']);
    assert.match(log(), new RegExp(`${refused} skipped: Refused for a reason\\.`));
    const state = JSON.parse(readFileSync(join(home, 'ct', 'auto-sessions.json'), 'utf8'))[env.KEEPPLAIN_URL];
    assert.equal(state[refused].skip, 'team_keeps_sessions');
    assert.equal(state[refused].failed, undefined);

    // Another repository's past session goes, private.
    const other = session('git@github.com:mara/shop.git');
    await cli(['auto-send', other, '--past']);
    assert.deepEqual(imports.at(-1), { space: 'personal', trigger: 'backfill' });
});

test('auto mode does not choose among several teams of a repository where one keeps its sessions: it holds the session, said', async () => {
    const log = () => (existsSync(join(home, 'ct', 'auto.log')) ? readFileSync(join(home, 'ct', 'auto.log'), 'utf8') : '');
    teams = [team('acme', ['acme-inc']), team('labs', ['acme-inc'], { members_keep_private: false })];
    for (const mode of ['on', 'team']) {
        assert.equal((await cli(['auto', mode])).ok, true);
        const id = session('git@github.com:acme-inc/billing.git');
        const before = imports.length;
        await cli(['auto-send', id]);
        assert.equal(imports.length, before, `auto ${mode}: not sent`);
        assert.ok(log().includes(`${id} skipped: This repository belongs to several of your teams (acme, labs), and Acme Labs does not let its sessions stay private: name the team the session goes to. Auto mode does not choose`), log());
        const state = JSON.parse(readFileSync(join(home, 'ct', 'auto-sessions.json'), 'utf8'))[env.KEEPPLAIN_URL];
        assert.equal(state[id].held.why, 'name the team');
    }
    assert.equal((await cli(['auto', 'off'])).ok, true);
});
