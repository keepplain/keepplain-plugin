/**
 * What the plugin's git snapshots saw, kept for good beside the index: ~/.keepplain/tree.db (KEEPPLAIN_HOME). The
 * index (local.db) is made from the agents' files and can be emptied and read again; the snapshots (lib/snapshots.mjs)
 * go after 14 days, and what they saw would go with them. So their facts are kept here, out of the index, the way the
 * memory (memory.db) is: a rebuild of the index, a new schema of it and "Clear" of the index leave this file as it is.
 * SQLite, not lines appended to a file: the agents' hooks index sessions while `serve` answers, and a fact is written
 * once, all of it or nothing.
 *
 * Facts only, as the snapshots saw them: a session's interval between two snapshots (their times and kinds: start,
 * prompt, stop; the folder its files' paths start at), and per file changed in it its path, what was done (op, the
 * name it had before a move), the counts of its lines and its diff, checked for secrets and cut as a session's changes
 * are (lib/slim.mjs, gitFileChange). An interval is known by its session and its two snapshots' times, never by a turn:
 * the turns are numbered by a reading of the session's file, which another version of the reader numbers otherwise.
 * No judgement is kept: who changed a file (the agent, the person), at which turn and for which request, which command
 * names it, whether an edit of the agent's showed it too, who else was at work. The index works those out from these
 * facts and the session's file whenever it reads the session (index.mjs, readTree), so a better rule applies to what
 * was seen long ago as well.
 *
 *   sessions:  session, snapshots (how many it had, the last time they were read), root (its repository), seen_at,
 *              cleared_at (when the person cleared what its snapshots saw: up to then it is gone and stays gone, a
 *              reading of the session or its send writes only what they saw after; restoreFacts, at the person's
 *              asking, brings it back from snapshots still there and takes the mark away: changed 30.11.2026).
 *   intervals: id, session, base (the folder its files' paths start at: the repository's root; for what came from an
 *              index of schema 21, the session's folder), from_at, from_kind, to_at, to_kind (the snapshots, ms; a kind
 *              not known is null), commits (JSON [{sha, subject}], the commits made between the two snapshots, as the
 *              send to the site has them; null: not known, an interval written before schema 3), seen_at; one per
 *              (session, from_at, to_at). An interval of a commit alone, its tree the same, has no files.
 *   files:     interval, path, op, from_path, additions, deletions, truncated, withheld, diff (zstd of its text, null
 *              where it is withheld or too big to read); one per (interval, path).
 *
 * A session's facts go with it when the index's keeping time takes it out (index.mjs, pruneIndex), and all of them
 * with storage.clear {parts: ["worktree"]}. Written only while the index is on: a session indexed while it was off has
 * none, and Blame says no snapshots were seen for it.
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { NewerStore, packJson, schemaOf, unpackJson } from './store.mjs';

export const treePath = (home) => join(home, 'tree.db');

/**
 * This store's own schema: a new one is made to carry the old one's facts, never to empty them. 2 (29.11.2026):
 * sessions.cleared_at, when the person cleared what the snapshots saw (Storage), the session's count of snapshots
 * kept: it had snapshots, what they saw is gone (until it is read again from snapshots still there). 3 (30.11.2026):
 * intervals.commits, and the intervals of a commit alone: the send to the site reads them from here (tree-lines.mjs),
 * one source with the index; an interval written before has commits null until its session is read again while its
 * snapshots are still there. 4 (30.11.2026): an index of schema 21 or 22 carried its rows in with their times cut to
 * the second, beside the same intervals read from the snapshots (to the millisecond), and they were kept twice (Blame
 * and the send read both): the carried copies of intervals the store had go, and carryTree finds an interval by the
 * second.
 */
export const TREE_SCHEMA = 4;

const TABLES = `
create table if not exists sessions (
    session text primary key,
    snapshots integer,
    root text,
    seen_at integer not null,
    cleared_at integer
);
create table if not exists intervals (
    id integer primary key,
    session text not null,
    base text,
    from_at integer not null,
    from_kind text,
    to_at integer not null,
    to_kind text,
    commits text,
    seen_at integer not null,
    unique (session, from_at, to_at)
);
create index if not exists intervals_session on intervals(session);
create table if not exists files (
    interval integer not null references intervals(id) on delete cascade,
    path text not null,
    op text,
    from_path text,
    additions integer,
    deletions integer,
    truncated integer not null default 0,
    withheld text,
    diff blob,
    unique (interval, path)
);
`;

