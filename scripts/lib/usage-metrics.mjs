/**
 * The daily usage report (the contract is lib/usage-report.mjs, synced from the site's usageReport.ts: what a report
 * holds, how the site checks it, what it answers). Only with the person's consent (the owner's decision): without it
 * nothing is counted, nothing is written and nothing is sent, not even "off".
 *
 * Everything lives in one folder, ~/.keepplain/usage-reports/ (or under KEEPPLAIN_HOME), read alike by the terminal's
 * commands, `keepplain serve` and the agents' hooks:
 *   consent.json        {on: true, install, since, site, account}: the consent, the install id (a random UUID v4 made
 *                       at the yes, a new one when the site says another install took it), when; no file means no
 *                       consent. Given signed in only, and an account's (3.12.2026): logout turns it off, and a send
 *                       under another account turns it off and sends nothing (sendDue, skipped another_account)
 *   counts-<day>.jsonl  the counts of a UTC day, a line per count ({"k": "hooks.memory", "n": "codex"}): appended, so the
 *                       hooks of several sessions, serve and the terminal can count at once without reading anything
 *   app.json            {version, at}: the desktop app's version as it last told serve (the report's "app")
 *   reports.json        {days: {day: Day}, next_at, retry_at, blocked, forget}: what became of each day's report, the
 *                       reports themselves as sent, kept 7 days for the person to see what left
 *   send.lock           one sender at a time
 *   serve-<pid>.pid     a `keepplain serve` running (serve-usage.mjs): one left by a process that is gone ended unasked,
 *                       counted as faults.serve_restarts when the next server starts
 * Turned off, consent.json and the counts are deleted; reports.json stays (it is what already left the computer, shown
 * as such) until "turn off and delete what was sent" asks the site to delete it too.
 *
 * Counting is a line appended to a file, only when consent.json is there: a hook spends well under a millisecond on it,
 * and never touches the network. Sending (sendDue) is the installed program's: `keepplain serve` at its start and every
 * hour, and, when the app is closed, a background `keepplain usage send` the agents' hooks start once a day it is due
 * (usageSendDue: a day is over and counted, and nothing was tried within the hour). A report is of a day that is over,
 * built when it is sent, from that day's counts and the state at that moment; the last 7 complete days only.
 */
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { arch as cpuArch, release, platform } from 'node:os';
import { join } from 'node:path';
import { ACTIONS, AGENTS, normalizeUsageReport, SCREENS, sizeBucket, usageReportProblems, USAGE_REPORT_VERSION } from './usage-report.mjs';

const DAY_MS = 86_400_000;
/** Days kept and sent at most: the last 7 complete days (the site takes up to today − 8). */
export const KEEP_DAYS = 7;
const HOUR_MS = 3_600_000;
const TIMEOUT_MS = 15_000;
const STALE_LOCK_MS = 10 * 60_000;

export const usageDir = (home) => join(home, 'usage-reports');
const consentFile = (home) => join(usageDir(home), 'consent.json');
const countsFile = (home, day) => join(usageDir(home), `counts-${day}.jsonl`);
const reportsFile = (home) => join(usageDir(home), 'reports.json');
const appFile = (home) => join(usageDir(home), 'app.json');
const lockFile = (home) => join(usageDir(home), 'send.lock');
const COUNTS = /^counts-(\d{4}-\d{2}-\d{2})\.jsonl$/;

/** The UTC day of $at, YYYY-MM-DD. */
export const utcDay = (at = Date.now()) => new Date(at).toISOString().slice(0, 10);
const dayBefore = (day, n) => utcDay(Date.parse(`${day}T00:00:00Z`) - n * DAY_MS);

function readJson(path) {
    try {
        const v = JSON.parse(readFileSync(path, 'utf8'));
        return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
        return null;
    }
}

/** Whole or not at all: serve, a background sender and the terminal may read it at any time. */
function writeJson(path, data) {
    mkdirSync(join(path, '..'), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(data, null, 2));
    renameSync(temp, path);
}

/** The consent, {on, install, since, site, account}, or null when the person has not said yes (or turned it off). */
export function usageConsent(home) {
    const c = readJson(consentFile(home));
    return c?.on === true && typeof c.install === 'string' ? c : null;
}

/** Whether the person said yes: a file's presence first, as a hook asks it on every run. */
export const usageOn = (home) => existsSync(consentFile(home)) && usageConsent(home) !== null;

