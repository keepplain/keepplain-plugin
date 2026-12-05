/**
 * The memory: ~/.keepplain/memory.db, a file of its own beside the local index (docs/memory-plan.md on the site,
 * section 7). The index (local.db) is rebuilt from the agents' files whenever its schema changes, and `keepplain index
 * --rebuild` removes it; what a person confirmed cannot be read back from anywhere, so it lives here, and this file's
 * schema only ever grows: MIGRATIONS is a list that is added to, never edited, and `pragma user_version` says how many
 * of them the file has had. Only the program as Bun runs it opens it (store.mjs says why).
 *
 *   memories         a record: a fact, a decision, a procedure or a preference of one project, a stack or everywhere, a
 *                    candidate until a person confirms it; triggers (when), replaces/superseded_by, the "check" flag,
 *                    pinning, and a site rule's id and version are its M2 fields
 *   memory_anchors   a record's anchors (type, value, role): a file it depends on or relates to, and whether that file
 *                    was in the repository's main branch when the record was confirmed (stage M2)
 *   memory_evidence  where it came from: the session, the moment, the person's words as the agent quoted them; the kind
 *                    of link, whether it is dependent and why, and the quote's state (stage M2 adds the dependent flag);
 *                    the turn the quote is in, and the reading of the session by the index that turn is counted in
 *   memory_events    its history: every change of status, by whom (the agent's own name for itself, where an agent took
 *                    the step) and by what means, with the text as it then was
 *   memory_feeds     what a session was shown (a candidate proposed in it), offered (a waiting record listed to the person
 *                    at its start), fed, matched or opened (events, stage M2)
 *   memory_words     the records' stems for search (words.mjs), by the record's id
 *   project_keys     the keys a project's folder has had (projectKeys below)
 *   turn_marks       what an agent marked wrong about its own turn (mark_turn; stage M1): the one observation a
 *                    transcript cannot be read back into, so it lives here. The behavioural, git and disk observations
 *                    are worked out again at serve time from the index, and are kept nowhere (memory-marks.mjs).
 *   task_choices     the person's answer where the grouping into tasks was unsure (tasks.mjs): this session is, or is not,
 *                    part of that task. Not a record of the memory, but a person's decision the index cannot read back
 *                    from the agents' files, so it lives here and outlives a rebuild of the index.
 *   rules            what a rule of the app's Rules section has beside its record (rules-sync.mjs): its two halves, the
 *                    site's revision, what is still to be sent to the site
 *   rules_sites      the last pass with a site: when, how it failed, the stacks and the limit the site gave
 */
import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, win32 } from 'node:path';
import { projectOf, repositoryOnDisk } from '../lib/git.mjs';