/** Opens (and makes) the store at $home. Null with $readonly when there is none. */
export async function openTree(home, { readonly = false } = {}) {
    const { Database } = await import('bun:sqlite');
    const file = treePath(home);
    if (readonly) {
        if (!existsSync(file)) return null;
        const db = new Database(file, { readonly: true });
        db.exec('pragma busy_timeout = 5000');
        return db;
    }
    // A newer version's store (more columns, other rules): not migrated down nor written by this one (changed 30.11.2026:
    // its migrations ran on it and set its schema back, and the newer one ran its own again). Read it, readonly.
    const seen = await schemaOf(file);
    if (seen !== null && seen > TREE_SCHEMA) throw new NewerStore('tree.db', seen, TREE_SCHEMA);
    const db = new Database(file, { create: true });
    db.exec('pragma busy_timeout = 5000; pragma journal_mode = wal; pragma synchronous = normal; pragma foreign_keys = on;');
    const version = db.query('pragma user_version').get().user_version;
    if (version > TREE_SCHEMA) {
        db.close();
        throw new NewerStore('tree.db', version, TREE_SCHEMA);
    }
    if (version !== TREE_SCHEMA) {
        // An older store brought up to date, as a writer: the schema read again under the write lock (another process
        // may have done it meanwhile, or a newer version taken it: not touched).
        try {
            db.transaction(() => {
                const now = db.query('pragma user_version').get().user_version;
                if (now === TREE_SCHEMA) return;
                if (now > TREE_SCHEMA) throw new NewerStore('tree.db', now, TREE_SCHEMA);
                db.exec(TABLES);
                // From 1: the column added, the facts kept.
                if (!db.query('pragma table_info(sessions)').all().some((c) => c.name === 'cleared_at')) db.exec('alter table sessions add column cleared_at integer');
                // From 2: the commits of an interval, not known for those written before (null).
                if (!db.query('pragma table_info(intervals)').all().some((c) => c.name === 'commits')) db.exec('alter table intervals add column commits text');
                // From 3: an interval an index carried in (carryTree: its times cut to the second) beside the same one read from
                // the snapshots (to the millisecond) was the same facts twice: the carried copy goes, with its files.
                db.exec(`delete from intervals where from_at % 1000 = 0 and to_at % 1000 = 0 and exists (select 1 from intervals o where o.session = intervals.session
                    and o.id != intervals.id and o.from_at / 1000 = intervals.from_at / 1000 and o.to_at / 1000 = intervals.to_at / 1000)`);
                db.exec(`pragma user_version = ${TREE_SCHEMA}`);
            }).immediate();
        } catch (e) {
            db.close();
            throw e;
        }
    }

    return db;
}

/**
 * Writes what a session's snapshots saw ($got: lib/snapshots.mjs, snapshotIntervals; its changes checked for secrets
 * by $scan), once: an interval already here is left as it is, but for its commits where they were not known (an
 * interval written before schema 3, or carried from an index). Its count of snapshots is kept up to date.
 */
export function recordTree(tree, session, got, scan) {
    const now = Date.now();
    // Begun as a writer: it reads first, and a transaction that does so is refused at once when another connection holds
    // the write lock (index.mjs, indexSession).
    tree.transaction(() => {
        // Not into a newer version's store (one that took it while this ran: an update of KeepPlain).
        const version = tree.query('pragma user_version').get().user_version;
        if (version > TREE_SCHEMA) throw new NewerStore('tree.db', version, TREE_SCHEMA);
        // A clear holds (changed 30.11.2026, the owner's decision): what the snapshots saw up to it is not written again by
        // a reading, only what they saw after it, an interval that ended later (the session went on). restoreFacts brings
        // it back, at the person's asking.
        const clearedAt = tree.query('select cleared_at from sessions where session = ?').get(session)?.cleared_at ?? null;
        tree.query('insert into sessions (session, snapshots, root, seen_at) values (?, ?, ?, ?) on conflict (session) do update set snapshots = max(coalesce(sessions.snapshots, 0), excluded.snapshots), root = excluded.root, seen_at = excluded.seen_at')
            .run(session, got.snapshots ?? null, got.root ?? null, now);
        const add = tree.query('insert or ignore into intervals (session, base, from_at, from_kind, to_at, to_kind, commits, seen_at) values (?, ?, ?, ?, ?, ?, ?, ?)');
        // Commits not known of an interval here: filled in.
        const known = tree.query('update intervals set commits = ? where session = ? and commits is null and ((from_at = ? and to_at = ?) or (from_at / 1000 = ? and to_at / 1000 = ?))');
        const id = tree.query('select id from intervals where session = ? and from_at = ? and to_at = ?');
        // The same interval carried from an index of schema 21 (its times in seconds): kept as it is.
        const carried = tree.query('select 1 from intervals where session = ? and from_at / 1000 = ? and to_at / 1000 = ?');
        const file = tree.query('insert or ignore into files (interval, path, op, from_path, additions, deletions, truncated, withheld, diff) values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (const interval of got.intervals ?? []) {
            const [from, to] = [Date.parse(interval.from), Date.parse(interval.to)];
            if (clearedAt !== null && to <= clearedAt) continue;
            // Their subjects checked as the diffs are.
            const commits = Array.isArray(interval.commits) ? JSON.stringify(interval.commits.map((c) => ({ sha: c.sha, subject: scan.text(String(c.subject ?? '')) }))) : null;
            if (commits !== null) known.run(commits, session, from, to, Math.floor(from / 1000), Math.floor(to / 1000));
            if (carried.get(session, Math.floor(from / 1000), Math.floor(to / 1000))) continue;
            if (add.run(session, got.root ?? null, from, interval.from_kind ?? null, to, interval.kind ?? null, commits, now).changes === 0) continue;
            const row = id.get(session, from, to);
            for (const c of interval.changes) {
                const diff = !c.withheld && typeof c.diff === 'string' && c.diff ? packJson(scan.text(c.diff)) : null;
                file.run(row.id, c.path, c.op ?? null, c.from ?? null, c.additions ?? null, c.deletions ?? null, c.truncated ? 1 : 0, c.withheld ?? null, diff);
            }
        }
    }).immediate();
}