/** The person's yes: a new install id. Their no: the id and the counts not yet sent deleted. The consent as it is after. */
export function setUsageConsent(home, on, { site = null, account = null, now = Date.now() } = {}) {
    if (on) {
        const kept = usageConsent(home);
        if (kept) return kept;
        const consent = { on: true, install: randomUUID(), since: now, site, account };
        writeJson(consentFile(home), consent);
        return consent;
    }
    rmSync(consentFile(home), { force: true });
    // Everything counted or noted for reports to come: the counts, the app's version, the server's mark. What was sent
    // (reports.json) stays, shown as what left, until forgetUsage deletes it too.
    for (const name of entries(home)) if (COUNTS.test(name) || name === 'app.json' || /^serve-\d+\.pid$/.test(name)) rmSync(join(usageDir(home), name), { force: true });
    dropEmptyDir(home);

    return null;
}

/** The folder gone once nothing is left in it: with the reports off and nothing sent, there is no trace of them. */
function dropEmptyDir(home) {
    try {
        if (!readdirSync(usageDir(home)).length) rmSync(usageDir(home), { recursive: true, force: true });
    } catch {
        // not there
    }
}

const entries = (home) => {
    try {
        return readdirSync(usageDir(home));
    } catch {
        return [];
    }
};

/**
 * What can be counted, as the contract's lists have it: [key, list of names | null]. A value not in its list is not
 * counted: the site would refuse the whole day's report for it (the contract: a new value goes to the site first).
 */
const KINDS = {
    screens: SCREENS, actions: ACTIONS,
    'hooks.memory': AGENTS, 'hooks.rules': AGENTS, 'faults.hook_failures': AGENTS,
    'faults.serve_restarts': null, 'faults.index_failures': null, 'faults.program_outdated': null,
};
export const COUNT_KINDS = Object.keys(KINDS);

/** Whether $kind/$name is something the report holds (usageCount takes nothing else). */
export function countable(kind, name = null) {
    if (!Object.hasOwn(KINDS, kind)) return false;
    const list = KINDS[kind];

    return list === null ? name === null || name === undefined : list.includes(name);
}

/**
 * Counts one $kind (screens, actions, hooks.memory, hooks.rules, faults.*) of $name (a screen, an action, an agent; none
 * for serve_restarts, index_failures, program_outdated) into today's counts, when the person said yes. true when counted.
 * Never throws: counting must not get in the way of what it counts.
 */
export function usageCount(home, kind, name = null, { now = Date.now() } = {}) {
    try {
        if (!countable(kind, name) || !existsSync(consentFile(home)) || !usageConsent(home)) return false;
        appendFileSync(countsFile(home, utcDay(now)), `${JSON.stringify(name === null || name === undefined ? { k: kind } : { k: kind, n: name })}\n`);
        return true;
    } catch {
        return false;
    }
}

/** The day's counts as the report's parts: {screens, actions, hooks: {memory, rules}, faults}. */
export function tally(home, day) {
    const t = { screens: {}, actions: {}, hooks: { memory: {}, rules: {} }, faults: { serve_restarts: 0, index_failures: 0, hook_failures: {}, program_outdated: false } };
    let text = '';
    try {
        text = readFileSync(countsFile(home, day), 'utf8');
    } catch {
        return t;
    }
    const add = (map, key) => { map[key] = Math.min(100000, (map[key] ?? 0) + 1); };
    for (const line of text.split('\n')) {
        let c;
        try {
            c = JSON.parse(line);
        } catch {
            continue;
        }
        if (!c || !countable(c.k, c.n ?? null)) continue;
        if (c.k === 'screens') add(t.screens, c.n);
        else if (c.k === 'actions') add(t.actions, c.n);
        else if (c.k === 'hooks.memory') add(t.hooks.memory, c.n);
        else if (c.k === 'hooks.rules') add(t.hooks.rules, c.n);
        else if (c.k === 'faults.hook_failures') add(t.faults.hook_failures, c.n);
        else if (c.k === 'faults.serve_restarts') t.faults.serve_restarts = Math.min(100000, t.faults.serve_restarts + 1);
        else if (c.k === 'faults.index_failures') t.faults.index_failures = Math.min(100000, t.faults.index_failures + 1);
        else if (c.k === 'faults.program_outdated') t.faults.program_outdated = true;
    }

    return t;
}

/** The desktop app's version, as the app told serve (serve.hello {app}); kept for the days the app is closed. */
export function noteAppVersion(home, version, now = Date.now()) {
    try {
        if (!usageConsent(home) || typeof version !== 'string') return;
        if (readJson(appFile(home))?.version === version) return;
        writeJson(appFile(home), { version, at: now });
    } catch {
        // not kept: the report says the version last known
    }
}

