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
 *   worktree   tree.db: what the git snapshots saw change between a session's turns (tree-store.mjs), kept after the
 *              snapshots go (14 days) and through every rebuild and clear of the index, for Blame's lines an agent wrote
 *              by a command or the person by hand. A clear of it holds: no reading of the index and no send writes back
 *              what the snapshots saw up to it (what they see after it is kept as any), each session kept with its count
 *              of snapshots and when it was cleared, so Blame tells cleared from none. Only storage.restore brings it
 *              back, from the snapshots still there (they stay 14 days, untouched by the clear). Cleared with the index,
 *              the file goes whole. The index's keeping time takes a session's facts with it.
 *   other      the program itself (bin, plugin), settings and sign-in, logs, and small files the hooks keep. Not cleared.
 */
import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { KEEP_DAYS, keepDays, setKeepDays } from './cli.mjs';
import { memoryPath } from './memory-store.mjs';
import { byFamily, modelName, PRICES_PATH, priceEntry, priceKey, priceOf, priceTable, pricesOnline, refreshPrices, setPricesOnline, usageCost } from './pricing.mjs';
import { RpcError } from './rpc.mjs';
import { agentName, catalog, closeIndex, heldIndex, index as builtIndex, ourIndex, program, runUnderway, runView, startRun, watchRuns } from './serve-index.mjs';
import { clearIndex, dbPath, openStore } from './store.mjs';
import { clearedTimes, clearFacts, openTree, restoreFacts, treePath, treeUsage } from './tree-store.mjs';
import { countsOf, FAST_KEYS, KEYS as USAGE_KEYS, LONG_KEYS, recountDue } from './usage-hours.mjs';

const HOUR = 3_600_000;
const DAY = 86_400_000;
/** What "Clear" can take, in the order it is done. */
export const CLEARABLE = ['index', 'snapshots', 'readers', 'worktree'];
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
    // A newer version's index: the files' sizes all the same, its sessions not read as this one's.
    const db = await ourIndex(s);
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

    // What the git snapshots saw, kept beside the index for good (tree-store.mjs).
    const worktree = await treeUsage(home);

    // The rest of the folder, by its entries.
    const taken = new Set([...DB_FILES.map((x) => `local.db${x}`), ...DB_FILES.map((x) => `memory.db${x}`), ...DB_FILES.map((x) => `tree.db${x}`), 'snapshots', 'readers']);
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
        home, total: index.bytes + memory.bytes + snapshots.bytes + readers.bytes + worktree.bytes + other.bytes,
        parts: { index, memory, snapshots, readers, worktree, other }, at: new Date().toISOString(), ms: Math.round(performance.now() - t0),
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

/**
 * Removes what the git snapshots saw (tree.db) and what the index made of it: its tree_changes, the changes put to an
 * agent's command by them, and the sessions' counts of snapshots. Gone for good: the snapshots of all but the last 14
 * days are gone too. -32004 while an index run holds the index.
 */
/**
 * Brings back what the git snapshots saw of the sessions whose facts the person cleared, from their snapshots still
 * there (14 days): each such session's facts written again and its mark taken away (tree-store.mjs, restoreFacts); one
 * whose snapshots are gone stays cleared. The index reads those sessions again in a run of its own, started at once
 * (they are marked changed): Blame's answers come back as that run reads them. -32004 while an index run holds the
 * index. {sessions (brought back), gone (cleared, their snapshots gone: not to be brought back), intervals, run}.
 */
