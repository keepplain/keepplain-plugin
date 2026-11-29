// Generated from the site's resources/js/lib/usageReport.ts by `npm run plugin:sync`. Do not edit here: change the site's
// file and sync again. test/generated.test.mjs checks this hash of everything below, so an edit here fails the tests.
// sha256:eae5c62aea4429a72cabf069aeff50b951bd35bfd2720c5e41b432021d445ffa

/**
 * The daily usage report of the local KeepPlain (docs/local-app-plan.md): what the desktop app and the program send
 * about how they are used, once a day, from a computer whose person said yes. The site takes it at POST /api/v1/usage
 * (App\Http\Controllers\Api\V1\UsageReportController) and checks it by the same rule as usageReportProblems() here
 * (App\Support\UsageReportContract); tests/Fixtures/usage-report/reports.json holds cases both must agree on. The program and
 * the app get this file as scripts/lib/usage-report.mjs (`npm run plugin:sync`): check a report with it before sending,
 * and show it to the person as it is.
 *
 * THE CONTRACT, version 1 (28.11.2026).
 *
 * WHY. The local version keeps everything on the computer; without this the owner sees only sign-ins and tokens, never
 * whether anyone uses the app, which screens live, on what versions and systems, and where it breaks. The report says
 * that and nothing else: counts, kinds from fixed lists, versions. Never a text, path, project, file or model name, a
 * search query, a session or task id, the computer's or the OS user's name. The site REJECTS a report with a key or a
 * value the contract does not list, so a client's mistake cannot carry content in.
 *
 * CONSENT. Off until the person says yes: the app asks once, after sign-in (the question is the owner's, see the
 * site's handover), and Settings keeps a switch and the "show what is sent" view. On yes the client makes the install
 * id (a random UUID v4, crypto.randomUUID()) and keeps it beside the consent; one id per computer and account (signing
 * in to another account makes a new one). On no, or when turned off: nothing is sent, not even the "off"; the id and
 * the counters not yet sent are deleted. The switch offers "Turn off and delete what was sent": POST /api/v1/usage/forget
 * {"install": "<id>"} before the id is deleted. The program alone (no app) sends nothing unless consent was recorded.
 *
 * DAYS. A day is a UTC date. The client counts into the day it is now in UTC. The report of day D is built after D is
 * over (the first time the program or app runs after 00:00 UTC of D+1), from D's counters and the state at that moment,
 * and sent at once. A day on which nothing was counted (every count 0, program_outdated false) is not sent: the site
 * rejects it ("empty"); so a report means the install was used that day. Days missed while the computer was off are
 * sent when it is back, oldest first, the last 7 complete days only (older counters are dropped); the site takes days
 * from today − 8 to today − 1 by its own clock. One report per install and day: sending the same day again replaces
 * it (the same report again changes nothing), so a client that does not know whether a send got through sends again.
 * Sent reports and pending ones are kept on the computer for 7 days, for the person to see.
 *
 * THE REPORT: one JSON object, UTF-8, at most 8 KiB, every key below and no other ("?" = may be null; nothing may be
 * left out except keys inside maps):
 *   v            1
 *   day          "YYYY-MM-DD", a real date, UTC
 *   install      the install id: lowercase UUID v4, "8c3a…-4…-[89ab]…"
 *   app?         the desktop app's version, null when the app is not installed (the program sends alone)
 *   program      the program's (keepplain) version
 *                versions: MAJOR.MINOR.PATCH with an optional -alpha|-beta|-rc|-dev and .N ("0.21.0", "0.4.0-beta.2")
 *   os           "windows" | "macos" | "linux"
 *   os_version?  the system's major version as one or two digits: Windows "10" | "11" (build 22000 and later is 11),
 *                macOS "15", "26"; null on Linux and when unknown
 *   arch         "x64" | "arm64"
 *   language?    the system's UI language, ISO 639-1, two lowercase letters, no region ("ru", "pt"); null when unknown.
 *                For deciding whether to translate the interface
 *   state        how the install is set up when the report is built:
 *     index      boolean: the local index is on
 *     cloud      boolean: sending sessions to the site is on
 *     keep_days? 30 | 90 | 365, or null for "keep everything" (Storage)
 *     agents     the agents connected (their hooks installed), a list of AGENTS, each once, any order
 *   size         how much is kept, as a magnitude (SIZES): "0" "1-9" "10-99" "100-999" "1000-9999" "10000+"; sizeBucket()
 *     sessions        sessions in the local index
 *     memory_active   memory records in force
 *     memory_pending  memory records waiting for the person's decision
 *     tasks           tasks
 *   used         what the person did in the app that day (maps: a key appears only when counted; 0 may be left out)
 *     screens    {SCREEN: times opened}: each time the screen was shown, the window's screen ids
 *     actions    {ACTION: times}: app_start (the window opened), search (a query run, not a keystroke), search_empty
 *                (a query that found nothing), session_open, memory_accept, memory_reject (a waiting record decided),
 *                task_answer (a doubt about a task answered), blame (a file's sessions looked up, app or CLI);
 *                since 29.11.2026 also: session_send (a session sent to the site from the app), link_copy ("Copy link"
 *                of a sent session), site_open ("Open on the site"), memory_add (a record the person wrote),
 *                memory_edit (a record's text changed), memory_archive, memory_restore (an archived record back in
 *                force), memory_unaccept (an accept undone: the record waits again), task_withdraw (an answer about a
 *                task taken back), index_run (indexing started by the person), index_rebuild (the index built anew),
 *                storage_clear (Storage: files cleared), storage_keep (how long sessions are kept, changed)
 *   hooks        what the hooks gave the agents that day, per agent: {AGENT: times}
 *     memory     a hook added memory records to an agent's context (once per hook run that added at least one)
 *     rules      a hook added rules to an agent's context (once per hook run that added at least one)
 *   faults       where it broke that day
 *     serve_restarts    times `keepplain serve` ended unasked and the app started it again
 *     index_failures    index runs that ended with an error
 *     hook_failures     {AGENT: hook runs that failed}
 *     program_outdated  boolean: the app found the program older than it needs at least once
 * Counts are whole numbers from 0 to 100000. A report is readable as it is: show the person the JSON that will be sent
 * (JSON.stringify(normalizeUsageReport(report), null, 2)), FIELD_NOTES beside it, and the last week's reports.
 *
 * THE CHECK (usageReportProblems, both sides): a list of {path, code}, empty when the report is good. path joins keys
 * with "." ("" is the report itself, "state.agents.2" a list item). The codes:
 *   wrong_type           not the JSON type the key takes (object, list, string, integer, boolean, or null where "?");
 *                        nothing under it is checked
 *   missing              a key the contract requires is not there
 *   unknown_key          a key the contract does not list at that place (in a map: not one of its list)
 *   not_allowed          a value not in its list (os, arch, keep_days, a list item of agents)
 *   bad_format           a string not of its form (day, install, app, program, os_version, language)
 *   out_of_range         a count below 0 or above 100000
 *   duplicate            a list item already in the list (the later one)
 *   unsupported_version  v is not 1: then this is the only problem told (also missing / wrong_type of v alone)
 *   day_not_over         day is today or later by the site's clock: send it again later (the client's clock may run fast)
 *   day_too_old          day is before today − 8: drop it
 *   empty                nothing counted (told only when nothing else is wrong)
 * Problems come sorted by path, then code. A number is an integer when it has no fraction (JSON 3.0 is 3).
 *
 * THE API (token of the account, Authorization: Bearer kp_…, ability "import", which every app and program token has):
 *   POST /api/v1/usage           the report as the body (Content-Type: application/json)
 *     201 {"result": "created", "install", "day"} · 200 {"result": "replaced" | "unchanged", "install", "day"}
 *     422 {"error": {"code": "invalid_report", "message", "problems": [{path, code}]}}: do not send it again, unless
 *         every problem is day_not_over (then in an hour)
 *     409 {"error": {"code": "install_taken"}}: another account sent this install id: make a new one, send again
 *     413 too_large (over 8 KiB) · 401 invalid_token · 403 forbidden (a token without "import", e.g. a connector's)
 *     429 rate_limited, retry_after seconds (30 requests an hour per account: a week of missed days fits)
 *         A body that is not JSON is the same 422 with [{"path": "", "code": "wrong_type"}]
 *   POST /api/v1/usage/forget    {"install": "<id>"} deletes what that install sent; {"all": true} everything the
 *                                account sent. 200 {"deleted": n}; 422 invalid_request; nothing else is in the body
 * Errors are {"error": {"code", "message", …}} like the rest of /api/v1. The site keeps a report 13 months (by day),
 * deletes it with the account, and gives it back in the person's data archive (usage.json).
 */
