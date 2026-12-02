/**
 * `keepplain index`: the local index of this computer's sessions (docs/local-app-plan.md on the site).
 *
 *   keepplain index [--rebuild] [--wait=<s>]   reads the sessions changed since the last run (all of them again with
 *                                           --rebuild, which empties the index in place: other processes hold the file
 *                                           open); --wait: for another run's lock, up to that many seconds
 *   keepplain index --session=<id> --agent=<agent>   one session: what the agents' hooks start in the background; while
 *                                           another run holds the index, it is left to that run ({busy, queued}), and
 *                                           after an update emptied the index, it starts the run that reads it again
 *   keepplain index status                  sessions, tasks, size on disk, and what the last or running run did
 *   keepplain index pending                 how many sessions on this computer the index has not read yet, or read
 *                                           before they changed (it lists every agent's folders: seconds)
 *   keepplain index on|off                  whether the agents' hooks keep the index up to date
 *   keepplain index refresh                 the agents' KeepPlain server set again to follow on|off as it is (the app's
 *                                           switch writes the setting and leaves this to a process of its own)
 *   keepplain index prune [--wait=<s>]      the sessions older than the keeping time the person set in the app taken out
 *                                           of the index now (every run does it first; `serve` starts this at its start)
 *
 * Every form takes --json. The index needs the program as Bun runs it (store.mjs); under Node it says so.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { home as keepplainHome } from '../lib/credentials.mjs';
import { sessionPath } from '../lib/sessions.mjs';

const settingsFile = (home) => join(home, 'local.json');

/** The index's settings as kept (local.json): {enabled, keep_days}. */
function settings(home) {
    try {
        const s = JSON.parse(readFileSync(settingsFile(home), 'utf8'));
        return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
    } catch {
        return {};
    }
}

function writeSettings(home, change) {
    mkdirSync(home, { recursive: true });
    writeFileSync(settingsFile(home), JSON.stringify({ ...settings(home), ...change }));
}

/** Whether the agents' hooks keep the local index up to date (`index on`). Off until the person or the app turns it on. */
export function localOn(home = keepplainHome()) {
    return settings(home).enabled === true;
}

/**
 * How long the index keeps a session (the owner's decision 7: everything, unless the person sets 30, 90 or 365 days):
 * a session whose file last changed longer ago than this goes from the index at the next run and is not read into it
 * again while the setting stays. null: everything.
 */
export const KEEP_DAYS = [30, 90, 365];
export function keepDays(home = keepplainHome()) {
    const days = settings(home).keep_days;

    return KEEP_DAYS.includes(days) ? days : null;
}

/** Sets the keeping time: one of KEEP_DAYS, or null for everything. */
export function setKeepDays(days, home = keepplainHome()) {
    if (days !== null && !KEEP_DAYS.includes(days)) throw new Error(`The index keeps everything, or ${KEEP_DAYS.join(', ')} days.`);
    writeSettings(home, { keep_days: days });

    return keepDays(home);
}

/** The time before which a session is older than the keeping time, or null when everything is kept. */
export function keepCutoff(home = keepplainHome(), now = Date.now()) {
    const days = keepDays(home);

    return days === null ? null : now - days * 86_400_000;
}

/** When the hooks last started an index run for each session: a running session is read again at most every five minutes. */
const DUE_EVERY_MS = 5 * 60_000;
const dueFile = (home) => join(home, 'index-due.json');

/** Whether a turn's end should index $id now ($final: the session ended, always). Notes the time when it should. */
export function indexDue(id, { final = false, home = keepplainHome(), now = Date.now() } = {}) {
    let due = {};
    try {
        due = JSON.parse(readFileSync(dueFile(home), 'utf8')) ?? {};
    } catch {
        // first time
    }
    if (!final && now - (due[id] ?? 0) < DUE_EVERY_MS) return false;
    // A day's sessions are enough to remember.
    const kept = Object.fromEntries(Object.entries(due).filter(([, at]) => now - at < 86_400_000));
    kept[id] = now;
    try {
        writeFileSync(dueFile(home), JSON.stringify(kept));
    } catch {
        // indexed again a turn later
    }

    return true;
}