async function restoreTheTree(s) {
    const t0 = performance.now();
    const { takeLock, releaseLock } = await import('./index.mjs');
    if (!takeLock(s.home)) throw new RpcError(-32004, 'An index run is going on: bring this back once it is over.', { why: 'indexing', run: runView(s.home) });
    const back = [];
    let [gone, intervals] = [0, 0];
    try {
        if (!existsSync(treePath(s.home))) return { sessions: 0, gone: 0, intervals: 0, run: null, ms: 0 };
        const [{ snapshotIntervals }, { privacyScan }] = await Promise.all([import('../lib/snapshots.mjs'), import('../lib/privacy-settings.mjs')]);
        const dir = join(s.home, 'snapshots');
        const tree = await openTree(s.home);
        try {
            const scan = privacyScan();
            for (const id of clearedTimes(tree).keys()) {
                const got = existsSync(join(dir, `${id}.json`)) ? snapshotIntervals(id, [], dir) : null;
                if (!got?.readable) {
                    gone++;
                    continue;
                }
                restoreFacts(tree, id, got, scan);
                intervals += tree.query('select count(*) as n from intervals where session = ?').get(id).n;
                back.push(id);
            }
        } finally {
            tree.close();
        }
        // The index reads them again (index.mjs, unchanged: a time that is not the file's).
        const db = back.length && existsSync(dbPath(s.home)) ? await heldIndex(s) : null;
        if (db) {
            const mark = db.query('update sessions set source_mtime = -1 where id = ?');
            db.transaction(() => {
                for (const id of back) mark.run(id);
            })();
        }
    } finally {
        releaseLock(s.home);
    }
    const run = back.length && existsSync(dbPath(s.home)) ? startRun(s) : null;

    return { sessions: back.length, gone, intervals, run: run ? { pid: run.pid ?? null, ...(run.pid ? {} : { error: run.error ?? 'the program gave no process.' }) } : null, ms: Math.round(performance.now() - t0) };
}

async function clearTheTree(s, { all = false } = {}) {
    const file = treePath(s.home);
    const done = { bytes: 0, files: 0, failed: 0 };
    const { takeLock, releaseLock } = await import('./index.mjs');
    if (!takeLock(s.home)) throw new RpcError(-32004, 'An index run is going on: clear this once it is over.', { why: 'indexing', run: runView(s.home) });
    try {
        // The index's copies of the facts go; its count of each session's snapshots stays: they were taken.
        const db = existsSync(dbPath(s.home)) ? await heldIndex(s) : null;
        db?.transaction(() => {
            db.exec("delete from tree_changes; delete from changes where basis = 'snapshot'");
        })();
        // With the index (everything cleared): the store's files too. Alone: its facts, each session kept with its count
        // and when it was cleared (tree-store.mjs, clearFacts), so Blame says "cleared", not "no snapshots".
        if (!all && existsSync(file)) {
            const size = () => DB_FILES.reduce((n, x) => n + (statSync(`${file}${x}`, { throwIfNoEntry: false })?.size ?? 0), 0);
            const before = size();
            const tree = await openTree(s.home);
            try {
                clearFacts(tree);
            } finally {
                tree.close();
            }
            done.bytes = Math.max(0, before - size());
            done.files = 1;
            return done;
        }
        for (const x of DB_FILES) {
            const part = `${file}${x}`;
            const bytes = statSync(part, { throwIfNoEntry: false })?.size ?? 0;
            if (!bytes && !existsSync(part)) continue;
            try {
                rmSync(part, { force: true });
                done.bytes += bytes;
                done.files++;
            } catch {
                done.failed++;
            }
        }
    } finally {
        releaseLock(s.home);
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
    const db = await ourIndex(s);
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
        if (said?.busy) {
            // The run that holds the index applies the time at its end: followed, and told again then (by_run).
            laterByRun(s);
            s.notify('storage.pruned', { removed: 0, keep_days: keepDays(s.home), busy: true });
        }
        else if (code === 0 && said) s.notify('storage.pruned', { removed: said.removed, keep_days: said.keep_days, ms: said.ms });
        else s.notify('storage.pruned', { removed: 0, keep_days: keepDays(s.home), error: `keepplain index prune stopped (${code}).` });
    };
    child.on('close', done);
    child.on('error', () => done(-1));
}

/**
 * The keeping time left to the run that holds or is about to hold the index: storage.pruned {by_run} when it is done,
 * or, when it did not get to its end, the time applied on its own then (serve-index.mjs, watchRuns).
 */
function laterByRun(s) {
    s.prunedLater = true;
    s.pruneNow = () => prune(s);
    watchRuns(s);
}

/** At the server's start: the keeping time applied, when the person set one and there is an index. */
export function pruneAtStart(s) {
    if (keepDays(s.home) !== null && existsSync(dbPath(s.home))) prune(s);
}

/* ── Statistics ── */

