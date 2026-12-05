/**
 * Builds the local index (store.mjs) from the agents' session files on this computer: what the site does with a session
 * it receives (slimming, the privacy check, turns, passages, changes), here, for every session, with nothing sent.
 *
 * A session is read again only when its file changed (its time or size), newest first, so a first run over months of
 * sessions shows the recent ones early and a run after that costs little. One indexer at a time (a lock file); a run
 * stopped half way goes on where it stopped, the sessions done being done. What a run is doing is kept in
 * index-state.json beside the index, for `keepplain index status` and the app.
 *
 * Which session started which (children.mjs) is made after the sessions of a run are read, over the whole index, from
 * what each one's file says and the Claude app's records: like the tasks, it does not depend on the order they were read
 * in, nor on whether the run read one session (an agent's hook) or all of them.
 *
 * What goes in, as the site's WorkMemory::rebuild has it: a session's own turns, cleaned, in passages of about 3000
 * characters. Not what the session did not write: a fork's or a rewound conversation's lines copied from another
 * session, and the summary a compacted conversation starts with (it holds nearly every word of the one before, and
 * made such sessions come first for any query in L0).
 *
 * A Claude Code session's subagents (lib/slim.mjs, SUBAGENTS) are read with it, as the plugin sends them: their heads
 * and turns kept beside its own (store.mjs, subagents), their passages searched as its own (passages.agent), what they
 * edited among its changes at the turn that started them. Its own turns, prompts and messages stay what they are
 * without them. Kept, not read from their files when asked: the search needs their words in the index anyway, and an
 * excerpt or the viewer needs the text when the agent's files are gone (the keeping time and "Clear" take them with
 * the session).
 */
import { appendFileSync, closeSync, createReadStream, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createZstdDecompress } from 'node:zlib';
import { fileRepository, projectOf } from '../lib/git.mjs';
import { placeFrom, realPlace } from '../lib/paths.mjs';
import { foldersOf, placeOf } from '../lib/places.mjs';
import { gitLate } from '../lib/programs.mjs';
import { privacyScan } from '../lib/privacy-settings.mjs';
import { extractTaskKeys } from '../lib/grouping.mjs';
import { readUuids } from '../lib/continuation.mjs';
import { codexHome, findRollout, rolloutFiles, transcriptFile, transcriptStream } from '../lib/session.mjs';
import { allSessions, sessionCwd } from '../lib/sessions.mjs';
import { readSidecar } from '../lib/sidecar.mjs';
import { cursorFolder } from '../lib/cursor.mjs';
import { joinSubagents, RUNNING_MS, SubagentLinks, slimLine } from '../lib/slim.mjs';
import { sessionSubagents, subagentTurnCount, transcriptTurns, unplacedSubagents } from '../lib/turns.mjs';
import { UsageCounter } from '../lib/usage.mjs';
import { usageCount } from '../lib/usage-metrics.mjs';
import { keepCutoff, keepDays } from './cli.mjs';
import { changesOf, commandFolders, commandWrites, gitPath, isShellCall, outsideChange, QUIET_MS, requestBefore, shellCommand, subagentChanges } from './changes.mjs';
import { promptTitleOf } from './titles.mjs';
import { snapshotDir, snapshotIntervals } from '../lib/snapshots.mjs';
import { forgetTree, openTree, recordTree, treeFacts } from './tree-store.mjs';
import { codexParent, linkSessions, ranBy, readAppSessions, scratchpadOwner, StartCalls, startCursors, startedByUnnamed } from './children.mjs';
import { agentOf, chainSubagents, countSubagents, readSubagentLines, slimmedSubagents, subagentFiles, subagentIds, subagentMessages } from '../lib/subagents.mjs';
import { clearIndex, dbPath, failureKind, kindsOf, openStore, packJson, packTurns, schemaOf, SCHEMA, stillOurs, readThrough, runEnded, runStarted, unpackJson, unpackTurns, upgraded, upgradeOf } from './store.mjs';
import { groupTasks, taskChoices } from './tasks.mjs';
import { priceTable } from './pricing.mjs';
import { FAST_KEYS, HourlyUsage, KEYS as USAGE_KEYS, LONG_KEYS, recountDue } from './usage-hours.mjs';
import { isPrompt, isRequest, sessionTitle, transcriptStats } from './viewer.mjs';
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
/** How long after the person's interval ends the prompt it led to is: the hook's snapshot is taken as it is sent. */
const LEAD_MS = 60_000;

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

/** The state file's size: written over in place, it never asks the disk for room again once it has it. */
const STATE_BYTES = 4096;

/**
 * Writes the run's state for the app (serve-index.mjs, runView), over the file in place, padded to STATE_BYTES: on a
 * full disk the end of a run is still written (a file emptied and written again needed room it no longer had, and the
 * app was left with the run's last progress). The kind of failure when it could not be written (store.mjs,
 * failureKind), null when it was.
 */
function writeState(home, state) {
    const text = Buffer.from(JSON.stringify(state));
    const body = text.length < STATE_BYTES ? Buffer.concat([text, Buffer.alloc(STATE_BYTES - text.length, 0x20)]) : text;
    let fd = null;
    try {
        fd = openSync(stateFile(home), existsSync(stateFile(home)) ? 'r+' : 'w');
        writeSync(fd, body, 0, body.length, 0);
        if (fstatSync(fd).size > body.length) ftruncateSync(fd, body.length);
        return null;
    } catch (e) {
        return failureKind(e);
    } finally {
        if (fd !== null) closeSync(fd);
    }
}

/** An error's text for the state file: its first thousand characters, the file's size kept. */
const errorText = (e) => String(e?.message ?? e).slice(0, 1000);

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

/** When this program last started the run after an update, by whom: two processes that open the index at once start one. */
const upgradeStartFile = (home) => join(home, 'index-upgrade.json');
const UPGRADE_START_MS = 120_000;

/**
 * Starts the run that reads the index again after an update emptied it (store.mjs, upgradeOf), in a process of its own
 * as the app's index.run does (`keepplain index --wait=60`, detached: it outlives the one that started it), unless one
 * goes already or was started a moment ago. Called by whatever opened the index (an agent's hook after its session,
 * the agents' `keepplain mcp`, `serve`): the person who updated the program is not left with an almost empty list.
 * Whether it started one.
 */
export async function startUpgrade(home, { env = process.env } = {}) {
    const file = dbPath(home);
    if (!existsSync(file)) return false;
    const note = await upgradeOf(file);
    if (!note || note.at === null) return false;
    if (upgradeGoing(home)) return false;
    const { startDetached } = await import('../lib/detached.mjs');
    const { selfCommand } = await import('../lib/runtime.mjs');
    const [command, argv] = selfCommand(['index', '--json', '--wait=60']);
    // With none of this process's handles (lib/detached.mjs): it outlives an app's server or an agent's MCP server.
    const child = startDetached(command, argv, { ...env, KEEPPLAIN_HOME: home });
    if (!child.pid) return false;
    upgradeStarted(home, child.pid);

    return true;
}

/** Whether a run of everything goes, or one was started for the update a moment ago (it may not have begun yet). */
export function upgradeGoing(home) {
    const st = indexState(home);
    if (st && (st.status === 'running' || st.status === 'listing') && st.scope === 'all' && st.pid && alive(st.pid)) return true;
    try {
        const last = JSON.parse(readFileSync(upgradeStartFile(home), 'utf8'));
        return Date.now() - last.at < UPGRADE_START_MS && alive(last.pid);
    } catch {
        return false;
    }
}

/** Notes the process started for the update ($pid), for upgradeGoing. */
export function upgradeStarted(home, pid) {
    try {
        writeFileSync(upgradeStartFile(home), JSON.stringify({ pid, at: Date.now() }));
    } catch {
        // a second one then waits for its lock and gives up
    }
}

export function alive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e?.code === 'EPERM';
    }
}

/**
 * Indexes every session that changed since it was last read. {indexed, unchanged, failed, total, removed, recounted,
 * ms}, or {busy: true} when another indexer runs. recounted: sessions whose tokens were counted again for a
 * long-context threshold the price table changed (recountDue), in a run of everything only (not with $sessions). $sessions, [{agent, id, path}], reads those only (a hook's own session) instead of
 * listing every agent's. $rebuild empties the index first (clearIndex) and reads every session again. $wait: how long to
 * wait for another indexer's lock before giving up (a hook's run of one session takes about a second).
 */
