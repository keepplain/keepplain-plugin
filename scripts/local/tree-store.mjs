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
 *   sessions:  session, snapshots (how many it had, the last time they were read), root (its repository), seen_at.
 *   intervals: id, session, base (the folder its files' paths start at: the repository's root; for what came from an
 *              index of schema 21, the session's folder), from_at, from_kind, to_at, to_kind (the snapshots, ms; a kind
 *              not known is null), seen_at; one per (session, from_at, to_at).
 *   files:     interval, path, op, from_path, additions, deletions, truncated, withheld, diff (zstd of its text, null
 *              where it is withheld or too big to read); one per (interval, path).
 *
 * A session's facts go with it when the index's keeping time takes it out (index.mjs, pruneIndex), and all of them
 * with storage.clear {parts: ["worktree"]}. Written only while the index is on: a session indexed while it was off has
 * none, and Blame says no snapshots were seen for it.
 */
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { packJson, unpackJson } from './store.mjs';

export const treePath = (home) => join(home, 'tree.db');

/** This store's own schema: a new one is made to carry the old one's facts, never to empty them. */
const TREE_SCHEMA = 1;

const TABLES = `
create table if not exists sessions (
    session text primary key,
    snapshots integer,
    root text,
    seen_at integer not null
);
create table if not exists intervals (
    id integer primary key,
    session text not null,
    base text,
    from_at integer not null,
    from_kind text,
    to_at integer not null,
    to_kind text,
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
    const db = new Database(file, { create: true });
    db.exec('pragma busy_timeout = 5000; pragma journal_mode = wal; pragma synchronous = normal; pragma foreign_keys = on;');
    if (db.query('pragma user_version').get().user_version !== TREE_SCHEMA) {
        db.exec(TABLES);
        db.exec(`pragma user_version = ${TREE_SCHEMA}`);
    }

    return db;
}

/**
 * Writes what a session's snapshots saw ($got: lib/snapshots.mjs, snapshotIntervals; its changes checked for secrets
 * by $scan), once: an interval already here is left as it is. Its count of snapshots is kept up to date.
 */
export function recordTree(tree, session, got, scan) {
    const now = Date.now();
    tree.transaction(() => {
        tree.query('insert into sessions (session, snapshots, root, seen_at) values (?, ?, ?, ?) on conflict (session) do update set snapshots = max(coalesce(sessions.snapshots, 0), excluded.snapshots), root = excluded.root, seen_at = excluded.seen_at')
            .run(session, got.snapshots ?? null, got.root ?? null, now);
        const add = tree.query('insert or ignore into intervals (session, base, from_at, from_kind, to_at, to_kind, seen_at) values (?, ?, ?, ?, ?, ?, ?)');
        const id = tree.query('select id from intervals where session = ? and from_at = ? and to_at = ?');
        // The same interval carried from an index of schema 21 (its times in seconds): kept as it is.
        const carried = tree.query('select 1 from intervals where session = ? and from_at / 1000 = ? and to_at / 1000 = ?');
        const file = tree.query('insert or ignore into files (interval, path, op, from_path, additions, deletions, truncated, withheld, diff) values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (const interval of got.intervals ?? []) {
            const [from, to] = [Date.parse(interval.from), Date.parse(interval.to)];
            if (carried.get(session, Math.floor(from / 1000), Math.floor(to / 1000))) continue;
            if (add.run(session, got.root ?? null, from, interval.from_kind ?? null, to, interval.kind ?? null, now).changes === 0) continue;
            const row = id.get(session, from, to);
            for (const c of interval.changes) {
                const diff = !c.withheld && typeof c.diff === 'string' && c.diff ? packJson(scan.text(c.diff)) : null;
                file.run(row.id, c.path, c.op ?? null, c.from ?? null, c.additions ?? null, c.deletions ?? null, c.truncated ? 1 : 0, c.withheld ?? null, diff);
            }
        }
    })();
}

/**
 * A session's facts: {snapshots, root, intervals: [{base, from, from_kind, to, to_kind, changes: [{path, op, from,
 * additions, deletions, truncated, withheld, diff}]}]}, the oldest first; null when the store has none of it.
 */
export function treeFacts(tree, session) {
    const s = tree.query('select snapshots, root from sessions where session = ?').get(session);
    const intervals = tree.query('select * from intervals where session = ? order by from_at, to_at').all(session);
    if (!s && !intervals.length) return null;
    const files = tree.query('select * from files where interval = ? order by rowid');

    return {
        snapshots: s?.snapshots ?? null, root: s?.root ?? null,
        intervals: intervals.map((i) => ({
            base: i.base, from: i.from_at, from_kind: i.from_kind, to: i.to_at, to_kind: i.to_kind,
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
    // The file made small, so the Storage screen's worktree part is what is left (as the index, compact): when another
    // process reads it now, at the next time.
    if (gone) {
        try {
            tree.exec('vacuum');
            tree.query('pragma wal_checkpoint(truncate)').get();
        } catch {
            // busy: kept for the next pruning
        }
    }

    return gone;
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
        const id = tree.query('select id from intervals where session = ? and from_at = ? and to_at = ?');
        const file = tree.query('insert or ignore into files (interval, path, op, from_path, additions, deletions, truncated, withheld, diff) values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (const r of rows) {
            if (r.from_at === null || r.at === null) continue;
            session.run(r.session, r.count ?? null, null, now);
            add.run(r.session, r.cwd ?? null, r.from_at * 1000, null, r.at * 1000, r.by === 'human' ? 'prompt' : 'stop', now);
            const interval = id.get(r.session, r.from_at * 1000, r.at * 1000);
            carried += file.run(interval.id, r.path, r.op ?? null, null, r.additions ?? null, r.deletions ?? null, r.truncated ? 1 : 0, r.withheld ?? null, r.data ?? null).changes;
        }
    })();

    return carried;
}

/** The store's size on disk (with its journal), its sessions and intervals; {bytes: 0} when there is none. */
export async function treeUsage(home) {
    const bytes = ['', '-wal', '-shm'].reduce((n, x) => n + (statSync(`${treePath(home)}${x}`, { throwIfNoEntry: false })?.size ?? 0), 0);
    if (!bytes) return { bytes: 0, sessions: 0, intervals: 0 };
    const tree = await openTree(home, { readonly: true });
    try {
        return { bytes, sessions: tree.query('select count(*) as n from sessions').get().n, intervals: tree.query('select count(*) as n from intervals').get().n };
    } finally {
        tree.close();
    }
}
