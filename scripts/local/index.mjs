/**
 * Builds the local index (store.mjs) from the agents' session files on this computer: what the site does with a session
 * it receives (slimming, the privacy check, turns, passages, changes), here, for every session, with nothing sent.
 *
 * A session is read again only when its file changed (its time or size), newest first, so a first run over months of
 * sessions shows the recent ones early and a run after that costs little. One indexer at a time (a lock file); a run
 * stopped half way goes on where it stopped, the sessions done being done. What a run is doing is kept in
 * index-state.json beside the index, for `keepplain index status` and the app.
 *
 * What goes in, as the site's WorkMemory::rebuild has it: a session's own turns, cleaned, in passages of about 3000
 * characters. Not what the session did not write: a fork's or a rewound conversation's lines copied from another
 * session, and the summary a compacted conversation starts with (it holds nearly every word of the one before, and
 * made such sessions come first for any query in L0).
 */
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createZstdDecompress } from 'node:zlib';
import { projectOf } from '../lib/git.mjs';
import { privacyScan } from '../lib/privacy-settings.mjs';
import { extractTaskKeys } from '../lib/grouping.mjs';
import { readUuids } from '../lib/continuation.mjs';
import { rolloutFiles, transcriptFile, transcriptStream } from '../lib/session.mjs';
import { allSessions, sessionCwd } from '../lib/sessions.mjs';
import { readSidecar } from '../lib/sidecar.mjs';
import { slimLine } from '../lib/slim.mjs';
import { transcriptTurns } from '../lib/turns.mjs';
import { keepCutoff, keepDays } from './cli.mjs';
import { changesOf } from './changes.mjs';
import { clearIndex, dbPath, openStore, packJson, packTurns, unpackJson, unpackTurns } from './store.mjs';
import { groupTasks, taskChoices } from './tasks.mjs';
import { HourlyUsage } from './usage-hours.mjs';
import { isRequest, sessionTitle, transcriptStats } from './viewer.mjs';
import { indexText } from './words.mjs';

/** WorkMemory::CHUNK and TURN_CHARS. */
const PASSAGE = 3000;
const TURN_CHARS = 16000;

/** A passage's id: its session's rowid and its place in it. sessionOfPassage gives the rowid back. */
export const PER_SESSION = 1_000_000;
export const passageId = (rowid, position) => rowid * PER_SESSION + position;
export const sessionOfPassage = (id) => Math.floor(id / PER_SESSION);

/** Sessions of the last ten years: all of them, short of the keeping time the person sets (cli.mjs, keepDays). */
const ALL_DAYS = 3650;

/** A lock older than this whose holder does not answer is taken over. */
const STALE_LOCK_MS = 10 * 60_000;

/** The state is written every this many sessions, or sooner when a second has gone by: the app shows it as progress. */
const STATE_EVERY = 25;
const STATE_MS = 1000;

const lockFile = (home) => join(home, 'local.lock');
const stateFile = (home) => join(home, 'index-state.json');

/** What the last or the running indexer said: {status, done, total, indexed, failed, started_at, finished_at, ...}. */
export function indexState(home) {
    try {
        return JSON.parse(readFileSync(stateFile(home), 'utf8'));
    } catch {
        return null;
    }
}

function writeState(home, state) {
    try {
        writeFileSync(stateFile(home), JSON.stringify(state));
    } catch {
        // A state that is not written only leaves the app without progress.
    }
}

/** Takes the indexer's lock: true, or false when another live indexer holds it. */
export function takeLock(home, now = Date.now()) {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const fd = openSync(lockFile(home), 'wx', 0o600);
            writeSync(fd, JSON.stringify({ pid: process.pid, at: now }));
            closeSync(fd);
            return true;
        } catch {
            let held = null;
            try {
                held = JSON.parse(readFileSync(lockFile(home), 'utf8'));
            } catch {
                // unreadable: as good as stale
            }
            if (held && now - held.at < STALE_LOCK_MS && alive(held.pid)) return false;
            rmSync(lockFile(home), { force: true });
        }
    }

    return false;
}

export const releaseLock = (home) => rmSync(lockFile(home), { force: true });

