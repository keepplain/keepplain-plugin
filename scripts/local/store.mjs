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
 *   - subagents: a Claude Code session's subagents and workflow runs (lib/slim.mjs, SUBAGENTS: the contract), one row
 *     each in the order the plugin sends them (position): kind subagent | workflow, head (its head as sessionSubagents
 *     reads it, without its turns: description, type, status, times, task, report, stats, usage), cursor (the session's
 *     turn that started it: its Agent call; a nested one's, its top subagent's call; a workflow agent's, its run's
 *     Workflow call; null when no turn names it), its turns (data, packed like the session's, and their number). Not
 *     the copies of those the session it continues or forked ran (that one's). They are the session's: kept, pruned and
 *     cleared with it. sessions.sub_stats: the viewer's numbers with them (transcriptStats with subagents: calls and
 *     files of the whole session, how many of them the subagents');
 *   - passages: where each passage of about 3000 characters lies in the turns, not its text (it is rebuilt from the
 *     turns); agent: a subagent's passage, in its turns (null: the session's own); passage_words: its stems for search
 *     (words.mjs), contentless;
 *   - title_words: the stems of the name the agent gave it and its first prompt, by the session's rowid;
 *   - changes: the files it changed and the commits it made, at their turn (changes.mjs); a file by its path from the
 *     root of the repository it is in (value), that repository's project and root folder (project, dir: lib/places.mjs;
 *     a file in no repository, from the folder it was given from, with the session's project); agent: a subagent made it, at
 *     the session's turn that started that subagent (subagents.cursor); basis, before, unconfirmed: the change's own
 *     marks (lib/slim.mjs FileChange: basis "call", taken from the call's input, as a subagent's edits are; before
 *     "unknown", a file written over whose old content is not known; unconfirmed 1, the tool's answer did not say it
 *     applied); additions, deletions: the lines a file's change added and removed (its diff's counts, whole even when
 *     the diff is cut; null for a commit); basis "snapshot": a file the agent changed between a prompt and its stop that
 *     the git snapshots saw and none of its edits did, by a command of its (or a subagent's) that writes the file by its
 *     text, at that command's turn,
 *     from tree_changes;
 *   - tree_changes: what the plugin's git snapshots (lib/snapshots.mjs) saw change between two of a session's turns,
 *     each file once an interval: by agent (up to a stop, or when the agent wrote in between) or human (between a stop
 *     and the next prompt: the person's own edits); cursor, the turn it is at (the agent's last turn in the interval,
 *     or the prompt the person's edits led to); from_at and at, the interval (seconds); edited 1 when an edit of the
 *     agent's (changes) changed the file in the interval too; command, the turn of the agent's shell call in the
 *     interval that names the file, one that writes it by its text first (for a subagent's, the turn that started it,
 *     command_agent its id); writes, what its text says of the file (changes.mjs commandWrites: writes | names |
 *     unknown; null: no command named it: sessions of any folder write into a working tree, and what one's snapshots
 *     saw may be another's or the person's); data, the diff (zstd, checked for secrets again as the turns
 *     are), null where it is withheld or too big to read. Made at each reading of the session from tree.db
 *     (tree-store.mjs), the facts the snapshots gave, which the indexer writes there first and which live on beside
 *     the index: through a rebuild, a new schema and a clear of the index, after a snapshot goes (14 days). Only those
 *     facts are kept there; who changed it, the turn, the request, the command, edited are worked out here each time,
 *     so a reading by a newer rule answers by it for old lines too. An index of schema 21 or 22 carries its rows
 *     into tree.db before it is built again (openStore): from 22 on every reading writes tree.db first, so a later
 *     index holds nothing tree.db lacks;
 *   - sessions.snapshots: how many snapshots the session had when it was read (null: none, the hooks took none);
 *   - tasks: the pieces of work sessions are grouped into (tasks.mjs);
 *   - usage: the tokens its model calls spent (lib/usage.mjs, as the site counts them), per hour and model: the app's
 *     statistics (serve-storage.mjs). cache_write_5m and cache_write_1h are the part of cache_write the agent gave a
 *     lifetime; above is the model's long-context threshold in the price table the counting had (null: none), split
 *     whether the calls past it were told apart (1: the long_* counts are those calls', a part of the others; 0: the
 *     agent's file gives no calls, Hermes's totals, or there was no threshold). A session counted at another threshold
 *     than the table's now is counted again from its file at the next run of everything (index.mjs, recountUsage).
 *     subagent 1: the calls of its Claude Code subagents (lib/subagents.mjs), rows of their own beside the session's;
 *     sessions.sub_bytes, the size of their transcripts when read (with subagents, their number): a session whose file
 *     changed within a day is read again when they grew, its subagents still at work;

 *   - which session started which (children.mjs). What a session's own file says, kept on it as read: launcher (the
 *     session its file names as the one that ran it: a Codex subagent's parent thread, the Claude Code session that ran
 *     it as a program, by its derived-from line or the scratchpad it ran in) and launcher_kind; spawned (1: its first message says another session started it,
 *     without saying which); subagents (how many subagent transcripts Claude Code keeps beside it: their work is in its
 *     turns, they are no sessions of the index); session_starts (the Claude app's ids, local_… and task_…, the results
 *     of its start_session and hand_off_to_session calls name, with the turn of each). app_sessions: the Claude app's
 *     records of its conversations (a conversation is local_…, its Claude Code sessions are its cli sessions; parent:
 *     the conversation that started it, task: the id the start was proposed under), ids and times only. From these,
 *     after every run that read something, the link (linkSessions): parent (the index's session that started this one,
 *     null when none did or it is not in the index), parent_kind (session | subagent | program; set with parent null
 *     when one started it but the index does not have it), parent_cursor (its turn that did), root (the top of its
 *     tree: itself when nothing in the index started it). app_sessions is a copy of the app's records, not of the
 *     sessions' files: kept through a rebuild in place and "Clear" (a record the app removed since keeps its link), not
 *     through a change of schema;
 *   - index_meta: the note that an update of the program changed the schema and emptied the index (upgradeOf), until a
 *     run of everything read it all again; the processes that open the index start that run (index.mjs, startUpgrade);
 *     and the note that the index has not read this computer's sessions through (unreadOf): made new, or emptied in
 *     place (clearIndex: the app's "Clear the index", a rebuild), until a run of everything read them all without a
 *     failure. Meanwhile what rests on no session being found (Blame's no_session, before_index, not_in_edits) cannot
 *     be told (serve-blame.mjs, not_read_yet); the same while sessions a run could not write wait to be read again
 *     (failed: their ids and kinds, runEnded), and after a run of everything whose note (reading) its end did not take
 *     away (indexStateOf);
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
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Raised when the schema or what words.mjs makes of a text changes: the index is then built again. 3: the agent's name for
 * a session goes through the privacy check, and the check's counts are kept. 4: the tokens a session spent (usage). 5:
 * the version an edit in the Claude app went back on is kept at the start of the session the edit began, marked rewound.
 * 6: who wrote a user turn (origin) and the lines the person pasted (pasted) are kept in its turns; a session's prompts
 * and messages from other sessions are counted, and its first_prompt is the viewer's title (first_from: what it is).
 * 7: the tokens in the site's counts of 28.11.2026 (lib/usage.mjs): the cache written for five minutes and for an hour,
 * and the calls past the model's long-context threshold, with the threshold they were told apart by.
 * 8: a Claude Code session read before the one it continues is read again once that one is read, though it was read with
 * another predecessor (before, only one read with none was): what it copied, its turns and its tokens, is that one's.
 * 9: which session started which (children.mjs): what each session's file says of it (launcher, spawned, session_starts,
 * subagents), the Claude app's records of its conversations (app_sessions), and the link made of them (parent, root).
 * 10: lib/turns.mjs of 28.11.2026: a stop ("[Request interrupted by user]") is a turn of its own, never merged with the
 * prompt beside it, and a session of one turn (a prompt never answered) keeps it (transcriptTurns {fewest: 1}). The
 * words' index keeps "_" inside a word (tokenchars): tool_use_id is one word, as words.mjs makes it, its parts beside it;
 * before, the tokenizer cut it, and the search for it found "tool-use-id" and {"type":"tool_use","id":…} too. The
 * note of an update (index_meta), read again by a run of everything. A Claude Code session's subagents' tokens are its
 * own (usage.subagent), and their transcripts' size tells whether it changed (sub_bytes).
 * 11: a Claude Code session's subagents' conversations (subagents), read as the plugin sends them (lib/slim.mjs,
 * SUBAGENTS), searched (passages.agent) and their edits among its changes (changes.agent); an Agent call's turn names
 * the subagent it started (sub), a Workflow call's result its run (run).
 * 12: a Claude Code session the Claude app went on with after compacting the conversation is read as the continuation
 * of the one the app ran before it (app_sessions): its copies of that one's last lines start nowhere near that one's
 * first line, so the family by first line missed it, and their tokens, prompts and passages were counted twice (on the
 * owner's machine 30 conversations, 1.69 billion tokens).
 * 13: lib/slim.mjs of 29.11.2026: a subagent's edits are taken from its calls' input (its transcripts never hold the
 * tool's result object), marked basis "call", with before "unknown" for a file written over and unconfirmed when the
 * answer did not say it applied; kept on its turns and among the session's changes (changes.basis, before,
 * unconfirmed). Before, a subagent's edit was no change at all.
 * 14: lib/turns.mjs of 29.11.2026: only an Agent or Task call (or its result) carries sub, and only the Workflow call
 * that began a run carries run (before, a result naming a subagent was paired with another call, and the later calls
 * about a run named it too): where a subagent stands (subagents.cursor) follows; and a head says when its report came
 * (report_at, beside report_cursor).
 * 15: lib/slim.mjs and lib/turns.mjs of 29.11.2026: a fork (agentType fork) is kept without the copy of its parent's
 * conversation it began with (fork {call, copied} on its head; its turns, passages and tokens its own); a head says
 * how many turns the renderer counts (turn_count) and whether no call starts it (unplaced, by unplacedSubagents: then
 * its cursor is null, not its top subagent's call).
 * 16: lib/slim.mjs of 29.11.2026: the agents of an older workflow run, whose files name none of them, are labelled
 * "<the first line of the task> · #k" where their names would be alike (nameRunAgents), and a run's id is on the first
 * answer of the session that gives it only (the call that began it, or resumed it where it did not begin): its block
 * stands there (unplacedSubagents, subagents.cursor), and the later calls about it name nothing.
 * 17: lib/turns.mjs of 29.11.2026: where a block stands (spawnedIn) is found by the kind of call an answer names, not
 * by the order of the answers: a call left without an answer no longer shifts the pairs (on the owner's machine a run
 * fell among those no call starts so): subagents.cursor and unplaced follow.
 * 18: lib/slim.mjs of 29.11.2026: a stopped subagent's head says when (stopped: the TaskStop call's time, or the
 * notification's), and the index adds in which of the person's prompts (stopped.prompt); a fork's model is its own
 * (from its answers, not "inherit") and its task is without the <fork-boilerplate> wrapping.
 * 19: a subagent's head says how many of the files it changed are outside the project over its whole conversation
 * (files_outside, the renderer's count of a whole one), for a view that reads it in parts. Not in the file sent to the
 * site.
 * 20: a change of a file says how many lines it added and removed (changes.additions, deletions: the counts of its
 * diff, Turn.change), for the files agents changed lately and those of a session (serve: changes.recent,
 * sessions.files) without reading every session's turns; and lib/turns.mjs of 29.11.2026: a call whose answer has no
 * text (ToolSearch's, links alone) carries no_output among its flags, so the answers after it are not drawn under it.
 * 21: what the plugin's git snapshots saw change between a session's turns (tree_changes; changes with basis
 * "snapshot": the agent's work no edit of its shows, by a command), and how many snapshots a session had
 * (sessions.snapshots); a Cursor session's folder, from its hooks' notes or its transcripts' folder, so its edits are
 * in its project (index.mjs, readSession).
 * 22: what the snapshots saw is the agent's by a command only when the command writes the file by its text
 * (tree_changes.writes: writes | names | unknown, changes.mjs commandWrites; command_agent, a subagent's command):
 * changes with basis snapshot only for those; a subagent's turns count as the agent at work. tree_changes made from
 * tree.db, the snapshots' facts kept apart from the index (tree-store.mjs), into which an older index's rows are carried.
 * 23: a change of a file is placed in the repository its file is in (lib/places.mjs): its path from that repository's
 * root (value), the repository's project (changes.project; a worktree's is its repository's) and root folder as the
 * session spelt it (changes.dir). A repository inside the session's folder (a project of several repositories, a
 * worktree under .claude/worktrees) and one outside it are no longer the session's folder's or left out: Blame, the
 * files changed lately and a session's files find them by the file's own repository and place on the disk. What the
 * snapshots saw is kept by its path from the repository's root too (tree_changes.path, from tree_changes.dir).
 * 24 (1.12.2026; one rebuild for all of these, before the local index is out): the files a session changed outside its
 * folders, counted at its reading (sessions.files_outside: sessions.list's count is the head's, without its turns); the
 * name a list gives it from the person's prompts, the next prompt's when the first says nothing (sessions.prompt_title,
 * titles.mjs); its tokens by the quarter hour, not the hour (usage.hour holds the quarter's start: the days of every
 * time zone, +5:30 and +5:45 too, are whole quarters). To come with the site's sync, in the same rebuild: the ids of
 * calls and results in the turns, and the tokens of fast mode apart.
 * 25: lib/turns.mjs of 5.12.2026: what the apps write in the person's name is no longer their words: a button of the
 * Claude app ("Try again", "Commit…", a preview server that did not start) is a turn of the app's (origin app, name
 * button: no prompt, no request), the answer a message replies to is among its pasted lines, and Codex Desktop's frame
 * is out of the text (the request alone); a session's prompts, its titles, the passages and the person's words the
 * memory reads follow. A Claude Code session another one ran as a program is under it (launcher from its derived-from
 * line, children.mjs ranBy).
 * 26: lib/turns.mjs of 6.12.2026: a Codex shell call's answer that older rollouts keep as JSON ({"output", "metadata"})
 * is what the command printed, not that JSON (shellAnswer): the passages and search's excerpts no longer show the
 * wrapper, and a command that failed there is a tool_error.
 */
export const SCHEMA = 26;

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
    home_paths integer not null default 0,
    launcher text,
    launcher_kind text,
    spawned integer not null default 0,
    subagents integer not null default 0,
    sub_bytes integer not null default 0,
    sub_stats text,
    parent text,
    parent_kind text,
    parent_cursor integer,
    root text,
    snapshots integer,
    files_outside integer not null default 0,
    prompt_title text
);
create index if not exists sessions_project on sessions(project, started_at);
create index if not exists sessions_task on sessions(task);
create index if not exists sessions_first_uuid on sessions(first_uuid);
create index if not exists sessions_parent on sessions(parent);
create index if not exists sessions_root on sessions(root);
create table if not exists session_starts (
    session text not null references sessions(id) on delete cascade,
    ref text not null,
    cursor integer
);
create index if not exists session_starts_ref on session_starts(ref);
create index if not exists session_starts_session on session_starts(session);
create table if not exists app_sessions (
    id text primary key,
    sessions text not null,
    parent text,
    task text,
    created_at integer,
    read_at integer not null
);
create table if not exists session_uuids (
    session text primary key references sessions(id) on delete cascade,
    data blob not null
);
create table if not exists turns (
    session text primary key references sessions(id) on delete cascade,
    data blob not null
);
create table if not exists subagents (
    session text not null references sessions(id) on delete cascade,
    id text not null,
    kind text not null,
    position integer not null,
    cursor integer,
    head text not null,
    turns integer not null default 0,
    data blob,
    primary key (session, kind, id)
);
create table if not exists passages (
    id integer primary key,
    session text not null references sessions(id) on delete cascade,
    position integer not null,
    offsets text not null,
    agent text
);
create index if not exists passages_session on passages(session, position);
create virtual table if not exists passage_words using fts5(stems, content = '', contentless_delete = 1, tokenize = "unicode61 remove_diacritics 2 tokenchars '_'");
create virtual table if not exists title_words using fts5(stems, content = '', contentless_delete = 1, tokenize = "unicode61 remove_diacritics 2 tokenchars '_'");
create table if not exists changes (
    id integer primary key,
    session text not null references sessions(id) on delete cascade,
    kind text not null,
    value text not null,
    project text,
    dir text,
    op text,
    own integer not null default 0,
    cursor integer,
    request_cursor integer,
    request text,
    turn_at integer,
    agent text,
    basis text,
    before text,
    unconfirmed integer not null default 0,
    additions integer,
    deletions integer
);
create index if not exists changes_value on changes(kind, value);
create index if not exists changes_project on changes(project, kind, value);
create index if not exists changes_session on changes(session);
create table if not exists tree_changes (
    id integer primary key,
    session text not null references sessions(id) on delete cascade,
    seq integer not null,
    path text not null,
    dir text,
    op text,
    by text not null,
    cursor integer,
    request_cursor integer,
    request text,
    from_at integer,
    at integer,
    additions integer,
    deletions integer,
    edited integer not null default 0,
    command integer,
    command_agent text,
    writes text,
    truncated integer not null default 0,
    withheld text,
    data blob
);
create index if not exists tree_changes_path on tree_changes(path);
create index if not exists tree_changes_session on tree_changes(session);
create table if not exists usage (
    session text not null references sessions(id) on delete cascade,
    hour integer not null,
    model text not null,
    input integer not null default 0,
    output integer not null default 0,
    cache_read integer not null default 0,
    cache_write integer not null default 0,
    cache_write_5m integer not null default 0,
    cache_write_1h integer not null default 0,
    above integer,
    split integer not null default 0,
    long_input integer not null default 0,
    long_output integer not null default 0,
    long_cache_read integer not null default 0,
    long_cache_write integer not null default 0,
    long_cache_write_5m integer not null default 0,
    long_cache_write_1h integer not null default 0,
    fast_input integer not null default 0,
    fast_output integer not null default 0,
    fast_cache_read integer not null default 0,
    fast_cache_write integer not null default 0,
    fast_cache_write_5m integer not null default 0,
    fast_cache_write_1h integer not null default 0,
    speed integer not null default 0,
    subagent integer not null default 0
);
create index if not exists usage_model on usage(model, above, split);
create index if not exists usage_hour on usage(hour);
create index if not exists usage_session on usage(session);
create table if not exists session_links (
    session text primary key,
    client text,
    task text not null,
    continues text,
    at integer not null
);
create table if not exists index_meta (
    key text primary key,
    value text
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
 * A store of this computer (local.db, tree.db) written by a newer version of KeepPlain than this one: what it holds is
 * that version's, and this one neither empties it nor writes into it (changed 30.11.2026: it emptied it, and the newer
 * one emptied it back, the two taking turns: the app and the agents' plugin are updated apart). {code: "newer_store",
 * store, schema (the file's), reads (this program's)}; serve answers it -32008.
 */
export class NewerStore extends Error {
    constructor(store, schema, reads) {
        super(`${store} was written by a newer version of KeepPlain (its schema ${schema}; this one reads ${reads}): update KeepPlain to use it.`);
        Object.assign(this, { code: 'newer_store', store, schema, reads });
    }
}

/**
 * Indexes for speed alone, which an index of this schema may lack (made after it was built; the schema is the same, and
 * an older program reads it as it was). changes_files: the different files a session changed (by folder and path), for a
 * page of sessions.list (files_changed) read from the index alone, 60 ms a page without it.
 */
const SPEED_INDEXES = {
    changes_files: 'create index if not exists changes_files on changes(session, kind, dir, value)',
};

/**
 * Makes the indexes for speed $db lacks (SPEED_INDEXES), when the base is free: true once they are there. Another
 * process writing (an index run holds the base for minutes) is not waited for: false, and the next opening or request
 * tries again. Each on its own: a busy statement among others in one exec was passed over without an error (Bun), so the
 * index never came and nothing said so.
 */
export function speedIndexes(db) {
    const have = new Set(db.query("select name from sqlite_master where type = 'index'").all().map((r) => r.name));
    const missing = Object.keys(SPEED_INDEXES).filter((name) => !have.has(name));
    if (!missing.length) return true;
    const wait = Object.values(db.query('pragma busy_timeout').get())[0];
    db.exec('pragma busy_timeout = 0');
    try {
        for (const name of missing) db.run(SPEED_INDEXES[name]);
        return true;
    } catch (e) {
        // Busy, or no room on the disk for it: the index works without, slower; tried again later.
        if (failureKind(e) !== 'other') return false;
        throw e;
    } finally {
        db.exec(`pragma busy_timeout = ${Number(wait) || 0}`);
    }
}

/** A store's schema (pragma user_version) read without writing: null when there is no such file or it is not one. */
export async function schemaOf(file) {
    if (!existsSync(file)) return null;
    const { Database } = await import('bun:sqlite');
    let db;
    try {
        db = new Database(file, { readonly: true });
        return db.query('pragma user_version').get().user_version;
    } catch {
        return null;
    } finally {
        db?.close();
    }
}

/** The index held by $db became a newer version's (an update of KeepPlain ran meanwhile): NewerStore, else nothing. */
export function stillOurs(db) {
    const version = db.query('pragma user_version').get().user_version;
    if (version > SCHEMA) throw new NewerStore('local.db', version, SCHEMA);
}

/**
 * Opens (and makes, or rebuilds when its schema is older) the index at $file. {db, rebuilt}. With $readonly, only an
 * existing index of this schema; null otherwise. An index of a newer schema: NewerStore, nothing written.
 */
export async function openStore(file, { readonly = false } = {}) {
    const { Database } = await import('bun:sqlite');
    if (readonly) {
        let db;
        try {
            db = new Database(file, { readonly: true });
            db.exec('pragma busy_timeout = 5000');
        } catch {
            return null;
        }
        const version = db.query('pragma user_version').get().user_version;
        if (version === SCHEMA) return { db, rebuilt: false };
        db.close();
        if (version > SCHEMA) throw new NewerStore('local.db', version, SCHEMA);
        return null;
    }
    // A newer version's: not opened for writing at all (setting the journal, the tables of this schema).
    const seen = await schemaOf(file);
    if (seen !== null && seen > SCHEMA) throw new NewerStore('local.db', seen, SCHEMA);
    mkdirSync(dirname(file), { recursive: true });
    const db = new Database(file, { create: true });
    // The wait first: setting the journal takes a lock, and another process opening or writing the index at that moment
    // (a hook, `serve`, a run that is closing) made it fail at once (SQLITE_BUSY) instead of waiting.
    db.exec('pragma busy_timeout = 5000; pragma journal_mode = wal; pragma synchronous = normal; pragma foreign_keys = on;');
    const version = db.query('pragma user_version').get().user_version;
    let rebuilt = false;
    if (version > SCHEMA) {
        db.close();
        throw new NewerStore('local.db', version, SCHEMA);
    }
    if (version !== SCHEMA) {
        // What the git snapshots saw, which an index of schema 21 or 22 kept in its tree_changes: into the store that
        // outlives the index (tree-store.mjs) before this one is emptied. The snapshots of many of those sessions are
        // gone, and this was their one copy. Not from another program's newer index: its tables are not known here, and
        // it wrote the store itself.
        if (version >= 21 && version <= 22) {
            const { carryTree, openTree } = await import('./tree-store.mjs');
            const tree = await openTree(dirname(file));
            try {
                carryTree(db, tree);
            } finally {
                tree.close();
            }
        }
        // Older index: dropped and built again from the sessions' files. The agents' links are in no file of theirs:
        // carried over. Begun as a writer, and the schema read again under the write lock: another process may have
        // made it this one's meanwhile (nothing to do), or a newer one's (not touched).
        let done = false;
        try {
            db.transaction(() => {
                const now = db.query('pragma user_version').get().user_version;
                if (now === SCHEMA) return;
                if (now > SCHEMA) throw new NewerStore('local.db', now, SCHEMA);
                done = true;
                const links = keptLinks(db);
                const before = version !== 0 ? sessionCount(db) : 0;
                drop(db, [...BUILT, 'session_links', 'app_sessions', 'index_meta']);
                db.exec(TABLES);
                const insert = db.query('insert or ignore into session_links (session, client, task, continues, at) values (?, ?, ?, ?, ?)');
                for (const l of links) insert.run(l.session, l.client ?? null, l.task, l.continues ?? null, l.at ?? 0);
                // An index of another schema (an update of the program): what it held is to be read again, all of it. Noted
                // until a run of everything ends (upgradeOf): the process that opened it starts that run (index.mjs,
                // startUpgrade), and the app is told the index is rebuilt after an update meanwhile.
                if (version !== 0) {
                    const note = db.query('insert into index_meta (key, value) values (?, ?)');
                    note.run('upgrade', JSON.stringify({ from: version, to: SCHEMA, at: Date.now(), sessions_before: before }));
                }
                db.exec(`pragma user_version = ${SCHEMA}`);
                // A new index has read nothing yet.
                if (version === 0) unread(db, 'new');
            }).immediate();
        } catch (e) {
            db.close();
            throw e;
        }
        rebuilt = done && version !== 0;
        if (!done) db.exec(TABLES);
    } else {
        db.exec(TABLES);
    }
    speedIndexes(db);

    return { db, rebuilt };
}

/** Notes that the index has not read the sessions through ($why: new, cleared, rebuild): unreadOf, until readThrough. */
function unread(db, why) {
    db.query("insert or replace into index_meta (key, value) values ('unread', ?)").run(JSON.stringify({ why, at: Date.now() }));
}

/** Whether the index has not read this computer's sessions through: {why, at}, or null when it has. */
export function unreadOf(db) {
    try {
        const row = db.query("select value from index_meta where key = 'unread'").get();
        return row ? JSON.parse(row.value) : null;
    } catch {
        return null;
    }
}

/** A run of everything read every session, none failing: the note goes. */
export const readThrough = (db) => db.query("delete from index_meta where key = 'unread'").run();

/**
 * What kind of failure $e is, for the person to be told what to do rather than an error's text: disk_full (SQLite's
 * "database or disk is full", a file the disk had no room for), locked (another process held the database longer
 * than it waited), other.
 */
export function failureKind(e) {
    const code = String(e?.code ?? '');
    const text = String(e?.message ?? e ?? '');
    if (code === 'SQLITE_FULL' || code === 'ENOSPC' || /database or disk is full|no space left|not enough space on the disk/i.test(text)) return 'disk_full';
    if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED' || /database is locked|database table is locked/i.test(text)) return 'locked';

    return 'other';
}

/** Counts by kind: {disk_full, locked, other}, of a Map or an object of id → kind. */
export function kindsOf(byId) {
    const kinds = { disk_full: 0, locked: 0, other: 0 };
    for (const kind of byId instanceof Map ? byId.values() : Object.values(byId ?? {})) kinds[kind in kinds ? kind : 'other']++;

    return kinds;
}

const metaOf = (db, key) => {
    try {
        const row = db.query('select value from index_meta where key = ?').get(key);
        return row ? JSON.parse(row.value) : null;
    } catch {
        return null;
    }
};

/**
 * Notes that a run of everything goes ($pid): taken away at its end (runEnded). One whose process is gone with the
 * note still there did not get to its end (stopped, or its end could not be written: a full disk), so what it was to
 * read is not known to be read (indexStateOf, stopped). Not for a hook's run of its one session.
 */
export function runStarted(db, pid) {
    db.query("insert or replace into index_meta (key, value) values ('reading', ?)").run(JSON.stringify({ pid, at: Date.now() }));
}

/**
 * The end of a run: the sessions it could not write ($failed, id → kind) noted, those it wrote ($read) taken off the
 * note, and the note of a run of everything going taken away ($whole: a run of everything to its end, whose failures
 * are then all there are). A full disk may not take the note with every id: then it is kept by its counts alone
 * (ids null), taken away by a run of everything that writes every session. Whether the note was written.
 */
export function runEnded(db, { failed, read = [], whole = false, ran = null }) {
    const before = metaOf(db, 'failed');
    // A hook's run of its one session, with nothing failed before or now: nothing to note.
    if (!whole && !before && !failed.size) return true;
    const ids = whole || !before ? {} : before.ids ? { ...before.ids } : null;
    if (ids) for (const id of read) delete ids[id];
    for (const [id, kind] of failed) if (ids) ids[id] = kind;
    // Counts without the ids (a note kept by its counts alone): a hook's failure adds to them; nothing takes from them
    // but a run of everything.
    const kinds = ids ? kindsOf(ids) : kindsOf(failed);
    if (!ids) for (const [kind, n] of Object.entries(before?.kinds ?? {})) kinds[kind] = (kinds[kind] ?? 0) + n;
    const none = Object.values(kinds).every((n) => !n);
    const write = (note) =>
        db.transaction(() => {
            if (whole) db.query("delete from index_meta where key = 'reading'").run();
            if (ran) db.query("insert or replace into index_meta (key, value) values ('ran', ?)").run(JSON.stringify(ran));
            if (none) db.query("delete from index_meta where key = 'failed'").run();
            else db.query("insert or replace into index_meta (key, value) values ('failed', ?)").run(JSON.stringify(note));
        })();
    try {
        write({ at: Date.now(), kinds, ids });
        return true;
    } catch {
        // No room for every id (the disk is full): the counts alone, a few bytes in the page the note was in.
    }
    try {
        write({ at: Date.now(), kinds, ids: null });
        return true;
    } catch {
        return false;
    }
}

/**
 * The end of the run of everything of process $pid as it noted it in the index (runEnded, ran: its state at its end),
 * or null: what the app is told when the run's state file could not be written (serve-index.mjs).
 */
export function ranOf(db, pid) {
    const ran = metaOf(db, 'ran');

    return ran && pid && ran.pid === pid ? ran : null;
}

/**
 * Whether the index holds this computer's sessions through (IndexState in serve.mjs): {complete, why, sessions,
 * failed}. Not complete while it has not read them since it was made (new), emptied in place (cleared: the app's
 * "Clear the index"; rebuild), emptied by an update of the program (upgrade), until a run of everything read them all;
 * while sessions a run could not write wait to be read again (failed: {sessions, disk_full, locked, other}), until a
 * run reads them; or after a run of everything that did not get to its end (stopped: its process gone with its note
 * there). $alive: whether a process is (index.mjs).
 */
export function indexStateOf(db, alive) {
    const unread = metaOf(db, 'unread');
    const note = metaOf(db, 'failed');
    const reading = metaOf(db, 'reading');
    const failed = note ? { sessions: Object.values(note.kinds ?? {}).reduce((n, k) => n + k, 0), ...kindsOf({}), ...note.kinds } : null;
    const stopped = Boolean(reading && !(reading.pid && alive(reading.pid)));
    const why = unread ? unread.why ?? 'cleared' : metaOf(db, 'upgrade') ? 'upgrade' : failed?.sessions ? 'failed' : stopped ? 'stopped' : null;

    return { complete: why === null, why, sessions: db.query('select count(*) as n from sessions').get().n, failed: failed?.sessions ? failed : null };
}

/** How many sessions an index of any schema holds (0 when it has no such table). */
function sessionCount(db) {
    try {
        return db.query('select count(*) as n from sessions').get().n;
    } catch {
        return 0;
    }
}

/**
 * Whether the index waits to be read again after an update changed its schema: {from, to, at, sessions_before} (the
 * schema it had, this one, when it was emptied, how many sessions it held then), or null. With a file's path: also an
 * index no process of this program opened yet (its schema is another; from is that one, at null), read without opening
 * it for writing.
 */
export async function upgradeOf(dbOrFile) {
    if (typeof dbOrFile !== 'string') return upgradeNote(dbOrFile);
    const { Database } = await import('bun:sqlite');
    let db;
    try {
        db = new Database(dbOrFile, { readonly: true });
        const version = db.query('pragma user_version').get().user_version;
        // A newer version's index is not this one's to read again.
        if (version !== SCHEMA) return version === 0 || version > SCHEMA ? null : { from: version, to: SCHEMA, at: null, sessions_before: sessionCount(db) };
        return upgradeNote(db);
    } catch {
        return null;
    } finally {
        db?.close();
    }
}

function upgradeNote(db) {
    try {
        const row = db.query("select value from index_meta where key = 'upgrade'").get();
        return row ? JSON.parse(row.value) : null;
    } catch {
        return null;
    }
}

/** The index read again after its update: the note goes (a run of everything that ended, index.mjs). */
export const upgraded = (db) => db.query("delete from index_meta where key = 'upgrade'").run();

/** What the index builds from the sessions' files: everything but the agents' links. */
const BUILT = ['usage', 'tree_changes', 'turns', 'subagents', 'session_uuids', 'session_starts', 'passages', 'changes', 'sessions', 'tasks', 'passage_words', 'title_words'];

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
export function clearIndex(db, why = 'cleared') {
    db.transaction(() => {
        drop(db, BUILT);
        db.exec(TABLES);
        // Whole, as a new one is: made under this lock, not after the VACUUM that follows a clear (it grew the file then).
        speedIndexes(db);
        unread(db, why);
    }).immediate();
}

/** A session's turns as kept: zstd of their JSON. */
export const packTurns = (turns) => Bun.zstdCompressSync(Buffer.from(JSON.stringify(turns), 'utf8'), { level: 6 });
export const unpackTurns = (data) => JSON.parse(Buffer.from(Bun.zstdDecompressSync(data)).toString('utf8'));

/** Any JSON kept beside a session (session_uuids): zstd of it. */
export const packJson = packTurns;
export const unpackJson = unpackTurns;