/** Added to only. Each runs once, in order, in a transaction of its own. */
const MIGRATIONS = [
    `
create table memories (
    id integer primary key autoincrement,
    kind text not null,
    scope text not null default 'project',
    project text not null,
    text text not null,
    reason text,
    status text not null default 'candidate',
    archive_reason text,
    version integer not null default 1,
    confirmed_version integer,
    confirmed_by text,
    source text not null default 'agent',
    agent text,
    session text,
    text_key text not null,
    branch text,
    sha text,
    created_at integer not null,
    confirmed_at integer,
    updated_at integer not null
);
create index memories_project on memories(project, status);
create unique index memories_once on memories(session, text_key);
create table memory_evidence (
    id integer primary key autoincrement,
    memory integer not null references memories(id) on delete cascade,
    session text,
    at integer not null,
    turn integer,
    commit_sha text,
    kind text not null default 'source',
    quote text,
    quote_state text not null default 'agent_said'
);
create index memory_evidence_memory on memory_evidence(memory);
create table memory_events (
    id integer primary key autoincrement,
    memory integer not null references memories(id) on delete cascade,
    at integer not null,
    event text not null,
    version integer not null,
    text text,
    by text not null,
    way text not null,
    session text,
    note text
);
create index memory_events_memory on memory_events(memory, id);
create table memory_feeds (
    id integer primary key autoincrement,
    session text not null,
    generation integer not null default 0,
    memory integer not null references memories(id) on delete cascade,
    version integer not null,
    event text not null,
    at integer not null
);
create index memory_feeds_session on memory_feeds(session, event, memory);
create virtual table memory_words using fts5(stems, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2');
create table project_keys (
    key text not null,
    root text not null,
    name text,
    first_at integer not null,
    seen_at integer not null,
    primary key (key, root)
);
create index project_keys_root on project_keys(root);
`,
    `
create table turn_marks (
    id integer primary key autoincrement,
    session text not null,
    at integer not null,
    turn integer,
    text text not null,
    memory integer references memories(id) on delete set null,
    agent text,
    created_at integer not null
);
create index turn_marks_session on turn_marks(session);
create unique index turn_marks_once on turn_marks(session, at, text);
`,
    // M2 (the full store, plan sections 3 and 7): a record's stack, triggers, what it replaces and what replaced it,
    // the "check" flag, pinning, and a site rule's id and version; anchors with roles; the evidence's dependent flag.
    `
alter table memories add column stack text;
alter table memories add column triggers text;
alter table memories add column replaces integer;
alter table memories add column superseded_by integer;
alter table memories add column check_flag integer not null default 0;
alter table memories add column check_reason text;
alter table memories add column pinned integer not null default 0;
alter table memories add column site_id text;
alter table memories add column site_version text;
alter table memory_evidence add column dependent integer not null default 0;
alter table memory_evidence add column dependent_basis text;
create index memories_site on memories(site_id);
create table memory_anchors (
    id integer primary key autoincrement,
    memory integer not null references memories(id) on delete cascade,
    type text not null,
    value text not null,
    role text not null,
    in_main_branch integer
);
create index memory_anchors_memory on memory_anchors(memory);
create index memory_anchors_value on memory_anchors(type, value);
`,
    // M4 (feeding by levels, plan section 5): the context generations of a session. A new row is opened at every
    // session start; compaction and resume reuse the id and open the next generation, so the start set is fed anew and a
    // triggered record a prompt matched before may match again. A record is fed at most once per generation (memory_feeds
    // already carries the generation; this only tracks which generations a session has reached, independent of whether
    // anything was fed in them).
    `
create table memory_generations (
    session text not null,
    generation integer not null,
    at integer not null,
    primary key (session, generation)
);
`,
    // L3 (the app's Tasks screen): the person's answer to a doubtful grouping, one per session, the last one standing.
    // task is the task asked about (its id is its first session's, tasks.mjs); same 1 joins it, 0 keeps the session apart.
    `
create table task_choices (
    session text primary key,
    task text not null,
    same integer not null,
    way text not null,
    at integer not null
);
`,
    // L3 (the app's Memory screen): which agent took a step of a record's history (proposed, revised, asked to archive),
    // as the client it named itself (memories.agent has the proposing one's). Older steps have none: the app finds the
    // agent by the step's session in the index.
    `
alter table memory_events add column agent text;
`,
    // A source quote's turn is a position in the session's turns as the index read them, and a reading of the session
    // (a rebuild for a new schema, the file read again) can shift them: which reading the turn was counted in, as the
    // index's sessions.indexed_at, so an indexing that finds it is another binds the quote again (verifyCitations).
    // Null: counted in none known, bound again at the next index run.
    `
alter table memory_evidence add column turn_indexed_at integer;
`,
    // The app's Rules section (rules-sync.mjs): a rule is a record of the memory, and what the record itself has no
    // place for is kept beside it. rules: the two halves of its text (the record's text is their one line), the text
    // of the record this row describes (another text there: someone changed the record past this row), where it was
    // made (hand: on this computer; site), the site's revision of its text, what is still to be sent to the site (add,
    // edit, remove) and why the site refused it, and the site and account its site id belongs to. rules_sites: when
    // the rules were last brought in step with a site, how the last try failed, and the stacks and the limit it gave.
    `
create table rules (
    memory integer primary key references memories(id) on delete cascade,
    origin text not null default 'hand',
    symptom text not null,
    avoid text not null,
    text text not null,
    revision integer,
    pending text,
    refused text,
    account text,
    updated_at integer not null
);
create table rules_sites (
    site text primary key,
    synced_at integer,
    asked_at integer,
    retry_at integer,
    error text,
    stacks text,
    stack_limit integer
);
`,
];

/** ~/.keepplain/memory.db, or under KEEPPLAIN_HOME. */
export const memoryPath = (home) => join(home, 'memory.db');

/**
 * Opens the memory at $file, making it and bringing its schema up to date. With $readonly, an existing file only (null
 * when there is none, or it is older than this program reads). A file newer than this program is opened as it is: its
 * tables only gained what this one does not use.
 */
export async function openMemory(file, { readonly = false } = {}) {
    const { Database } = await import('bun:sqlite');
    if (readonly) {
        try {
            const db = new Database(file, { readonly: true });
            db.exec('pragma busy_timeout = 5000');
            if (db.query('pragma user_version').get().user_version < MIGRATIONS.length) {
                db.close();
                return null;
            }
            return db;
        } catch {
            return null;
        }
    }
    // ':memory:', an empty memory that is no file (serve.mjs reads it before the first record is made).
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    const db = new Database(file, { create: true });
    db.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma busy_timeout = 5000; pragma foreign_keys = on;');
    // Two programs opening a new file at once: the second finds the version raised when it gets the write lock.
    for (let at = db.query('pragma user_version').get().user_version; at < MIGRATIONS.length; at++) {
        db.transaction(() => {
            if (db.query('pragma user_version').get().user_version !== at) return;
            db.exec(MIGRATIONS[at]);
            db.exec(`pragma user_version = ${at + 1}`);
        }).immediate();
    }

    return db;
}

/** `?,?,?` for n bindings. */
export const marks = (n) => Array(n).fill('?').join(',');

/**
 * Opens the next context generation of a session and returns it (plan, section 5). Every session start calls this: a
 * fresh session gets generation 0, a resumed or compacted one (the same id) the next number. The start set is fed at the
 * generation this returns, so a compaction re-feeds it; within one generation a record is fed at most once.
 */