/**
 * Turns the agents' keeping of the index on or off (`index on|off`, the app's switch). KeepPlain's folder is made when it
 * is not there yet: on a computer where nothing ran before, this is the first thing written. With $site and $version the
 * agents' KeepPlain server follows: the program's own with the index on, the site's with it off.
 */
export async function setLocal(on, { home = keepplainHome(), site = null, version = null } = {}) {
    writeSettings(home, { enabled: on });
    if (site && version) (await import('../lib/enable.mjs')).refresh({ site, version });

    return localOn(home);
}

export async function main(args, { json = false, home = keepplainHome(), Failure = Error, site = null, version = null } = {}) {
    const out = (data, text) => console.log(json ? JSON.stringify(data) : text);
    const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
    const [what] = args.filter((a) => !a.startsWith('--'));

    if (what === 'on' || what === 'off') {
        await setLocal(what === 'on', { home, site, version });
        return out({ enabled: what === 'on' }, what === 'on' ? 'The agents keep the local index of this computer up to date.' : 'The agents no longer update the local index. What it holds stays; `keepplain index` reads new sessions by hand.');
    }
    // The agents' KeepPlain server made to follow the setting as it is now: what `serve` starts after the app's switch,
    // which writes the setting itself and must not wait for the agents' programs.
    if (what === 'refresh') {
        if (site && version) (await import('../lib/enable.mjs')).refresh({ site, version });
        return out({ enabled: localOn(home) }, 'The agents\' KeepPlain server follows the local index setting.');
    }

    const { available, dbPath, openStore, upgradeOf } = await import('./store.mjs');
    const ready = await available();
    if (!ready.ok) throw new Failure(ready.why);
    // A store a newer version of KeepPlain wrote: nothing read from it as this one's, nothing written into it. An agent's
    // hook (--session) ends here quietly; the person is told to update.
    const { newerStore } = await import('./index.mjs');
    const newer = await newerStore(home);

    if (what === 'status' && newer) {
        const { indexState } = await import('./index.mjs');
        return out({ enabled: localOn(home), file: dbPath(home), newer, run: indexState(home), sqlite: ready.version }, newerWords(newer));
    }
    if (newer && what !== 'status') {
        if (option('session')) return out({ newer }, newerWords(newer));
        throw new Failure(newerWords(newer));
    }

    if (what === 'status') {
        const { indexState } = await import('./index.mjs');
        const file = dbPath(home);
        const opened = existsSync(file) ? await openStore(file, { readonly: true }) : null;
        const counts = opened ? opened.db.query("select (select count(*) from sessions) as sessions, (select count(*) from tasks) as tasks, (select count(*) from passages) as passages, (select count(*) from changes) as changes").get() : { sessions: 0, tasks: 0, passages: 0, changes: 0 };
        const agents = opened ? opened.db.query('select agent, count(*) as n from sessions group by agent order by n desc').all() : [];
        opened?.db.close();
        const bytes = ['', '-wal', '-shm'].reduce((n, suffix) => n + (statSync(`${file}${suffix}`, { throwIfNoEntry: false })?.size ?? 0), 0);
        // An index an update of the program emptied, or one of another schema nothing of this version opened yet: it is
        // (or will be, at the next hook, `serve` or `keepplain index`) read again from the sessions' files.
        const upgrade = existsSync(file) ? await upgradeOf(file) : null;
        const data = { enabled: localOn(home), file, bytes, ...counts, agents, run: indexState(home), upgrade, sqlite: ready.version };
        return out(data, [
            `Local index: ${file} (${(bytes / 1e6).toFixed(1)} MB), ${data.enabled ? 'kept up to date by the agents' : 'not updated by the agents (keepplain index on)'}.`,
            ...(upgrade ? [upgrade.at === null
                ? `The index was made by another version of KeepPlain (schema ${upgrade.from}, this one reads ${upgrade.to}): it is read again from the sessions' files at the next run (keepplain index).`
                : `The index is being read again after an update of KeepPlain (schema ${upgrade.from} to ${upgrade.to}; it held ${upgrade.sessions_before} sessions).`] : []),
            `${counts.sessions} sessions in ${counts.tasks} tasks${agents.length ? ` (${agents.map((a) => `${a.agent} ${a.n}`).join(', ')})` : ''}.`,
            data.run ? `Last run: ${data.run.status}, ${data.run.done ?? 0}/${data.run.total ?? 0} looked at, ${data.run.indexed ?? 0} read${data.run.failed ? `, ${data.run.failed} failed (${data.run.last_error})` : ''}.${failedWords(data.run.failures)}` : 'Not built yet: keepplain index',
        ].join('\n'));
    }
    if (what === 'pending') {
        const { pendingSessions } = await import('./index.mjs');
        const counts = await pendingSessions(home);
        return out(counts, `${counts.found} sessions on this computer, ${counts.indexed} in the index; ${counts.waiting} to read (${counts.new} new, ${counts.changed} changed since).`);
    }
    if (what !== undefined && what !== 'run' && what !== 'prune') throw new Failure(`index takes on, off, status, pending, refresh, prune, or nothing: not "${what}".`);

    const { indexAll, pruneOld, startUpgrade } = await import('./index.mjs');
    const wait = Number(option('wait') ?? 0);
    if (!Number.isFinite(wait) || wait < 0) throw new Failure('--wait is a number of seconds.');
    if (what === 'prune') {
        const done = await pruneOld({ home, wait: wait * 1000 });
        if (done.busy) return out({ busy: true }, 'An index run is going on; it applies the keeping time itself.');
        return out(done, done.keep_days === null ? 'The index keeps every session: nothing to remove.' : `${done.removed} sessions older than ${done.keep_days} days removed from the index.`);
    }
    const id = option('session');
    const agent = option('agent') ?? 'claude-code';
    let sessions = null;
    if (id) {
        const path = sessionPath(agent, id);
        if (!path) throw new Failure(`No session ${id} of ${agent} on this computer.`);
        // Started by a Claude Code hook in the Claude app: the conversation the app says it runs in, whose record is read
        // again with the session (children.mjs, readAppSessions).
        const { hostConversation } = await import('./children.mjs');
        const conversation = agent === 'claude-code' ? hostConversation() : null;
        sessions = [{ agent, id, path, ...(conversation ? { conversation } : {}) }];
    }
    let result;
    try {
        result = await indexAll({ home, sessions, rebuild: args.includes('--rebuild'), wait: wait * 1000, onSession: json ? (s, state) => state.done % 50 === 0 && console.log(JSON.stringify({ event: 'progress', done: state.done, total: state.total })) : null });
    } catch (e) {
        // A newer version took the stores while this ran: it stopped there, nothing more written.
        if (e?.code !== 'newer_store') throw e;
        result = { newer: { store: e.store, schema: e.schema, reads: e.reads } };
    }
    if (result.newer) {
        if (sessions) return out({ newer: result.newer }, newerWords(result.newer));
        throw new Failure(newerWords(result.newer));
    }
    // An agent's hook that met an index an update emptied (store.mjs, upgradeOf) starts the run that reads it all again.
    if (sessions) await startUpgrade(home);
    if (result.busy) return out({ busy: true, ...(result.queued ? { queued: true } : {}) }, result.queued ? 'Another index run is going on; it reads this session when it ends.' : 'Another index run is going on; this one stops here.');

    return out(result, `${result.indexed} sessions read, ${result.unchanged} unchanged${result.failed ? `, ${result.failed} failed` : ''}, in ${Math.round(result.ms / 1000)} s.${failedWords(result.failures)}`);
}

/** A store a newer version wrote ({store, schema, reads}), said to the person: update this one. */
export const newerWords = (n) => `${n.store} of the local index was written by a newer version of KeepPlain (its schema ${n.schema}; this one reads ${n.reads}). Update KeepPlain to use it: nothing was read into it or taken out of it.`;

/** What the person does about sessions a run could not write, by their kinds (store.mjs, failureKind). */
function failedWords(kinds) {
    if (!kinds) return '';
    const words = [];
    if (kinds.disk_full) words.push(`${kinds.disk_full} could not be written: the disk is full. Free some space and run keepplain index again.`);
    if (kinds.locked) words.push(`${kinds.locked} waited in vain for another program that held the index. Run keepplain index again.`);

    return words.length ? ` ${words.join(' ')}` : '';
}
