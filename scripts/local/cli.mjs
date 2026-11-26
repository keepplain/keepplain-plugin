/**
 * `keepplain index`: the local index of this computer's sessions (docs/local-app-plan.md on the site).
 *
 *   keepplain index [--rebuild]             reads the sessions changed since the last run (all of them with --rebuild)
 *   keepplain index --session=<id> --agent=<agent>   one session: what the agents' hooks start in the background
 *   keepplain index status                  sessions, tasks, size on disk, and what the last or running run did
 *   keepplain index on|off                  whether the agents' hooks keep the index up to date
 *
 * Every form takes --json. The index needs the program as Bun runs it (store.mjs); under Node it says so.
 */
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { home as keepplainHome } from '../lib/credentials.mjs';
import { sessionPath } from '../lib/sessions.mjs';

const settingsFile = (home) => join(home, 'local.json');

/** Whether the agents' hooks keep the local index up to date (`index on`). Off until the person or the app turns it on. */
export function localOn(home = keepplainHome()) {
    try {
        return JSON.parse(readFileSync(settingsFile(home), 'utf8'))?.enabled === true;
    } catch {
        return false;
    }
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

export async function main(args, { json = false, home = keepplainHome(), Failure = Error, site = null, version = null } = {}) {
    const out = (data, text) => console.log(json ? JSON.stringify(data) : text);
    const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
    const [what] = args.filter((a) => !a.startsWith('--'));

    if (what === 'on' || what === 'off') {
        writeFileSync(settingsFile(home), JSON.stringify({ enabled: what === 'on' }));
        // The agents' KeepPlain server follows: the program's own with the index on, the site's with it off.
        if (site && version) (await import('../lib/enable.mjs')).refresh({ site, version });
        return out({ enabled: what === 'on' }, what === 'on' ? 'The agents keep the local index of this computer up to date.' : 'The agents no longer update the local index. What it holds stays; `keepplain index` reads new sessions by hand.');
    }

    const { available, dbPath, openStore } = await import('./store.mjs');
    const ready = await available();
    if (!ready.ok) throw new Failure(ready.why);

    if (what === 'status') {
        const { indexState } = await import('./index.mjs');
        const file = dbPath(home);
        const opened = existsSync(file) ? await openStore(file, { readonly: true }) : null;
        const counts = opened ? opened.db.query("select (select count(*) from sessions) as sessions, (select count(*) from tasks) as tasks, (select count(*) from passages) as passages, (select count(*) from changes) as changes").get() : { sessions: 0, tasks: 0, passages: 0, changes: 0 };
        const agents = opened ? opened.db.query('select agent, count(*) as n from sessions group by agent order by n desc').all() : [];
        opened?.db.close();
        const bytes = ['', '-wal', '-shm'].reduce((n, suffix) => n + (statSync(`${file}${suffix}`, { throwIfNoEntry: false })?.size ?? 0), 0);
        const data = { enabled: localOn(home), file, bytes, ...counts, agents, run: indexState(home), sqlite: ready.version };
        return out(data, [
            `Local index: ${file} (${(bytes / 1e6).toFixed(1)} MB), ${data.enabled ? 'kept up to date by the agents' : 'not updated by the agents (keepplain index on)'}.`,
            `${counts.sessions} sessions in ${counts.tasks} tasks${agents.length ? ` (${agents.map((a) => `${a.agent} ${a.n}`).join(', ')})` : ''}.`,
            data.run ? `Last run: ${data.run.status}, ${data.run.done ?? 0}/${data.run.total ?? 0} looked at, ${data.run.indexed ?? 0} read${data.run.failed ? `, ${data.run.failed} failed (${data.run.last_error})` : ''}.` : 'Not built yet: keepplain index',
        ].join('\n'));
    }
    if (what !== undefined && what !== 'run') throw new Failure(`index takes on, off, status, or nothing: not "${what}".`);

    const { indexAll } = await import('./index.mjs');
    if (args.includes('--rebuild')) for (const suffix of ['', '-wal', '-shm']) rmSync(`${dbPath(home)}${suffix}`, { force: true });
    const id = option('session');
    const agent = option('agent') ?? 'claude-code';
    let sessions = null;
    if (id) {
        const path = sessionPath(agent, id);
        if (!path) throw new Failure(`No session ${id} of ${agent} on this computer.`);
        sessions = [{ agent, id, path }];
    }
    const result = await indexAll({ home, sessions, onSession: json ? (s, state) => state.done % 50 === 0 && console.log(JSON.stringify({ event: 'progress', done: state.done, total: state.total })) : null });
    if (result.busy) return out({ busy: true }, 'Another index run is going on; this one stops here.');

    return out(result, `${result.indexed} sessions read, ${result.unchanged} unchanged${result.failed ? `, ${result.failed} failed` : ''}, in ${Math.round(result.ms / 1000)} s.`);
}
