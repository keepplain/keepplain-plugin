/**
 * The life cycle of a record over the disk, the main branch and activity (docs/memory-plan.md on the site, section 3;
 * stage M3). Three things that do not pass through an agent act on what the person confirmed (plan, principle 9: the
 * agent cannot switch a confirmed record off; only the person and these observations can):
 *
 *   - applicability (not stored): a record with a depends_on file anchor absent from the current working tree is not
 *     given here. In another branch or worktree where the file is on disk it is given as usual. The check is by disk,
 *     not by HEAD's sha: a delete without a commit does not change the sha (filterApplicable);
 *   - the "check" mark (stored, in force everywhere): a depends_on file anchor that was in the repository's main branch
 *     when the record was confirmed and is now gone from that branch flags the record. A new file from a feature branch
 *     never flags it: it was not in the main branch at confirm, so in_main_branch is 0. A rename git tracks moves the
 *     anchor instead of flagging (applyChecks, captureMainBranch). A flagged record is not given and waits in the inbox;
 *     the person alone clears it (clearCheck);
 *   - forgetting by activity (RuleUse::stale on the site, app/Services/TeamRules/RuleUse.php — activity, not the
 *     calendar): a record WITH triggers that has not matched a prompt nor been opened for STALE_SESSIONS sessions of its
 *     area and STALE_DAYS days is offered for the archive; a record without triggers cannot match, so it is never
 *     forgotten by activity, and neither is a decision. A candidate undecided for CANDIDATE_DAYS with no new link goes to
 *     the archive. Pinned and flagged records are left alone. Nothing here decides: forgetting is offered, the person acts (staleActive,
 *     expireCandidates).
 *
 * "Main branch" is the branch origin/HEAD points to; without a remote, the first of local main, master. When there is
 * none of those, there is no main branch and the check mark is never set — the current branch is NOT taken for the main
 * one, or applicability (this worktree's disk) and the check mark (the main branch's committed state) would collapse and
 * an uncommitted delete on an ordinary feature branch would raise a false "check". Membership is read from that branch's
 * tree (git cat-file), not the working disk — that is what tells the check mark from applicability.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gitRanOutOfTime, gitSkipped, gitTimeout, required } from '../lib/programs.mjs';
import { gitPath } from './changes.mjs';
import { areaWhere } from './memory-store.mjs';

const DAY = 86_400_000;
/** Sessions of the area that must have gone by, and days, before a triggered record is offered for the archive. */
export const STALE_SESSIONS = 10;
export const STALE_DAYS = 30;
/** Days an undecided candidate may wait before it goes to the archive on its own. */
export const CANDIDATE_DAYS = 30;

/** Null when git fails or gives nothing; once it ran out of its time, not asked again for a while (programs.mjs). */
let late = false;
const git = (cwd, args) => {
    late = gitSkipped();
    if (late) return null;
    const began = Date.now();
    try {
        return execFileSync(required('git'), ['-C', cwd, ...args], { encoding: 'utf8', timeout: gitTimeout(5000), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    } catch (error) {
        // Whether this command gave nothing because git ran out of its time: not an answer (fileInBranch).
        late = gitRanOutOfTime(error, began);

        return null;
    }
};

/**
 * The repository's main branch as a tree-ish, or null when it has none (above): origin/HEAD, else local main or master.
 * The current branch is deliberately NOT a fallback — without a real main branch the check mark is simply not set.
 */
export function mainBranch(root) {
    if (!root) return null;
    const head = git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    if (head) return head; // "origin/main"
    for (const b of ['main', 'master']) if (git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]) !== null) return b;

    return null;
}

/** Whether $path is in $branch's tree (git cat-file -e exits 0 when the blob is there). Null when git cannot say. */
export function fileInBranch(root, branch, path) {
    if (!root || !branch) return null;
    const out = git(root, ['cat-file', '-e', `${branch}:${path}`]);
    // Git that did not answer in time said nothing about the file: not that it is gone (that would flag the record).
    if (out === null && late) return null;

    return out !== null;
}

/** Paths git saw renamed away over $branch's reachable history: old path → new path (so a gone file that moved is not flagged). */
function renamedInBranch(root, branch) {
    const out = git(root, ['log', '-M', '--diff-filter=R', '--name-status', '--format=', '-n', '400', branch]) ?? '';
    const map = new Map();
    for (const l of out.split('\n')) {
        const m = /^R\d*\t(.+?)\t(.+)$/.exec(l.trim());
        if (m) map.set(gitPath(m[1]), gitPath(m[2]));
    }

    return map;
}

/**
 * The records applicable in the working tree at $root: those with no depends_on file anchor missing from disk (plan,
 * section 3, "Применимость"). With no root (no repository) every record is applicable: there is no tree to judge by.
 * Checks the working tree, not a git ref, so an uncommitted delete already hides the record here and nowhere else.
 */
