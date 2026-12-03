/**
 * What git knows of a block of lines' past, for Blame's Earlier versions (serve-blame.mjs, blame.history): the block
 * of the working tree's file mapped onto HEAD (git diff -U0 HEAD), the change not committed yet when the block has
 * one, and each commit that changed the block, newest first, with the block's hunk there (git log -L names them,
 * following the block through edits and the file through renames: one git run for the whole past of a block, where a
 * blame at each parent would be one run a version; the hunks are the commits' own diffs at the block, since -L's patch
 * changed with git 2.54).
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

/** A file's name on a diff's line ("--- a/x", "+++ b/x", "rename to x"): git ends it with a tab when it has a space. */
const named = (re, text) => re.exec(text)?.[1]?.replace(/\r$/, '').replace(/\t$/, '') ?? null;

/**
 * git log -L's answer: the commits that changed the block, newest first, the file's name in each and before it, and
 * the block's lines in each (block: {from, to}, its hunks' new sides: git follows the block commit by commit). Only
 * that is taken of it: the rest of its patch is not the same from one git to another (git 2.54, 86e986f1, routed it
 * through the standard diff: the lines it removed only where they sit before the block's, its lines outside the block
 * and their @@ old sides as the diff of those, one hunk a range), so the block's hunk in each commit is the commit's
 * own diff's (blockHunks).
 */
export function parseLineLog(text) {
    const commits = [];
    for (const chunk of String(text).split('\x01').slice(1)) {
        const [head, ...rest] = chunk.split('\n');
        const [sha, parents, committedAt, authorTime, author, ...subject] = head.replace(/\r$/, '').split('\t');
        if (!/^[0-9a-f]{40}$/.test(sha ?? '')) continue;
        const body = rest.join('\n');
        const path = named(/^\+\+\+ b\/(.+)$/m, body) ?? named(/^rename to (.+)$/m, body);
        const sides = hunks(body).filter((h) => h.new_count);
        if (!path || !sides.length) continue;
        const block = { from: Math.min(...sides.map((h) => h.new_start)), to: Math.max(...sides.map((h) => h.new_start + h.new_count - 1)) };
        const fromPath = named(/^--- a\/(.+)$/m, body) ?? named(/^rename from (.+)$/m, body);
        const created = /^--- \/dev\/null\r?$/m.test(body) || /^new file mode /m.test(body);
        commits.push({
            sha, parents: (parents ?? '').split(' ').filter(Boolean), committed_at: committedAt || null, author_time: authorTime || null, author: author ?? null,
            subject: subject.join('\t') || null, path, ...(fromPath && fromPath !== path ? { from_path: fromPath } : {}), ...(created ? { created } : {}), block,
        });
    }

    return commits;
}

/** $fn over $items, at most $limit at a time, the answers in the items' order. */
async function pooled(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i], i);
        }
    }));

    return out;
}

/**
 * The block's hunk in each commit git log -L named ($listed, newest first): the commit's own change against its first
 * parent, the two versions of the file diffed as two blobs under the names -L gave, at the block's lines there (the
 * lines it added at the block, the lines it removed or replaced there: mapToHead, as for the working tree). A commit
 * whose change does not touch the block (a rename alone) is no version.
 */
async function blockHunks(root, listed) {
    const diff = (from, to) => git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', from, to]).then(hunks);
    const got = await pooled(listed, 8, async ({ created, ...c }) => {
        const [blob, parent] = await Promise.all([
            git(root, ['cat-file', 'blob', `${c.sha}:${c.path}`]),
            created || !c.parents.length ? null : diff(`${c.parents[0]}:${c.from_path ?? c.path}`, `${c.sha}:${c.path}`),
        ]);
        const lines = blob.split('\n').map((l) => l.replace(/\r$/, ''));
        if (lines.at(-1) === '') lines.pop();
        // A file the commit made: all of it added, after line 0.
        const own = parent ?? [{ old_start: 0, old_count: 0, new_start: 1, new_count: lines.length, lines: lines.map((l) => `+${l}`) }];
        const { from, to } = c.block;
        const { head: before, uncommitted: hunk } = mapToHead(own, from, to, (n) => lines[n - 1]);
        if (!hunk) return null;
        // All of the block new in the commit: its place in the file before, as a diff says it (-k,0: after line k).
        const added = before ? null : own.find((h) => h.new_count && h.new_start <= to && h.new_start + h.new_count - 1 >= from);
        delete c.block;

        return { ...c, hunk: added ? { ...hunk, old_start: added.old_start } : hunk };
    });

    return got.filter(Boolean);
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
    const listed = head ? parseLineLog(await git(root, ['log', '--no-color', '-M', `-L${head.from},${head.to}:${path}`, '--format=%x01%H%x09%P%x09%cI%x09%aI%x09%an%x09%s'])) : [];
    const commits = listed.length ? await blockHunks(root, listed) : [];

    return { head, uncommitted, commits };
}