export async function indexAll({ home, env = process.env, now = Date.now(), sessions = null, limit = Infinity, onSession = null, rebuild = false, wait = 0, again = 0 } = {}) {
    mkdirSync(home, { recursive: true });
    // A store a newer version of KeepPlain wrote: this one reads nothing into it and empties nothing ({newer}; the agents'
    // hooks say nothing of it, the terminal and the app tell the person to update).
    const newer = await newerStore(home);
    if (newer) return { newer };
    for (let taken = takeLock(home, now), until = Date.now() + wait; !taken; taken = takeLock(home)) {
        if (Date.now() >= until) {
            // A hook's sessions while another run holds the index: left for that run, which reads them at its end
            // (readQueued) when their files changed since it read them. Then once more for the lock: a run that let go
            // of it between the two looked at the queue before this was written.
            if (!sessions?.length) return { busy: true };
            queue(home, sessions);
            if (!takeLock(home)) return { busy: true, queued: true };
            break;
        }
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
    const counts = { indexed: 0, unchanged: 0, failed: 0, total: 0, removed: 0, recounted: 0 };
    // The memory (memory.db), when it is there: the indexer checks the records' source quotes against the sessions it
    // reads (memory-records.mjs, verifyCitations), and the grouping keeps the person's answers on doubtful tasks
    // (tasks.mjs). It is a file of its own; a session never read into it is left alone.
    const memory = await openMemoryIfAny(home);
    // What the git snapshots saw, kept beside the index for good (tree-store.mjs): written and read by every run. A newer
    // version's (it took it a moment ago): the run does not begin, the index and the lock let go.
    let tree;
    try {
        tree = await openTree(home);
    } catch (e) {
        db.close();
        memory?.close();
        releaseLock(home);
        throw e;
    }
    const scope = sessions ? 'sessions' : 'all';
    // A run of everything to its end: the sessions it could not write are then all the index lacks (store.mjs, runEnded).
    const whole = !sessions && limit === Infinity;
    // The sessions it could not write, id → kind (store.mjs, failureKind); one read later in the run is taken off.
    const failedIds = new Map();
    const readIds = [];
    // The kind of failure of the state file's last write that failed (disk_full on a full disk), told by the next that
    // does not.
    let unwritten = null;
    // What the run is doing, for the app; not by the queue's second round (again), which would hide the run it follows.
    const say = (st) => {
        if (again) return;
        const failed = writeState(home, { ...st, ...(unwritten ? { state_unwritten: unwritten } : {}) });
        if (failed) unwritten = failed;
    };
    // The keeping time the person set (cli.mjs, keepDays): what is older goes first, and is not read again.
    const cutoff = keepCutoff(home, now);
    // The price table on disk (pricing.mjs; an index run never asks the site): the long-context thresholds the tokens of
    // a session are counted by.
    const prices = priceTable(home).models;
    try {
        if (rebuild) clearIndex(db, 'rebuild');
        if (cutoff !== null) counts.removed = pruneIndex(db, cutoff, tree);
        const known = new Map(db.query('select id, source_mtime, source_size, subagents, sub_bytes from sessions').all().map((r) => [r.id, r]));
        // The index emptied by an update of the program (store.mjs, upgradeOf): this run of everything reads it all
        // again, and says so (Run.upgrade); its end, all of it read, takes the note away.
        const upgrade = sessions ? null : await upgradeOf(db);
        const state = { status: 'running', pid: process.pid, scope, rebuild, started_at: started, total: 0, done: 0, indexed: 0, failed: 0, failures: kindsOf(failedIds), removed: counts.removed, ...(upgrade ? { upgrade: { from: upgrade.from, to: upgrade.to } } : {}) };
        // A run of everything going, noted in the index: one that does not get to its end leaves the index not known to
        // be read through (store.mjs, indexStateOf). A disk too full to take even this: the run goes on, its sessions
        // fail as they would.
        if (whole) {
            try {
                runStarted(db, process.pid);
            } catch (e) {
                state.last_error = `local.db: ${errorText(e)}`;
            }
        }
        const failing = (s, e) => {
            failedIds.set(s.id, failureKind(e));
            state.last_error = `${s.agent} ${s.id}: ${errorText(e)}`;
            state.failed = counts.failed = failedIds.size;
            state.failures = kindsOf(failedIds);
        };
        const wrote = (s) => {
            readIds.push(s.id);
            if (failedIds.delete(s.id)) {
                state.failed = counts.failed = failedIds.size;
                state.failures = kindsOf(failedIds);
            }
        };
        // The Claude app's records of which conversation started which (children.mjs): all of them in a run of
        // everything, in a hook's run only those it has not seen, those of its sessions and of the conversation the
        // app said the session runs in (conversation).
        let appChanged = 0;
        try {
            appChanged = readAppSessions(db, { env, all: !sessions, sessions: (sessions ?? []).map((s) => s.id), conversations: conversationsOf(sessions ?? []), now });
        } catch (e) {
            state.last_error = `Claude app records: ${e?.message ?? e}`;
        }
        // Listing every agent's sessions takes seconds: the app is told the run has begun before.
        say({ ...state, status: 'listing' });
        let listed = (sessions ?? allSessions({ env, now, days: ALL_DAYS })).filter((s) => kept(s, cutoff)).slice(0, limit);
        // The first build goes from the oldest: a continued Claude Code conversation is then always read after the one it
        // copies, whose lines it leaves out (readSession). Later runs, newest first: that one was read long ago. A run
        // after an update is a first build but for the few sessions the agents' hooks read since.
        if (!known.size || upgrade) listed = [...listed].sort((a, b) => a.mtimeMs - b.mtimeMs);
        counts.total = listed.length;
        const titles = codexTitles(env);
        const projects = new Map();
        state.total = listed.length;
        say(state);
        let written = Date.now();
        for (let s of listed) {
            let stat = statSync(s.path, { throwIfNoEntry: false });
            const before = known.get(s.id);
            if (!stat || unchanged(before, stat, s)) {
                counts.unchanged++;
            } else {
                // A Codex thread to be read is read from the page it goes on in now (lastRollout): the list was taken at
                // the run's start, and a run of everything reads for minutes. An update's run reached a thread 20 min
                // after listing it, a page had begun meanwhile (an edited prompt), and the earlier page alone was read:
                // the abandoned way, 3 prompts and 2 min of a thread of 7 and 32 min (2.12.2026, step 25).
                const last = s.agent === 'codex' ? findRollout(s.id, codexHome(env)) : null;
                const lastStat = last && last !== s.path ? statSync(last, { throwIfNoEntry: false }) : null;
                if (lastStat) {
                    s = { ...s, path: last, mtimeMs: lastStat.mtimeMs, size: lastStat.size };
                    stat = lastStat;
                }
                try {
                    await indexSession(db, s, { stat, titles, projects, memory, prices, snapshots: join(home, 'snapshots'), tree });
                    counts.indexed++;
                    wrote(s);
                } catch (e) {
                    // A newer version took the index or the store meanwhile: the run stops, nothing more written.
                    if (e?.code === 'newer_store') throw e;
                    failing(s, e);
                }
            }
            state.done++;
            state.indexed = counts.indexed;
            if (state.done % STATE_EVERY === 0 || Date.now() - written >= STATE_MS) {
                say(state);
                written = Date.now();
            }
            onSession?.(s, state);
        }
        // The sessions counted at another threshold than the table's now (it changed, or a model got one since): counted
        // again from their files, the rest of them left as read. One whose file is gone keeps its counts, and its cost
        // says so (long_threshold_changed, long_context_unknown). Only in a run of everything (the app's, the terminal's):
        // a hook's run of its one session takes a second and holds the lock, and the other hooks give up on a held lock
        // at once. A threshold that moved for a common model meant hundreds of sessions: on this computer 752 Opus 5.5
        // sessions, 155 s in the first hook that met it, every other hook's session left unread meanwhile. Until such a
        // run, their cost is told as uncertain (the notes), and stats.usage says how many wait (recount_waiting).
        for (const id of sessions ? [] : recountDue(db, prices)) {
            const row = db.query('select id, agent, path, cwd from sessions where id = ?').get(id);
            try {
                if (row && (await recountUsage(db, row, prices))) state.recounted = ++counts.recounted;
            } catch (e) {
                state.last_error = `${row.agent} ${row.id}: ${e?.message ?? e}`;
            }
        }
        // The sessions agents' hooks left while this run held the index (indexAll, busy): those whose file changed since
        // it was read, read now.
        counts.indexed += await readQueued(db, home, { env, now, cutoff, titles, projects, memory, prices, state, tree, wrote, failing });
        // A keeping time the person set while this run went (storage.keep answered busy: this run applies it): read again
        // at its end, so it is applied now, the sessions this run read too, not at the next run.
        const late = keepCutoff(home, Date.now());
        if (late !== null && (cutoff === null || late > cutoff)) {
            counts.removed += pruneIndex(db, late, tree);
            state.removed = counts.removed;
        }
        // Nothing of the run's end into a newer version's index either.
        stillOurs(db);
        if (memory) await bindQuotes(db, memory);
        // Which session started which, and the tasks again, with the sessions just read: both are cheap and only now
        // have all of them, whatever order they were read in.
        if (counts.indexed || counts.removed || rebuild || appChanged) linkSessions(db);
        if (counts.indexed || counts.removed || rebuild) groupTasks(db, undefined, { choices: taskChoices(memory) });
        // Sessions taken out for their age: their space given back.
        if (counts.removed) compact(db);
        if (upgrade && limit === Infinity) upgraded(db);
        // Every session read, none failing (one that did is read by the next run): the index holds them all again.
        if (whole && counts.failed === 0) readThrough(db);
        // The sessions it could not write, noted for Blame (not_read_yet) and the app (IndexState.failed) until a run
        // reads them; those it wrote taken off; the note of a run of everything going taken away, its end noted in the
        // index too (ran): the app is told it when the state file could not be written.
        const end = { ...state, status: 'done', finished_at: Date.now() };
        if (!runEnded(db, { failed: failedIds, read: readIds, whole, ran: whole ? end : null })) end.note_unwritten = true;
        say(end);
    } catch (e) {
        say({ status: 'failed', pid: process.pid, scope, rebuild, started_at: started, error: errorText(e), error_kind: e?.code === 'newer_store' ? 'newer_store' : failureKind(e), finished_at: Date.now() });
        // With the person's yes, for the day's usage report (lib/usage-metrics.mjs): that a run failed, never what failed.
        usageCount(home, 'faults.index_failures');
        throw e;
    } finally {
        db.close();
        memory?.close();
        tree.close();
        releaseLock(home);
    }
    // A hook that met the lock just before it was let go, and found it held once more: its session waits in the queue,
    // read here, unless another run took the lock meanwhile (it reads the queue itself).
    if (existsSync(queueFile(home)) && again < 3) {
        const more = await indexAll({ home, env, sessions: [], again: again + 1 });
        if (!more.busy) counts.indexed += more.indexed;
    }

    return { ...counts, failures: kindsOf(failedIds), ms: Date.now() - started };
}

/**
 * The first of this computer's stores a newer version of KeepPlain wrote (local.db, tree.db: their schema above this
 * one's), as {store, schema, reads}; null when none is. memory.db is not one: its schema only grows, and a newer file
 * is used as it is (memory-store.mjs).
 */
export async function newerStore(home) {
    const { TREE_SCHEMA } = await import('./tree-store.mjs');
    for (const [store, reads] of [['local.db', SCHEMA], ['tree.db', TREE_SCHEMA]]) {
        const schema = await schemaOf(join(home, store));
        if (schema !== null && schema > reads) return { store, schema, reads };
    }

    return null;
}

/**
 * The sessions agents' hooks left for the run that held the index: a line each, {agent, id, path, conversation?}
 * (conversation: the Claude app's the session runs in, as the app told its hook: children.mjs, hostConversation).
 */
const queueFile = (home) => join(home, 'index-queue.jsonl');

/** The Claude app's conversations the hooks said their sessions run in: their records are read again. */
const conversationsOf = (sessions) => [...new Set(sessions.map((s) => s.conversation).filter((c) => typeof c === 'string'))];

function queue(home, sessions) {
    try {
        appendFileSync(queueFile(home), sessions.map((s) => `${JSON.stringify({ agent: s.agent, id: s.id, path: s.path, ...(s.conversation ? { conversation: s.conversation } : {}) })}\n`).join(''));
    } catch {
        // KeepPlain's folder not writable: the next run of the session's hook reads it
    }
}

/**
 * Reads the sessions left in the queue whose files changed since the index read them (or that it has not), each once,
 * until the queue stays empty. The queue is taken by renaming it, so a hook writing meanwhile starts a new one, read
 * in the next round. How many it read.
 */
async function readQueued(db, home, { env, now, cutoff, titles, projects, memory, prices, tree, wrote, failing }) {
    let read = 0;
    for (let round = 0; round < 5 && existsSync(queueFile(home)); round++) {
        const taken = `${queueFile(home)}.${process.pid}`;
        try {
            renameSync(queueFile(home), taken);
        } catch {
            break;
        }
        const left = new Map();
        for (const line of readFileSync(taken, 'utf8').split('\n')) {
            try {
                const s = JSON.parse(line);
                if (s?.id && s.path) left.set(`${s.agent}:${s.id}`, s);
            } catch {
                // a line cut short
            }
        }
        rmSync(taken, { force: true });
        const mine = [...left.values()].filter((s) => kept(s, cutoff));
        if (mine.length) readAppSessions(db, { env, all: false, sessions: mine.map((s) => s.id), conversations: conversationsOf(mine), now });
        for (const s of mine) {
            const stat = statSync(s.path, { throwIfNoEntry: false });
            const was = db.query('select source_mtime, source_size, subagents, sub_bytes from sessions where id = ?').get(s.id);
            if (!stat || unchanged(was, stat, s)) continue;
            try {
                await indexSession(db, s, { stat, titles, projects, memory, prices, snapshots: join(home, 'snapshots'), tree });
                read++;
                wrote(s);
            } catch (e) {
                if (e?.code === 'newer_store') throw e;
                failing(s, e);
            }
        }
    }

    return read;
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
export function pruneIndex(db, cutoff, tree = null) {
    const old = db.query('select id from sessions where source_mtime < ?').all(cutoff).map((r) => r.id);
    // What their snapshots saw goes with them (tree-store.mjs).
    if (tree && old.length) forgetTree(tree, old);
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
    // A newer version's stores: nothing taken out of them.
    const newer = await newerStore(home);
    if (newer) return { newer };
    for (let taken = takeLock(home, now), until = Date.now() + wait; !taken; taken = takeLock(home)) {
        if (Date.now() >= until) return { busy: true };
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const t0 = Date.now();
    let db = null;
    let memory = null;
    let tree = null;
    try {
        ({ db } = await openStore(dbPath(home)));
        tree = await openTree(home);
        const removed = pruneIndex(db, cutoff, tree);
        if (removed) {
            linkSessions(db);
            memory = await openMemoryIfAny(home);
            groupTasks(db, undefined, { choices: taskChoices(memory) });
            compact(db);
        }

        return { removed, keep_days: keepDays(home), ms: Date.now() - t0 };
    } finally {
        db?.close();
        memory?.close();
        tree?.close();
        releaseLock(home);
    }
}

/**
 * The records' source quotes whose turn is counted in another reading of their session than the one the index holds,
 * bound to its turns (memory-records.mjs, verifyCitations): quotes bound before readings were noted, a session read while
 * the memory could not be opened, one in the index whose quote no reading has checked yet. A session the index does not
 * hold (the keeping time took it out) keeps its quote as it is. How many sessions were bound again.
 * The reading the index holds may be older than a record proposed since (another session's run comes here before the
 * record's own session is read again): verifyCitations is told when that reading began (indexed_at less the time it
 * took), and does not take words missing from it for words the person never said. A quote marked not_found is looked
 * for in a newer reading like any other.
 */
async function bindQuotes(db, memory) {
    try {
        const readings = new Map();
        for (const r of memory.query("select session, turn_indexed_at as at from memory_evidence where kind = 'source' and quote is not null and session is not null").all()) {
            if (!readings.has(r.session)) readings.set(r.session, new Set());
            readings.get(r.session).add(r.at);
        }
        const { verifyCitations } = await import('./memory-records.mjs');
        let bound = 0;
        for (const [session, ats] of readings) {
            const read = db.query('select indexed_at, index_ms from sessions where id = ?').get(session);
            const at = read?.indexed_at;
            if (at === undefined || (ats.size === 1 && ats.has(at))) continue;
            const row = db.query('select data from turns where session = ?').get(session);
            if (!row) continue;
            verifyCitations(memory, session, unpackTurns(row.data), { indexedAt: at, readAt: at - (read.index_ms ?? 0) });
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
export async function indexSession(db, s, { stat = statSync(s.path), titles = new Map(), projects = new Map(), memory = null, follow = true, prices = null, snapshots = snapshotDir(), tree = null } = {}) {
    const t0 = Date.now();
    const read = await readSession(s, { earlier: (first) => earlierOf(db, s.id, first), prices });
    // Codex's name for a thread is read from its own index, not the session's file: checked here, as the file's is there.
    const codexTitle = !read.title && s.agent === 'codex' ? titles.get(s.id) ?? null : null;
    const title = read.title ?? (codexTitle ? privacyScan().text(codexTitle) : null);
    const cwd = s.cwd ?? read.cwd;
    let project = null;
    if (cwd) {
        if (!projects.has(cwd)) projects.set(cwd, projectOf(cwd)?.key ?? null);
        project = projects.get(cwd);
        // Git did not answer for the folder (lib/git.mjs, projectOf gives no key then, not a false one): the session is
        // not written without its project, to stay so until its file changes; it is read again by the next run.
        if (project === null && gitLate()) {
            projects.delete(cwd);
            throw new Error(`git did not answer in time for ${cwd}: the session is read again by the next run`);
        }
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
    const raw = changesOf(read.turns);
    // Each file change placed: in the repository its file is in, from that repository's root (lib/places.mjs).
    const changes = placeChanges(raw, read.folders, project);
    // What the grouping into tasks reads (TaskMatcher::signals): task numbers in the first requests (the person's, or
    // another session's that ran this one; not a subagent's report nor the app's event), files, branch, the commit it
    // started from, the agent's name for it.
    const prompts = read.turns.filter(isRequest).slice(0, 3).map((t) => String(t.text ?? '').slice(0, 2000));
    const signals = {
        keys: extractTaskKeys(prompts), files: [...new Set(raw.filter((c) => c.kind === 'file').map((c) => c.value))].slice(0, 200),
        branch: read.branch, head_start: read.headStart, title,
    };

    // Who started it, as its own file says (children.mjs; the link is made after the run, over the whole index): the
    // session it names as the one that ran it, a first message from a session it does not name, the start calls it made
    // with their turns, the subagents Claude Code kept beside it.
    const ran = s.agent === 'claude-code' ? (read.ranBy ?? (read.program ? scratchpadOwner(cwd, s.id) : null)) : null;
    const launcher = read.launcher ?? ran;
    const launcherKind = read.launcher ? 'subagent' : launcher ? 'program' : null;
    const spawned = startedByUnnamed(read.turns) ? 1 : 0;
    const starts = startCursors(read.starts, read.turns);
    const subagents = read.subFiles.length;
    const subBytes = read.subFiles.reduce((n, f) => n + f.size, 0);
    // Its subagents' conversations (store.mjs, subagents): each at the session's turn that started it, their passages
    // after the session's, what they changed among its changes at that turn, and the viewer's numbers with them.
    const subs = subagentRows(read.subagents, read.turns);
    const subPassages = subs.rows.flatMap((r) => (r.view ? passagesOf(r.view.turns).map((p) => ({ ...p, agent: r.id })) : []));
    const subChanges = placeChanges(subs.rows.flatMap((r) => (r.view ? subagentChanges(r.view.turns, read.turns, r.cursor, r.id) : [])), read.folders, project);
    // The files it changed outside its folders, its own (not those a continued session copied) and its subagents' (the
    // same rule as sessions.files lists them: changes.mjs, outsideChange), counted once: sessions.list's count without
    // its turns. And the name a list gives it from the person's words (titles.mjs).
    const outsideKeys = new Set();
    for (const t of [...read.turns.filter((x) => !x.rewound), ...subs.views.flatMap((v) => v.turns)]) if (t.change && outsideChange(t.change)) outsideKeys.add(`${t.change.root ?? ''}/${t.change.path}`);
    const promptTitle = promptTitleOf(read.turns, { firstFrom: first?.from ?? null, launcherKind });
    const subStats = subs.views.length ? (({ calls, files, subagents: n, subagent_calls, subagent_files }) => ({ calls, files, subagents: n, subagent_calls, subagent_files }))(transcriptStats(read.turns, subs.views)) : null;
    // What the plugin's git snapshots saw change between its turns (readTree): from the store that keeps their facts for
    // good (tree-store.mjs), the snapshots themselves gone after 14 days.
    // Which store a failure is of (finding 7 of 30.11.2026: "database is locked" for 16 sessions, not reproduced since):
    // tree.db here, local.db below.
    const seen = inStore('tree.db', () => readTree(s.id, read.turns, cwd, [...changes, ...subChanges], snapshots, subs.rows.filter((r) => r.view).map((r) => ({ id: r.id, cursor: r.cursor, turns: r.view.turns })), tree, project));

    // This reading of the session: the records' quotes bound to its turns say which reading they are counted in.
    const indexedAt = Date.now();
    // Begun as a writer (immediate), not by its first read: a transaction that read first and then writes is refused at
    // once, without the wait (busy_timeout), when another connection holds the write lock at that moment, and another
    // reader takes it for an instant whenever it finds the WAL's header half written (SQLite, walIndexReadHdr). Sessions
    // failed so, "database is locked", here and there in a rebuild while the app's server read Blame (finding 7).
    inStore('local.db', () => db.transaction(() => {
        // Not into a newer version's index (an update of KeepPlain took it while this ran): read under the write lock.
        stillOurs(db);
        // The link (parent, root) is the whole index's, made after the run (linkSessions): a session read again keeps it
        // meanwhile, so the lists do not lose it while a run goes.
        const link = db.query('select parent, parent_kind, parent_cursor, root from sessions where id = ?').get(s.id);
        const kept = seen;
        forget(db, s.id);
        db.query('insert into sessions (id, agent, path, cwd, project, title, first_prompt, first_from, started_at, ended_at, turns, prompts, messages, source_mtime, source_size, indexed_at, index_ms, signals, continues, fork_of, first_uuid, redacted, home_paths, launcher, launcher_kind, spawned, subagents, sub_bytes, sub_stats, parent, parent_kind, parent_cursor, root, files_outside, prompt_title) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(s.id, s.agent, s.path, cwd ?? null, project, title, firstPrompt?.slice(0, 2000) ?? null, first?.from ?? null, times.length ? Math.min(...times) : null, times.length ? Math.max(...times) : null, read.turns.length, counted.prompts, counted.messages,
                Math.floor(stat.mtimeMs), stat.size, indexedAt, indexedAt - t0, JSON.stringify(signals), read.continues, read.forkOf, read.uuids[0] ?? null, read.redacted ?? 0, read.homePaths ?? 0,
                launcher, launcherKind, spawned, subagents, subBytes, subStats ? JSON.stringify(subStats) : null, link?.parent ?? null, link?.parent_kind ?? null, link?.parent_cursor ?? null, link?.root ?? null, outsideKeys.size, promptTitle);
        const start = db.query('insert into session_starts (session, ref, cursor) values (?, ?, ?)');
        for (const x of starts) start.run(s.id, x.ref, x.cursor);
        if (read.uuids.length) db.query('insert into session_uuids (session, data) values (?, ?)').run(s.id, packJson(read.uuids));
        const rowid = db.query('select rowid from sessions where id = ?').get(s.id).rowid;
        db.query('insert into title_words (rowid, stems) values (?, ?)').run(rowid, indexText(`${title ?? ''}\n${firstPrompt?.slice(0, 500) ?? ''}`));
        db.query('insert into turns (session, data) values (?, ?)').run(s.id, packTurns(read.turns));
        // A passage's id names its session (passageId): a search finds the sessions of its words without a join.
        const passage = db.query('insert into passages (id, session, position, offsets, agent) values (?, ?, ?, ?, ?)');
        const words = db.query('insert into passage_words (rowid, stems) values (?, ?)');
        [...passages, ...subPassages].slice(0, PER_SESSION).forEach((p, i) => {
            const id = passageId(rowid, i);
            passage.run(id, s.id, i, JSON.stringify(p.offsets), p.agent ?? null);
            words.run(id, indexText(p.text));
        });
        const sub = db.query('insert into subagents (session, id, kind, position, cursor, head, turns, data) values (?, ?, ?, ?, ?, ?, ?, ?)');
        subs.rows.forEach((r, i) => sub.run(s.id, r.id, r.kind, i, r.cursor, JSON.stringify(r.head), r.view?.turns.length ?? 0, r.view ? packTurns(r.view.turns) : null));
        const change = db.query('insert into changes (session, kind, value, project, dir, op, own, cursor, request_cursor, request, turn_at, agent, basis, before, unconfirmed, additions, deletions) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
        for (const c of [...changes, ...subChanges]) change.run(s.id, c.kind, c.value, c.project ?? null, c.dir ?? null, c.op ?? null, c.own ? 1 : 0, c.cursor ?? null, c.request_cursor ?? null, c.request ?? null, c.turn_at ?? null, c.agent ?? null, c.basis ?? null, c.before ?? null, c.unconfirmed ? 1 : 0, c.additions ?? null, c.deletions ?? null);
        if (kept) {
            db.query('update sessions set snapshots = ? where id = ?').run(kept.snapshots ?? null, s.id);
            const treeRow = db.query('insert into tree_changes (session, seq, path, dir, op, by, cursor, request_cursor, request, from_at, at, additions, deletions, edited, command, command_agent, writes, truncated, withheld, data) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
            for (const r of kept.rows) {
                treeRow.run(s.id, r.seq, r.path, r.dir ?? null, r.op ?? null, r.by, r.cursor ?? null, r.request_cursor ?? null, r.request ?? null, r.from_at ?? null, r.at ?? null, r.additions ?? null, r.deletions ?? null, r.edited ? 1 : 0, r.command ?? null, r.command_agent ?? null, r.writes ?? null, r.truncated ? 1 : 0, r.withheld ?? null, r.data ?? null);
                // The agent's work no edit of its shows, by a command of its (or of a subagent's) that writes the file by its
                // text: among the session's changes too, once, at that command's turn (a subagent no call of the session is
                // known to have started: at the interval's last turn).
                const turn = r.command ?? (r.command_agent ? r.cursor : null) ?? null;
                if (r.by === 'agent' && !r.edited && r.writes === 'writes' && turn !== null) change.run(s.id, 'file', r.path, project, r.dir ?? null, r.op ?? null, 1, turn, r.request_cursor ?? null, r.request ?? null, r.at ?? null, null, 'snapshot', null, 0, r.additions ?? null, r.deletions ?? null);
            }
        }
        insertUsage(db, s.id, read.usage.rows(stat.mtimeMs));
        insertUsage(db, s.id, read.subUsage.rows(stat.mtimeMs), 1);
    }).immediate());
    // The records' source quotes from this session, now that its text is read, are checked against it (plan, section 3),
    // and those checked before are bound to the turns of this reading.
    if (memory) {
        try {
            const { verifyCitations } = await import('./memory-records.mjs');
            verifyCitations(memory, s.id, read.turns, { indexedAt, readAt: t0 });
        } catch {
            // The memory is a file of its own: a citation check that fails must not fail the indexing of the session.
        }
    }
    // The sessions of its family read before it that this one is now a better predecessor of than the one they were read
    // with (predecessor: none then, or one that shares fewer of their lines): read again, so what they copied from this
    // one is left out of them, whatever order the sessions were read in. A session read again keeps its lines, so no
    // other one's choice changes with it, and it is not followed.
    if (follow && s.agent === 'claude-code' && read.uuids.length) {
        const mine = new Set(read.uuids);
        const self = { list: read.uuids, times: read.stamps };
        const family = db.query(`select s.id, s.agent, s.path, s.cwd, s.continues, u.data from sessions s join session_uuids u on u.session = s.id where s.first_uuid = ? and s.id != ? and s.agent = 'claude-code' order by ${NEWEST}`).all(read.uuids[0], s.id);
        // And the one the Claude app ran next in the conversation (earlierOf offers this one to it), read before this.
        const next = appNeighbours(db, s.id).after;
        if (next && !family.some((f) => f.id === next)) {
            const row = db.query("select s.id, s.agent, s.path, s.cwd, s.continues, u.data from sessions s join session_uuids u on u.session = s.id where s.id = ? and s.agent = 'claude-code'").get(next);
            if (row) family.push(row);
        }
        // Two that share as much: the one offered first (earlierOf's order) is taken.
        const rank = new Map(db.query(`select s.id from sessions s where s.first_uuid = ? order by ${NEWEST}`).all(read.uuids[0]).map((r, i) => [r.id, i]));
        const last = rank.size;
        for (const other of family) {
            // Already its predecessor; or a session this one continues or forked, whose lines it copied.
            if (other.continues === s.id || read.continues === other.id || read.forkOf === other.id) continue;
            const lines = unpackJson(other.data);
            const shared = lines.filter((u) => mine.has(u)).length;
            if (!shared || shared >= lines.length) continue;
            // The one it was read with: how much of it that one shares, and whether that one is still in the index.
            const was = other.continues ? family.find((f) => f.id === other.continues) : null;
            const before = was ? new Set(unpackJson(was.data)) : null;
            const wasShared = before ? lines.filter((u) => before.has(u)).length : 0;
            const better = shared > wasShared || (shared === wasShared && (rank.get(s.id) ?? last) < (rank.get(other.continues) ?? last));
            if (!better) continue;
            const theirs = await uuidsOf(other.path);
            if (!theirs || !cameFirst(self, theirs)) continue;
            const at = statSync(other.path, { throwIfNoEntry: false });
            if (at) await indexSession(db, { agent: other.agent, id: other.id, path: other.path, cwd: other.cwd }, { stat: at, titles, projects, memory, follow: false, prices, snapshots, tree });
        }
    }
}

/** The order the sessions of a family are offered as predecessors in (earlierOf): the newest first, then by id. */
const NEWEST = 'coalesce(s.ended_at, s.source_mtime) desc, s.id';

/**
 * The sessions read before that begin with the same line, $first: a Claude Code conversation continued (--continue, the
 * app's resume) or forked starts with a copy of the one before, whose first line is that one's first line too. Each with
 * the ids of its lines. Newest first (NEWEST), all of them: a family of continuations and their branches is one
 * conversation's, on this computer up to 17 sessions; the one this continues may be any of them.
 */
function earlierOf(db, id, first) {
    if (!first) return [];
    const family = db.query(`select s.id, s.path, s.continues, s.fork_of, u.data from sessions s join session_uuids u on u.session = s.id where s.first_uuid = ? and s.id != ? order by ${NEWEST} limit 500`).all(first, id);
    // And the one the Claude app ran before it in the same conversation (app_sessions): a conversation continued after
    // its context was compacted starts with the summary, then copies of the earlier session's last lines, under their
    // uuids, but not of its first line (on the owner's machine a chain of 5 lost 8.2 million tokens counted twice so).
    const told = appNeighbours(db, id).before;
    const row = told && !family.some((f) => f.id === told) ? db.query('select s.id, s.path, s.continues, s.fork_of, u.data from sessions s join session_uuids u on u.session = s.id where s.id = ?').get(told) : null;

    return [...(row ? [row] : []), ...family].map((r) => ({ id: r.id, path: r.path, continues: r.continues, forkOf: r.fork_of, uuids: new Set(unpackJson(r.data)) }));
}

/** The Claude Code sessions the Claude app ran just before and just after session $id in its conversation (children.mjs, app_sessions). */
function appNeighbours(db, id) {
    for (const r of db.query("select sessions from app_sessions where sessions like '%' || ? || '%'").all(id)) {
        let list;
        try {
            list = JSON.parse(r.sessions);
        } catch {
            continue;
        }
        const at = Array.isArray(list) ? list.indexOf(id) : -1;
        if (at >= 0) return { before: list[at - 1] ?? null, after: list[at + 1] ?? null };
    }

    return { before: null, after: null };
}

const USAGE_COLUMNS = ['session', 'hour', 'model', ...USAGE_KEYS, 'above', 'split', ...LONG_KEYS, ...FAST_KEYS, 'speed', 'subagent'];

/** A session's token rows (HourlyUsage.rows) into the index; $subagent 1: its subagents' calls (lib/subagents.mjs). */
function insertUsage(db, id, rows, subagent = 0) {
    const insert = db.query(`insert into usage (${USAGE_COLUMNS.join(', ')}) values (${USAGE_COLUMNS.map(() => '?').join(',')})`);
    for (const r of rows) insert.run(...USAGE_COLUMNS.map((c) => (c === 'session' ? id : c === 'subagent' ? subagent : r[c] ?? null)));
}

/** A day: a Claude Code session whose file changed within it may have a subagent at work still, writing its own file. */
const SUBAGENTS_BUSY_MS = 86_400_000;

/**
 * Whether session $s (its file's $stat) is as the index read it ($before: source_mtime, source_size, subagents,
 * sub_bytes): its file the same, and for a Claude Code session whose file changed within the last day, its subagents'
 * transcripts too (how many, how big). A subagent still at work when its session was read writes on in its own file;
 * an older session's subagents are done (their end is written in the session's file), and not listed again.
 */
function unchanged(before, stat, s, now = Date.now()) {
    if (!before || before.source_mtime !== Math.floor(stat.mtimeMs) || before.source_size !== stat.size) return false;
    if (s.agent !== 'claude-code' || now - stat.mtimeMs > SUBAGENTS_BUSY_MS) return true;
    const files = subagentFiles(s.path, s.id);

    return files.length === (before.subagents ?? 0) && files.reduce((n, f) => n + f.size, 0) === (before.sub_bytes ?? 0);
}

/**
 * Counts session $s's tokens again from its file at $prices's thresholds, in place of the counts kept: the rest of what
 * the index has of it stays as read. false when its file is no longer there (its counts stay as they are).
 */
export async function recountUsage(db, s, prices) {
    const stat = statSync(s.path, { throwIfNoEntry: false });
    if (!stat) return false;
    const read = await readSession(s, { earlier: (first) => earlierOf(db, s.id, first), prices });
    db.transaction(() => {
        db.query('delete from usage where session = ?').run(s.id);
        insertUsage(db, s.id, read.usage.rows(stat.mtimeMs));
        insertUsage(db, s.id, read.subUsage.rows(stat.mtimeMs), 1);
    })();

    return true;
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
export async function readSession({ agent, id, path }, { earlier = () => [], prices = null } = {}) {
    // Each slimmed line with its line's uuid, to leave the copied ones out once it is known which they are.
    const lines = [];
    const uuids = [];
    // Each uuid's line time, beside it: which of two sessions sharing lines came first.
    const stamps = [];
    // A file the agent edited in another git repository goes from that repository's root, under its name (root), as the
    // send has it (lib/slim.mjs, repositoryOf): its change is kept, and placed by its whole path (indexSession, placeChange).
    const ctx = { repositoryOf: fileRepository };
    let title = null;
    // Cursor's transcript says no folder: its hooks' notes, or the folder its transcripts' folder is named after
    // (lib/cursor.mjs, cursorFolder). Given to the slimming as the session's folder, so its edits have paths in it.
    let cwd = agent === 'claude-code' ? sessionCwd({ agent, path, id }) : agent === 'cursor' ? cursorFolder(id, path) : null;
    if (agent === 'cursor' && cwd) ctx.cwd = cwd;
    let [branch, headStart, forkOf, continues] = [null, null, null, null];
    if (agent === 'claude-code') headStart = readSidecar(id)?.head ?? null;
    let own = 0;
    const usage = new HourlyUsage(prices);
    const spent = [];
    // Who started it (children.mjs): the sessions its start calls started, a Codex subagent's parent thread, whether a
    // program ran it (a Claude Code session's first line of its own: entrypoint sdk-…).
    const startCalls = new StartCalls();
    const runAnswers = [];
    let launcher = null;
    let program = null;
    // The Claude Code session that ran this one as a program, when its file says so (children.mjs, ranBy).
    let ranFrom = null;
    // A Claude Code session's subagents (lib/slim.mjs, SUBAGENTS): read as the plugin sends them, kept beside its turns
    // for the viewer and the search (store.mjs, subagents). Each Agent call keeps whose it is (.meta.json, read first).
    const links = agent === 'claude-code' ? new SubagentLinks() : null;
    const subs = links ? chainSubagents([path]) : null;
    if (links) {
        for (const f of subs.files) links.meta(agentOf(f.path), f.meta);
        ctx.subagents = links.calls;
    }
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
            links?.add(d);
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
                // Its own meta only: an earlier rollout of the thread (rolloutFiles) has its own thread's.
                if (agent === 'codex' && d.payload?.id === id) launcher ??= codexParent(d.payload, id);
            }
            if (agent === 'claude-code' && d.type === 'derived-from') ranFrom ??= ranBy(d, id);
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
            if (agent === 'claude-code') {
                if (program === null && (d.type === 'user' || d.type === 'assistant')) program = typeof d.entrypoint === 'string' && d.entrypoint.startsWith('sdk');
                startCalls.line(d);
            }
            if (d.isCompactSummary === true) continue;
            // The tokens, read before slimming drops them; a Claude Code line only once it is known not to be a copy.
            if (agent === 'claude-code') {
                if (d.type === 'assistant' && d.message?.usage) spent.push([typeof d.uuid === 'string' ? d.uuid : null, { type: 'assistant', timestamp: d.timestamp, message: { id: d.message.id, model: d.message.model, usage: d.message.usage } }]);
            } else usage.add(d);
            const out = slimLine(d, ctx);
            if (out) lines.push([typeof d.uuid === 'string' ? d.uuid : null, JSON.stringify(out)]);
            // An answer that gives a workflow run's id: slimming names the run on the first of them only (where its block
            // stands), which may be a copy of the session this one continues (runNamed, below).
            const run = d.toolUseResult && typeof d.toolUseResult === 'object' ? d.toolUseResult.runId : null;
            if (out && typeof run === 'string') runAnswers.push({ run, uuid: typeof d.uuid === 'string' ? d.uuid : null, at: lines.length - 1, d });
        }
    }
    // A continued conversation: the lines it shares with the session read before that it shares the most with. They
    // were that one's, and stay there; this one is its continuation.
    let inherited = new Set();
    let left = [];
    // The session its copied lines came from: continued (best) or forked (forkOf, in the same family).
    let origins = [];
    if (agent === 'claude-code' && uuids.length) {
        let best = null;
        const family = earlier(uuids[0]);
        for (const before of family) {
            // Not one that holds copies of this one's lines: a fork of it (they carry this session's id, and it leaves
            // them out as not its own), or one that continues it. Taken for its predecessor, the lines would be no one's.
            if (before.forkOf === id || before.continues === id) continue;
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
        origins = [best?.path, forkOf && forkOf !== best?.id ? family.find((f) => f.id === forkOf)?.path : null].filter(Boolean);
    }
    // The version an edit went back on comes first, where the site has it in the conversation as the plugin sends it.
    // A run whose first answer here is a copy of the session this one continues (that one began it, and its block
    // stands there): this session resumed it, and its own first answer that gives the id is where its block stands
    // here. The answer slimmed again as the first: the run's agents this session ran are in its folder.
    for (const run of new Set(runAnswers.map((a) => a.run))) {
        const answers = runAnswers.filter((a) => a.run === run);
        if (!answers[0].uuid || !inherited.has(answers[0].uuid)) continue;
        const mine = answers.find((a) => !a.uuid || !inherited.has(a.uuid));
        const again = mine ? slimLine(mine.d, { ...ctx, runsNamed: { ...ctx.runsNamed, [run]: false } }) : null;
        if (again) lines[mine.at][1] = JSON.stringify(again);
    }
    const kept = [...left, ...lines.filter(([uuid]) => !uuid || !inherited.has(uuid)).map(([, json]) => json)];
    for (const [uuid, d] of spent) if (!uuid || !inherited.has(uuid)) usage.add(d);
    // Its subagents' model calls (lib/subagents.mjs), counted apart (usage.subagent), but those of the transcripts it
    // copied from the session it continues or forked: that one's.
    const subFiles = agent === 'claude-code' ? subagentFiles(path, id) : [];
    const subUsage = new HourlyUsage(prices);
    const skip = origins.length ? await subagentMessages(origins) : new Set();
    if (subFiles.length) await countSubagents(subUsage, path, { files: subFiles, skip });
    // Their conversations, but the copies of those the session it continues or forked ran (that one's), after its own
    // lines and through the same privacy check, as the plugin sends them: their turns are read apart (sessionSubagents).
    let parts = null;
    if (links && subs.files.length) {
        const theirs = origins.length ? subagentIds(origins) : new Set();
        const given = subs.files.filter((f) => !theirs.has(agentOf(f.path)));
        await readSubagentLines(given, links);
        const own = (raw) => {
            const counter = new UsageCounter(prices);
            for (const d of raw) if (d.type === 'assistant' && !(typeof d.message?.id === 'string' && skip.has(d.message.id))) counter.add(d);
            return counter.result();
        };
        // One that has not reported is running while the session is (its file written within RUNNING_MS).
        const live = Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < RUNNING_MS;
        if (given.length) parts = slimmedSubagents(given, links, { journals: subs.journals, live, ctx, usage: own });
    }
    const scan = privacyScan();
    const checked = scan.jsonl(parts?.heads.length ? `${kept.join('\n')}\n${joinSubagents(parts)}` : kept.join('\n'));
    // Every session it keeps, also one whose one prompt the agent never answered (the site's page wants two turns).
    const turns = transcriptTurns(checked, { fewest: 1 }) ?? [];
    const subagents = parts?.heads.length ? sessionSubagents(checked) : { subagents: [], workflows: [] };
    // The agent's name for the session is shown and searched like its text: checked the same way.
    const shownTitle = title ? scan.text(title) : null;
    const { found, paths } = scan.summary();

    return {
        turns, title: shownTitle, cwd, branch, headStart, forkOf: forkOf === continues ? null : forkOf, continues, uuids, stamps,
        redacted: Object.values(found).reduce((n, c) => n + c, 0), homePaths: paths, usage, subUsage, subFiles, subagents,
        // A start a continuation copied was the earlier session's.
        starts: startCalls.found.filter((x) => !x.uuid || !inherited.has(x.uuid)).map((x) => x.ref), launcher, ranBy: ranFrom, program: Boolean(program),
        // The folders its changes' paths are from, by their root's name ('' the session's own): lib/places.mjs, foldersOf.
        folders: foldersOf({ ...ctx, cwd: ctx.cwd ?? cwd }),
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
 * What the plugin's git snapshots of session $id (in $dir: lib/snapshots.mjs) saw change between its turns, as rows of
 * tree_changes (store.mjs): {snapshots: how many, readable, rows}, or null when it has none. Each file changed in an
 * interval of two snapshots, with who changed it (by: agent, or human between a stop and the next prompt), its path
 * from the session's folder ($cwd; a file outside it is left out, as the session's own edits outside it are), the turn
 * it is at (the agent's last turn in the interval; for the person's edits, the prompt they led to) and the request
 * before that turn (changes.mjs), whether an edit of the agent's ($changes, the session's and its subagents') changed
 * the file in the interval too (edited), and its diff checked for secrets as the session's text is, packed.
 */
export function readTree(id, turns, cwd, changes, dir = snapshotDir(), subagents = [], tree = null, project = undefined) {
    // The agent at work: its words, and its calls with their answers (as lib/snapshots.mjs agentTimes reads the lines
    // with the agent's tool_use, the send's way), and its subagents' ($subagents: [{id, cursor, turns}]), which go on
    // after its stop when they run in the background.
    const agentTimes = [...turns, ...subagents.flatMap((s) => s.turns)].filter((t) => !t.rewound && t.role !== 'user' && typeof t.at === 'number').map((t) => t.at);
    const scan = privacyScan();
    // The facts first, into the store that outlives the index ($tree: tree-store.mjs), then read back from it: one way
    // for snapshots still there and for those gone after their 14 days. Without a store (a reading of one session alone),
    // the snapshots as they are.
    const got = snapshotIntervals(id, agentTimes, dir);
    if (tree && got?.readable) recordTree(tree, id, got, scan);
    const facts = tree ? treeFacts(tree, id) : got ? {
        snapshots: got.snapshots, root: got.root,
        intervals: got.intervals.map((i) => ({ base: got.root, from: Date.parse(i.from), from_kind: i.from_kind, to: Date.parse(i.to), to_kind: i.kind, changes: i.changes })),
    } : null;
    if (!facts) return null;
    const slash = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
    const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
    const here = slash(cwd ?? facts.root);
    // The session's folder within the folder an interval's paths start at: its files are kept by their path from there.
    // The same place however spelt (lib/paths.mjs): git gives the snapshots' root as F:/dev/x, a session ran in E:\dev\x
    // through a junction.
    const prefixOf = (start) => {
        const rest = placeFrom(slash(start ?? facts.root ?? here), here);
        return rest === null ? null : rest === '' ? '' : `${rest}/`;
    };
    const timed = turns.map((t, cursor) => ({ t, cursor })).filter(({ t }) => !t.rewound && typeof t.at === 'number');
    // The folder each shell call starts in, the session's and each subagent's (changes.mjs, commandFolders).
    const folders = commandFolders(turns, here);
    const subFolders = new Map(subagents.map((s) => [s.id, commandFolders(s.turns, here)]));
    const rows = [];
    facts.intervals.forEach((interval) => {
        const [from, to] = [interval.from, interval.to];
        const prefix = prefixOf(interval.base);
        if (prefix === null) return;
        // Who changed what it holds, worked out now (as lib/snapshots.mjs gitChangeLines tells it): the agent up to a
        // stop, or when it was at work in between; up to a prompt or a start, the person.
        const agentWrote = agentTimes.some((t) => t > from && t <= to);
        interval = { ...interval, by: (interval.to_kind === 'prompt' || interval.to_kind === 'start') && !agentWrote ? 'human' : 'agent' };
        // The person's edits are before the prompt they led to (the hook takes the snapshot as it is sent: within a
        // minute of the interval's end); the agent's, at its last turn. An interval that ends at a session's start is the
        // time between sessions: no prompt led to it, and the next one, maybe days later, is about something else
        // (changed 30.11.2026).
        // Nor after a long quiet (QUIET_MS): when in it the person made the change is not known.
        const lead = interval.by === 'human' && interval.to_kind !== 'start' && to - from <= QUIET_MS ? timed.find(({ t }) => isPrompt(t) && t.at >= to - 2000 && t.at <= to + LEAD_MS) ?? null : null;
        // The agent's: its own last turn before the prompt the interval ended at (the snapshot's time is cut to the second,
        // and the slack for it took that prompt, or the answer to it, for the agent's turn and its request for the edit's:
        // changed 30.11.2026).
        const ending = interval.to_kind === 'prompt' ? timed.find(({ t }) => isPrompt(t) && t.at > from && t.at >= to - 2000)?.cursor ?? Infinity : Infinity;
        const cursor = interval.by === 'human'
            ? (lead ?? timed.filter(({ t }) => t.at <= to).at(-1))?.cursor ?? null
            : timed.filter(({ t, cursor: c }) => t.role !== 'user' && t.at <= to + 2000 && c < ending).at(-1)?.cursor ?? null;
        // The person's change has a request only when a prompt led to it.
        const [requestCursor, request] = cursor === null || (interval.by === 'human' && !lead) ? [null, null] : requestBefore(turns, cursor);
        for (const change of interval.changes) {
            const kept = gitPath(change.path);
            if (prefix && !same(kept.slice(0, prefix.length), prefix)) continue;
            // Kept by its path from the repository's root (the snapshots' root), as every change of the index is
            // (lib/places.mjs); from the session's folder for the commands that name it.
            const path = kept.slice(prefix.length);
            // The agent's shell call in the interval that names the file, its own or a subagent's: one that writes it by its
            // text first (changes.mjs, commandWrites), the last of them. What makes the change the agent's: a snapshot sees the
            // whole working tree, and sessions of other folders write into it too (a sync script run from another repository).
            // The file by its path, from the folder each call starts in (commandFolders: the shell keeps a cd from one call
            // to the next; a cd in a call moves it on).
            const file = `${here}/${path}`;
            const calls = interval.by !== 'agent' ? [] : [
                ...timed.filter(({ t }) => t.at >= from - 2000 && t.at <= to + 2000 && isShellCall(t)).map(({ t, cursor: c }) => ({ t, cursor: c, agent: null, dir: folders.get(c) ?? here })),
                ...subagents.flatMap((s) => s.turns.map((t, k) => ({ t, k })).filter(({ t }) => typeof t.at === 'number' && t.at >= from - 2000 && t.at <= to + 2000 && isShellCall(t)).map(({ t, k }) => ({ t, cursor: s.cursor, agent: s.id, dir: subFolders.get(s.id)?.get(k) ?? here }))),
            ].map((c) => ({ ...c, writes: commandWrites(shellCommand(c.t), { file, cwd: c.dir }) })).filter((c) => c.writes);
            const call = calls.filter((c) => c.writes === 'writes').at(-1) ?? calls.at(-1) ?? null;
            const edited = interval.by === 'agent' && changes.some((c) => c.kind === 'file' && c.value === kept && (project === undefined || c.project === undefined || c.project === project) && c.turn_at !== null && c.turn_at * 1000 > from - 1000 && c.turn_at * 1000 <= to + 1000);
            rows.push({
                seq: rows.length, path: kept, dir: slash(realPlace(slash(interval.base ?? facts.root ?? here))), op: change.op, by: interval.by, cursor, request_cursor: requestCursor, request,
                from_at: Math.floor(from / 1000), at: Math.floor(to / 1000), additions: change.additions ?? null, deletions: change.deletions ?? null,
                edited, command: call?.cursor ?? null, command_agent: call?.agent ?? null, writes: call?.writes ?? null, truncated: Boolean(change.truncated), withheld: change.withheld ?? null,
                data: !change.withheld && typeof change.diff === 'string' && change.diff ? packJson(scan.text(change.diff)) : null,
            });
        }
    });

    return { snapshots: facts.snapshots, readable: true, rows };
}

/** $work, its failure told with the store it is of ($name): which of the two a "database is locked" is. */
function inStore(name, work) {
    try {
        return work();
    } catch (e) {
        if (e && typeof e.message === 'string' && /locked|busy|full|corrupt|readonly/i.test(e.message)) e.message = `${name}: ${e.message}`;
        throw e;
    }
}

/**
 * A session's file changes ($changes, changesOf) placed by lib/places.mjs: each in the repository its file is in, by
 * its path from that repository's root, with that repository's project and root folder (dir, as the session spelt
 * it); a file in no repository, from the folder it was given from (dir), with the session's $project. $folders: the
 * folders the paths are from, by their root's name (readSession, folders; '' the session's own).
 */
export function placeChanges(changes, folders, project) {
    return changes.map((c) => {
        if (c.kind !== 'file') return c;
        const { root, ...change } = c;
        const dir = folders?.get(root ?? '') ?? null;
        const found = dir ? placeOf(`${dir}/${c.value}`) : null;
        // The folder by its real path (lib/paths.mjs): where the file is on this disk, whatever way the session reached
        // it (a junction, a share).
        const real = (d) => (d ? realPlace(d).replace(/\\/g, '/') : null);
        if (found) return { ...change, value: found.path, project: found.project, dir: real(found.dir) };

        return { ...change, project: root ? null : project, dir: real(dir) };
    });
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

/**
 * How many of the files a subagent's turns changed are outside the project: each file once, by root/path, outside as
 * its last change says (transcriptHtml.ts subCounts, the count of a conversation read whole).
 */
export function filesOutside(turns) {
    const changed = new Map((turns ?? []).filter((t) => t.change).map((t) => [`${t.change.root ?? ''}/${t.change.path}`, t.change.outside === true]));
    return [...changed.values()].filter(Boolean).length;
}

/**
 * A session's subagents and workflow runs ({subagents, workflows}: sessionSubagents) as the index keeps them, in the
 * order the plugin sends them (a run before its agents): {rows: [{id, kind, cursor, head, view}], views}. cursor: the
 * session's turn that started it (its Agent call, or its result: sub; a workflow run's Workflow result: run); a nested
 * subagent's is its top subagent's, a workflow agent's its run's; null when no turn of the session names it. head: what
 * the lists show, without its turns (view, the subagent as read, has them).
 */
export function subagentRows(read, turns) {
    const views = read?.subagents ?? [];
    const workflows = read?.workflows ?? [];
    const callAt = new Map();
    turns.forEach((t, i) => {
        for (const key of [t.sub, t.run]) if (typeof key === 'string' && !callAt.has(key)) callAt.set(key, i);
    });
    const byId = new Map(views.map((v) => [v.id, v]));
    // Those no call starts, by the site's rule (lib/turns.mjs unplacedSubagents, over the session's turns and all its
    // subagents'): drawn after the session's last turn, as a group of their own. A nested one whose call is not in its
    // parent's conversation is one of them; a workflow agent goes with its run.
    const unplaced = unplacedSubagents(turns, views);
    const [lostSubs, lostRuns] = [new Set(unplaced.subagents), new Set(unplaced.runs)];
    const cursorOf = (v, depth = 0) => {
        if (v.run) return lostRuns.has(v.run) ? null : callAt.get(v.run) ?? null;
        if (lostSubs.has(v.id)) return null;
        if (callAt.has(v.id)) return callAt.get(v.id);
        return v.parent && byId.has(v.parent) && depth < 8 ? cursorOf(byId.get(v.parent), depth + 1) : null;
    };
    const runHead = (w) => ({ ...w, unplaced: lostRuns.has(w.id) });
    const prompted = turns.filter(isPrompt).map((t) => (typeof t.at === 'number' ? t.at : null));
    const rows = [];
    const placed = new Set();
    for (const v of views) {
        const run = v.run ? workflows.find((w) => w.id === v.run) : null;
        if (run && !placed.has(run.id)) {
            placed.add(run.id);
            rows.push({ id: run.id, kind: 'workflow', cursor: lostRuns.has(run.id) ? null : callAt.get(run.id) ?? null, head: runHead(run), view: null });
        }
        const { turns: _turns, ...head } = v;
        // Where its report came into the session (a turn of origin subagent, its id): a background one's, later than its
        // call. null when the session's turns hold none (a foreground one's comes with its call; an old background
        // one's notification is no turn).
        const report = turns.findIndex((t) => t.origin?.kind === 'subagent' && t.origin.id === v.id);
        // turn_count: its turns as the renderer counts them (subagentTurnCount: what it was told and what it said, not
        // its tool calls and their answers), the same before it is read, in parts and whole. files_outside: how many of
        // the files it changed are outside the project, over its whole conversation, as the renderer counts a whole one
        // (transcriptHtml.ts subCounts: a file once by root/path, outside true), for a view that reads it in parts.
        rows.push({
            id: v.id, kind: 'subagent', cursor: cursorOf(v), view: v,
            head: {
                ...head, turn_count: subagentTurnCount(v.turns), files_outside: filesOutside(v.turns), unplaced: lostSubs.has(v.id), report_cursor: report >= 0 ? report : null, report_at: report >= 0 ? (turns[report].at ?? null) : null,
                // A stopped one: in which of the person's prompts (the last they sent by then), as the renderer counts it
                // over the whole session (withReports), for a view that draws it a part at a time.
                ...(v.stopped?.at != null ? { stopped: { at: v.stopped.at, prompt: v.stopped.prompt ?? (prompted.filter((at) => at !== null && at <= v.stopped.at).length || null) } } : {}),
            },
        });
    }
    for (const w of workflows) if (!placed.has(w.id)) rows.push({ id: w.id, kind: 'workflow', cursor: lostRuns.has(w.id) ? null : callAt.get(w.id) ?? null, head: runHead(w), view: null });

    return { rows, views };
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
    const known = new Map((opened?.db.query('select id, source_mtime, source_size, subagents, sub_bytes from sessions').all() ?? []).map((r) => [r.id, r]));
    opened?.db.close();
    const counts = { found: 0, indexed: known.size, waiting: 0, new: 0, changed: 0, agents: {} };
    const cutoff = keepCutoff(home, now);
    for (const s of allSessions({ env, now, days: ALL_DAYS }).filter((x) => kept(x, cutoff))) {
        const stat = statSync(s.path, { throwIfNoEntry: false });
        if (!stat) continue;
        counts.found++;
        const before = known.get(s.id);
        // As a run tells it (unchanged): a Claude Code session of the last day whose subagents wrote since waits too.
        if (unchanged(before, stat, s, now)) continue;
        counts.waiting++;
        counts[before ? 'changed' : 'new']++;
        counts.agents[s.agent] = (counts.agents[s.agent] ?? 0) + 1;
    }

    return { ...counts, ms: Date.now() - t0 };
}