const KEYS = ['input', 'cache_write', 'cache_read', 'output'];
const zero = () => ({ input: 0, cache_write: 0, cache_read: 0, output: 0, cache_write_5m: 0, cache_write_1h: 0, long: 0, priced: 0, usd: 0, notes: new Set() });
const tokensOf = (r) => KEYS.reduce((n, k) => n + r[k], 0);
/** Adds row $r, which costs $cost (usageCost of it: {usd, notes}), into $t. */
function addTo(t, r, cost) {
    for (const k of [...KEYS, 'cache_write_5m', 'cache_write_1h']) t[k] += r[k];
    // The tokens of the calls past the threshold, paid at the upper prices: a part of the four above. Only where the
    // model's entry has a long tier now (usageCost prices the split by it); a split by a threshold the table no longer
    // has is all at the lower prices, and waits to be counted again (recount_waiting).
    if (r.split && cost.long) t.long += r.long_input + r.long_output + r.long_cache_read + r.long_cache_write;
    if (cost.usd !== null) {
        t.usd += cost.usd;
        t.priced += tokensOf(r);
    }
    for (const n of cost.notes) t.notes.add(n);
}
/**
 * Spend as the app gets it: the four kinds of tokens, their sum, the part of the cache written for five minutes and for
 * an hour, the tokens of the calls past a long-context threshold, the cost of the priced ones, the tokens with no price,
 * and what the cost could not know (notes).
 */
function spend(t) {
    const tokens = tokensOf(t);

    return {
        input: t.input, cache_write: t.cache_write, cache_read: t.cache_read, output: t.output, tokens,
        cache_write_5m: t.cache_write_5m, cache_write_1h: t.cache_write_1h, long_tokens: t.long,
        usd: t.priced ? Math.round(t.usd * 1e6) / 1e6 : null, unpriced: tokens - t.priced, notes: [...t.notes].sort(),
    };
}

/**
 * The spend by kind of token (stats.usage, kinds): the six kinds, the cache written for an unknown time apart, each with
 * its tokens and what they cost by the same table and rules as the whole ($sums: the rows summed by model and long
 * threshold). The cost is linear in the counts, so each kind is priced alone (the long-context part of it too) and the
 * kinds add up to the whole. Of the models with no price, the tokens are counted and the cost is not; usd null: none
 * of the kind's tokens has a price (0: it has none).
 */
function kindsOf(sums, models) {
    const kinds = [
        ['input', (u) => ({ input: u.input })],
        ['cache_write_5m', (u) => ({ cache_write: u.cache_write_5m, cache_write_5m: u.cache_write_5m })],
        ['cache_write_1h', (u) => ({ cache_write: u.cache_write_1h, cache_write_1h: u.cache_write_1h })],
        ['cache_write_unknown', (u) => ({ cache_write: Math.max(0, u.cache_write - u.cache_write_5m - u.cache_write_1h) })],
        ['cache_read', (u) => ({ cache_read: u.cache_read })],
        ['output', (u) => ({ output: u.output })],
    ];

    return kinds.map(([kind, of]) => {
        let [tokens, usd, priced] = [0, 0, false];
        for (const r of sums) {
            const counts = { input: 0, output: 0, cache_read: 0, cache_write: 0, ...of(r) };
            const n = counts.input + counts.output + counts.cache_read + counts.cache_write;
            if (n === 0) continue;
            tokens += n;
            const long = Object.fromEntries(LONG_KEYS.map((k) => [k.slice(5), r[k]]));
            const fast = Object.fromEntries(FAST_KEYS.map((k) => [k.slice(5), r[k]]));
            const u = {
                ...counts,
                ...(r.split ? { long: { above: r.above, input: 0, output: 0, cache_read: 0, cache_write: 0, ...of(long) } } : {}),
                // The kind's part of the fast calls, where the agent said their speed (its fast price, or fast_unknown).
                ...(r.speed ? { fast: { input: 0, output: 0, cache_read: 0, cache_write: 0, ...of(fast) } } : {}),
            };
            const cost = usageCost({ models: { [r.model]: u } }, models);
            if (cost.usd !== null) {
                usd += cost.usd;
                priced = true;
            }
        }

        return { kind, tokens, usd: tokens === 0 ? 0 : priced ? Math.round(usd * 1e6) / 1e6 : null };
    });
}