/** The system as the report names it: {os, os_version, arch, language}. */
export function systemOf({ os = platform(), kernel = release(), cpu = cpuArch(), locale = Intl.DateTimeFormat().resolvedOptions().locale } = {}) {
    const name = os === 'win32' ? 'windows' : os === 'darwin' ? 'macos' : os === 'linux' ? 'linux' : os;
    let version = null;
    const [major, , build] = String(kernel).split('.').map(Number);
    // Windows 11 says 10.0 too: its builds start at 22000.
    if (name === 'windows') version = major === 10 ? (build >= 22000 ? '11' : '10') : null;
    // Darwin 20-24 are macOS 11-15; from Darwin 25 macOS is numbered by its year (26).
    else if (name === 'macos') version = major >= 25 ? String(major + 1) : major >= 20 ? String(major - 9) : null;
    const language = String(locale ?? '').toLowerCase().split(/[-_]/)[0];

    return { os: name, os_version: version, arch: cpu, language: /^[a-z]{2}$/.test(language) ? language : null };
}

/**
 * A day's report, from its counts and $state, as the contract has it: {state, size} from the program (usage-state.mjs),
 * {version} the program's, the app's from app.json.
 */
export function buildReport(home, day, { install, version, state, size, system = systemOf(), app = null }) {
    const t = tally(home, day);

    return normalizeUsageReport({
        v: USAGE_REPORT_VERSION, day, install, app: readJson(appFile(home))?.version ?? app ?? null, program: version,
        ...system, state, size,
        used: { screens: t.screens, actions: t.actions }, hooks: t.hooks, faults: t.faults,
    });
}

/** Sizes as the report gives them, from exact counts {sessions, memory_active, memory_pending, tasks}. */
export const sizesOf = (n) => ({ sessions: sizeBucket(n.sessions), memory_active: sizeBucket(n.memory_active), memory_pending: sizeBucket(n.memory_pending), tasks: sizeBucket(n.tasks) });

/** What became of the reports, {days: {day: Day}, next_at, retry_at, blocked, forget}, the older than 7 days left out. */
export function usageReports(home, now = Date.now()) {
    const r = readJson(reportsFile(home)) ?? {};
    const oldest = dayBefore(utcDay(now), KEEP_DAYS);
    const days = Object.fromEntries(Object.entries(r.days ?? {}).filter(([day]) => day >= oldest));

    return { ...r, days };
}

/** The days over, counted and not yet done with, oldest first: the last 7 complete days. */
export function pendingDays(home, now = Date.now()) {
    const today = utcDay(now);
    const oldest = dayBefore(today, KEEP_DAYS);
    const done = usageReports(home, now).days;
    const settled = new Set(['sent', 'rejected', 'invalid', 'empty']);

    return entries(home).map((n) => n.match(COUNTS)?.[1]).filter((d) => d && d < today && d >= oldest && !settled.has(done[d]?.status)).sort();
}

/**
 * Whether a send is due (for the agents' hooks, which start `keepplain usage send` in the background, and serve): the
 * person said yes, a counted day is over and not sent, and nothing was tried within the hour or the site's wait.
 * Cheap: a small file and a folder's listing.
 */
export function usageSendDue(home, now = Date.now()) {
    try {
        if (!existsSync(consentFile(home)) || !usageConsent(home)) return false;
        const r = readJson(reportsFile(home)) ?? {};
        if ((r.next_at ?? 0) > now || (r.retry_at ?? 0) > now) return false;

        return pendingDays(home, now).length > 0 || Boolean(r.forget?.length);
    } catch {
        return false;
    }
}

/** Counts files older than the kept days, gone. */
function dropOld(home, now) {
    const oldest = dayBefore(utcDay(now), KEEP_DAYS);
    for (const name of entries(home)) {
        const day = name.match(COUNTS)?.[1];
        if (day && day < oldest) rmSync(join(usageDir(home), name), { force: true });
    }
}

function takeLock(home, now) {
    mkdirSync(usageDir(home), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const fd = openSync(lockFile(home), 'wx');
            writeSync(fd, JSON.stringify({ pid: process.pid, at: now }));
            closeSync(fd);
            return true;
        } catch {
            const held = readJson(lockFile(home));
            let alive = false;
            try {
                process.kill(held?.pid, 0);
                alive = true;
            } catch (e) {
                alive = e?.code === 'EPERM';
            }
            if (held && now - held.at < STALE_LOCK_MS && alive) return false;
            rmSync(lockFile(home), { force: true });
        }
    }

    return false;
}

const tokenMark = (token) => createHash('sha256').update(String(token)).digest('hex').slice(0, 16);
const headers = (token, version) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': `keepplain/${version}` });

