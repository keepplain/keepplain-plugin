/**
 * The "git-changes" lines a send puts into a session (keepplain.mjs, prepare), from what tree.db keeps of the git
 * snapshots (tree-store.mjs): one source of the facts for the index and for the site, so a session sent after its
 * snapshots went (14 days) still goes with its working tree's changes. The form is the one lib/snapshots.mjs
 * gitChangeLines gives the site ({type, timestamp, by, changes, commits}): the site is not changed.
 *
 * A session's snapshots still there are read first, by the index's own way (snapshotIntervals, then recordTree with the
 * privacy check the index makes), so a session not indexed yet has its facts written as the index would write them;
 * then the lines are made from tree.db. Who changed what is worked out as gitChangeLines does it, from the times of the
 * agent's lines of the session as it is sent. The index off: tree.db is not written; the snapshots are read as before
 * (gitChangeLines), and where they are gone, tree.db's facts still there are read, written by an earlier time it was
 * on. Under Node (no bun:sqlite): null, the snapshots as before.
 *
 * Differences from the lines made from the snapshots, all of them told: a diff is the one tree.db keeps, checked for
 * secrets when it was written (the send checks it again; a value the person would have kept in the preview is already
 * replaced), cut as the snapshots' own; an interval written before tree.db's schema 3 has no commits known: its line
 * goes without commits (the site reads none), not with commits made up. An interval with neither changes nor commits
 * is not sent.
 */
import { existsSync } from 'node:fs';
import { gitChangeLines, snapshotDir, snapshotIntervals } from '../lib/snapshots.mjs';
import { privacyScan } from '../lib/privacy-settings.mjs';
import { clearedSessions, openTree, recordTree, treeFacts, treePath } from './tree-store.mjs';

/** A fact's change in the order and form gitFileChange gives one. */
function changeOf(c) {
    return {
        path: c.path, ...(c.from ? { from: c.from } : {}), op: c.op, additions: c.additions, deletions: c.deletions,
        ...(c.withheld ? { withheld: c.withheld } : c.diff !== undefined ? { diff: c.diff, ...(c.truncated ? { truncated: true } : {}) } : {}),
    };
}

/** The lines of a session's facts ($facts: treeFacts), by gitChangeLines's rule of who changed it, from $times. */
export function linesOfFacts(facts, times = []) {
    const lines = [];
    for (const i of facts?.intervals ?? []) {
        const commits = Array.isArray(i.commits) ? i.commits : null;
        if (!i.changes.length && !commits?.length) continue;
        const agentWrote = times.some((t) => t > i.from && t <= i.to);
        const by = (i.to_kind === 'prompt' || i.to_kind === 'start') && !agentWrote ? 'human' : 'agent';
        lines.push({ type: 'git-changes', timestamp: new Date(i.to).toISOString(), by, changes: i.changes.map(changeOf), ...(commits ? { commits } : {}) });
    }

    return lines;
}

/**
 * The git-changes lines of sessions $ids (a session and the ones it continues, oldest first) for a send, $times the
 * agent's lines' times. {lines, from: "tree" | "snapshots"} per what they came from; null under Node.
 */
export async function treeChangeLines(ids, times, { home, indexOn, dir = snapshotDir() }) {
    if (!globalThis.Bun) return null;
    const lines = [];
    const from = new Set();
    const tree = indexOn ? await openTree(home) : existsSync(treePath(home)) ? await openTree(home, { readonly: true }) : null;
    try {
        const scan = indexOn ? privacyScan() : null;
        for (const id of ids) {
            const got = snapshotIntervals(id, times, dir);
            if (indexOn) {
                if (got?.readable) recordTree(tree, id, got, scan);
            } else if (got?.readable) {
                // The index off: nothing written; the snapshots there are read as before.
                lines.push(...gitChangeLines(id, times, dir));
                from.add('snapshots');
                continue;
            }
            // What the person cleared (Storage) is gone: nothing of it goes.
            if (!tree || clearedSessions(tree).has(id)) continue;
            const facts = treeFacts(tree, id);
            if (!facts) continue;
            lines.push(...linesOfFacts(facts, times));
            from.add('tree');
        }
    } finally {
        tree?.close();
    }

    return { lines, from: [...from] };
}