/**
 * A time of stats.usage: milliseconds, an ISO time, or a date alone ("2026-11-01"), which is that day's midnight in $tz
 * (the person's day, as the days of the answer are), not in UTC.
 */
function time(p, name, tz) {
    const v = p[name];
    if (v === undefined || v === null) return null;
    const day = typeof v === 'string' ? v.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
    const ms = day ? midnight(Number(day[1]), Number(day[2]), Number(day[3]), tz) : typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
    if (!Number.isFinite(ms)) throw new RpcError(-32602, `${name} is a time: a date ("2026-11-01", the day's start in tz), an ISO time ("2026-11-01T09:00:00Z") or milliseconds since 1970.`);
    return ms;
}

/** The start of day $y-$m-$d in time zone $tz, in ms: the UTC midnight moved by the zone's offset at that moment. */
function midnight(y, m, d, tz) {
    const utc = Date.UTC(y, m - 1, d);
    if (!Number.isFinite(utc) || new Date(utc).getUTCDate() !== d) return NaN;
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    const offset = (ms) => {
        const f = Object.fromEntries(parts.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
        return Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second) - Math.floor(ms / 1000) * 1000;
    };
    // Twice: the offset at the guess may differ from the one at the result when the clocks moved in between.
    const first = utc - offset(utc);
    return utc - offset(first);
}