export function alive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e?.code === 'EPERM';
    }
}

/**
 * Indexes every session that changed since it was last read. {indexed, unchanged, failed, total, ms}, or
 * {busy: true} when another indexer runs. $sessions, [{agent, id, path}], reads those only (a hook's own session) instead of
 * listing every agent's. $rebuild empties the index first (clearIndex) and reads every session again. $wait: how long to
 * wait for another indexer's lock before giving up (a hook's run of one session takes about a second).
 */
export async function indexAll({ home, env = process.env, now = Date.now(), sessions = null, limit = Infinity, onSession = null, rebuild = false, wait = 0 } = {}) {
    mkdirSync(home, { recursive: true });
    for (let taken = takeLock(home, now), until = Date.now() + wait; !taken; taken = takeLock(home)) {
        if (Date.now() >= until) return { busy: true };
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const started = Date.now();
    let db;
    try {
        ({ db } = await openStore(dbPath(home)));
    } catch (e) {
        releaseLock(home);
        throw e;
    }
    const counts = { indexed: 0, unchanged: 0, failed: 0, total: 0, removed: 0 };
    // The memory (memory.db), when it is there: the indexer checks the records' source quotes against the sessions it
    // reads (memory-records.mjs, verifyCitations), and the grouping keeps the person's answers on doubtful tasks
    // (tasks.mjs). It is a file of its own; a session never read into it is left alone.
    const memory = await openMemoryIfAny(home);
    const scope = sessions ? 'sessions' : 'all';
    // The keeping time the person set (cli.mjs, keepDays): what is older goes first, and is not read again.
    const cutoff = keepCutoff(home, now);
    try {
        if (rebuild) clearIndex(db);
        if (cutoff !== null) counts.removed = pruneIndex(db, cutoff);
        const known = new Map(db.query('select id, source_mtime, source_size from sessions').all().map((r) => [r.id, r]));
        const state = { status: 'running', pid: process.pid, scope, rebuild, started_at: started, total: 0, done: 0, indexed: 0, failed: 0, removed: counts.removed };
        // Listing every agent's sessions takes seconds: the app is told the run has begun before.
        writeState(home, { ...state, status: 'listing' });
        let listed = (sessions ?? allSessions({ env, now, days: ALL_DAYS })).filter((s) => kept(s, cutoff)).slice(0, limit);
        // The first build goes from the oldest: a continued Claude Code conversation is then always read after the one it
        // copies, whose lines it leaves out (readSession). Later runs, newest first: that one was read long ago.
        if (!known.size) listed = [...listed].sort((a, b) => a.mtimeMs - b.mtimeMs);
        counts.total = listed.length;
        const titles = codexTitles(env);
        const projects = new Map();
        state.total = listed.length;
        writeState(home, state);
        let written = Date.now();
        for (const s of listed) {
            const stat = statSync(s.path, { throwIfNoEntry: false });
            const before = known.get(s.id);
            if (!stat || (before && before.source_mtime === Math.floor(stat.mtimeMs) && before.source_size === stat.size)) {
                counts.unchanged++;
            } else {
                try {
                    await indexSession(db, s, { stat, titles, projects, memory });
                    counts.indexed++;
                } catch (e) {
                    counts.failed++;
                    state.last_error = `${s.agent} ${s.id}: ${e?.message ?? e}`;
                }
            }
            state.done++;
            state.indexed = counts.indexed;
            state.failed = counts.failed;
            if (state.done % STATE_EVERY === 0 || Date.now() - written >= STATE_MS) {
                writeState(home, state);
                written = Date.now();
            }
            onSession?.(s, state);
        }
        if (memory) await bindQuotes(db, memory);
        // The tasks again, with the sessions just read: the grouping is cheap and only now has all of them.
        if (counts.indexed || counts.removed || rebuild) groupTasks(db, undefined, { choices: taskChoices(memory) });
        // Sessions taken out for their age: their space given back.
        if (counts.removed) compact(db);
        writeState(home, { ...state, status: 'done', finished_at: Date.now() });
    } catch (e) {
        writeState(home, { status: 'failed', pid: process.pid, scope, rebuild, started_at: started, error: String(e?.message ?? e), finished_at: Date.now() });
        throw e;
    } finally {
        db.close();
        memory?.close();
        releaseLock(home);
    }

    return { ...counts, ms: Date.now() - started };
}

/**
 * Whether session $s (with its file's mtimeMs, or its path) is within the keeping time ($cutoff, null for everything):
 * a session is as old as its file's last change, the same time the index keeps as source_mtime and pruneIndex goes by,
 * so one that went for its age is not listed again until its agent writes to it again.
 */
function kept(s, cutoff) {
    if (cutoff === null) return true;
    const mtime = s.mtimeMs ?? statSync(s.path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

    return mtime >= cutoff;
}

/**
 * Takes out of the index the sessions older than $cutoff (their file last changed before it): the keeping time the
 * person set. Only the index's copy goes: the agents' files are left as they are, and the memory (memory.db) keeps its
 * records and their quotes, a file of its own. How many went; the caller groups the tasks again.
 */
export function pruneIndex(db, cutoff) {
    const old = db.query('select id from sessions where source_mtime < ?').all(cutoff).map((r) => r.id);
    for (let i = 0; i < old.length; i += 100) {
        db.transaction(() => {
            for (const id of old.slice(i, i + 100)) forget(db, id);
        }).immediate();
    }

    return old.length;
}

/**
 * Gives back the space sessions taken out of the index held. The words' index (FTS5, contentless) does not shrink when
 * rows go: it writes their deletion as more data. On the owner's machine taking out 362 of 2000 sessions grew the file
 * from 349 to 478 MB; merging the words' index and VACUUM brought it to 312 MB, in about 8 s. Run by the processes that
 * take sessions out for their age (an index run, `index prune`), never by `serve`, which answers the app. Best effort:
 * with another program writing, the space stays and is reused.
 */
export function compact(db) {
    try {
        db.exec("insert into passage_words(passage_words) values('optimize')");
        db.exec("insert into title_words(title_words) values('optimize')");
        db.exec('vacuum');
        db.query('pragma wal_checkpoint(truncate)').get();
        return true;
    } catch {
        return false;
    }
}

/**
 * `keepplain index prune`: the keeping time applied now, as an index run applies it (`serve` starts it when it starts
 * and when the person sets the time). {removed, keep_days, ms}, or {busy} when an index run holds the index (that run
 * applies it itself).
 */
export async function pruneOld({ home, now = Date.now(), wait = 0 } = {}) {
    const cutoff = keepCutoff(home, now);
    if (cutoff === null || !existsSync(dbPath(home))) return { removed: 0, keep_days: keepDays(home), ms: 0 };
    for (let taken = takeLock(home, now), until = Date.now() + wait; !taken; taken = takeLock(home)) {
        if (Date.now() >= until) return { busy: true };
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const t0 = Date.now();
    let db = null;
    let memory = null;
    try {
        ({ db } = await openStore(dbPath(home)));
        const removed = pruneIndex(db, cutoff);
        if (removed) {
            memory = await openMemoryIfAny(home);
            groupTasks(db, undefined, { choices: taskChoices(memory) });
            compact(db);
        }

        return { removed, keep_days: keepDays(home), ms: Date.now() - t0 };
    } finally {
        db?.close();
        memory?.close();
        releaseLock(home);
    }
}

/**
 * The records' source quotes whose turn is counted in another reading of their session than the one the index holds,
 * bound to its turns (memory-records.mjs, verifyCitations): quotes bound before readings were noted, a session read while
 * the memory could not be opened, one in the index whose quote no reading has checked yet. A session the index does not
 * hold (the keeping time took it out) keeps its quote as it is. How many sessions were bound again.
 */
async function bindQuotes(db, memory) {
    try {
        const readings = new Map();
        for (const r of memory.query("select session, turn_indexed_at as at from memory_evidence where kind = 'source' and quote is not null and session is not null and quote_state != 'not_found'").all()) {
            if (!readings.has(r.session)) readings.set(r.session, new Set());
            readings.get(r.session).add(r.at);
        }
        const { verifyCitations } = await import('./memory-records.mjs');
        let bound = 0;
        for (const [session, ats] of readings) {
            const at = db.query('select indexed_at from sessions where id = ?').get(session)?.indexed_at;
            if (at === undefined || (ats.size === 1 && ats.has(at))) continue;
            const row = db.query('select data from turns where session = ?').get(session);
            if (!row) continue;
            verifyCitations(memory, session, unpackTurns(row.data), { indexedAt: at });
            bound++;
        }

        return bound;
    } catch {
        // The memory is a file of its own: binding its quotes must not fail the index run.
        return 0;
    }
}

/** The memory store open for writing, when the file is there and Bun runs us; null otherwise. Citation checks need it. */
async function openMemoryIfAny(home) {
    if (!globalThis.Bun) return null;
    try {
        const { memoryPath, openMemory } = await import('./memory-store.mjs');
        return existsSync(memoryPath(home)) ? await openMemory(memoryPath(home)) : null;
    } catch {
        return null;
    }
}

/** Codex's own names for its threads, by id (~/.codex/session_index.jsonl). */
function codexTitles(env) {
    const titles = new Map();
    const home = env.CODEX_HOME || join(env.USERPROFILE || env.HOME || '', '.codex');
    try {
        for (const line of readFileSync(join(home, 'session_index.jsonl'), 'utf8').split('\n')) {
            try {
                const d = JSON.parse(line);
                if (typeof d?.id === 'string' && typeof d.thread_name === 'string' && d.thread_name.trim()) titles.set(d.id, d.thread_name.trim());
            } catch {
                // a line cut short
            }
        }
    } catch {
        // no Codex, or no names yet
    }

    return titles;
}

/**
 * Reads one session and puts it in the index in place of what was there. A Claude Code session read before the one it
 * continues (the first build met them out of order, or this one was read again) is read again after it ($follow), to
 * leave out what it copied and show the version an edit went back on.
 */
export async function indexSession(db, s, { stat = statSync(s.path), titles = new Map(), projects = new Map(), memory = null, follow = true } = {}) {
    const t0 = Date.now();
    const read = await readSession(s, { earlier: (first) => earlierOf(db, s.id, first) });
    // Codex's name for a thread is read from its own index, not the session's file: checked here, as the file's is there.
    const codexTitle = !read.title && s.agent === 'codex' ? titles.get(s.id) ?? null : null;
    const title = read.title ?? (codexTitle ? privacyScan().text(codexTitle) : null);
    const cwd = s.cwd ?? read.cwd;
    let project = null;
    if (cwd) {
        if (!projects.has(cwd)) projects.set(cwd, projectOf(cwd)?.key ?? null);
        project = projects.get(cwd);
    }
    const passages = passagesOf(read.turns);
    // The session's title as the viewer's head has it (viewer.mjs): its first prompt (a stop before it, "[Request
    // interrupted by user]", is none), else the first message another session sent it, else a scheduled task's name.
    const first = sessionTitle(read.turns);
    const firstPrompt = first?.text ?? null;
    const counted = transcriptStats(read.turns);
    // Its times, what it changed and what it asked are its own: the version an edit went back on (rewound) at its start
    // is the earlier session's, shown here only.
    const times = read.turns.filter((t) => !t.rewound).map((t) => t.at).filter((at) => typeof at === 'number');
    const changes = changesOf(read.turns);
    // What the grouping into tasks reads (TaskMatcher::signals): task numbers in the first requests (the person's, or
    // another session's that ran this one; not a subagent's report nor the app's event), files, branch, the commit it
    // started from, the agent's name for it.
    const prompts = read.turns.filter(isRequest).slice(0, 3).map((t) => String(t.text ?? '').slice(0, 2000));
    const signals = {
        keys: extractTaskKeys(prompts), files: [...new Set(changes.filter((c) => c.kind === 'file').map((c) => c.value))].slice(0, 200),
        branch: read.branch, head_start: read.headStart, title,
    };

    // This reading of the session: the records' quotes bound to its turns say which reading they are counted in.
    const indexedAt = Date.now();
    db.transaction(() => {
        forget(db, s.id);
        db.query('insert into sessions (id, agent, path, cwd, project, title, first_prompt, first_from, started_at, ended_at, turns, prompts, messages, source_mtime, source_size, indexed_at, index_ms, signals, continues, fork_of, first_uuid, redacted, home_paths) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(s.id, s.agent, s.path, cwd ?? null, project, title, firstPrompt?.slice(0, 2000) ?? null, first?.from ?? null, times.length ? Math.min(...times) : null, times.length ? Math.max(...times) : null, read.turns.length, counted.prompts, counted.messages,
                Math.floor(stat.mtimeMs), stat.size, indexedAt, indexedAt - t0, JSON.stringify(signals), read.continues, read.forkOf, read.uuids[0] ?? null, read.redacted ?? 0, read.homePaths ?? 0);
        if (read.uuids.length) db.query('insert into session_uuids (session, data) values (?, ?)').run(s.id, packJson(read.uuids));
        const rowid = db.query('select rowid from sessions where id = ?').get(s.id).rowid;
        db.query('insert into title_words (rowid, stems) values (?, ?)').run(rowid, indexText(`${title ?? ''}\n${firstPrompt?.slice(0, 500) ?? ''}`));
        db.query('insert into turns (session, data) values (?, ?)').run(s.id, packTurns(read.turns));
        // A passage's id names its session (passageId): a search finds the sessions of its words without a join.
        const passage = db.query('insert into passages (id, session, position, offsets) values (?, ?, ?, ?)');
        const words = db.query('insert into passage_words (rowid, stems) values (?, ?)');
        passages.slice(0, PER_SESSION).forEach((p, i) => {
            const id = passageId(rowid, i);
            passage.run(id, s.id, i, JSON.stringify(p.offsets));
            words.run(id, indexText(p.text));
        });
        const change = db.query('insert into changes (session, kind, value, op, own, cursor, request_cursor, request, turn_at) values (?,?,?,?,?,?,?,?,?)');
        for (const c of changes) change.run(s.id, c.kind, c.value, c.op ?? null, c.own ? 1 : 0, c.cursor ?? null, c.request_cursor ?? null, c.request ?? null, c.turn_at ?? null);
        const spent = db.query('insert into usage (session, hour, model, input, output, cache_read, cache_write) values (?,?,?,?,?,?,?)');
        for (const u of read.usage.rows(stat.mtimeMs)) spent.run(s.id, u.hour, u.model, u.input, u.output, u.cache_read, u.cache_write);
    })();
    // The records' source quotes from this session, now that its text is read, are checked against it (plan, section 3),
    // and those checked before are bound to the turns of this reading.
    if (memory) {
        try {
            const { verifyCitations } = await import('./memory-records.mjs');
            verifyCitations(memory, s.id, read.turns, { indexedAt });
        } catch {
            // The memory is a file of its own: a citation check that fails must not fail the indexing of the session.
        }
    }
    if (follow && s.agent === 'claude-code' && read.uuids.length) {
        const mine = new Set(read.uuids);
        const self = { list: read.uuids, times: read.stamps };
        const later = db.query("select s.id, s.agent, s.path, s.cwd, u.data from sessions s join session_uuids u on u.session = s.id where s.first_uuid = ? and s.id != ? and s.continues is null and s.agent = 'claude-code'").all(read.uuids[0], s.id);
        for (const other of later) {
            const shared = unpackJson(other.data).filter((u) => mine.has(u)).length;
            if (!shared) continue;
            const theirs = await uuidsOf(other.path);
            if (!theirs || shared >= theirs.list.length || !cameFirst(self, theirs)) continue;
            const at = statSync(other.path, { throwIfNoEntry: false });
            if (at) await indexSession(db, { agent: other.agent, id: other.id, path: other.path, cwd: other.cwd }, { stat: at, titles, projects, memory, follow: false });
        }
    }
}

/**
 * The sessions read before that begin with the same line, $first: a Claude Code conversation continued (--continue, the
 * app's resume) or forked starts with a copy of the one before, whose first line is that one's first line too. Each with
 * the ids of its lines. Newest first.
 */
function earlierOf(db, id, first) {
    if (!first) return [];

    return db.query('select s.id, s.path, u.data from sessions s join session_uuids u on u.session = s.id where s.first_uuid = ? and s.id != ? order by coalesce(s.ended_at, s.source_mtime) desc limit 20')
        .all(first, id).map((r) => ({ id: r.id, path: r.path, uuids: new Set(unpackJson(r.data)) }));
}

/** Takes a session out of the index: its rows and its words. */
export function forget(db, id) {
    const row = db.query('select rowid from sessions where id = ?').get(id);
    if (!row) return;
    for (const { id: passage } of db.query('select id from passages where session = ?').all(id)) db.query('delete from passage_words where rowid = ?').run(passage);
    db.query('delete from title_words where rowid = ?').run(row.rowid);
    db.query('delete from sessions where id = ?').run(id);
}

/**
 * A session's turns as the site reads them, from its file: slimmed line by line (lib/slim.mjs), checked for secrets
 * (lib/privacy-settings.mjs, with the person's own words to hide), turned into turns (lib/turns.mjs). {turns, title,
 * cwd}: the name the agent gave it, and the folder it ran in as its file first says; {branch, headStart, forkOf,
 * continues}: what the grouping into tasks reads. A Claude Code session that continues another (--continue, the app's
 * resume) starts with that one's lines copied: they are left out here, as the site leaves them out of its passages.
 */
export async function readSession({ agent, id, path }, { earlier = () => [] } = {}) {
    // Each slimmed line with its line's uuid, to leave the copied ones out once it is known which they are.
    const lines = [];
    const uuids = [];
    // Each uuid's line time, beside it: which of two sessions sharing lines came first.
    const stamps = [];
    const ctx = {};
    let title = null;
    let cwd = agent === 'claude-code' ? sessionCwd({ agent, path, id }) : null;
    let [branch, headStart, forkOf, continues] = [null, null, null, null];
    if (agent === 'claude-code') headStart = readSidecar(id)?.head ?? null;
    let own = 0;
    const usage = new HourlyUsage();
    const spent = [];
    for (const { path: file, until } of agent === 'codex' ? rolloutFiles(path) : [{ path, until: null }]) {
        for await (const line of createInterface({ input: streamOf(file), crlfDelay: Infinity })) {
            let d;
            try {
                d = JSON.parse(line);
            } catch {
                continue;
            }
            if (!d || typeof d !== 'object') continue;
            if (until !== null && typeof d.ordinal === 'number' && d.ordinal >= until) continue;
            cwd ??= typeof d.cwd === 'string' && d.cwd ? d.cwd : d.type === 'session_meta' && typeof d.payload?.cwd === 'string' ? d.payload.cwd : null;
            // The name the Claude app gave the conversation.
            if (d.type === 'custom-title' && typeof d.customTitle === 'string' && d.customTitle.trim()) {
                title = d.customTitle.replace(/\s*\(fork\)\s*$/i, '').trim();
                continue;
            }
            if (typeof d.gitBranch === 'string' && d.gitBranch && d.gitBranch !== 'HEAD') branch = d.gitBranch;
            if (d.type === 'session_meta') {
                branch ??= d.payload?.git?.branch ?? null;
                headStart ??= d.payload?.git?.commit_hash ?? null;
                if (typeof d.payload?.forked_from_id === 'string') forkOf = d.payload.forked_from_id;
                const base = d.payload?.history_base?.thread_id;
                if (typeof base === 'string' && base !== d.payload?.id) continues = base;
            }
            if (agent === 'claude-code' && typeof d.uuid === 'string') {
                uuids.push(d.uuid);
                stamps.push(typeof d.timestamp === 'string' ? d.timestamp : null);
            }
            // Another session's lines copied into this one (a fork, a rewound edit), and a compacted conversation's
            // summary. A fork's copied lines carry its parent's id.
            if (agent === 'claude-code' && typeof d.sessionId === 'string' && d.sessionId !== id) {
                if (!own) forkOf ??= d.sessionId;
                continue;
            }
            if (d.type === 'user' || d.type === 'assistant') own++;
            if (d.isCompactSummary === true) continue;
            // The tokens, read before slimming drops them; a Claude Code line only once it is known not to be a copy.
            if (agent === 'claude-code') {
                if (d.type === 'assistant' && d.message?.usage) spent.push([typeof d.uuid === 'string' ? d.uuid : null, { type: 'assistant', timestamp: d.timestamp, message: { id: d.message.id, model: d.message.model, usage: d.message.usage } }]);
            } else usage.add(d);
            const out = slimLine(d, ctx);
            if (out) lines.push([typeof d.uuid === 'string' ? d.uuid : null, JSON.stringify(out)]);
        }
    }
    // A continued conversation: the lines it shares with the session read before that it shares the most with. They
    // were that one's, and stay there; this one is its continuation.
    let inherited = new Set();
    let left = [];
    if (agent === 'claude-code' && uuids.length) {
        let best = null;
        for (const before of earlier(uuids[0])) {
            const shared = uuids.filter((u) => before.uuids.has(u)).length;
            if (!(shared > 0 && shared < uuids.length && shared > (best?.shared ?? 0))) continue;
            // Only one that came before this: a later one sharing its start continues this one, not the other way.
            const theirs = await uuidsOf(before.path);
            if (!theirs || cameFirst(theirs, { list: uuids, times: stamps })) best = { ...before, shared };
        }
        if (best) {
            [continues, inherited] = [best.id, best.uuids];
            left = await leftBehind(best, new Set(uuids));
        }
    }
    // The version an edit went back on comes first, where the site has it in the conversation as the plugin sends it.
    const kept = [...left, ...lines.filter(([uuid]) => !uuid || !inherited.has(uuid)).map(([, json]) => json)];
    for (const [uuid, d] of spent) if (!uuid || !inherited.has(uuid)) usage.add(d);
    const scan = privacyScan();
    const checked = scan.jsonl(kept.join('\n'));
    const turns = transcriptTurns(checked) ?? [];
    // The agent's name for the session is shown and searched like its text: checked the same way.
    const shownTitle = title ? scan.text(title) : null;
    const { found, paths } = scan.summary();

    return {
        turns, title: shownTitle, cwd, branch, headStart, forkOf: forkOf === continues ? null : forkOf, continues, uuids, stamps,
        redacted: Object.values(found).reduce((n, c) => n + c, 0), homePaths: paths, usage,
    };
}

/**
 * Whether session $a came before $b, two sessions sharing lines ({list, times}: their files' uuids and the lines' times,
 * in order), as the plugin tells when it sends a chain (lib/continuation.mjs, compare): $a's first line of its own is
 * older than $b's first of its own. All of $a's lines in $b: $a came first. The order sessions are read in says nothing
 * (a file's time changes when an agent writes a title into an old one).
 */
function cameFirst(a, b) {
    const [inA, inB] = [new Set(a.list), new Set(b.list)];
    const aStart = a.times[a.list.findIndex((u) => !inB.has(u))] ?? null;
    const bStart = b.times[b.list.findIndex((u) => !inA.has(u))] ?? null;

    return aStart === null || bStart === null || bStart > aStart;
}

/** A Claude Code session file's uuids and their lines' times, or null when it is gone. */
const uuidsOf = async (path) => (path && existsSync(path) ? readUuids(path) : null);

/**
 * The lines of the session this one continues ($before: {path, uuids} in its file's order) that this one left behind:
 * those after the last of them it copied ($copied, its own file's uuids). An edit of a sent message in the Claude app
 * starts a session with a copy of the lines before that message, so these are the version the edit went back on (none
 * when the conversation was only continued; lib/continuation.mjs, leftBehind, as the plugin sends a chain). Slimmed,
 * marked rewound (the edit's number, 1: one session continues one), for the site's parser to read as such.
 */
async function leftBehind(before, copied) {
    const list = [...before.uuids];
    let last = -1;
    list.forEach((u, i) => {
        if (copied.has(u)) last = i;
    });
    const behind = new Set(list.slice(last + 1));
    if (!behind.size || !before.path || !existsSync(before.path)) return [];
    const ctx = {};
    const out = [];
    for await (const line of createInterface({ input: streamOf(before.path), crlfDelay: Infinity })) {
        let d;
        try {
            d = JSON.parse(line);
        } catch {
            continue;
        }
        if (!d || typeof d !== 'object' || !behind.has(d.uuid) || d.isCompactSummary === true) continue;
        const slim = slimLine({ ...d, rewound: 1 }, ctx);
        if (slim) out.push(JSON.stringify(slim));
    }

    return out;
}

/**
 * A session file's text as a stream. A compressed Codex rollout through the runtime's own zstd: lib/zstd.mjs, written for
 * Node, unpacks in JavaScript and took 1.2 GB for one 152 MB rollout of 28 MB lines; Bun's took 264 MB.
 */
function streamOf(path) {
    const file = transcriptFile(path) ?? path;
    if (!/\.zst$/i.test(file)) return transcriptStream(file);

    return createReadStream(file).pipe(createZstdDecompress()).setEncoding('utf8');
}

/**
 * WorkMemory::rebuild's passages: each turn's text up to TURN_CHARS, packed into passages of about PASSAGE characters,
 * a longer turn split at a space. Each with its text (for the index only, not kept) and offsets: per piece, where it
 * starts in the passage, its turn, where in the turn it starts, its length and the turn's role.
 */
export function passagesOf(turns) {
    const out = [];
    let [text, size, offsets] = ['', 0, []];
    const flush = () => {
        if (size > 0) out.push({ text, offsets });
        [text, size, offsets] = ['', 0, []];
    };
    turns.forEach((turn, cursor) => {
        // A version an edit went back on is shown, not searched: the session it was written in holds its words.
        if (turn.rewound) return;
        const clean = String(turn.text ?? '').slice(0, TURN_CHARS);
        const length = clean.length;
        let take = 0;
        for (let from = 0; from < length; from += take) {
            if (size > 0 && size + 2 + length - from > PASSAGE) flush();
            const gap = size > 0 ? 2 : 0;
            take = Math.min(length - from, PASSAGE - size - gap);
            const space = clean.lastIndexOf(' ', from + take - 1);
            if (from + take < length && space - from > take / 2) take = space - from;
            offsets.push([size + gap, cursor, from, take, turn.role ?? 'unknown']);
            text += (gap ? '\n\n' : '') + clean.slice(from, from + take);
            size += gap + take;
            if (from + take < length) flush();
        }
    });
    flush();

    return out;
}

/** A passage's text again, from the turns it was cut from. */
export function passageText(turns, offsets) {
    return offsets.map(([, cursor, from, take]) => String(turns[cursor]?.text ?? '').slice(0, TURN_CHARS).slice(from, from + take)).join('\n\n');
}

/** Whether the index exists at all yet. */
export const indexed = (home) => existsSync(dbPath(home));

/**
 * What waits to be read: every agent's sessions on this computer against the index, as a run would see them.
 * {found, indexed, waiting, new, changed, agents: {agent: waiting}, ms}. It lists the agents' folders, which takes seconds
 * on months of sessions (2-3 s for 2000 on the owner's machine): the app asks for it in a process of its own.
 */
export async function pendingSessions(home, { env = process.env, now = Date.now() } = {}) {
    const t0 = Date.now();
    const file = dbPath(home);
    const opened = existsSync(file) ? await openStore(file, { readonly: true }) : null;
    const known = new Map((opened?.db.query('select id, source_mtime, source_size from sessions').all() ?? []).map((r) => [r.id, r]));
    opened?.db.close();
    const counts = { found: 0, indexed: known.size, waiting: 0, new: 0, changed: 0, agents: {} };
    const cutoff = keepCutoff(home, now);
    for (const s of allSessions({ env, now, days: ALL_DAYS }).filter((x) => kept(x, cutoff))) {
        const stat = statSync(s.path, { throwIfNoEntry: false });
        if (!stat) continue;
        counts.found++;
        const before = known.get(s.id);
        if (before && before.source_mtime === Math.floor(stat.mtimeMs) && before.source_size === stat.size) continue;
        counts.waiting++;
        counts[before ? 'changed' : 'new']++;
        counts.agents[s.agent] = (counts.agents[s.agent] ?? 0) + 1;
    }

    return { ...counts, ms: Date.now() - t0 };
}
