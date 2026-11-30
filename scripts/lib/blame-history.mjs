/**
 * What git knows of a block of lines' past, for Blame's Earlier versions (serve-blame.mjs, blame.history): the block
 * of the working tree's file mapped onto HEAD (git diff -U0 HEAD), the change not committed yet when the block has
 * one, and each commit that changed the block, newest first, with the block's hunk there (git log -L, which follows
 * the block through edits and the file through renames: one git run for the whole past of a block, a third of a second
 * on this computer's files, where a blame at each parent would be one run a version).
 *
 *   {head: {from, to} | null (the block has no line in HEAD: all of it is new), uncommitted: Hunk | null,
 *    commits: [{sha, parents, committed_at, author_time, author, subject, path, from_path (the name it had before,
 *    when the commit renamed it), hunk: Hunk}]}
 *   Hunk: {old_start, old_count, new_start, new_count, lines: [" kept", "-removed", "+added"]}
 */
import { git } from './blame.mjs';

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** A diff's hunks (unified, -U0 or not): [{old_start, old_count, new_start, new_count, lines}]. */
function hunks(text) {
    const out = [];
    let hunk = null;
    for (const raw of String(text).split('\n')) {
        const line = raw.replace(/\r$/, '');
        const m = HUNK.exec(line);
        if (m) {
            hunk = { old_start: Number(m[1]), old_count: m[2] === undefined ? 1 : Number(m[2]), new_start: Number(m[3]), new_count: m[4] === undefined ? 1 : Number(m[4]), lines: [] };
            out.push(hunk);
        } else if (hunk && /^[ +-]/.test(line)) hunk.lines.push(line);
    }

    return out;
}

/**
 * The block from..to of the working tree's file onto HEAD, by the file's change not committed ($changes: -U0 hunks):
 * {head: {from, to} | null, uncommitted: Hunk | null}. A line the change added has no line in HEAD; a line it replaced
 * or removed inside the block is the block's in HEAD too. $text(n): the working tree's line n.
 */
export function mapToHead(changes, from, to, text) {
    const end = (h) => (h.new_count ? h.new_start + h.new_count - 1 : h.new_start);
    // A hunk is the block's when its new lines are in it, or, a removal, when it lies between two of its lines.
    const inside = (h) => (h.new_count ? h.new_start <= to && end(h) >= from : h.new_start >= from && h.new_start < to);
    const toHead = (w) => {
        let shift = 0;
        for (const h of changes) {
            if (h.new_count && w >= h.new_start && w <= end(h)) return null;
            if (w > end(h)) shift += h.new_count - h.old_count;
        }
        return w - shift;
    };
    const head = [];
    for (let w = from; w <= to; w++) {
        const at = toHead(w);
        if (at !== null) head.push(at);
    }
    const mine = changes.filter(inside);
    for (const h of mine) for (let k = 0; k < h.old_count; k++) head.push(h.old_start + k);
    const range = head.length ? { from: Math.min(...head), to: Math.max(...head) } : null;
    if (!mine.length) return { head: range, uncommitted: null };
    // The block as it is now against HEAD: its lines, the removed ones where they were.
    const lines = [];
    const shown = new Set();
    for (let w = from; w <= to; w++) {
        for (const h of mine) {
            if (shown.has(h)) continue;
            const starts = h.new_count ? w === Math.max(h.new_start, from) : w === h.new_start + 1;
            if (!starts) continue;
            shown.add(h);
            for (const l of h.lines) if (l.startsWith('-')) lines.push(l);
        }
        const added = mine.some((h) => h.new_count && w >= h.new_start && w <= end(h));
        lines.push(`${added ? '+' : ' '}${text(w) ?? ''}`);
    }

    return { head: range, uncommitted: { old_start: range?.from ?? 0, old_count: lines.filter((l) => !l.startsWith('+')).length, new_start: from, new_count: to - from + 1, lines } };
}

/** git log -L's answer: each commit with the block's hunk there, and the file's name before and after. */
export function parseLineLog(text) {
    const commits = [];
    for (const chunk of String(text).split('\x01').slice(1)) {
        const [head, ...rest] = chunk.split('\n');
        const [sha, parents, committedAt, authorTime, author, ...subject] = head.replace(/\r$/, '').split('\t');
        if (!/^[0-9a-f]{40}$/.test(sha ?? '')) continue;
        const body = rest.join('\n');
        const before = /^--- (?:a\/(.+)|\/dev\/null)$/m.exec(body);
        const after = /^\+\+\+ b\/(.+)$/m.exec(body);
        const [hunk] = hunks(body);
        if (!hunk) continue;
        const path = after?.[1]?.replace(/\r$/, '') ?? null;
        const fromPath = before?.[1]?.replace(/\r$/, '') ?? null;
        commits.push({
            sha, parents: (parents ?? '').split(' ').filter(Boolean), committed_at: committedAt || null, author_time: authorTime || null, author: author ?? null,
            subject: subject.join('\t') || null, path, ...(fromPath && fromPath !== path ? { from_path: fromPath } : {}), hunk,
        });
    }

    return commits;
}

/**
 * The past of the block from..to of $path (from $root) as above. $text(n): the working tree's line n. A file git does
 * not track ($tracked false: new, not added yet, or one it ignores) has no past: the block all new, not committed.
 */
export async function rangeHistory({ root, path, from, to, text, tracked = true }) {
    if (!tracked) {
        const lines = [];
        for (let n = from; n <= to; n++) lines.push(`+${text(n) ?? ''}`);
        return { head: null, uncommitted: { old_start: 0, old_count: 0, new_start: from, new_count: lines.length, lines }, commits: [] };
    }
    const changes = hunks(await git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', 'HEAD', '--', path]));
    const { head, uncommitted } = mapToHead(changes, from, to, text);
    const commits = head ? parseLineLog(await git(root, ['log', '--no-color', '-M', `-L${head.from},${head.to}:${path}`, '--format=%x01%H%x09%P%x09%cI%x09%aI%x09%an%x09%s'])) : [];

    return { head, uncommitted, commits };
}
