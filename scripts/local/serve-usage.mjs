/**
 * The methods of `keepplain serve` for the daily usage report (lib/usage-metrics.mjs; the contract lib/usage-report.mjs):
 * the person's consent, the app's counts of its screens and actions, what the next report holds and what went. Their
 * description for the app is the header of serve.mjs.
 *
 * The program sends the reports, not the app: it has the token, the counts of the hooks and the index, and it runs when
 * the app is closed (the agents' hooks start `keepplain usage send` then). This server sends at its start and every
 * hour, what is due.
 */
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { savedToken, savedUsername } from '../lib/credentials.mjs';
import { ACTIONS, FIELD_NOTES, SCREENS } from '../lib/usage-report.mjs';
import { forgetUsage, noteAppVersion, sendDue, setUsageConsent, usageConsent, usageCount, usageDir, usagePreview, usageReports, usageSendDue } from '../lib/usage-metrics.mjs';
import { RpcError } from './rpc.mjs';
import { connectedAgents, usageState } from './usage-state.mjs';

const HOUR = 3_600_000;
const FIRST_MS = 5000;
/** The agents connected are asked of their commands (seconds): once in this long. */
const AGENTS_MS = 10 * 60_000;
/**
 * The actions the program counts itself, by the method of this server the app takes them with (a method that answered
 * without an error, an index run only when it started one): each once, whoever asks for it. blame is the program's
 * too: the Blame screen's blame.file here, keepplain blame in a terminal. Not taken from usage.count, so none is counted
 * twice.
 */
const PROGRAM_COUNTS = {
    'memory.add': () => 'memory_add',
    'memory.edit': () => 'memory_edit',
    'memory.archive': () => 'memory_archive',
    'memory.restore': () => 'memory_restore',
    'memory.unaccept': () => 'memory_unaccept',
    'tasks.withdraw': () => 'task_withdraw',
    'storage.clear': () => 'storage_clear',
    'storage.keep': (p) => (p.days !== undefined ? 'storage_keep' : null),
    'index.run': (p, r) => (r?.started ? (p.rebuild ? 'index_rebuild' : 'index_run') : null),
    // The Blame screen asks for a file here (blame.file); keepplain blame counts its own.
    'blame.file': () => 'blame',
};
const PROGRAM_ACTIONS = new Set(['blame', 'memory_add', 'memory_edit', 'memory_archive', 'memory_restore', 'memory_unaccept', 'task_withdraw', 'storage_clear', 'storage_keep', 'index_run', 'index_rebuild']);
/** What the app counts itself (usage.count): the rest of the contract's actions. */
const APP_ACTIONS = ACTIONS.filter((a) => !PROGRAM_ACTIONS.has(a));
const FAULTS = { program_outdated: 'faults.program_outdated' };

/** After method $method answered $result: the action of the report it is, counted (with the person's consent only). */
export function countMethod(s, method, p, result) {
    const action = PROGRAM_COUNTS[method]?.(p, result) ?? null;
    if (action && ACTIONS.includes(action)) usageCount(s.home, 'actions', action);
}

async function agentsOf(s) {
    if (s.usageAgents && Date.now() - s.usageAgents.at < AGENTS_MS) return s.usageAgents.list;
    const list = await connectedAgents({ site: s.site, version: s.version });
    s.usageAgents = { at: Date.now(), list };

    return list;
}

const stateOf = async (s) => usageState(s.home, { site: s.site, agents: await agentsOf(s) });

/** The consent as the app shows it: {on, install, since, account, app, sending, waiting, next_at, retry_at, blocked}. */
function status(s) {
    const c = usageConsent(s.home);
    const r = usageReports(s.home);
    const iso = (t) => (t ? new Date(t).toISOString() : null);

    return {
        on: Boolean(c), install: c?.install ?? null, since: iso(c?.since), account: c?.account ?? null, site: s.site,
        signed_in: Boolean(s.site && savedToken(s.site, s.home)), sending: Boolean(s.usageSending),
        next_at: iso(r.next_at), retry_at: iso(r.retry_at), blocked: r.blocked ? { http: r.blocked.http, at: iso(r.blocked.at) } : null,
        forget_waiting: r.forget?.length ?? 0,
        // What usage.count takes from the app, from the contract (lib/usage-report.mjs): known before the first refusal.
        allowed: { screens: SCREENS, actions: APP_ACTIONS, faults: Object.keys(FAULTS) },
    };
}

/** Sends what is due, once at a time; usage.sent when anything was done. */
export async function sendUsage(s, { force = false } = {}) {
    if (!s.site || s.usageSending) return null;
    if (!force && !usageSendDue(s.home)) return null;
    s.usageSending = true;
    try {
        const r = await sendDue({ home: s.home, site: s.site, token: savedToken(s.site, s.home), account: savedUsername(s.site, s.home), version: s.version, gather: () => stateOf(s) });
        if (r.sent.length) s.notify('usage.sent', { sent: r.sent, status: status(s) });
        return r;
    } catch (e) {
        return { sent: [], error: String(e?.message ?? e) };
    } finally {
        s.usageSending = false;
    }
}

/**
 * At the server's start: a server that ended unasked before (its mark left, its process gone) is counted for the report
 * (faults.serve_restarts: the app started this one again), and the reports due go shortly after, then every hour.
 */