async function answerOf(response) {
    let body = null;
    try {
        body = await response.json();
    } catch {
        // no JSON
    }
    return body;
}

/**
 * Sends the reports due, oldest first, and asks the site to delete what an install sent when the person asked that and
 * the site could not be reached then. $gather() → {state, size}, the install's state at this moment (usage-state.mjs);
 * $token, $site, $version the program's. {sent: [{day, status, result?, problems?, http?}], busy?, skipped?}.
 * Each day: built, checked by the contract (usageReportProblems: a report that does not pass is not sent, and that is
 * written down), sent; the site's answer decides (the contract's THE API): 201/200 sent; 422 rejected (not again),
 * unless every problem is day_not_over (again in an hour); 409 install_taken a new install id and once more; 401, 403
 * no more until another sign-in; 429 again after retry_after; no answer, again within the hour.
 */
export async function sendDue({ home, site, token, version, gather, account = null, request = null, now = Date.now() } = {}) {
    // The network only here: a hook that counts never loads it.
    request ??= (await import('./http.mjs')).request;
    const consent = usageConsent(home);
    const reports = usageReports(home, now);
    if (!consent && !reports.forget?.length) return { sent: [], skipped: 'off' };
    if (!token) return { sent: [], skipped: 'signed_out' };
    if (reports.blocked && reports.blocked.token === tokenMark(token)) return { sent: [], skipped: 'unauthorized' };
    if ((reports.retry_at ?? 0) > now) return { sent: [], skipped: 'rate_limited' };
    if (!takeLock(home, now)) return { sent: [], busy: true };
    const out = [];
    let skipped = null;
    let c = consent;
    try {
        delete reports.blocked;
        reports.next_at = now + HOUR_MS;
        // A forget the site did not get when it was asked: asked again first.
        for (const install of [...(reports.forget ?? [])]) {
            const r = await forgetOnSite({ site, token, version, install, request }).catch(() => null);
            if (r?.ok) reports.forget = reports.forget.filter((i) => i !== install);
        }
        if (!reports.forget?.length) delete reports.forget;
        // Another account than the one the consent was given under (3.12.2026; before, an install id of its own, and the
        // days counted under the first went as the second's): the consent was that account's, so it ends here, with
        // the counts not sent, and nothing goes. The person signed in now says yes for themselves.
        if (c && account && c.account && c.account !== account) {
            setUsageConsent(home, false);
            c = null;
            skipped = 'another_account';
        }
        if (c) {
            dropOld(home, now);
            if (account && !c.account) {
                c = { ...c, account };
                writeJson(consentFile(home), c);
            }
            const days = pendingDays(home, now);
            const state = days.length ? await gather() : null;
            const today = utcDay(now);
            for (const day of days) {
                let report = buildReport(home, day, { install: c.install, version, ...state });
                const problems = usageReportProblems(report, today);
                if (problems.length) {
                    const empty = problems.length === 1 && problems[0].code === 'empty';
                    reports.days[day] = { status: empty ? 'empty' : 'invalid', at: now, report, problems };
                    out.push({ day, status: reports.days[day].status, problems });
                    if (!empty) rmSync(countsFile(home, day), { force: true });
                    continue;
                }
                let response = null;
                let body = null;
                for (let attempt = 0; attempt < 2; attempt++) {
                    try {
                        response = await request(`${site}/api/v1/usage`, { method: 'POST', headers: headers(token, version), body: JSON.stringify(report), signal: AbortSignal.timeout(TIMEOUT_MS) });
                        body = await answerOf(response);
                    } catch (e) {
                        response = null;
                        body = { error: { message: e?.name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS / 1000} s` : String(e?.message ?? e).slice(0, 200) } };
                    }
                    if (response?.status !== 409 || body?.error?.code !== 'install_taken') break;
                    c = rewriteInstall(home, c, account, now);
                    report = buildReport(home, day, { install: c.install, version, ...state });
                }
                const status = response?.status ?? null;
                const said = { day, http: status };
                if (status === 200 || status === 201) {
                    reports.days[day] = { status: 'sent', at: now, report, result: body?.result ?? null };
                    rmSync(countsFile(home, day), { force: true });
                    out.push({ ...said, status: 'sent', result: body?.result ?? null });
                } else if (status === 422) {
                    const problems = Array.isArray(body?.error?.problems) ? body.error.problems : [];
                    const later = problems.length > 0 && problems.every((p) => p.code === 'day_not_over');
                    reports.days[day] = { status: later ? 'waiting' : 'rejected', at: now, report, problems, http: 422 };
                    if (!later) rmSync(countsFile(home, day), { force: true });
                    out.push({ ...said, status: reports.days[day].status, problems });
                } else if (status === 413) {
                    reports.days[day] = { status: 'rejected', at: now, report, http: 413 };
                    rmSync(countsFile(home, day), { force: true });
                    out.push({ ...said, status: 'rejected' });
                } else if (status === 401 || status === 403) {
                    reports.blocked = { token: tokenMark(token), http: status, at: now };
                    reports.days[day] = { status: 'waiting', at: now, report, http: status };
                    out.push({ ...said, status: 'waiting' });
                    break;
                } else if (status === 429) {
                    const wait = Number(body?.error?.retry_after ?? body?.retry_after ?? response.headers?.get?.('retry-after') ?? 3600);
                    reports.retry_at = now + (Number.isFinite(wait) && wait > 0 ? wait : 3600) * 1000;
                    reports.days[day] = { status: 'waiting', at: now, report, http: 429 };
                    out.push({ ...said, status: 'waiting' });
                    break;
                } else {
                    reports.days[day] = { status: 'failed', at: now, report, http: status, error: body?.error?.message ?? null };
                    out.push({ ...said, status: 'failed', error: reports.days[day].error });
                    break;
                }
            }
        }
        // Off, and the last delete the site owed done: nothing of the reports left on this computer.
        if (!c && !reports.forget?.length && !Object.keys(reports.days).length) rmSync(reportsFile(home), { force: true });
        else writeJson(reportsFile(home), reports);
    } finally {
        rmSync(lockFile(home), { force: true });
        if (!c) dropEmptyDir(home);
    }

    return { sent: out, ...(skipped ? { skipped } : {}) };
}

function rewriteInstall(home, c, account, now) {
    const next = { ...c, install: randomUUID(), account: account ?? c.account ?? null, since: now };
    writeJson(consentFile(home), next);

    return next;
}

async function forgetOnSite({ site, token, version, install, request }) {
    const response = await request(`${site}/api/v1/usage/forget`, { method: 'POST', headers: headers(token, version), body: JSON.stringify({ install }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = await answerOf(response);

    return { ok: response.status === 200, http: response.status, deleted: body?.deleted ?? null };
}

/**
 * Turn off and delete what was sent: the consent off (the id and the counts not sent deleted, as setUsageConsent), the
 * site asked to delete what this install sent, and the kept reports deleted. When the site cannot be asked now (no
 * network, signed out), the id is kept for that alone and asked at the next send (sendDue). {deleted: n | null, asked}.
 */
export async function forgetUsage({ home, site, token, version, request = null, now = Date.now() } = {}) {
    request ??= (await import('./http.mjs')).request;
    const consent = usageConsent(home);
    const reports = usageReports(home, now);
    const installs = [...new Set([consent?.install, ...Object.values(reports.days).map((d) => d.report?.install)].filter(Boolean))];
    setUsageConsent(home, false);
    let deleted = 0;
    const left = [];
    for (const install of installs) {
        let r = null;
        if (token) r = await forgetOnSite({ site, token, version, install, request }).catch(() => null);
        if (r?.ok) deleted += r.deleted ?? 0;
        else left.push(install);
    }
    // What was sent is deleted here too; only the installs the site could not be asked about yet are kept, for that.
    if (left.length) writeJson(reportsFile(home), { days: {}, forget: left });
    else {
        rmSync(reportsFile(home), { force: true });
        dropEmptyDir(home);
    }

    return { deleted: left.length ? null : deleted, asked: left.length === 0, waiting: left.length };
}

/**
 * What goes next, for the person to see as it is: the days over and not yet sent, each as its report would go now, and
 * today's so far (sent tomorrow); with the sent ones of the last week. $state as for buildReport, or null when the
 * program cannot read it here (then sizes and state show as they would be with nothing kept).
 */
export function usagePreview(home, { version, state, size, app = null, now = Date.now() }) {
    const consent = usageConsent(home);
    const install = consent?.install ?? '00000000-0000-4000-8000-000000000000';
    const today = utcDay(now);
    // Before the person's yes nothing is kept, the app's version neither: the one the app told this server ($app).
    const build = (day) => buildReport(home, day, { install, version, state, size, app });
    const next = pendingDays(home, now).map((day) => {
        const report = build(day);
        return { day, report, problems: usageReportProblems(report, today) };
    });
    const sofar = build(today);

    return { on: Boolean(consent), install: consent?.install ?? null, next, today: { day: today, report: sofar }, sent: Object.entries(usageReports(home, now).days).map(([day, d]) => ({ day, ...d })).sort((a, b) => (a.day < b.day ? 1 : -1)) };
}