export const USAGE_REPORT_VERSION = 1;
/** The longest body the site takes, in bytes. */
export const USAGE_REPORT_MAX_BYTES = 8192;
/** The oldest day the site takes is today − this (UTC); the client keeps the last 7 complete days. */
export const USAGE_REPORT_MAX_AGE_DAYS = 8;
export const MAX_COUNT = 100000;
// The lists. The site takes only these; a new value goes to the site first (a new version of this file, synced),
// and only then into a client release: a client sending a value the deployed site does not know loses that day.
// A value added to a list keeps v at 1: every report good before stays good (old clients go on as they were); v
// changes only when a key, a form or a meaning changes, or a value goes away.
export const OSES = ['windows', 'macos', 'linux'];
export const ARCHES = ['x64', 'arm64'];
export const KEEP_DAYS = [30, 90, 365, null];
export const SIZES = ['0', '1-9', '10-99', '100-999', '1000-9999', '10000+'];
/** App\Enums\Agent without "other". */
export const AGENTS = ['claude-code', 'codex', 'cursor', 'copilot', 'gemini-cli', 'windsurf', 'aider', 'pi', 'antigravity', 'opencode', 'junie', 'cline', 'kilo', 'qwen-code', 'vibe', 'droid', 'goose', 'crush', 'grok', 'hermes'];
/** The desktop app's screen ids (src/renderer/screens), the confirmation dialog left out. */
export const SCREENS = ['welcome', 'home', 'memory', 'memory-record', 'sessions', 'session', 'tasks', 'task', 'search', 'stats', 'blame', 'limits', 'storage', 'settings'];
export const ACTIONS = [
    'app_start', 'search', 'search_empty', 'session_open', 'memory_accept', 'memory_reject', 'task_answer', 'blame',
    'session_send', 'link_copy', 'site_open', 'memory_add', 'memory_edit', 'memory_archive', 'memory_restore', 'memory_unaccept',
    'task_withdraw', 'index_run', 'index_rebuild', 'storage_clear', 'storage_keep',
];
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,4})(-(alpha|beta|rc|dev)(\.[0-9]{1,4})?)?$/;
const OS_VERSION = /^[0-9]{1,2}$/;
const LANGUAGE = /^[a-z]{2}$/;
/** What each key says, for the app's "what is sent" view, next to the JSON. */
export const FIELD_NOTES = {
    v: 'The version of this report format.',
    day: 'The day (UTC) these counts are for.',
    install: 'A random id made when you said yes, so two computers of yours count as two. Deleted when you turn this off.',
    app: 'The version of the KeepPlain app.',
    program: 'The version of the keepplain program.',
    os: 'Your system: Windows, macOS or Linux.',
    os_version: 'Its major version, such as 11.',
    arch: 'The processor type: x64 or arm64.',
    language: "Your system's language, without the country: tells us which translations to make.",
    state: 'How KeepPlain is set up: the local index, the cloud, how long sessions are kept, which agents are connected.',
    size: 'Roughly how much is kept: sessions, memory records and tasks, as a range, never the exact number.',
    used: 'How many times each screen was opened and each action was taken. Never what you searched for or opened.',
    hooks: 'How many times KeepPlain gave each agent your memory and rules.',
    faults: 'How many times something broke: the background service, indexing, hooks.',
};
/** The magnitude of a count, as the report gives sizes. */
export function sizeBucket(n) {
    if (!(n >= 1))
        return '0';
    if (n < 10)
        return '1-9';
    if (n < 100)
        return '10-99';
    if (n < 1000)
        return '100-999';
    if (n < 10000)
        return '1000-9999';
    return '10000+';
}
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInteger = (v) => typeof v === 'number' && Number.isInteger(v);
const at = (path, key) => (path === '' ? String(key) : `${path}.${key}`);
const own = (o, key) => Object.prototype.hasOwnProperty.call(o, key);
const object = (fields) => (value, path, out) => {
    if (!isObject(value))
        return void out.push({ path, code: 'wrong_type' });
    const known = new Set(fields.map(([key]) => key));
    for (const key of Object.keys(value))
        if (!known.has(key))
            out.push({ path: at(path, key), code: 'unknown_key' });
    for (const [key, check] of fields) {
        if (!own(value, key))
            out.push({ path: at(path, key), code: 'missing' });
        else
            check(value[key], at(path, key), out);
    }
};
const count = (value, path, out) => {
    if (!isInteger(value))
        out.push({ path, code: 'wrong_type' });
    else if (value < 0 || value > MAX_COUNT)
        out.push({ path, code: 'out_of_range' });
};
const counts = (keys) => (value, path, out) => {
    if (!isObject(value))
        return void out.push({ path, code: 'wrong_type' });
    for (const key of Object.keys(value)) {
        if (!keys.includes(key))
            out.push({ path: at(path, key), code: 'unknown_key' });
        else
            count(value[key], at(path, key), out);
    }
};
const boolean = (value, path, out) => {
    if (typeof value !== 'boolean')
        out.push({ path, code: 'wrong_type' });
};
const string = (form, nullable = false) => (value, path, out) => {
    if (value === null && nullable)
        return;
    if (typeof value !== 'string')
        out.push({ path, code: 'wrong_type' });
    else if (!form.test(value))
        out.push({ path, code: 'bad_format' });
};
const oneOf = (list) => (value, path, out) => {
    const type = (v) => (v === null ? 'null' : typeof v);
    if (!list.some((item) => type(item) === type(value) && (typeof value !== 'number' || isInteger(value))))
        out.push({ path, code: 'wrong_type' });
    else if (!list.includes(value))
        out.push({ path, code: 'not_allowed' });
};
const set = (list) => (value, path, out) => {
    if (!Array.isArray(value))
        return void out.push({ path, code: 'wrong_type' });
    const seen = new Set();
    value.forEach((item, i) => {
        if (typeof item !== 'string')
            out.push({ path: at(path, i), code: 'wrong_type' });
        else if (!list.includes(item))
            out.push({ path: at(path, i), code: 'not_allowed' });
        else if (seen.has(item))
            out.push({ path: at(path, i), code: 'duplicate' });
        seen.add(item);
    });
};
/** The days the site takes, against its today (YYYY-MM-DD, UTC). */
const day = (today) => (value, path, out) => {
    if (typeof value !== 'string')
        return void out.push({ path, code: 'wrong_type' });
    const time = DAY.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
    if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value)
        return void out.push({ path, code: 'bad_format' });
    const days = Math.round((Date.parse(`${today}T00:00:00Z`) - time) / 86400000);
    if (days < 1)
        out.push({ path, code: 'day_not_over' });
    else if (days > USAGE_REPORT_MAX_AGE_DAYS)
        out.push({ path, code: 'day_too_old' });
};
const report = (today) => object([
    ['v', () => { }],
    ['day', day(today)],
    ['install', string(UUID)],
    ['app', string(VERSION, true)],
    ['program', string(VERSION)],
    ['os', oneOf(OSES)],
    ['os_version', string(OS_VERSION, true)],
    ['arch', oneOf(ARCHES)],
    ['language', string(LANGUAGE, true)],
    ['state', object([['index', boolean], ['cloud', boolean], ['keep_days', oneOf(KEEP_DAYS)], ['agents', set(AGENTS)]])],
    ['size', object([['sessions', oneOf(SIZES)], ['memory_active', oneOf(SIZES)], ['memory_pending', oneOf(SIZES)], ['tasks', oneOf(SIZES)]])],
    ['used', object([['screens', counts(SCREENS)], ['actions', counts(ACTIONS)]])],
    ['hooks', object([['memory', counts(AGENTS)], ['rules', counts(AGENTS)]])],
    ['faults', object([['serve_restarts', count], ['index_failures', count], ['hook_failures', counts(AGENTS)], ['program_outdated', boolean]])],
]);
const sum = (map) => Object.values(map).reduce((a, b) => a + b, 0);
/** What is wrong with a report (by the contract above), for the site's today, YYYY-MM-DD UTC; [] when it is good. */
export function usageReportProblems(value, today) {
    if (!isObject(value))
        return [{ path: '', code: 'wrong_type' }];
    if (!own(value, 'v'))
        return [{ path: 'v', code: 'missing' }];
    if (!isInteger(value.v))
        return [{ path: 'v', code: 'wrong_type' }];
    if (value.v !== USAGE_REPORT_VERSION)
        return [{ path: 'v', code: 'unsupported_version' }];
    const out = [];
    report(today)(value, '', out);
    if (out.length === 0) {
        const r = value;
        const counted = sum(r.used.screens) + sum(r.used.actions) + sum(r.hooks.memory) + sum(r.hooks.rules) + r.faults.serve_restarts + r.faults.index_failures + sum(r.faults.hook_failures);
        if (counted === 0 && !r.faults.program_outdated)
            out.push({ path: '', code: 'empty' });
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}
/** A count map without zeros, its keys in the order of their list. */
function compact(map, keys) {
    return Object.fromEntries(keys.filter((key) => (map[key] ?? 0) > 0).map((key) => [key, map[key]]));
}
/**
 * A good report in the contract's order: keys as listed above, map keys and agents in the order of their lists, zero
 * counts left out. What the site stores and what the app shows; the same report always comes out the same.
 */
export function normalizeUsageReport(r) {
    return {
        v: r.v,
        day: r.day,
        install: r.install,
        app: r.app,
        program: r.program,
        os: r.os,
        os_version: r.os_version,
        arch: r.arch,
        language: r.language,
        state: { index: r.state.index, cloud: r.state.cloud, keep_days: r.state.keep_days, agents: AGENTS.filter((a) => r.state.agents.includes(a)) },
        size: { sessions: r.size.sessions, memory_active: r.size.memory_active, memory_pending: r.size.memory_pending, tasks: r.size.tasks },
        used: { screens: compact(r.used.screens, SCREENS), actions: compact(r.used.actions, ACTIONS) },
        hooks: { memory: compact(r.hooks.memory, AGENTS), rules: compact(r.hooks.rules, AGENTS) },
        faults: { serve_restarts: r.faults.serve_restarts, index_failures: r.faults.index_failures, hook_failures: compact(r.faults.hook_failures, AGENTS), program_outdated: r.faults.program_outdated },
    };
}
