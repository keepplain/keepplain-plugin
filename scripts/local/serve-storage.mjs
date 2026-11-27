/**
 * The methods of `keepplain serve` for the app's Storage settings and its Statistics screen: the space KeepPlain takes on
 * this computer, clearing its copies, the keeping time of the index (the owner's decision 7), and the tokens and cost of
 * the agents' sessions. Their description for the app is the header of serve.mjs; this file is how they are answered.
 *
 * What lives in KeepPlain's folder (~/.keepplain, or KEEPPLAIN_HOME), and what of it can go:
 *   index      local.db: the agents' sessions as KeepPlain read them (store.mjs). Built from the agents' own files, so an
 *              index run reads back whatever of it the agents still keep; a session whose file its agent removed since
 *              (Claude Code removes its sessions after 30 days by default) is here alone and does not come back. The
 *              agents' links to tasks stay through a clear (they are in no file of the agents').
 *   memory     memory.db: what the person confirmed and its history, the answers on doubtful tasks. Nothing can read it
 *              back: it is never cleared here.
 *   snapshots  snapshots/: the state of the working tree at each turn of a session (lib/snapshots.mjs), kept 14 days,
 *              for what /keepplain:build shows as changed per turn. Not read back from anywhere.
 *   readers    readers/: the sessions of the agents KeepPlain reads through a reader (lib/readers), written as Claude
 *              Code's lines. Written again from the agent's own store whenever its session is listed, as long as the
 *              agent keeps it.
 *   other      the program itself (bin, plugin), settings and sign-in, logs, and small files the hooks keep. Not cleared.
 */
import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { KEEP_DAYS, keepDays, setKeepDays } from './cli.mjs';
import { memoryPath } from './memory-store.mjs';
import { costOf, modelName, priceOf } from './pricing.mjs';
import { RpcError } from './rpc.mjs';
import { agentName, catalog, closeIndex, heldIndex, index as builtIndex, program, runView } from './serve-index.mjs';
import { clearIndex, dbPath, openStore } from './store.mjs';

const HOUR = 3_600_000;
const DAY = 86_400_000;
/** What "Clear" can take, in the order it is done. */
export const CLEARABLE = ['index', 'snapshots', 'readers'];
const DB_FILES = ['', '-wal', '-shm'];

/* ── Sizes ── */

/** The bytes and files under $path, links not followed. */
function sizeOf(path) {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) return { bytes: 0, files: 0 };
    if (!st.isDirectory()) return { bytes: st.size, files: 1 };
    let [bytes, files] = [0, 0];
    let names = [];
    try {
        names = readdirSync(path);
    } catch {
        // a folder that cannot be read counts as empty
    }
    for (const name of names) {
        const sub = sizeOf(join(path, name));
        bytes += sub.bytes;
        files += sub.files;
    }

    return { bytes, files };
}

const dbBytes = (file) => DB_FILES.reduce((n, suffix) => n + (statSync(`${file}${suffix}`, { throwIfNoEntry: false })?.size ?? 0), 0);

