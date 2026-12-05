/**
 * The rules of the app's Rules section, and keeping them in step with the site (serve.mjs: rules.list, rules.add,
 * rules.edit, rules.remove, rules.sync; the site's side is its OwnRulesController, /api/v1/rules).
 *
 * A rule is a record of the memory (memory-records.mjs), and reaches a session as any record does: nothing here feeds
 * one. A rule the person writes by hand is stored the way their own rule from the site is once accepted
 * (ingestSiteRules), so the same code gives it to the same sessions:
 *   - for every session (stack "*"): scope everywhere, project "everywhere", no triggers. The start of every session
 *     gets it (feed), as it gets an accepted Everywhere rule of the site;
 *   - for a stack: scope stack, project "stack:<slug>", the stack's slug, and triggers {label, keywords, paths: []}. It
 *     comes with the prompt it matters for (promptFeed), in a repository on that stack, as a stack's rule of the site
 *     does. The site's rule is matched by the keywords a model wrote for it and, with none (a rule written by hand on
 *     the site has none), by the words of its own line: two of them in the prompt. A record whose source is the person
 *     is matched by its keywords alone, two of them (lib/rule-match.mjs, matchAgentTriggers), so the keywords kept here
 *     are the words of the rule's own line (and the site's keywords, once it gives any): the same two words bring it.
 *     Its label is the rule's first half, the name the start's pointer line shows it by (pointerLine names the person's
 *     records of a part; the site's rules are not named there).
 * Its source is "person" and it is in force at once: the person wrote it.
 *
 * Beside the record (memory-store.mjs, the tables rules and rules_sites): the two halves of the text (symptom: what
 * goes wrong; avoid: what to do instead; the record's text is their one line, as the site makes it), the site's
 * revision of the text, what is still to be sent (pending: add, edit, remove) and why the site refused it. The link to
 * the site's rule is the record's own site_id and site_version, the fields ingestSiteRules matches by: a rule sent
 * from here is, to the hourly fetch of GET /api/v1/rules, the rule it already has.
 *
 * The pass with the site (syncRules) runs only when the person is signed in and "Get my rules from the site" is on
 * (the caller checks); with it off nothing is sent, and what waits to be sent waits. In this order:
 *   1. every rule in force made here that the site does not have is posted. The site answers with its id (201), or with
 *      the rule the person already has there under the same first half (200): then the computer's text is sent over it;
 *   2. edits made here are put, with the revision the site last gave: a 409 (edited there since) drops the edit, and the
 *      site's text arrives below as any edit on the site does, a replacement to accept. Removals are deleted there;
 *   3. GET /api/v1/rules/mine: a rule not known here becomes a waiting record, and one edited there a replacement
 *      candidate (ingestSiteRules, as the hourly fetch does it); a record linked to a rule that is no longer there is
 *      archived, and its link forgotten, so that restoring it (memory.restore) sends it again as a new rule.
 * A 422 (the text refused, the stack full) leaves the rule on the computer, in force, marked refused with the site's
 * words, and not sent again until the person edits it. No answer, 429 and 5xx stop the pass where it is: nothing is
 * lost, the next pass sends the rest. A team's rules (records of a project) are never touched.
 *
 * Only the records the pass itself saw among the person's rules on a site are archived when they are gone from it
 * (rules.account: the site and the account): signing in to another account, or pointing the program at another site,
 * never archives the first one's rules.
 */
import { terms } from '../lib/rule-match.mjs';
import { readRulesFile } from '../lib/rules.mjs';
import { checkField } from './memory-check.mjs';
import { ingestSiteRules, shown, textKey } from './memory-records.mjs';
import { indexText } from './words.mjs';

/** The lengths the site takes (its RuleText), counted in characters as it counts them. */
export const SYMPTOM = { min: 3, max: 200 };
export const AVOID = { min: 3, max: 240 };
/** How many rules a stack may hold on the site, until it says otherwise. */
export const LIMIT = 12;
export const EVERYWHERE = '*';
/** On its own (the hooks' rules-fetch), a pass with nothing to send is made at most this often. */
export const PASS_EVERY_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

