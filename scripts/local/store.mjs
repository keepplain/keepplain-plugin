/**
 * The local index: one SQLite file, ~/.keepplain/local.db (docs/local-app-plan.md on the site). Only the program as
 * Bun runs it opens it: Bun's SQLite has FTS5 on every platform the program ships for (scripts/local/probe.mjs), Node's
 * does not. Many processes may open it at once (each agent's hooks, the app's `serve`); WAL lets them read while one
 * writes, and the indexer writes under a lock of its own (index.mjs).
 *
 * What it keeps of a session:
 *   - sessions: one row each, with what tells whether its file changed since (source_mtime, source_size);
 *   - turns: its turns as the site reads them (lib/turns.mjs), after the privacy check, zstd-compressed JSON. The
 *     viewer, excerpts and passages read them; nothing else keeps the session's text. A session an edit in the Claude
 *     app began starts with the version that edit went back on, marked rewound: shown, not searched nor counted. A user
 *     turn another session, a subagent, the app or a scheduled task wrote has origin, and the lines the person pasted
 *     into theirs are in pasted: kept as the site reads them;
 *   - passages: where each passage of about 3000 characters lies in the turns, not its text (it is rebuilt from the
 *     turns); passage_words: its stems for search (words.mjs), contentless;
 *   - title_words: the stems of the name the agent gave it and its first prompt, by the session's rowid;
 *   - changes: the files it changed and the commits it made, at their turn (changes.mjs);
 *   - tasks: the pieces of work sessions are grouped into (tasks.mjs);
 *   - usage: the tokens its model calls spent (lib/usage.mjs, as the site counts them), per hour and model: the app's
 *     statistics (serve-storage.mjs);
 *   - session_links: the sessions an agent attached to a task (attach_session_to_task). Nothing in the agents' files says
 *     so, so they are kept through everything that empties the index: a rebuild in place (clearIndex), the app's
 *     "Clear", and a change of schema (openStore carries them over).
 *
 * Every text kept went through the privacy check first: the turns, and the agent's name for the session (title). How
 * many values the check replaced and how many home folders it shortened are kept beside the session (redacted,
 * home_paths), for the viewer's "N values replaced" line.
 *
 * A version of the schema below this one's is rebuilt from the sessions' files: the index holds nothing they do not, but
 * the agents' links.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Raised when the schema or what words.mjs makes of a text changes: the index is then built again. 3: the agent's name for
 * a session goes through the privacy check, and the check's counts are kept. 4: the tokens a session spent (usage). 5:
 * the version an edit in the Claude app went back on is kept at the start of the session the edit began, marked rewound.
 * 6: who wrote a user turn (origin) and the lines the person pasted (pasted) are kept in its turns; a session's prompts
 * and messages from other sessions are counted, and its first_prompt is the viewer's title (first_from: what it is).
 */
export const SCHEMA = 6;

/** contentless_delete, which the passages' index needs, came in SQLite 3.43 (macOS 14's own). */
const OLDEST_SQLITE = [3, 43, 0];

const TABLES = `
create table if not exists sessions (
    id text primary key,
    agent text not null,
    path text not null,
    cwd text,
    project text,
    title text,
    first_prompt text,
    first_from text,
    started_at integer,
    ended_at integer,
    turns integer not null default 0,
    prompts integer not null default 0,
    messages integer not null default 0,
    source_mtime integer not null,
    source_size integer not null,
    indexed_at integer not null,
    index_ms integer,
    signals text,
    continues text,
    fork_of text,
    first_uuid text,
    task text,
    task_link text,
    maybe_task text,
    task_score real,
    redacted integer not null default 0,
    home_paths integer not null default 0
);
create index if not exists sessions_project on sessions(project, started_at);
create index if not exists sessions_task on sessions(task);
create index if not exists sessions_first_uuid on sessions(first_uuid);
create table if not exists session_uuids (
    session text primary key references sessions(id) on delete cascade,
    data blob not null
);
create table if not exists turns (
    session text primary key references sessions(id) on delete cascade,
    data blob not null
);
create table if not exists passages (
    id integer primary key,
    session text not null references sessions(id) on delete cascade,
    position integer not null,
    offsets text not null
);
create index if not exists passages_session on passages(session, position);
create virtual table if not exists passage_words using fts5(stems, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2');
create virtual table if not exists title_words using fts5(stems, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2');
create table if not exists changes (
    id integer primary key,
    session text not null references sessions(id) on delete cascade,
    kind text not null,
    value text not null,
    op text,
    own integer not null default 0,
    cursor integer,
    request_cursor integer,
    request text,
    turn_at integer
);
create index if not exists changes_value on changes(kind, value);
create index if not exists changes_session on changes(session);
create table if not exists usage (
    session text not null references sessions(id) on delete cascade,
    hour integer not null,
    model text not null,
    input integer not null default 0,
    output integer not null default 0,
    cache_read integer not null default 0,
    cache_write integer not null default 0
);
create index if not exists usage_hour on usage(hour);
create index if not exists usage_session on usage(session);
create table if not exists session_links (
    session text primary key,
    client text,
    task text not null,
    continues text,
    at integer not null
);
create table if not exists tasks (
    id text primary key,
    project text,
    title text,
    keys text,
    created_at integer not null,
    updated_at integer not null
);
`;

