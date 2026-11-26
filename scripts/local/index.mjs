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
import { rolloutFiles, transcriptFile, transcriptStream } from '../lib/session.mjs';
import { allSessions, sessionCwd } from '../lib/sessions.mjs';
import { readSidecar } from '../lib/sidecar.mjs';
import { slimLine } from '../lib/slim.mjs';
import { transcriptTurns } from '../lib/turns.mjs';
import { changesOf } from './changes.mjs';
import { dbPath, openStore, packJson, packTurns, unpackJson } from './store.mjs';
import { groupTasks } from './tasks.mjs';
import { indexText } from './words.mjs';

/** WorkMemory::CHUNK and TURN_CHARS. */
const PASSAGE = 3000;
const TURN_CHARS = 16000;

/** A passage's id: its session's rowid and its place in it. sessionOfPassage gives the rowid back. */
export const PER_SESSION = 1_000_000;
export const passageId = (rowid, position) => rowid * PER_SESSION + position;
export const sessionOfPassage = (id) => Math.floor(id / PER_SESSION);

/** Sessions of the last ten years: all of them, short of a limit the person sets (L3). */
const ALL_DAYS = 3650;

/** A lock older than this whose holder does not answer is taken over. */
const STALE_LOCK_MS = 10 * 60_000;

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