/** The stacks a rule may be for, until the site gives its list: the site's config/stacks.php, slug and label. */
const BUILT_IN = [
    ['laravel', 'Laravel'], ['php', 'PHP'], ['symfony', 'Symfony'], ['django', 'Django'], ['flask', 'Flask'], ['fastapi', 'FastAPI'], ['python', 'Python'],
    ['rails', 'Rails'], ['ruby', 'Ruby'], ['go', 'Go'], ['rust', 'Rust'], ['java', 'Java'], ['kotlin', 'Kotlin'], ['spring', 'Spring'], ['dotnet', '.NET'],
    ['csharp', 'C#'], ['cpp', 'C++'], ['c', 'C'], ['swift', 'Swift'], ['swiftui', 'SwiftUI'], ['typescript', 'TypeScript'], ['javascript', 'JavaScript'],
    ['nodejs', 'Node.js'], ['deno', 'Deno'], ['bun', 'Bun'], ['react', 'React'], ['react-native', 'React Native'], ['nextjs', 'Next.js'], ['vue', 'Vue'],
    ['nuxt', 'Nuxt'], ['svelte', 'Svelte'], ['sveltekit', 'SvelteKit'], ['angular', 'Angular'], ['astro', 'Astro'], ['remix', 'Remix'], ['vite', 'Vite'],
    ['tailwind', 'Tailwind CSS'], ['css', 'CSS'], ['html', 'HTML'], ['inertia', 'Inertia'], ['livewire', 'Livewire'], ['alpinejs', 'Alpine.js'],
    ['flutter', 'Flutter'], ['dart', 'Dart'], ['postgres', 'PostgreSQL'], ['mysql', 'MySQL'], ['sqlite', 'SQLite'], ['mongodb', 'MongoDB'], ['redis', 'Redis'],
    ['prisma', 'Prisma'], ['graphql', 'GraphQL'], ['docker', 'Docker'], ['kubernetes', 'Kubernetes'], ['terraform', 'Terraform'], ['aws', 'AWS'],
    ['gcp', 'Google Cloud'], ['github-actions', 'GitHub Actions'], ['git', 'Git'], ['bash', 'Bash'], ['zsh', 'Zsh'], ['powershell', 'PowerShell'],
    ['make', 'Make'], ['linux', 'Linux'], ['nginx', 'nginx'], ['electron', 'Electron'], ['playwright', 'Playwright'], ['pytest', 'pytest'], ['jest', 'Jest'],
    ['vitest', 'Vitest'], ['pandas', 'pandas'], ['pytorch', 'PyTorch'], ['stripe', 'Stripe'], ['supabase', 'Supabase'], ['firebase', 'Firebase'],
    ['vercel', 'Vercel'], ['ffmpeg', 'FFmpeg'], ['claude-code', 'Claude Code'], ['codex', 'Codex'],
];
const BUILT_IN_STACKS = [{ value: EVERYWHERE, label: 'Everywhere' }, ...BUILT_IN.map(([value, label]) => ({ value, label }))];