/**
 * A session's facts: {snapshots, root, intervals: [{base, from, from_kind, to, to_kind, commits (null: not known),
 * changes: [{path, op, from,
 * additions, deletions, truncated, withheld, diff}]}]}, the oldest first; null when the store has none of it.
 */
export function treeFacts(tree, session) {
    const s = tree.query('select snapshots, root, cleared_at from sessions where session = ?').get(session);
    const intervals = tree.query('select * from intervals where session = ? order by from_at, to_at').all(session);
    if (!s && !intervals.length) return null;
    const files = tree.query('select * from files where interval = ? order by rowid');

    return {
        snapshots: s?.snapshots ?? null, root: s?.root ?? null, ...(s?.cleared_at ? { cleared: true, cleared_at: s.cleared_at } : {}),
        intervals: intervals.map((i) => ({
            base: i.base, from: i.from_at, from_kind: i.from_kind, to: i.to_at, to_kind: i.to_kind, commits: i.commits === null || i.commits === undefined ? null : JSON.parse(i.commits),
            changes: files.all(i.id).map((f) => ({
                path: f.path, op: f.op, ...(f.from_path ? { from: f.from_path } : {}), additions: f.additions, deletions: f.deletions,
                ...(f.truncated ? { truncated: true } : {}), ...(f.withheld ? { withheld: f.withheld } : {}), ...(f.diff ? { diff: String(unpackJson(f.diff)) } : {}),
            })),
        })),
    };
}

/** Takes the facts of sessions $ids out (the index's keeping time took them). How many intervals went. */
export function forgetTree(tree, ids) {
    let gone = 0;
    tree.transaction(() => {
        for (const id of ids) {
            gone += tree.query('delete from intervals where session = ?').run(id).changes;
            tree.query('delete from sessions where session = ?').run(id);
        }
    })();
    if (gone) compactTree(tree);

    return gone;
}

/**
 * The person's clear of what the snapshots saw (Storage, worktree): every interval and file goes; each session stays,
 * with its count of snapshots and when it was cleared, so Blame tells "it had snapshots, what they saw is cleared"
 * from "it had none", through a rebuild of the index too. A session read again while its snapshots are still there
 * (14 days) has its facts back (recordTree). How many intervals went.
 */
export function clearFacts(tree, now = Date.now()) {
    let gone = 0;
    tree.transaction(() => {
        gone = tree.query('delete from intervals').run().changes;
        tree.query('update sessions set cleared_at = ?').run(now);
    })();
    compactTree(tree);

    return gone;
}

/** The sessions whose facts the person cleared and did not bring back: a Set of ids. */
export function clearedSessions(tree) {
    return new Set(clearedTimes(tree).keys());
}

/**
 * When each such session was cleared: Map(id → ms). What its snapshots saw up to then is gone; an interval that ended
 * later is kept as any (recordTree).
 */
export function clearedTimes(tree) {
    if (!tree || !tree.query('pragma table_info(sessions)').all().some((c) => c.name === 'cleared_at')) return new Map();

    return new Map(tree.query('select session, cleared_at from sessions where cleared_at is not null').all().map((r) => [r.session, r.cleared_at]));
}