/** stats.usage: the tokens and cost of the period, by day, project, model and agent at once. */
async function usageStats(s, p) {
    const t0 = performance.now();
    const db = await builtIndex(s);
    const cat = await catalog(s, db);
    const tz = p.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    let day;
    try {
        const format = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
        day = (ms) => format.format(new Date(ms));
    } catch {
        throw new RpcError(-32602, 'tz is a time zone as the system names it ("Europe/Moscow", "UTC").');
    }
    const since = time(p, 'since', tz);
    const until = time(p, 'until', tz);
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
    // A quarter hour (usage-hours.mjs, BUCKET) counts in the period when it starts in it.
    if (since !== null) {
        where.push('u.hour >= ?');
        binds.push(Math.ceil(since / HOUR) * HOUR);
    }
    if (until !== null) {
        where.push('u.hour < ?');
        binds.push(until);
    }
    const sql = where.length ? `where ${where.join(' and ')}` : '';
    // The cost is linear in the counts, so a row of sums costs what its rows cost together: summed by what the screen
    // shows, and by the threshold the calls were told apart at (a cost of its own: long_threshold_changed).
    const sums = [...USAGE_KEYS, ...LONG_KEYS, ...FAST_KEYS].map((k) => `sum(u.${k}) as ${k}`).join(', ');
    // subagent: the calls of Claude Code's subagents, a part of their session's (lib/subagents.mjs): told apart, the
    // same sums otherwise.
    const rows = db.query(`select u.hour, u.model, u.above, u.split, u.speed, u.subagent, s.agent, s.project, ${sums} from usage u join sessions s on s.id = u.session ${sql}
        group by u.hour, u.model, s.agent, s.project, u.above, u.split, u.speed, u.subagent`).all(...binds);
    const sessions = db.query(`select count(distinct u.session) as n from usage u join sessions s on s.id = u.session ${sql}`).get(...binds).n;
    // The sessions of each day: those with a model call in a quarter hour of it (by quarter and session: thousands of rows a year).
    const daySessions = new Map();
    const hourDay = new Map();
    for (const r of db.query(`select u.hour, u.session from usage u join sessions s on s.id = u.session ${sql} group by u.hour, u.session`).all(...binds)) {
        if (!hourDay.has(r.hour)) hourDay.set(r.hour, day(r.hour));
        const date = hourDay.get(r.hour);
        if (!daySessions.has(date)) daySessions.set(date, new Set());
        daySessions.get(date).add(r.session);
    }

    const table = priceTable(s.home, { site: s.site });
    const total = zero();
    const days = new Map();
    const projects = new Map();
    const models = new Map();
    const agents = new Map();
    // The subagents' part, of the whole and of each model.
    const sub = zero();
    const subModels = new Map();
    const prices = new Map();
    const dayOf = new Map();
    // The rows summed by what prices them (the model, and the threshold its calls were told apart at), for the cost of
    // each kind of token.
    const byPrice = new Map();
    for (const r of rows) {
        if (!prices.has(r.model)) prices.set(r.model, priceOf(table.models, r.model));
        const key = `${r.model}\0${r.split ? r.above : ''}\0${r.speed}`;
        if (!byPrice.has(key)) byPrice.set(key, { model: r.model, above: r.above, split: r.split, speed: r.speed, ...Object.fromEntries([...USAGE_KEYS, ...LONG_KEYS, ...FAST_KEYS].map((k) => [k, 0])) });
        const sum = byPrice.get(key);
        for (const k of [...USAGE_KEYS, ...LONG_KEYS, ...FAST_KEYS]) sum[k] += r[k] ?? 0;
        const cost = usageCost({ models: { [r.model]: countsOf(r) } }, table.models);
        const priced = { usd: cost.usd, notes: cost.notes, long: Boolean(prices.get(r.model)?.long) };
        if (!dayOf.has(r.hour)) dayOf.set(r.hour, day(r.hour));
        for (const [map, key] of [[days, dayOf.get(r.hour)], [projects, r.project ?? null], [models, r.model], [agents, r.agent]]) {
            if (!map.has(key)) map.set(key, zero());
            addTo(map.get(key), r, priced);
        }
        addTo(total, r, priced);
        if (r.subagent) {
            addTo(sub, r, priced);
            if (!subModels.has(r.model)) subModels.set(r.model, zero());
            addTo(subModels.get(r.model), r, priced);
        }
    }
    const part = (t) => {
        const x = spend(t ?? zero());
        return { tokens: x.tokens, usd: x.tokens === 0 ? 0 : x.usd };
    };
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
        total: { ...spend(total), subagents: part(sub) }, sessions, kinds: kindsOf([...byPrice.values()], table.models),
        days: [...days].map(([date, t]) => ({ date, ...spend(t), sessions: daySessions.get(date)?.size ?? 0 })).sort((a, b) => (a.date < b.date ? -1 : 1)),
        projects: [...projects].map(([key, t]) => ({ project: key ? cat.projects.get(key) ?? { key, name: null, root: null, here: false } : null, ...spend(t) })).sort(byTokens),
        models: [...models].map(([model, t]) => ({ model, name: modelName(model), price_key: priceKey(model), price_entry: priceEntry(table.models, model), by_family: priceEntry(table.models, model) !== null && byFamily(model, priceEntry(table.models, model)), price: prices.get(model) ?? null, ...spend(t), subagents: part(subModels.get(model)) })).sort(byTokens),
        agents: [...agents].map(([agent, t]) => ({ agent, agent_name: agentName(agent), ...spend(t) })).sort(byTokens),
        without_tokens: { sessions: without.reduce((n, r) => n + r.n, 0), agents: without.map((r) => ({ agent: r.agent, agent_name: agentName(r.agent), sessions: r.n })) },
        prices: table.source,
        // Of the whole index, not the period: what a run of everything would count again (usage-hours.mjs, recountDue).
        recount_waiting: recountDue(db, table.models).length,
        ms: Math.round(performance.now() - t0),
    };
}

/* ── The price table ── */

/** While the server runs, the site is asked for its table this often (it changes up to three times a day). */
export const PRICES_EVERY_MS = 3 * HOUR;
/** The first ask after the start: the answers the app asks for first are not kept waiting by it. */
const PRICES_FIRST_MS = 2000;

/**
 * Asks the site for its price table (pricing.mjs, refreshPrices: at most once an hour, unless $force), once at a time:
 * stats.prices when the table changed. Never throws: a failure is the answer's.
 */