const LIVE = "('candidate', 'active')";
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** A text on one line, as the site cleans a rule's half (RuleText::clean). */
const clean = (text) => String(text ?? '').replace(/\s+/gu, ' ').trim();
/** "Symptom — what to do instead": a rule's one line, as the site says it to a session (PlaybookRenderer::pitfall). */
export const lineOf = (symptom, avoid) => `${clean(symptom).replace(/\.+$/, '')} — ${clean(avoid)}`;
/** A symptom as rules are told apart by it (the site's TeamRules::key): lower case, letters and digits. */
const keyOf = (symptom) => clean(String(symptom ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')).slice(0, 200);
/** The two halves of a line whose halves nobody kept (a rule of the site this computer got as a line). */
function halves(text) {
    const at = String(text).indexOf(' — ');

    return at < 0 ? { symptom: String(text), avoid: '' } : { symptom: String(text).slice(0, at), avoid: String(text).slice(at + 3) };
}
const parse = (json) => {
    try {
        return json ? JSON.parse(json) : null;
    } catch {
        return null;
    }
};
const siteKey = (site) => String(site ?? '').replace(/\/+$/, '');
/** The site and the account a record's site id belongs to. */
const accountKey = (site, account) => `${siteKey(site)}|${account ?? ''}`;
const hostOf = (site) => {
    try {
        return new URL(site).host;
    } catch {
        return siteKey(site);
    }
};

/**
 * The area of a hand-made rule of a stack (the header): its first half as the name, and as keywords the site's (when
 * it gave any) and the words of its own line that say something (lib/rule-match.mjs, terms: no stop words, no numbers).
 */
function handTriggers(symptom, avoid, keywords = []) {
    const words = [];
    for (const word of [...keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean), ...(`${symptom} ${avoid}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => terms(w).size)]) {
        if (!words.includes(word)) words.push(word);
    }
    const label = clean(symptom).replace(/\.+$/, '');

    return JSON.stringify({ label: [...label].length > 60 ? `${[...label].slice(0, 59).join('')}…` : label, keywords: words, paths: [] });
}

/* ── What the site last said ── */

/** The last pass with $site: {synced_at, asked_at, retry_at, error: {kind, message}|null, stacks: [{value, label}]|null, limit|null}. */
function siteState(db, site) {
    const row = db.query('select * from rules_sites where site = ?').get(siteKey(site)) ?? {};
    const stacks = parse(row.stacks);

    return {
        synced_at: row.synced_at ?? null, asked_at: row.asked_at ?? null, retry_at: row.retry_at ?? null, error: parse(row.error),
        stacks: Array.isArray(stacks) && stacks.length ? stacks : null, limit: row.stack_limit ?? null,
    };
}

function keepSiteState(db, site, fields) {
    const next = { ...siteState(db, site), ...fields };
    db.query(`insert into rules_sites (site, synced_at, asked_at, retry_at, error, stacks, stack_limit) values (?, ?, ?, ?, ?, ?, ?)
        on conflict (site) do update set synced_at = excluded.synced_at, asked_at = excluded.asked_at, retry_at = excluded.retry_at, error = excluded.error, stacks = excluded.stacks, stack_limit = excluded.stack_limit`)
        .run(siteKey(site), next.synced_at, next.asked_at, next.retry_at, next.error ? JSON.stringify(next.error) : null, next.stacks ? JSON.stringify(next.stacks) : null, next.limit);
}

/** The stacks a rule may be for: the last list $site gave, else the built-in one. Everywhere first. */
export function knownStacks(db, site) {
    return siteState(db, site).stacks ?? BUILT_IN_STACKS;
}

const labelOf = (stacks, value) => stacks.find((s) => s.value === value)?.label ?? BUILT_IN_STACKS.find((s) => s.value === value)?.label ?? value;

/**
 * What the last fetches for this computer's repositories said of the team rules they brought (rules.json, lib/rules.mjs):
 * the site's id → {stack, name}. A team's rule is kept as a record of a repository's project, which has no place for its
 * stack; the fetch that brought it knows it.
 */
export function teamFacts(home) {
    const facts = new Map();
    for (const entry of Object.values(readRulesFile(home).repos)) {
        for (const r of Array.isArray(entry?.records) ? entry.records : []) {
            if (!r?.team) continue;
            const name = entry.team?.slug === r.team && entry.team?.name ? entry.team.name : String(r.from ?? '').replace(/ team$/, '') || r.team;
            facts.set(String(r.id), { stack: typeof r.stack === 'string' && r.stack ? r.stack : null, name });
        }
    }

    return facts;
}

/* ── Reading ── */

/** The rules of the memory, waiting or in force, each a row of memories with its row of rules (r_ fields; r_memory null without one). */
function rows(db, where = '1 = 1', binds = []) {
    return db.query(`select m.*, r.memory as r_memory, r.origin as r_origin, r.symptom as r_symptom, r.avoid as r_avoid, r.text as r_text, r.revision as r_revision,
        r.pending as r_pending, r.refused as r_refused, r.account as r_account
        from memories m left join rules r on r.memory = m.id
        where (r.memory is not null or (m.source = 'site' and m.site_id is not null)) and ${where} order by m.id`).all(...binds);
}

const one = (db, id) => rows(db, 'm.id = ?', [Number(id)])[0] ?? null;
/** A rule's halves: the ones kept, while the record still says their line; else read from the line. */
const halvesOf = (m) => (m.r_memory !== null && m.r_text === m.text ? { symptom: m.r_symptom, avoid: m.r_avoid } : halves(m.text));
const isTeam = (m) => m.scope === 'project';
const stackOf = (m) => (m.scope === 'everywhere' ? EVERYWHERE : m.stack);

/** A rule as the app gets it (RuleView, serve.mjs's header). */
function ruleView(db, m, { stacks, teams }) {
    const team = isTeam(m);
    const fact = team ? teams.get(String(m.site_id)) ?? null : null;
    // A team's rule: its stack is the fetch's to say; without it, one for every session has no triggers.
    const stack = team ? fact?.stack ?? (m.triggers ? null : EVERYWHERE) : stackOf(m);
    const name = team
        ? fact?.name ?? (String(db.query("select note from memory_events where memory = ? and event = 'proposed' order by id limit 1").get(m.id)?.note ?? '').replace(/ team$/, '') || null)
        : null;
    const refused = m.r_refused ?? null;

    return {
        id: m.id, version: m.version, stack, label: stack === null ? null : labelOf(stacks, stack), ...halvesOf(m), line: m.text,
        from: team ? 'team' : 'you', team: name, origin: m.r_origin ?? 'site', status: m.status === 'candidate' ? 'waiting' : m.status, editable: !team,
        replaces: m.replaces ?? null,
        site: m.site_id
            ? { id: m.site_id, state: refused ? 'refused' : m.r_pending ? 'pending' : 'synced', reason: refused }
            : refused ? { id: null, state: 'refused', reason: refused } : null,
    };
}

/**
 * rules.list's answer but for sync.on and sync.why, which the caller knows: {sync: {site, synced_at, error}, rules,
 * stacks, limit}. Every rule waiting or in force: the person's own (made here or from the site) and the teams'; each
 * stack's together, Everywhere first, in the order they were made. $home: KeepPlain's folder, for the teams' stacks.
 */
export function listRules(db, { site, home = null } = {}) {
    const state = siteState(db, site);
    const stacks = state.stacks ?? BUILT_IN_STACKS;
    const teams = home ? teamFacts(home) : new Map();
    const order = (stack) => (stack === EVERYWHERE ? -1 : stacks.findIndex((s) => s.value === stack) + 1 || stacks.length + 1);
    const rules = rows(db, `m.status in ${LIVE}`).map((m) => ruleView(db, m, { stacks, teams })).sort((a, b) => order(a.stack) - order(b.stack) || String(a.stack).localeCompare(String(b.stack)) || a.id - b.id);

    return { sync: { site: hostOf(site), synced_at: state.synced_at, error: state.error }, rules, stacks, limit: state.limit ?? LIMIT };
}

/** Rule $id as the app gets it, in any status; null when the record is not a rule. */
export function ruleOf(db, id, { site, home = null } = {}) {
    const m = one(db, id);

    return m ? ruleView(db, m, { stacks: knownStacks(db, site), teams: home ? teamFacts(home) : new Map() }) : null;
}

/* ── By hand ── */

const SHORT = { symptom: 'Say what goes wrong, as the agent would notice it.', avoid: 'Say what to do instead.' };

/**
 * The two halves of a rule as they may be kept, by the site's rules for them (its RuleText: the lengths, one line, no
 * link) and the memory's own for a record (memory-check.mjs: no secret, nothing that talks to the agent): {ok, value:
 * {symptom, avoid}} or {ok: false, fields: {symptom|avoid: what is wrong}}.
 */
export function checkText(input, newScan) {
    const fields = {};
    const value = {};
    for (const [field, { min, max }] of [['symptom', SYMPTOM], ['avoid', AVOID]]) {
        const text = typeof input?.[field] === 'string' ? clean(input[field]) : '';
        const length = [...text].length;
        if (length < min) fields[field] = SHORT[field];
        else if (length > max) fields[field] = `At most ${max} characters.`;
        else if (/:\/\/|\bwww\./i.test(text)) fields[field] = 'Leave links out: agents read this.';
        else {
            const checked = checkField('text', text, newScan, { named: true });
            if (checked.ok) value[field] = clean(checked.value);
            else fields[field] = checked.why.replace(/^The text\b/, 'This').replace(' Write the record without it.', ' Write the rule without it.').replace('A record of the memory holds none', 'A rule holds none');
        }
    }

    return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value };
}

/** Another of the person's rules, waiting or in force, with this first half on this stack: the site holds them for one rule. */
function twin(db, stack, symptom, but = null) {
    const key = keyOf(symptom);

    return rows(db, `m.status in ${LIVE} and m.scope != 'project'`).find((m) => m.id !== but && stackOf(m) === stack && keyOf(halvesOf(m).symptom) === key) ?? null;
}

const keepRow = (db, id, f, now) => db.query(`insert into rules (memory, origin, symptom, avoid, text, revision, pending, refused, account, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict (memory) do update set symptom = excluded.symptom, avoid = excluded.avoid, text = excluded.text, revision = excluded.revision, pending = excluded.pending,
    refused = excluded.refused, account = excluded.account, updated_at = excluded.updated_at`)
    .run(id, f.origin ?? 'hand', f.symptom, f.avoid, f.text, f.revision ?? null, f.pending ?? null, f.refused ?? null, f.account ?? null, now);

/** The row of rules record $m has, or would have: what keepRow writes back with a field or two changed. */
const rowOf = (m) => (m.r_memory !== null
    ? { origin: m.r_origin, symptom: m.r_symptom, avoid: m.r_avoid, text: m.r_text, revision: m.r_revision, pending: m.r_pending, refused: m.r_refused, account: m.r_account }
    : { origin: 'site', ...halves(m.text), text: m.text, revision: null, pending: null, refused: null, account: null });

/**
 * The person writes a rule (rules.add): in force at once, for every session ($input.stack "*") or for a stack of $stacks
 * ([{value, label}], knownStacks). {ok, id} or {ok: false, fields: {stack|symptom|avoid: what is wrong}}. Nothing is
 * sent from here: the rule waits for the next pass (pending add).
 */
export function addRule(db, input, { newScan, way, stacks = BUILT_IN_STACKS, now = Date.now() }) {
    const checked = checkText(input, newScan);
    const fields = checked.ok ? {} : checked.fields;
    const stack = typeof input?.stack === 'string' ? input.stack.trim() : '';
    if (stack !== EVERYWHERE && !(SLUG.test(stack) && stacks.some((s) => s.value === stack))) fields.stack = 'Pick the stack from the list, or Everywhere.';
    if (Object.keys(fields).length) return { ok: false, fields };
    const { symptom, avoid } = checked.value;
    const text = lineOf(symptom, avoid);
    const everywhere = stack === EVERYWHERE;

    return db.transaction(() => {
        if (twin(db, stack, symptom)) return { ok: false, fields: { symptom: `You have this rule on ${labelOf(stacks, stack)} already.` } };
        // As ingestSiteRules keeps the person's rule from the site, and confirm puts it in force (the header).
        const { id } = db.query(`insert into memories (kind, scope, project, stack, text, triggers, status, source, text_key, version, confirmed_version, confirmed_by, confirmed_at, created_at, updated_at)
            values ('procedure', ?, ?, ?, ?, ?, 'active', 'person', ?, 1, 1, ?, ?, ?, ?) returning id`)
            .get(everywhere ? 'everywhere' : 'stack', everywhere ? 'everywhere' : `stack:${stack}`, everywhere ? null : stack, text, everywhere ? null : handTriggers(symptom, avoid), textKey(text), way, now, now, now);
        db.query("insert into memory_events (memory, at, event, version, text, by, way, note) values (?, ?, 'added', 1, ?, 'person', ?, 'a rule')").run(id, now, text, way);
        db.query('insert into memory_words (rowid, stems) values (?, ?)').run(id, indexText(text));
        keepRow(db, id, { origin: 'hand', symptom, avoid, text, pending: 'add' }, now);

        return { ok: true, id };
    }).immediate();
}

/** Why record $m is not a rule the person changes here, or null: {why, record}. */
function barred(db, id, m, version) {
    if (!m) return shown(db, id) ? { ok: false, why: 'not_rule', record: shown(db, id) } : { ok: false, why: 'missing' };
    if (isTeam(m)) return { ok: false, why: 'team', record: shown(db, m.id) };
    if (m.status !== 'candidate' && m.status !== 'active') return { ok: false, why: m.status, record: shown(db, m.id) };
    if (Number(version) !== m.version) return { ok: false, why: 'stale', record: shown(db, m.id) };

    return null;
}

/**
 * The person rewrites rule $id (rules.edit), at the $version they were shown: a rule in force stays in force with the
 * new text, a waiting one waits with it; the history keeps the text before, as memory.edit's does. A rule the site has
 * is to be put there (pending edit); one it refused is tried again. {ok} or {ok: false, why, record} (missing, not_rule,
 * team, stale, unchanged, or the record's status) or {ok: false, fields}.
 */
export function editRule(db, id, input, { version, newScan, way, stacks = BUILT_IN_STACKS, now = Date.now() }) {
    const checked = checkText(input, newScan);

    return db.transaction(() => {
        const m = one(db, id);
        const no = barred(db, id, m, version);
        if (no) return no;
        if (!checked.ok) return { ok: false, fields: checked.fields };
        const { symptom, avoid } = checked.value;
        const was = halvesOf(m);
        if (was.symptom === symptom && was.avoid === avoid) return { ok: false, why: 'unchanged', record: shown(db, m.id) };
        if (twin(db, stackOf(m), symptom, m.id)) return { ok: false, fields: { symptom: `You have this rule on ${labelOf(stacks, stackOf(m))} already.` } };
        const text = lineOf(symptom, avoid);
        const next = m.version + 1;
        // The person's record is matched by its keywords (the header): they follow the text. The site's rule keeps the
        // keywords it came with, and is matched by its line's words beside them.
        const triggers = m.source !== 'site' && m.scope === 'stack' ? handTriggers(symptom, avoid) : m.triggers;
        db.query(`update memories set text = ?, text_key = ?, triggers = ?, version = ?, confirmed_version = case when status = 'active' then ? else confirmed_version end, updated_at = ? where id = ?`)
            .run(text, textKey(text), triggers, next, next, now, m.id);
        db.query('update memory_words set stems = ? where rowid = ?').run(indexText(`${text} ${m.reason ?? ''}`), m.id);
        db.query("insert into memory_events (memory, at, event, version, text, by, way, note) values (?, ?, 'edited', ?, ?, 'person', ?, ?)").run(m.id, now, next, text, way, `was: ${m.text}`.slice(0, 2000));
        keepRow(db, m.id, { ...rowOf(m), symptom, avoid, text, pending: m.site_id ? 'edit' : 'add', refused: null }, now);

        return { ok: true, id: m.id };
    }).immediate();
}

/** Record $m to the archive, in the caller's transaction: by the person (rules.remove) or by the site (a rule gone from it). */
function toArchive(db, m, { by, way, reason, now }) {
    db.query("update memories set status = 'archived', archive_reason = ?, updated_at = ? where id = ?").run(reason, now, m.id);
    db.query("insert into memory_events (memory, at, event, version, text, by, way, note) values (?, ?, 'archived', ?, ?, ?, ?, ?)").run(m.id, now, m.version, m.text, by, way, reason);
}

/**
 * The person removes rule $id (rules.remove), at the $version they were shown: the record goes to the archive, as
 * memory.archive sends one, and memory.restore brings it back. A rule the site has is to be deleted there (pending
 * remove); restored before that is sent, it stays the site's rule. {ok} or {ok: false, why, record}.
 *
 * A waiting replacement (the rule was edited on the site, and the new text waits beside the one in force) is not the
 * rule: removing it turns the new text down, as memory.reject does, and the rule stays. The text in force here is then
 * the person's choice over the site's, and is put there (pending edit, at the revision the replacement came with), so
 * the two say the same again and the site's text is not offered a second time.
 */
export function removeRule(db, id, { version, way, now = Date.now() }) {
    return db.transaction(() => {
        const m = one(db, id);
        const no = barred(db, id, m, version);
        if (no) return no;
        const replaced = m.status === 'candidate' && m.replaces ? rows(db, "m.id = ? and m.status = 'active' and m.scope != 'project'", [m.replaces])[0] ?? null : null;
        if (replaced && replaced.site_id && replaced.site_id === m.site_id) {
            db.query("update memories set status = 'archived', archive_reason = 'rejected', updated_at = ? where id = ?").run(now, m.id);
            db.query("insert into memory_events (memory, at, event, version, text, by, way) values (?, ?, 'rejected', ?, ?, 'person', ?)").run(m.id, now, m.version, m.text, way);
            db.query('update memories set site_version = ? where id = ?').run(m.site_version, replaced.id);
            keepRow(db, replaced.id, { ...rowOf(replaced), ...(replaced.r_memory === null || replaced.r_text !== replaced.text ? { ...halves(replaced.text), text: replaced.text } : {}), revision: m.r_revision ?? replaced.r_revision, pending: 'edit', refused: null }, now);

            return { ok: true, id: m.id };
        }
        toArchive(db, m, { by: 'person', way, reason: 'removed', now });
        keepRow(db, m.id, { ...rowOf(m), pending: m.site_id ? 'remove' : 'add' }, now);

        return { ok: true, id: m.id };
    }).immediate();
}

/* ── The pass with the site ── */

/** The pass stops here: $kind as sync.error.kind says it, $message a sentence for the person. */
class Stop extends Error {
    constructor(kind, message, extra = {}) {
        super(message);
        this.kind = kind;
        Object.assign(this, extra);
    }
}

/** One request of the pass: {status, answer}. No answer, 401, 403, 429 and 5xx stop the pass (Stop). */
async function ask(ctx, method, path, body) {
    let response;
    try {
        response = await ctx.request(`${ctx.site}${path}`, {
            method,
            headers: { Authorization: `Bearer ${ctx.token}`, Accept: 'application/json', 'User-Agent': `keepplain/${ctx.version}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(ctx.timeout),
        });
    } catch (e) {
        throw new Stop('offline', `${ctx.host} could not be reached (${e?.name === 'TimeoutError' ? `no answer in ${ctx.timeout / 1000} s` : String(e?.message ?? e).slice(0, 200)}).`);
    }
    const answer = response.status === 204 ? null : await response.json().catch(() => null);
    if (response.status === 401 || response.status === 403) throw new Stop('unauthorized', typeof answer?.error?.message === 'string' ? answer.error.message : `${ctx.host} did not take this computer's sign-in (${response.status}).`);
    if (response.status === 429) {
        const wait = Number(answer?.error?.retry_after ?? response.headers?.get?.('retry-after') ?? 60);
        throw new Stop('rate_limited', `${ctx.host} asked to wait before the next try.`, { retry_at: ctx.now + (Number.isFinite(wait) && wait > 0 ? wait : 60) * 1000 });
    }
    if (response.status >= 500) throw new Stop('server', `${ctx.host} answered ${response.status}.`);

    return { status: response.status, answer };
}

/** A rule as the site gives it (its OwnRulesController), enough of it to keep: or null. */
function siteRule(rule) {
    if (!rule || typeof rule !== 'object') return null;
    const id = String(rule.id ?? '').trim();
    const version = String(rule.version ?? '').trim();
    const line = String(rule.line ?? '').trim();
    const stack = String(rule.stack ?? '').trim();
    if (!id || !version || !line || !(stack === EVERYWHERE || SLUG.test(stack))) return null;

    return {
        id, version, line, stack, symptom: clean(rule.symptom), avoid: clean(rule.avoid), revision: Number.isInteger(rule.revision) ? rule.revision : null,
        keywords: Array.isArray(rule.keywords) ? rule.keywords.map((k) => String(k).trim()).filter(Boolean) : [],
    };
}

/** Why the site refused a rule (422): its words for the field, else its message. */
function refusal(answer) {
    const fields = answer?.error?.fields;
    for (const field of ['symptom', 'avoid', 'stack', 'short']) {
        const said = Array.isArray(fields?.[field]) ? fields[field][0] : fields?.[field];
        if (typeof said === 'string' && said.trim()) return said.trim();
    }

    return typeof answer?.error?.message === 'string' && answer.error.message.trim() ? answer.error.message.trim() : 'The site did not take this rule.';
}

const unexpected = (ctx, status, what) => new Stop('server', `${ctx.host} answered ${status} ${what}.`);

/** The rules made here, in force, that the site does not have and did not refuse. */
const toAdd = (db) => rows(db, "m.status = 'active' and m.scope != 'project' and m.site_id is null and r.pending = 'add' and r.refused is null");
/** The edits made here to rules the site has, not sent yet and not refused. */
const toEdit = (db) => rows(db, `m.status in ${LIVE} and m.scope != 'project' and m.site_id is not null and r.pending = 'edit' and r.refused is null`);
/** The rules removed here that the site still has. */
const toRemove = (db) => rows(db, "m.status = 'archived' and m.scope != 'project' and m.site_id is not null and r.pending = 'remove'");

/**
 * What other methods did to a rule's record since its row was written, taken into the row before anything is sent:
 * a rule restored (memory.restore) before its removal reached the site stays the site's, and its text is put there
 * once more, in case an edit waited when it was removed; a text the person rewrote in the Memory section (memory.edit)
 * is an edit to send; one the site's fetch revised (a waiting rule edited there) is only read again.
 */
function reconcile(db, now) {
    db.query("update rules set pending = 'edit', updated_at = ? where pending = 'remove' and memory in (select id from memories where status != 'archived')").run(now);
    for (const m of rows(db, `r.memory is not null and r.text != m.text and m.status in ${LIVE}`)) {
        const last = db.query("select by from memory_events where memory = ? and text is not null and event in ('proposed', 'added', 'revised', 'edited') order by id desc limit 1").get(m.id);
        const theirs = last?.by === 'person';
        keepRow(db, m.id, { ...rowOf(m), ...halves(m.text), text: m.text, ...(theirs ? { pending: m.site_id ? 'edit' : 'add', refused: null } : {}) }, now);
    }
}

/** Whether a pass has anything to send. */
const waiting = (db) => toAdd(db).length + toEdit(db).length + toRemove(db).length > 0;

/**
 * Whether the hooks' hourly fetch should make a pass now: not before the site's Retry-After; when something waits to be
 * sent; else once in PASS_EVERY_MS.
 */
export function passDue(db, site, now = Date.now()) {
    const state = siteState(db, site);
    if ((state.retry_at ?? 0) > now) return false;

    return waiting(db) || now - (state.asked_at ?? 0) >= PASS_EVERY_MS;
}

/** The record of the person's that carries the site's rule $id now: the latest one waiting or in force (as ingestSiteRules finds it). */
const linked = (db, id) => rows(db, `m.site_id = ? and m.scope != 'project' and m.status in ${LIVE}`, [id]).at(-1) ?? null;

/**
 * Record $m is the site's rule $rule from now on: its id and version on the record, where ingestSiteRules looks for
 * them, its revision in the row. Another record that carried the same rule (it came from the site while this one
 * waited to be sent) goes to the archive: they are one rule, and the person's own text is the one sent.
 */
function link(db, m, rule, ctx, pending) {
    db.transaction(() => {
        for (const other of rows(db, `m.site_id = ? and m.scope != 'project' and m.status in ${LIVE} and m.id != ?`, [rule.id, m.id])) {
            toArchive(db, other, { by: 'site', way: 'rules-sync', reason: `the same rule as #${m.id}`, now: ctx.now });
            forget(db, other, ctx.now);
        }
        const triggers = m.source !== 'site' && m.scope === 'stack' && rule.keywords.length ? handTriggers(m.r_symptom, m.r_avoid, rule.keywords) : m.triggers;
        db.query('update memories set site_id = ?, site_version = ?, triggers = ? where id = ?').run(rule.id, rule.version, triggers, m.id);
        keepRow(db, m.id, { ...rowOf(m), revision: rule.revision, pending, refused: null, account: ctx.account }, ctx.now);
    }).immediate();
}

/** Record $m is no rule of the site any more: restored, it is a rule to send anew. In the caller's transaction. */
function forget(db, m, now) {
    db.query('update memories set site_id = null, site_version = null where id = ?').run(m.id);
    keepRow(db, m.id, { ...rowOf(m), revision: null, pending: 'add', refused: null, account: null }, now);
}

const refuse = (db, m, reason, ctx) => keepRow(db, m.id, { ...rowOf(m), refused: reason.slice(0, 400) }, ctx.now);

/**
 * One pass with the site (the header says what it does, in order). The caller has checked that the person is signed in
 * ($token) and that rules are on for $site. $account: the account's name on the site, as the sign-in kept it; $request:
 * fetch's shape (lib/http.mjs). Never throws for what the network or the site did: {ok: true, sent: {added, edited,
 * removed}, refused, brought: ingestSiteRules' counts, archived} or {ok: false, error: {kind: offline | unauthorized |
 * rate_limited | server, message}}; what it found is kept for rules.list (rules_sites).
 */
export async function syncRules(db, { site, token, account = null, version = '0', request = null, timeout = TIMEOUT_MS, now = Date.now() }) {
    const state = siteState(db, site);
    if ((state.retry_at ?? 0) > now) return { ok: false, error: state.error ?? { kind: 'rate_limited', message: `${hostOf(site)} asked to wait before the next try.` } };
    request ??= (await import('../lib/http.mjs')).request;
    const ctx = { site: siteKey(site), host: hostOf(site), token, account: accountKey(site, account), version, request, timeout, now };
    const sent = { added: 0, edited: 0, removed: 0 };
    let refused = 0;
    try {
        db.transaction(() => reconcile(db, now)).immediate();

        // 1. What the computer has and the site does not.
        for (const m of toAdd(db)) {
            const { status, answer } = await ask(ctx, 'POST', '/api/v1/rules', { stack: stackOf(m), symptom: m.r_symptom, avoid: m.r_avoid });
            if (status === 422) {
                refuse(db, m, refusal(answer), ctx);
                refused++;
                continue;
            }
            const rule = siteRule(answer?.rule);
            if ((status !== 200 && status !== 201) || !rule) throw unexpected(ctx, status, 'to a new rule');
            // 200: the person has a rule with this first half there already. The computer's text wins: put below.
            const same = rule.symptom === m.r_symptom && rule.avoid === m.r_avoid;
            link(db, m, rule, ctx, same ? null : 'edit');
            sent.added++;
        }

        // 2. The edits and the removals made here.
        for (const m of toEdit(db)) {
            const { status, answer } = await ask(ctx, 'PUT', `/api/v1/rules/${encodeURIComponent(m.site_id)}`, { symptom: m.r_symptom, avoid: m.r_avoid, ...(m.r_revision === null ? {} : { revision: m.r_revision }) });
            const rule = siteRule(status === 409 ? answer?.error?.rule : answer?.rule);
            if (status === 200 && rule) {
                link(db, m, rule, ctx, null);
                sent.edited++;
            } else if (status === 409) {
                // Edited there since: the edit made here is dropped, and the site's text comes below as a replacement
                // of this record for the person to accept (the record's site_version is still the old one).
                keepRow(db, m.id, { ...rowOf(m), pending: null, revision: rule?.revision ?? m.r_revision }, now);
            } else if (status === 404) {
                // Gone from the site: nothing to edit; step 3 archives the record with the rest that are gone.
                keepRow(db, m.id, { ...rowOf(m), pending: null }, now);
            } else if (status === 422) {
                refuse(db, m, refusal(answer), ctx);
                refused++;
            } else throw unexpected(ctx, status, 'to an edited rule');
        }
        for (const m of toRemove(db)) {
            const { status } = await ask(ctx, 'DELETE', `/api/v1/rules/${encodeURIComponent(m.site_id)}`);
            if (status !== 204 && status !== 404) throw unexpected(ctx, status, 'to a removed rule');
            db.transaction(() => {
                // What else carried it here (the replacement an edit on the site proposed, the rule the hourly fetch
                // brought back meanwhile) goes with it.
                for (const other of rows(db, `m.site_id = ? and m.scope != 'project' and m.status in ${LIVE}`, [m.site_id])) {
                    toArchive(db, other, { by: 'person', way: 'rules-sync', reason: `removed with #${m.id}`, now });
                    forget(db, other, now);
                }
                forget(db, m, now);
            }).immediate();
            sent.removed++;
        }

        // 3. What the site has.
        const { status, answer } = await ask(ctx, 'GET', '/api/v1/rules/mine');
        if (status !== 200 || !Array.isArray(answer?.rules)) throw unexpected(ctx, status, 'when asked for your rules');
        const mine = answer.rules.map(siteRule).filter(Boolean);
        const there = new Set(answer.rules.map((r) => String(r?.id ?? '')));
        const stacks = Array.isArray(answer.stacks) ? answer.stacks.filter((s) => typeof s?.value === 'string' && s.value && typeof s?.label === 'string').map(({ value, label }) => ({ value, label })) : [];
        const brought = [];
        for (const rule of mine) {
            const m = linked(db, rule.id);
            // An edit made here that the site refused, or that waits: the computer's text stands, the site's is not offered over it.
            if (m?.r_pending === 'edit') continue;
            // The person's own rule, word for word, with another version: only its keywords changed there. Nothing for
            // the person to decide: the record follows.
            if (m && m.r_origin === 'hand' && m.site_version !== rule.version && clean(m.text) === clean(rule.line)) {
                link(db, m, rule, ctx, m.r_pending);
                continue;
            }
            brought.push({ id: rule.id, version: rule.version, scope: rule.stack === EVERYWHERE ? 'everywhere' : 'stack', stack: rule.stack, line: rule.line, keywords: rule.keywords, from: 'yours', team: null });
        }
        const counts = ingestSiteRules(db, brought, { now });
        let archived = 0;
        db.transaction(() => {
            // Every record that carries one of these rules is known as this account's, with the halves and the revision
            // of the version it holds.
            for (const rule of mine) {
                for (const m of rows(db, `m.site_id = ? and m.scope != 'project' and m.status in ${LIVE}`, [rule.id])) {
                    const row = rowOf(m);
                    const current = m.site_version === rule.version && !row.pending && !row.refused;
                    const theirs = current && row.origin === 'site' && m.text === rule.line;
                    keepRow(db, m.id, {
                        ...row, ...(m.r_memory === null || row.text !== m.text ? { ...halves(m.text), text: m.text } : {}), ...(theirs ? { symptom: rule.symptom, avoid: rule.avoid, text: m.text } : {}),
                        revision: current ? rule.revision : row.revision, account: ctx.account,
                    }, now);
                }
            }
            // Linked here to a rule of this account that is no longer among its rules: removed on the site.
            for (const m of rows(db, `m.site_id is not null and m.scope != 'project' and m.status in ${LIVE} and r.account = ?`, [ctx.account])) {
                if (there.has(m.site_id)) continue;
                toArchive(db, m, { by: 'site', way: 'rules-sync', reason: 'removed on the site', now });
                forget(db, m, now);
                archived++;
            }
        }).immediate();
        keepSiteState(db, site, { synced_at: now, asked_at: now, retry_at: null, error: null, ...(stacks.length ? { stacks } : {}), ...(Number.isInteger(answer.limit) && answer.limit > 0 ? { limit: answer.limit } : {}) });

        return { ok: true, sent, refused, brought: counts, archived };
    } catch (e) {
        if (!(e instanceof Stop)) throw e;
        const error = { kind: e.kind, message: e.message };
        keepSiteState(db, site, { asked_at: now, error, retry_at: e.retry_at ?? null });

        return { ok: false, error, sent, refused };
    }
}