export function filterApplicable(db, records, root) {
    if (!root || !records.length) return records;
    const ids = records.map((r) => r.id);
    const anchors = db.query(`select memory, value from memory_anchors where type = 'file' and role = 'depends_on' and memory in (${ids.map(() => '?').join(',')})`).all(...ids);
    if (!anchors.length) return records;
    const missing = new Set();
    const onDisk = new Map();
    for (const a of anchors) {
        if (missing.has(a.memory)) continue;
        let there = onDisk.get(a.value);
        if (there === undefined) {
            there = existsSync(join(root, a.value));
            onDisk.set(a.value, there);
        }
        if (!there) missing.add(a.memory);
    }

    return records.filter((r) => !missing.has(r.id));
}

/**
 * At confirm time, record for each depends_on file anchor whether the file is in the main branch (plan, section 3). A
 * file only on a feature branch is 0 and never flags the record later. Runs git, so the caller does it outside its own
 * write transaction. $root is the current working tree's repository; with none, the flags are left unknown (null).
 */
export function captureMainBranch(db, recordId, root) {
    if (!root) return;
    const branch = mainBranch(root);
    if (!branch) return;
    const anchors = db.query("select id, value from memory_anchors where memory = ? and type = 'file' and role = 'depends_on'").all(recordId);
    if (!anchors.length) return;
    const states = anchors.map((a) => ({ id: a.id, in_main: fileInBranch(root, branch, a.value) }));
    db.transaction(() => {
        for (const s of states) if (s.in_main !== null) db.query('update memory_anchors set in_main_branch = ? where id = ?').run(s.in_main ? 1 : 0, s.id);
    }).immediate();
}

/**
 * The check observation (plan, section 3): over the active records of the area, a depends_on file anchor that was in the
 * main branch at confirm (in_main_branch = 1) and is gone from it now flags the record — unless git tracked the file's
 * rename, when the anchor is moved to the new path and nothing is flagged. Pinned and already-flagged records are left.
 * Returns {flagged: [id], moved: [{memory, from, to}]}. Writes the flag and a check_flagged event.
 */
export function applyChecks(db, keys, stacks, root, { now = Date.now() } = {}) {
    const result = { flagged: [], moved: [] };
    if (!root || !keys?.length) return result;
    const area = areaWhere(keys, stacks);
    const rows = db.query(`select a.id as anchor, a.memory, a.value from memory_anchors a join memories m on m.id = a.memory
        where a.type = 'file' and a.role = 'depends_on' and a.in_main_branch = 1 and m.status = 'active' and m.pinned = 0 and m.check_flag = 0 and ${area.sql}`).all(...area.binds);
    if (!rows.length) return result;
    const branch = mainBranch(root);
    if (!branch) return result;
    let renamed = null;
    const flaggedMemories = new Set();
    for (const r of rows) {
        if (flaggedMemories.has(r.memory)) continue;
        const there = fileInBranch(root, branch, r.value);
        // Git did not answer: nothing is flagged on a guess; the next session's start checks again.
        if (there === null) break;
        if (there) continue; // still in the main branch
        if (renamed === null) renamed = renamedInBranch(root, branch);
        if (late) break;
        const to = renamed.get(gitPath(r.value));
        if (to) {
            db.transaction(() => db.query('update memory_anchors set value = ? where id = ?').run(to, r.anchor)).immediate();
            result.moved.push({ memory: r.memory, from: r.value, to });
            continue;
        }
        const reason = `the file ${r.value} it depends on was in the main branch when confirmed and is gone from it now`;
        db.transaction(() => {
            db.query('update memories set check_flag = 1, check_reason = ?, updated_at = ? where id = ? and check_flag = 0').run(reason, now, r.memory);
            db.query("insert into memory_events (memory, at, event, version, by, way, note) values (?, ?, 'check_flagged', (select version from memories where id = ?), 'system', 'disk', ?)").run(r.memory, now, r.memory, reason);
        }).immediate();
        flaggedMemories.add(r.memory);
        result.flagged.push(r.memory);
    }

    return result;
}

/** The person clears a record's check mark (plan, section 3: only the person removes it). {ok} or {ok: false, why}. */
export function clearCheck(db, id, { way = 'cli', now = Date.now() } = {}) {
    return db.transaction(() => {
        const m = db.query('select id, status, check_flag, version from memories where id = ?').get(Number(id));
        if (!m) return { ok: false, why: 'missing' };
        if (!m.check_flag) return { ok: false, why: 'not_flagged' };
        db.query('update memories set check_flag = 0, check_reason = null, updated_at = ? where id = ?').run(now, m.id);
        db.query("insert into memory_events (memory, at, event, version, by, way) values (?, ?, 'check_cleared', ?, 'person', ?)").run(m.id, now, m.version, way);

        return { ok: true };
    }).immediate();
}