/** The files of a folder of KeepPlain's, each with what it says of its session: [{path, id, agent?, bytes}]. */
function filesOf(dir, sessionOf) {
    const out = [];
    const walk = (at, agent) => {
        let entries = [];
        try {
            entries = readdirSync(at, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries) {
            const path = join(at, e.name);
            if (e.isDirectory()) walk(path, agent ?? e.name);
            else out.push({ path, id: sessionOf(e.name), agent, bytes: lstatSync(path, { throwIfNoEntry: false })?.size ?? 0 });
        }
    };
    walk(dir, null);

    return out;
}

/**
 * Whether a file is there, by listing its folder once for all the files in it: on Windows a stat of each of 2000 sessions'
 * files took 420 ms, a listing of their 200 folders 36. A Codex rollout counts as there when Codex compressed it since
 * (….jsonl.zst beside the name the index has, lib/session.mjs transcriptFile).
 */
function folderLister() {
    const folders = new Map();
    const fold = (name) => (process.platform === 'win32' ? name.toLowerCase() : name);

    return (path) => {
        const dir = dirname(path);
        if (!folders.has(dir)) {
            let names = [];
            try {
                names = readdirSync(dir);
            } catch {
                // the folder itself is gone
            }
            folders.set(dir, new Set(names.map(fold)));
        }
        const names = folders.get(dir);
        const name = fold(basename(path));

        return names.has(name) || names.has(`${name}.zst`) || (name.endsWith('.zst') && names.has(name.slice(0, -4)));
    };
}

/** Adds $bytes of $key to a Map of totals {sessions: Set, bytes, files}. */
function tally(map, key, id, bytes, files = 1) {
    const t = map.get(key) ?? { ids: new Set(), bytes: 0, files: 0 };
    if (id) t.ids.add(id);
    t.bytes += bytes;
    t.files += files;
    map.set(key, t);
}

/**
 * storage.usage: what KeepPlain takes, by part, with each part's agents and projects where its files say whose they are.
 * The index's own split is by session: each session's kept turns (compressed) and line ids; the search words and the
 * rest of the file are shared by all of them (shared).
 */
export async function storageUsage(s) {
    const t0 = performance.now();
    const home = s.home;
    const db = await heldIndex(s);
    const cat = db ? await catalog(s, db) : { projects: new Map() };
    const projectOf = (key) => (key ? cat.projects.get(key) ?? { key, name: null, root: null, here: false } : null);
    const rows = db
        ? db.query('select s.id, s.agent, s.project, s.path, coalesce(length(t.data), 0) + coalesce(length(u.data), 0) as bytes from sessions s left join turns t on t.session = s.id left join session_uuids u on u.session = s.id').all()
        : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const byPath = new Map(rows.map((r) => [r.path, r]));
    const agentsList = (map) => [...map].map(([agent, t]) => ({ agent, agent_name: agentName(agent), sessions: t.ids.size, files: t.files, bytes: t.bytes })).sort((a, b) => b.bytes - a.bytes);
    const projectsList = (map) => [...map].map(([key, t]) => ({ project: projectOf(key), sessions: t.ids.size, files: t.files, bytes: t.bytes })).sort((a, b) => b.bytes - a.bytes);

    // The index.
    const indexFile = dbPath(home);
    const index = { bytes: dbBytes(indexFile), sessions: rows.length, gone: 0, attributed: 0, shared: 0, agents: [], projects: [] };
    {
        const agents = new Map();
        const projects = new Map();
        const present = folderLister();
        for (const r of rows) {
            tally(agents, r.agent, r.id, r.bytes);
            tally(projects, r.project ?? null, r.id, r.bytes);
            index.attributed += r.bytes;
            // A session its agent no longer keeps: the index's copy is the only one.
            if (!present(r.path)) index.gone++;
        }
        index.shared = Math.max(0, index.bytes - index.attributed);
        index.agents = agentsList(agents).map(({ files, ...a }) => a);
        index.projects = projectsList(projects).map(({ files, ...p }) => p);
    }

    // The memory.
    const memoryFile = memoryPath(home);
    const memory = { bytes: dbBytes(memoryFile), records: 0 };
    try {
        if (existsSync(memoryFile)) memory.records = (await s.memory()).query('select count(*) as n from memories').get().n;
    } catch {
        // a memory older than this program reads: its size is still told
    }

    // Snapshots and readers' files, each by the session its name gives.
    const byFiles = (files, agentOf) => {
        const agents = new Map();
        const projects = new Map();
        const unindexed = { ids: new Set(), bytes: 0, files: 0 };
        let bytes = 0;
        for (const f of files) {
            bytes += f.bytes;
            const session = agentOf(f);
            const agent = session?.agent ?? f.agent ?? null;
            if (agent) tally(agents, agent, f.id, f.bytes);
            if (session) tally(projects, session.project ?? null, f.id, f.bytes);
            else {
                if (f.id) unindexed.ids.add(f.id);
                unindexed.bytes += f.bytes;
                unindexed.files++;
            }
        }

        return {
            bytes, files: files.length, sessions: new Set(files.map((f) => f.id).filter(Boolean)).size,
            agents: agentsList(agents), projects: projectsList(projects), not_indexed: { sessions: unindexed.ids.size, files: unindexed.files, bytes: unindexed.bytes },
        };
    };
    const snapshots = byFiles(filesOf(join(home, 'snapshots'), (name) => name.split('.')[0] || null), (f) => byId.get(f.id) ?? null);
    const readers = byFiles(filesOf(join(home, 'readers'), (name) => name.replace(/\.jsonl$/, '')), (f) => byPath.get(f.path) ?? null);

    // The rest of the folder, by its entries.
    const taken = new Set([...DB_FILES.map((x) => `local.db${x}`), ...DB_FILES.map((x) => `memory.db${x}`), 'snapshots', 'readers']);
    const items = [];
    let names = [];
    try {
        names = readdirSync(home);
    } catch {
        // no folder yet
    }
    for (const name of names) if (!taken.has(name)) items.push({ name, ...sizeOf(join(home, name)) });
    items.sort((a, b) => b.bytes - a.bytes);
    const other = { bytes: items.reduce((n, i) => n + i.bytes, 0), items };

    return {
        home, total: index.bytes + memory.bytes + snapshots.bytes + readers.bytes + other.bytes,
        parts: { index, memory, snapshots, readers, other }, at: new Date().toISOString(), ms: Math.round(performance.now() - t0),
    };
}

/* ── Clearing ── */

/** Removes every file under $dir (the folder stays): {bytes, files, failed}. */
function emptyFolder(dir) {
    const done = { bytes: 0, files: 0, failed: 0 };
    for (const f of filesOf(dir, () => null)) {
        try {
            rmSync(f.path, { force: true });
            done.bytes += f.bytes;
            done.files++;
        } catch {
            // held open by a session writing it now: it stays
            done.failed++;
        }
    }

    return done;
}

/** Empties the index in place and gives its space back; -32004 while an index run holds it. */
async function clearTheIndex(s) {
    const file = dbPath(s.home);
    if (!existsSync(file)) return { bytes: 0, files: 0, failed: 0 };
    const { takeLock, releaseLock } = await import('./index.mjs');
    if (!takeLock(s.home)) throw new RpcError(-32004, 'An index run is going on: clear the index once it is over.', { why: 'indexing', run: runView(s.home) });
    const before = dbBytes(file);
    try {
        // The server's own connection is let go first: VACUUM wants no reader of the old pages in this process.
        closeIndex(s);
        const { db } = await openStore(file);
        try {
            clearIndex(db);
            db.exec('vacuum');
            db.exec('pragma wal_checkpoint(truncate)');
        } finally {
            db.close();
        }
    } finally {
        releaseLock(s.home);
    }
    // What was counted as waiting is all of it now.
    s.lastCount = null;

    return { bytes: Math.max(0, before - dbBytes(file)), files: 0, failed: 0 };
}

/* ── The keeping time ── */

/** What each keeping time would take out of the index now: [{days, sessions, bytes}], days null for everything. */
async function keepChoices(s) {
    const db = await heldIndex(s);
    const now = Date.now();

    return [null, ...KEEP_DAYS].map((days) => {
        if (days === null || !db) return { days, sessions: 0, bytes: 0 };
        const r = db.query('select count(*) as n, coalesce(sum(length(t.data)), 0) as bytes from sessions s left join turns t on t.session = s.id where s.source_mtime < ?').get(now - days * DAY);

        return { days, sessions: r.n, bytes: r.bytes };
    });
}

/**
 * The keeping time applied in a process of its own (`keepplain index prune`), as the agents' hooks run the indexer:
 * storage.pruned when it is done. A second call while one runs runs it again after it, for the time set last.
 */
export function prune(s) {
    if (s.pruning) {
        s.pruneAgain = true;
        return;
    }
    const child = program(s, ['index', 'prune', '--json', '--wait=60'], { detached: false });
    s.pruning = child;
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    const done = (code) => {
        if (s.pruning !== child) return;
        s.pruning = null;
        let said = null;
        try {
            said = JSON.parse(out.trim().split('\n').pop());
        } catch {
            // said nothing readable
        }
        if (s.pruneAgain) {
            s.pruneAgain = false;
            prune(s);
            return;
        }
        if (said?.busy) s.notify('storage.pruned', { removed: 0, keep_days: keepDays(s.home), busy: true });
        else if (code === 0 && said) s.notify('storage.pruned', { removed: said.removed, keep_days: said.keep_days, ms: said.ms });
        else s.notify('storage.pruned', { removed: 0, keep_days: keepDays(s.home), error: `keepplain index prune stopped (${code}).` });
    };
    child.on('close', done);
    child.on('error', () => done(-1));
}

/** At the server's start: the keeping time applied, when the person set one and there is an index. */
export function pruneAtStart(s) {
    if (keepDays(s.home) !== null && existsSync(dbPath(s.home))) prune(s);
}

/* ── Statistics ── */

const KEYS = ['input', 'cache_write', 'cache_read', 'output'];
const zero = () => ({ input: 0, cache_write: 0, cache_read: 0, output: 0, priced: 0, usd: 0 });
function addTo(t, r, usd) {
    for (const k of KEYS) t[k] += r[k];
    if (usd !== null) {
        t.usd += usd;
        t.priced += KEYS.reduce((n, k) => n + r[k], 0);
    }
}
/** Spend as the app gets it: the four kinds of tokens, their sum, the cost of the priced ones, the tokens with no price. */
function spend(t) {
    const tokens = KEYS.reduce((n, k) => n + t[k], 0);

    return { input: t.input, cache_write: t.cache_write, cache_read: t.cache_read, output: t.output, tokens, usd: t.priced ? Math.round(t.usd * 1e6) / 1e6 : null, unpriced: tokens - t.priced };
}

function time(p, name) {
    const v = p[name];
    if (v === undefined || v === null) return null;
    const ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
    if (!Number.isFinite(ms)) throw new RpcError(-32602, `${name} is a time: an ISO date ("2026-11-01" or "2026-11-01T09:00:00Z") or milliseconds since 1970.`);
    return ms;
}

/** stats.usage: the tokens and cost of the period, by day, project, model and agent at once. */
async function usageStats(s, p) {
    const t0 = performance.now();
    const db = await builtIndex(s);
    const cat = await catalog(s, db);
    const since = time(p, 'since');
    const until = time(p, 'until');
    const tz = p.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    let day;
    try {
        const format = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
        day = (ms) => format.format(new Date(ms));
    } catch {
        throw new RpcError(-32602, 'tz is a time zone as the system names it ("Europe/Moscow", "UTC").');
    }
    const where = [];
    const binds = [];
    for (const [name, list, column] of [['agent', p.agent, 's.agent'], ['model', p.model, 'u.model']]) {
        if (list === undefined || list === null) continue;
        const values = [list].flat();
        if (!values.length || values.some((v) => typeof v !== 'string' || !v)) throw new RpcError(-32602, `${name} is a${name === 'agent' ? 'n agent\'s id' : ' model as stats.usage names it'}, or a list of them.`);
        where.push(`${column} in (${values.map(() => '?').join(',')})`);
        binds.push(...values);
    }
    if (p.project !== undefined && p.project !== null) {
        if (typeof p.project !== 'string' || !cat.projects.has(p.project)) throw new RpcError(-32602, `The index has no project "${p.project}": take its key from sessions.projects.`);
        where.push('s.project = ?');
        binds.push(p.project);
    }
    // An hour counts in the period when it starts in it.
    if (since !== null) {
        where.push('u.hour >= ?');
        binds.push(Math.ceil(since / HOUR) * HOUR);
    }
    if (until !== null) {
        where.push('u.hour < ?');
        binds.push(until);
    }
    const sql = where.length ? `where ${where.join(' and ')}` : '';
    const rows = db.query(`select u.hour, u.model, s.agent, s.project, sum(u.input) as input, sum(u.output) as output, sum(u.cache_read) as cache_read,
        sum(u.cache_write) as cache_write from usage u join sessions s on s.id = u.session ${sql} group by u.hour, u.model, s.agent, s.project`).all(...binds);
    const sessions = db.query(`select count(distinct u.session) as n from usage u join sessions s on s.id = u.session ${sql}`).get(...binds).n;

    const total = zero();
    const days = new Map();
    const projects = new Map();
    const models = new Map();
    const agents = new Map();
    const prices = new Map();
    const dayOf = new Map();
    for (const r of rows) {
        if (!prices.has(r.model)) prices.set(r.model, priceOf(r.model));
        const usd = costOf(r, prices.get(r.model));
        if (!dayOf.has(r.hour)) dayOf.set(r.hour, day(r.hour));
        for (const [map, key] of [[days, dayOf.get(r.hour)], [projects, r.project ?? null], [models, r.model], [agents, r.agent]]) {
            if (!map.has(key)) map.set(key, zero());
            addTo(map.get(key), r, usd);
        }
        addTo(total, r, usd);
    }
    const byTokens = (a, b) => b.tokens - a.tokens;

    // The sessions of the period that gave no counts at all (Cursor's files carry none), by agent.
    const at = 'coalesce(s.ended_at, s.started_at, s.source_mtime)';
    const bare = [`not exists (select 1 from usage x where x.session = s.id)`];
    const bareBinds = [];
    if (since !== null) {
        bare.push(`${at} >= ?`);
        bareBinds.push(since);
    }
    if (until !== null) {
        bare.push(`${at} < ?`);
        bareBinds.push(until);
    }
    if (p.project !== undefined && p.project !== null) {
        bare.push('s.project = ?');
        bareBinds.push(p.project);
    }
    if (p.agent !== undefined && p.agent !== null) {
        const values = [p.agent].flat();
        bare.push(`s.agent in (${values.map(() => '?').join(',')})`);
        bareBinds.push(...values);
    }
    const without = p.model !== undefined && p.model !== null ? [] : db.query(`select s.agent, count(*) as n from sessions s where ${bare.join(' and ')} group by s.agent order by n desc`).all(...bareBinds);

    return {
        period: { since: since === null ? null : new Date(since).toISOString(), until: until === null ? null : new Date(until).toISOString(), tz },
        total: spend(total), sessions,
        days: [...days].map(([date, t]) => ({ date, ...spend(t) })).sort((a, b) => (a.date < b.date ? -1 : 1)),
        projects: [...projects].map(([key, t]) => ({ project: key ? cat.projects.get(key) ?? { key, name: null, root: null, here: false } : null, ...spend(t) })).sort(byTokens),
        models: [...models].map(([model, t]) => ({ model, name: modelName(model), price: prices.get(model) ?? null, ...spend(t) })).sort(byTokens),
        agents: [...agents].map(([agent, t]) => ({ agent, agent_name: agentName(agent), ...spend(t) })).sort(byTokens),
        without_tokens: { sessions: without.reduce((n, r) => n + r.n, 0), agents: without.map((r) => ({ agent: r.agent, agent_name: agentName(r.agent), sessions: r.n })) },
        ms: Math.round(performance.now() - t0),
    };
}

/* ── The methods ── */

export const STORAGE_METHODS = {
    'storage.usage': {
        run: (s) => storageUsage(s),
    },

    'storage.clear': {
        decision: true,
        run: async (s, p) => {
            const parts = p.parts;
            if (!Array.isArray(parts) || !parts.length || parts.some((x) => typeof x !== 'string')) throw new RpcError(-32602, `parts is a list of what to clear: ${CLEARABLE.join(', ')}.`);
            if (parts.includes('memory')) throw new RpcError(-32602, 'The memory is not cleared: what the person confirmed cannot be read back from anywhere. Archive records on the Memory screen instead.');
            const wrong = parts.find((x) => !CLEARABLE.includes(x));
            if (wrong) throw new RpcError(-32602, `"${wrong}" cannot be cleared: parts are ${CLEARABLE.join(', ')}.`);
            const cleared = [];
            for (const part of CLEARABLE.filter((x) => parts.includes(x))) {
                const done = part === 'index' ? await clearTheIndex(s) : emptyFolder(join(s.home, part));
                cleared.push({ part, ...done });
            }

            return { cleared, usage: await storageUsage(s) };
        },
    },

    'storage.keep': {
        // Reading is a read; setting the time is the person's (a decision).
        decision: (p) => p.days !== undefined,
        run: async (s, p) => {
            let pruning = false;
            if (p.days !== undefined) {
                if (p.days !== null && !KEEP_DAYS.includes(p.days)) throw new RpcError(-32602, `days is null (keep everything) or one of ${KEEP_DAYS.join(', ')}.`);
                setKeepDays(p.days, s.home);
                if (p.days !== null && existsSync(dbPath(s.home))) {
                    prune(s);
                    pruning = true;
                }
            }

            return { days: keepDays(s.home), choices: await keepChoices(s), pruning: pruning || Boolean(s.pruning) };
        },
    },

    'stats.usage': {
        run: (s, p) => usageStats(s, p),
    },
};