export function startGeneration(db, session, now = Date.now()) {
    const g = db.query('select coalesce(max(generation), -1) + 1 as g from memory_generations where session = ?').get(session).g;
    db.query('insert or ignore into memory_generations (session, generation, at) values (?, ?, ?)').run(session, g, now);

    return g;
}

/**
 * The current context generation of a session (plan, section 5): the one its last start opened, for the records a prompt
 * feeds. When a prompt arrives before any start opened one (no row yet), generation 0 is opened, so a feed always has a
 * generation to sit in and a later start cannot collide with it.
 */
export function currentGeneration(db, session, now = Date.now()) {
    const row = db.query('select max(generation) as g from memory_generations where session = ?').get(session);
    if (row.g === null) {
        db.query('insert or ignore into memory_generations (session, generation, at) values (?, 0, ?)').run(session, now);

        return 0;
    }

    return row.g;
}

/**
 * The applicable areas of a record as a where-clause and its bindings: this project ($keys), these stacks, or
 * everywhere. Shared by the records (memory-records.mjs) and the life cycle (memory-lifecycle.mjs), so it lives here,
 * where neither depends on the other.
 */
export function areaWhere(keys, stacks = []) {
    const parts = [`(scope = 'project' and project in (${marks(keys.length)}))`];
    const binds = [...keys];
    if (stacks.length) {
        parts.push(`(scope = 'stack' and stack in (${marks(stacks.length)}))`);
        binds.push(...stacks);
    }
    parts.push("scope = 'everywhere'");

    return { sql: `(${parts.join(' or ')})`, binds };
}

/**
 * A folder as one spelling of it: Windows names a folder in either case and with either slash. A path with a drive
 * letter is a Windows one on any system: read as Windows reads it (elsewhere resolve() would put it under the current
 * folder as a relative name).
 */
export function rootKey(root) {
    const drive = /^[a-z]:[\\/]/i.test(String(root));
    const path = (drive ? win32.resolve(String(root)) : resolve(String(root))).replace(/\\/g, '/').replace(/\/+$/, '');

    return process.platform === 'win32' || drive ? path.toLowerCase() : path;
}

/**
 * The keys of a project (lib/git.mjs, projectOf: {key, root, name}), this one first. A project's key is made of its
 * origin's address, or of its folder's path when it has none, so it changes when the repository gets an origin or is
 * renamed on its host; the records were written under the key of their day. Every key a root folder has had is kept
 * here, and the records of all of them are this project's. With $note (a writable store), this key is noted for the folder.
 */
export function projectKeys(db, project, { note = true, now = Date.now() } = {}) {
    if (!project?.key) return [];
    const root = project.root ? rootKey(project.root) : null;
    if (!root) return [project.key];
    if (note) {
        db.query('insert into project_keys (key, root, name, first_at, seen_at) values (?, ?, ?, ?, ?) on conflict (key, root) do update set seen_at = excluded.seen_at, name = excluded.name')
            .run(project.key, root, project.name ?? null, now, now);
    }
    const earlier = db.query('select key from project_keys where root = ? and key != ? order by seen_at desc').all(root, project.key).map((r) => r.key);

    return [project.key, ...earlier];
}

/** The keys the memory noted for a repository's root folder, the last seen first, with the name: [{key, name}]. */
function notedKeys(db, root) {
    const spellings = [rootKey(root)];
    try {
        spellings.push(rootKey(realpathSync.native(root)));
    } catch {
        // gone from the disk: its spelling as given is all there is
    }
    for (const spelling of new Set(spellings)) {
        const rows = db.query('select key, name from project_keys where root = ? order by seen_at desc, first_at desc').all(spelling);
        if (rows.length) return rows;
    }

    return [];
}

/**
 * The project of the folder $cwd for the memory: {project, keys, tree, unavailable}. project is {key, name, root} (the
 * key the records are written under), keys every key of it (projectKeys), tree the working tree's top on the disk (what
 * a record's file anchors are looked for in), null outside a repository.
 *
 * A repository's root is found on the disk (lib/git.mjs, repositoryOnDisk). A root the memory has noted is known by its
 * noted keys, git not asked ($git 'last'): what a session's start and a prompt need, in a hook's three seconds, whatever
 * git is doing. Otherwise, or first with $git 'first' (remember, which notes the key of today), git names it (projectOf)
 * and the key is noted with $note. unavailable: a repository is on the disk, git said nothing of it, and the memory
 * knows no key of its folder: the project is not known now, and nothing may be written or given as another one's.
 */
export function projectArea(db, cwd, { git = 'last', note = true, now = Date.now() } = {}) {
    const disk = repositoryOnDisk(cwd);
    const tree = disk?.tree ?? null;
    const noted = disk ? notedKeys(db, disk.root) : [];
    const stored = () => ({ project: { key: noted[0].key, name: noted[0].name ?? null, root: disk.root }, keys: noted.map((r) => r.key), tree, unavailable: false });
    if (noted.length && git === 'last') return stored();
    const project = projectOf(cwd);
    if (project) return { project, keys: projectKeys(db, project, { note, now }), tree, unavailable: false };
    if (noted.length) return stored();

    return { project: null, keys: [], tree, unavailable: Boolean(disk) };
}