/** The person pins or unpins a record (plan, section 3: only the person). A pinned record is never offered for the archive. */
export function setPinned(db, id, pinned, { way = 'cli', now = Date.now() } = {}) {
    return db.transaction(() => {
        const m = db.query('select id, pinned, version from memories where id = ?').get(Number(id));
        if (!m) return { ok: false, why: 'missing' };
        const to = pinned ? 1 : 0;
        if (m.pinned === to) return { ok: true, pinned: Boolean(to) };
        db.query('update memories set pinned = ?, updated_at = ? where id = ?').run(to, now, m.id);
        db.query("insert into memory_events (memory, at, event, version, by, way) values (?, ?, ?, ?, 'person', ?)").run(m.id, now, to ? 'pinned' : 'unpinned', m.version, way);

        return { ok: true, pinned: Boolean(to) };
    }).immediate();
}

/**
 * The index sessions of a record's area since $since (plan: activity, not the calendar). For a project record, the
 * sessions of its project keys ($keys); for a stack or everywhere record, every session on this computer — the index
 * holds no per-session stack, so the area is widened, which only offers the archive sooner and never hides a used
 * record (a match or an open resets the clock). $index is the local index store (store.mjs), $memory the memory store.
 */
function sessionsSince(index, record, keys, since) {
    const at = 'coalesce(ended_at, started_at, source_mtime)';
    if (record.scope === 'project' && keys.length) {
        return index.query(`select count(*) as n from sessions where ${at} > ? and project in (${keys.map(() => '?').join(',')})`).get(since, ...keys).n;
    }

    return index.query(`select count(*) as n from sessions where ${at} > ?`).get(since).n;
}

/**
 * The active records with triggers that have earned a forget offer (plan, section 3, "Забывание"; RuleUse::stale):
 * STALE_DAYS have passed and STALE_SESSIONS sessions of the area went by since the record was confirmed, last matched or
 * last opened, with no match or open in between. Records without triggers, pinned or flagged are not here, nor decisions:
 * a decision does not grow old because its part of the project went untouched for a month (memory-scope part 2). The person
 * decides; this only offers. Returns [{id, text, sessions, since}]. Needs the index for the session counts.
 */
export function staleActive(memory, index, { keys, stacks = [], now = Date.now() }) {
    if (!index || !keys?.length) return [];
    const area = areaWhere(keys, stacks);
    const records = memory.query(`select id, scope, project, stack, text, confirmed_at from memories
        where status = 'active' and triggers is not null and kind != 'decision' and pinned = 0 and check_flag = 0 and ${area.sql}`).all(...area.binds);
    if (!records.length) return [];
    const cutoff = now - STALE_DAYS * DAY;
    const out = [];
    for (const m of records) {
        const last = memory.query("select max(at) as a from memory_feeds where memory = ? and event in ('matched', 'opened')").get(m.id).a;
        const since = Math.max(m.confirmed_at ?? 0, last ?? 0);
        if (!since || since > cutoff) continue;
        const sessions = sessionsSince(index, m, keys, since);
        if (sessions >= STALE_SESSIONS) out.push({ id: m.id, text: m.text, sessions, since });
    }

    return out;
}

/**
 * Candidates undecided for CANDIDATE_DAYS with no new link go to the archive on their own (plan, section 3). Agent
 * candidates only; site candidates wait for a human. Writes the archive and an expired event. Returns [{id, text}].
 */
export function expireCandidates(memory, { now = Date.now() } = {}) {
    const cutoff = now - CANDIDATE_DAYS * DAY;
    const stale = memory.query("select id, text, version, created_at from memories where status = 'candidate' and source = 'agent' and created_at < ?").all(cutoff);
    const expired = [];
    for (const m of stale) {
        const lastLink = memory.query('select max(at) as a from memory_evidence where memory = ?').get(m.id).a ?? 0;
        // A candidate the person took out of the archive waits its full time again from then.
        const back = memory.query("select max(at) as a from memory_events where memory = ? and event = 'unarchived'").get(m.id).a ?? 0;
        if (Math.max(m.created_at, lastLink, back) >= cutoff) continue;
        memory.transaction(() => {
            const done = memory.query("update memories set status = 'archived', archive_reason = 'expired', updated_at = ? where id = ? and status = 'candidate'").run(now, m.id);
            if (!done.changes) return;
            memory.query("insert into memory_events (memory, at, event, version, text, by, way) values (?, ?, 'expired', ?, ?, 'system', 'queue')").run(m.id, now, m.version, m.text);
            expired.push({ id: m.id, text: m.text });
        }).immediate();
    }

    return expired;
}