export function usageWhileServing(s) {
    // A mark of each server while it runs (several may: the app's, one an agent's shell started): one whose process is
    // gone ended unasked.
    const mark = join(usageDir(s.home), `serve-${process.pid}.pid`);
    try {
        for (const name of readdirSync(usageDir(s.home))) {
            const pid = Number(name.match(/^serve-(\d+)\.pid$/)?.[1]);
            if (!pid || pid === process.pid) continue;
            let alive = false;
            try {
                process.kill(pid, 0);
                alive = true;
            } catch (e) {
                alive = e?.code === 'EPERM';
            }
            if (alive) continue;
            rmSync(join(usageDir(s.home), name), { force: true });
            usageCount(s.home, 'faults.serve_restarts');
        }
        if (usageConsent(s.home)) writeFileSync(mark, String(process.pid));
    } catch {
        // no folder: the reports are off
    }
    s.usageMark = mark;
    s.usageTimers = [setTimeout(() => sendUsage(s), FIRST_MS), setInterval(() => sendUsage(s), HOUR)];
    for (const t of s.usageTimers) t.unref?.();
}

/** The server closes as asked (its input ended): its mark goes, so the next start is no restart. */
export function stopUsage(s) {
    for (const t of s.usageTimers ?? []) clearTimeout(t);
    s.usageTimers = null;
    if (s.usageMark) rmSync(s.usageMark, { force: true });
}

export const USAGE_METHODS = {
    'usage.status': {
        run: (s) => status(s),
    },

    // The person's yes or no (a decision: -32001 from an agent's environment).
    'usage.consent': {
        decision: true,
        run: (s, p) => {
            if (typeof p.on !== 'boolean') throw new RpcError(-32602, 'on is true (send daily usage reports) or false (stop: the install id and the counts not sent are deleted).');
            // The reports go with an account (3.12.2026: the account is optional, and without one nothing is counted or
            // sent): a yes before a sign-in is refused, and no install id is made. A no always goes.
            if (p.on && !(s.site && savedToken(s.site, s.home))) throw new RpcError(-32009, `Usage reports go with your KeepPlain account: without one nothing is counted or sent. Sign in to ${s.site ?? 'KeepPlain'} first.`, { why: 'not_connected', site: s.site ?? null });
            setUsageConsent(s.home, p.on, { site: s.site, account: s.site ? savedUsername(s.site, s.home) : null });
            // The app's version told before the yes, kept now that it may be (serve.hello keeps it from here on).
            if (p.on && s.appVersion) noteAppVersion(s.home, s.appVersion);
            if (p.on && s.usageMark) writeFileSync(s.usageMark, String(process.pid));
            if (!p.on && s.usageMark) rmSync(s.usageMark, { force: true });

            return status(s);
        },
    },

    'usage.count': {
        run: (s, p) => {
            const given = ['screen', 'action', 'fault'].filter((k) => p[k] !== undefined);
            if (given.length !== 1) throw new RpcError(-32602, 'usage.count takes one of screen, action or fault.');
            const [k] = given;
            const value = p[k];
            let kind;
            if (k === 'screen') {
                if (!SCREENS.includes(value)) throw new RpcError(-32602, `screen is one of ${SCREENS.join(', ')}: the site refuses a report with any other, so it is not counted.`, { allowed: SCREENS });
                kind = 'screens';
            } else if (k === 'action') {
                if (PROGRAM_ACTIONS.has(value)) throw new RpcError(-32602, `${value} is counted by the program itself (${value === 'blame' ? 'blame.file, which the Blame screen asks' : 'the method the app takes it with'}): not by the app.`, { allowed: APP_ACTIONS });
                if (!APP_ACTIONS.includes(value)) throw new RpcError(-32602, `action is one of ${APP_ACTIONS.join(', ')}: the site refuses a report with any other, so it is not counted.`, { allowed: APP_ACTIONS });
                kind = 'actions';
            } else {
                if (!FAULTS[value]) throw new RpcError(-32602, `fault is ${Object.keys(FAULTS).join(', ')} (the program counts its own restarts and failed index runs).`, { allowed: Object.keys(FAULTS) });
                kind = FAULTS[value];
            }

            return { counted: usageCount(s.home, kind, k === 'fault' ? null : value) };
        },
    },

    'usage.preview': {
        run: async (s) => ({ ...usagePreview(s.home, { version: s.version, app: s.appVersion ?? null, ...(await stateOf(s)) }), notes: FIELD_NOTES }),
    },

    'usage.sent': {
        run: (s) => ({ sent: Object.entries(usageReports(s.home).days).map(([day, d]) => ({ day, ...d })).sort((a, b) => (a.day < b.day ? 1 : -1)) }),
    },

    // Turn off and delete what was sent: the person's (a decision).
    'usage.forget': {
        decision: true,
        run: async (s) => {
            if (s.usageMark) rmSync(s.usageMark, { force: true });
            const r = await forgetUsage({ home: s.home, site: s.site, token: s.site ? savedToken(s.site, s.home) : null, version: s.version });

            return { ...r, status: status(s) };
        },
    },
};

/**
 * serve.hello {app}: the app's version, in this process's memory for the preview (before the person's yes nothing is
 * written), and kept on disk for the report's "app" once they said yes (lib/usage-metrics.mjs, noteAppVersion).
 */
export const noteApp = (s, version) => {
    s.appVersion = version;
    noteAppVersion(s.home, version);
};