/** ~/.keepplain/local.db, or under KEEPPLAIN_HOME. */
export const dbPath = (home) => join(home, 'local.db');

/** Whether this runtime can hold the index at all: Bun, with an SQLite new enough. */
export async function available() {
    if (!globalThis.Bun) return { ok: false, why: 'The local index needs the installed keepplain program (Bun); this runs under Node.' };
    const { Database } = await import('bun:sqlite');
    const version = new Database(':memory:').query('select sqlite_version() as v').get().v;
    const [a, b, c] = version.split('.').map(Number);
    const old = a < OLDEST_SQLITE[0] || (a === OLDEST_SQLITE[0] && (b < OLDEST_SQLITE[1] || (b === OLDEST_SQLITE[1] && c < OLDEST_SQLITE[2])));

    return old ? { ok: false, why: `The local index needs SQLite ${OLDEST_SQLITE.join('.')} or newer; this computer has ${version}.`, version } : { ok: true, version };
}

/**
 * Opens (and makes, or rebuilds when its schema is older) the index at $file. {db, rebuilt}. With $readonly, only an
 * existing index of this schema; null otherwise.
 */
export async function openStore(file, { readonly = false } = {}) {
    const { Database } = await import('bun:sqlite');
    if (readonly) {
        try {
            const db = new Database(file, { readonly: true });
            db.exec('pragma busy_timeout = 5000');
            if (db.query('pragma user_version').get().user_version !== SCHEMA) {
                db.close();
                return null;
            }
            return { db, rebuilt: false };
        } catch {
            return null;
        }
    }
    mkdirSync(dirname(file), { recursive: true });
    const db = new Database(file, { create: true });
    db.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma busy_timeout = 5000; pragma foreign_keys = on;');
    const version = db.query('pragma user_version').get().user_version;
    let rebuilt = false;
    if (version !== SCHEMA) {
        // Older (or another program's newer) index: dropped and built again from the sessions' files. The agents' links
        // are in no file of theirs: carried over.
        db.transaction(() => {
            const links = keptLinks(db);
            drop(db, [...BUILT, 'session_links']);
            db.exec(TABLES);
            const insert = db.query('insert or ignore into session_links (session, client, task, continues, at) values (?, ?, ?, ?, ?)');
            for (const l of links) insert.run(l.session, l.client ?? null, l.task, l.continues ?? null, l.at ?? 0);
            db.exec(`pragma user_version = ${SCHEMA}`);
        })();
        rebuilt = version !== 0;
    } else {
        db.exec(TABLES);
    }

    return { db, rebuilt };
}

/** What the index builds from the sessions' files: everything but the agents' links. */
const BUILT = ['usage', 'turns', 'session_uuids', 'passages', 'changes', 'sessions', 'tasks', 'passage_words', 'title_words'];

/**
 * The agents' links of an index of any schema, by the columns every schema had (session, task) and those it has of the
 * rest; [] when it has none.
 */
function keptLinks(db) {
    const columns = new Set(db.query("select name from pragma_table_info('session_links')").all().map((c) => c.name));
    if (!columns.has('session') || !columns.has('task')) return [];
    const pick = ['session', 'task', ...['client', 'continues', 'at'].filter((c) => columns.has(c))];

    return db.query(`select ${pick.join(', ')} from session_links where session is not null and task is not null`).all();
}

/** An FTS5 table takes its shadow tables with it. */
const drop = (db, names) => {
    for (const name of names) db.exec(`drop table if exists "${name}"`);
};

/**
 * Empties what the index built, in the file as it is (`keepplain index --rebuild`, the app's rebuild): the agents'
 * links to tasks stay. The file is not removed, because other processes hold it open (each agent's `keepplain mcp`, the
 * app's `serve`) and Windows does not remove an open file; they read an index that fills again as the run goes on.
 */
export function clearIndex(db) {
    db.transaction(() => {
        drop(db, BUILT);
        db.exec(TABLES);
    }).immediate();
}

/** A session's turns as kept: zstd of their JSON. */
export const packTurns = (turns) => Bun.zstdCompressSync(Buffer.from(JSON.stringify(turns), 'utf8'), { level: 6 });
export const unpackTurns = (data) => JSON.parse(Buffer.from(Bun.zstdDecompressSync(data)).toString('utf8'));

/** Any JSON kept beside a session (session_uuids): zstd of it. */
export const packJson = packTurns;
export const unpackJson = unpackTurns;