/**
 * Brings a cleared session's facts back from its snapshots, at the person's asking (serve-storage.mjs, storage.restore):
 * the mark goes, and what they saw is written again (recordTree). $got: lib/snapshots.mjs, snapshotIntervals.
 */
export function restoreFacts(tree, session, got, scan) {
    tree.query('update sessions set cleared_at = null where session = ?').run(session);
    recordTree(tree, session, got, scan);
}

/** The file made small, so the Storage screen's worktree part is what is left (as the index, compact). */
function compactTree(tree) {
    try {
        tree.exec('vacuum');
        tree.query('pragma wal_checkpoint(truncate)').get();
    } catch {
        // another process reads it now: at the next time
    }
}

/**
 * The facts an index of schema 21 or later holds in its tree_changes ($index, before a new schema empties it): into
 * the store, as they were read, so what no snapshot has any more is not lost with the index. Its paths start at the
 * session's folder (base), its kinds are known only as who it was put to (the person's interval ended at a prompt, the
 * agent's at a stop). Intervals the store has already are left. How many files it carried.
 */
export function carryTree(index, tree) {
    if (!index.query("select 1 from sqlite_master where type = 'table' and name = 'tree_changes'").get()) return 0;
    const rows = index.query('select t.*, s.cwd, s.snapshots as count from tree_changes t left join sessions s on s.id = t.session order by t.session, t.from_at, t.at, t.seq').all();
    const now = Date.now();
    let carried = 0;
    tree.transaction(() => {
        const session = tree.query('insert into sessions (session, snapshots, root, seen_at) values (?, ?, ?, ?) on conflict (session) do update set snapshots = max(coalesce(sessions.snapshots, 0), coalesce(excluded.snapshots, 0))');
        const add = tree.query('insert or ignore into intervals (session, base, from_at, from_kind, to_at, to_kind, seen_at) values (?, ?, ?, ?, ?, ?, ?)');
        // The index's times are cut to the second: an interval the store has from the snapshots (to the millisecond) is
        // that one, not another.
        const id = tree.query('select id from intervals where session = ? and from_at / 1000 = ? and to_at / 1000 = ? order by from_at % 1000 = 0, id');
        const file = tree.query('insert or ignore into files (interval, path, op, from_path, additions, deletions, truncated, withheld, diff) values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        // What a clear took stays taken (recordTree): an index's rows of before it are not carried back either.
        const cleared = clearedTimes(tree);
        for (const r of rows) {
            if (r.from_at === null || r.at === null) continue;
            if (cleared.has(r.session) && r.at * 1000 <= cleared.get(r.session)) continue;
            session.run(r.session, r.count ?? null, null, now);
            if (!id.get(r.session, r.from_at, r.at)) add.run(r.session, r.cwd ?? null, r.from_at * 1000, null, r.at * 1000, r.by === 'human' ? 'prompt' : 'stop', now);
            const interval = id.get(r.session, r.from_at, r.at);
            carried += file.run(interval.id, r.path, r.op ?? null, null, r.additions ?? null, r.deletions ?? null, r.truncated ? 1 : 0, r.withheld ?? null, r.data ?? null).changes;
        }
    })();

    return carried;
}

/**
 * The store's size on disk (with its journal), its sessions with facts, their intervals, and the sessions whose facts
 * the person cleared (cleared); {bytes: 0, …} when there is none. restorable: of the cleared, those whose snapshots are
 * still there; snapshotted (new 2.12.2026): of the not cleared, those whose snapshots are there, by the same test, so
 * how many a clear now could bring back.
 */
export async function treeUsage(home) {
    const bytes = ['', '-wal', '-shm'].reduce((n, x) => n + (statSync(`${treePath(home)}${x}`, { throwIfNoEntry: false })?.size ?? 0), 0);
    if (!bytes) return { bytes: 0, sessions: 0, intervals: 0, cleared: 0, restorable: 0, snapshotted: 0 };
    const tree = await openTree(home, { readonly: true });
    try {
        const cleared = clearedSessions(tree);
        // Whether a session's snapshots are still there (14 days): what storage.restore brings back from.
        const snapshotsThere = (id) => existsSync(join(home, 'snapshots', `${id}.json`));
        const restorable = [...cleared].filter(snapshotsThere).length;
        const kept = tree.query('select session from sessions').all().map((r) => r.session).filter((id) => !cleared.has(id));
        return { bytes, sessions: kept.length, intervals: tree.query('select count(*) as n from intervals').get().n, cleared: cleared.size, restorable, snapshotted: kept.filter(snapshotsThere).length };
    } finally {
        tree.close();
    }
}