function alive(pid) {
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
 * listing every agent's.
 */
export async function indexAll({ home, env = process.env, now = Date.now(), sessions = null, limit = Infinity, onSession = null } = {}) {
    mkdirSync(home, { recursive: true });
    if (!takeLock(home, now)) return { busy: true };
    const started = Date.now();
    const { db } = await openStore(dbPath(home));
    const counts = { indexed: 0, unchanged: 0, failed: 0, total: 0 };
    // The memory (memory.db), when it is there: the indexer checks the records' source quotes against the sessions it
    // reads (memory-records.mjs, verifyCitations). It is a file of its own; a session never read into it is left alone.
    const memory = await openMemoryIfAny(home);
    try {
        const known = new Map(db.query('select id, source_mtime, source_size from sessions').all().map((r) => [r.id, r]));
        let listed = (sessions ?? allSessions({ env, now, days: ALL_DAYS })).slice(0, limit);
        // The first build goes from the oldest: a continued Claude Code conversation is then always read after the one it
        // copies, whose lines it leaves out (readSession). Later runs, newest first: that one was read long ago.
        if (!known.size) listed = [...listed].sort((a, b) => a.mtimeMs - b.mtimeMs);
        counts.total = listed.length;
        const titles = codexTitles(env);
        const projects = new Map();
        const state = { status: 'running', pid: process.pid, started_at: started, total: listed.length, done: 0, indexed: 0, failed: 0 };
        writeState(home, state);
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
            if (state.done % 25 === 0) writeState(home, state);
            onSession?.(s, state);
        }
        // The tasks again, with the sessions just read: the grouping is cheap and only now has all of them.
        if (counts.indexed) groupTasks(db);
        writeState(home, { ...state, status: 'done', finished_at: Date.now() });
    } catch (e) {
        writeState(home, { status: 'failed', error: String(e?.message ?? e), finished_at: Date.now() });
        throw e;
    } finally {
        db.close();
        memory?.close();
        releaseLock(home);
    }

    return { ...counts, ms: Date.now() - started };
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

/** Reads one session and puts it in the index in place of what was there. */
export async function indexSession(db, s, { stat = statSync(s.path), titles = new Map(), projects = new Map(), memory = null } = {}) {
    const t0 = Date.now();
    const read = await readSession(s, { earlier: (first) => earlierOf(db, s.id, first) });
    const title = read.title ?? (s.agent === 'codex' ? titles.get(s.id) ?? null : null);
    const cwd = s.cwd ?? read.cwd;
    let project = null;
    if (cwd) {
        if (!projects.has(cwd)) projects.set(cwd, projectOf(cwd)?.key ?? null);
        project = projects.get(cwd);
    }
    const passages = passagesOf(read.turns);
    const firstPrompt = read.turns.find((t) => t.role === 'user')?.text ?? null;
    const times = read.turns.map((t) => t.at).filter((at) => typeof at === 'number');
    const changes = changesOf(read.turns);
    // What the grouping into tasks reads (TaskMatcher::signals): task numbers in the first prompts, files, branch, the
    // commit it started from, the agent's name for it.
    const prompts = read.turns.filter((t) => t.role === 'user' && !t.change).slice(0, 3).map((t) => String(t.text ?? '').slice(0, 2000));
    const signals = {
        keys: extractTaskKeys(prompts), files: [...new Set(changes.filter((c) => c.kind === 'file').map((c) => c.value))].slice(0, 200),
        branch: read.branch, head_start: read.headStart, title,
    };

    db.transaction(() => {
        forget(db, s.id);
        db.query('insert into sessions (id, agent, path, cwd, project, title, first_prompt, started_at, ended_at, turns, source_mtime, source_size, indexed_at, index_ms, signals, continues, fork_of, first_uuid) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(s.id, s.agent, s.path, cwd ?? null, project, title, firstPrompt?.slice(0, 2000) ?? null, times.length ? Math.min(...times) : null, times.length ? Math.max(...times) : null, read.turns.length,
                Math.floor(stat.mtimeMs), stat.size, Date.now(), Date.now() - t0, JSON.stringify(signals), read.continues, read.forkOf, read.uuids[0] ?? null);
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
    })();
    // The records' source quotes from this session, now that its text is read, are checked against it (plan, section 3).
    if (memory) {
        try {
            const { verifyCitations } = await import('./memory-records.mjs');
            verifyCitations(memory, s.id, read.turns);
        } catch {
            // The memory is a file of its own: a citation check that fails must not fail the indexing of the session.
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

    return db.query('select s.id, u.data from sessions s join session_uuids u on u.session = s.id where s.first_uuid = ? and s.id != ? order by coalesce(s.ended_at, s.source_mtime) desc limit 20')
        .all(first, id).map((r) => ({ id: r.id, uuids: new Set(unpackJson(r.data)) }));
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
    const ctx = {};
    let title = null;
    let cwd = agent === 'claude-code' ? sessionCwd({ agent, path, id }) : null;
    let [branch, headStart, forkOf, continues] = [null, null, null, null];
    if (agent === 'claude-code') headStart = readSidecar(id)?.head ?? null;
    let own = 0;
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
            if (agent === 'claude-code' && typeof d.uuid === 'string') uuids.push(d.uuid);
            // Another session's lines copied into this one (a fork, a rewound edit), and a compacted conversation's
            // summary. A fork's copied lines carry its parent's id.
            if (agent === 'claude-code' && typeof d.sessionId === 'string' && d.sessionId !== id) {
                if (!own) forkOf ??= d.sessionId;
                continue;
            }
            if (d.type === 'user' || d.type === 'assistant') own++;
            if (d.isCompactSummary === true) continue;
            const out = slimLine(d, ctx);
            if (out) lines.push([typeof d.uuid === 'string' ? d.uuid : null, JSON.stringify(out)]);
        }
    }
    // A continued conversation: the lines it shares with the session read before that it shares the most with. They
    // were that one's, and stay there; this one is its continuation.
    let inherited = new Set();
    if (agent === 'claude-code' && uuids.length) {
        let best = null;
        for (const before of earlier(uuids[0])) {
            const shared = uuids.filter((u) => before.uuids.has(u)).length;
            if (shared > 0 && shared < uuids.length && shared > (best?.shared ?? 0)) best = { id: before.id, shared, uuids: before.uuids };
        }
        if (best) [continues, inherited] = [best.id, best.uuids];
    }
    const kept = lines.filter(([uuid]) => !uuid || !inherited.has(uuid)).map(([, json]) => json);
    const checked = privacyScan().jsonl(kept.join('\n'));
    const turns = (transcriptTurns(checked) ?? []).filter((t) => !t.rewound);

    return { turns, title, cwd, branch, headStart, forkOf: forkOf === continues ? null : forkOf, continues, uuids };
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