export function askPrices(s, { force = false } = {}) {
    if (!s.site) return Promise.resolve({ asked: false, why: 'no_site' });
    if (s.askingPrices) {
        if (!force) return s.askingPrices;
        // The app asked while a timer's ask was going: told when that one is done.
        return s.askingPrices.then((r) => {
            s.notify('stats.prices', { prices: priceTable(s.home, { site: s.site }).source, asked: r, thresholds_changed: Boolean(r.thresholds_changed) });
            return r;
        });
    }
    // What the screen says of where the prices are from: the table's being the site's, and what last failed and why.
    const said = () => {
        const { from, failed } = priceTable(s.home, { site: s.site }).source;
        return JSON.stringify([from, failed?.site ?? null, failed?.error ?? null]);
    };
    const before = said();
    s.askingPrices = refreshPrices({ home: s.home, site: s.site, version: s.version, force })
        .catch((e) => ({ asked: true, status: 'failed', error: String(e?.message ?? e) }))
        .then((r) => {
            // The app asked (force): it is told how it went, whatever it was; otherwise a new table is news, and so is a
            // change in what the screen says (the site's now or no longer, another address or reason that failed). The
            // same failure an hour later is not.
            if (force || (r.asked && r.changed) || said() !== before) s.notify('stats.prices', { prices: priceTable(s.home, { site: s.site }).source, asked: r, thresholds_changed: Boolean(r.thresholds_changed) });
            return r;
        })
        .finally(() => {
            s.askingPrices = null;
        });

    return s.askingPrices;
}

/** At the server's start: the table asked for shortly after, then every PRICES_EVERY_MS while it runs. */
export function askPricesWhileServing(s) {
    if (!s.site) return;
    s.pricesTimers = [setTimeout(() => askPrices(s), PRICES_FIRST_MS), setInterval(() => askPrices(s), PRICES_EVERY_MS)];
    for (const t of s.pricesTimers) t.unref?.();
}

/** The timers of askPricesWhileServing stopped (the server closes). */
export function stopAskingPrices(s) {
    for (const t of s.pricesTimers ?? []) clearTimeout(t);
    s.pricesTimers = null;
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
                const done = part === 'index' ? await clearTheIndex(s) : part === 'worktree' ? await clearTheTree(s, { all: parts.includes('index') }) : emptyFolder(join(s.home, part));
                cleared.push({ part, ...done });
            }

            return { cleared, usage: await storageUsage(s) };
        },
    },

    'storage.restore': {
        decision: true,
        run: async (s, p) => {
            const parts = p.parts;
            if (!Array.isArray(parts) || parts.length !== 1 || parts[0] !== 'worktree') throw new RpcError(-32602, 'parts is ["worktree"]: what the snapshots saw is the part that can be brought back.');
            const done = await restoreTheTree(s);

            return { restored: [{ part: 'worktree', ...done }], usage: await storageUsage(s) };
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
                    // A run of this server's on its way (starting, or reading) applies the time itself, at its start or its
                    // end: told by storage.pruned {by_run} when it is done, not raced for the index by a process of its
                    // own (which took it first and found nothing yet, or waited a minute for busy).
                    if (runUnderway(s)) laterByRun(s);
                    else prune(s);
                    pruning = true;
                }
            }

            return { days: keepDays(s.home), choices: await keepChoices(s), pruning: pruning || Boolean(s.pruning) };
        },
    },

    'stats.usage': {
        run: (s, p) => usageStats(s, p),
    },

    'stats.prices': {
        // Reading, and asking the site now, are reads; whether the program may ask it at all is the person's.
        decision: (p) => p.online !== undefined,
        run: async (s, p) => {
            if (p.online !== undefined) {
                if (typeof p.online !== 'boolean') throw new RpcError(-32602, 'online is true (ask the site for its price table) or false (never: the table kept, or the program\'s own).');
                setPricesOnline(s.home, p.online);
            }
            if (p.refresh !== undefined && typeof p.refresh !== 'boolean') throw new RpcError(-32602, 'refresh is true (ask the site now) or false.');
            // Not waited for (up to ten seconds would hold every answer behind it): stats.prices says how it went.
            const asking = Boolean(p.refresh && s.site && pricesOnline(s.home));
            if (asking) askPrices(s, { force: true });

            return { prices: priceTable(s.home, { site: s.site }).source, online: pricesOnline(s.home), url: s.site ? `${s.site}${PRICES_PATH}` : null, asking };
        },
    },
};
