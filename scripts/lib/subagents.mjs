/**
 * Claude Code's subagents (the Agent tool, workflows): each runs in a transcript of its own beside its session's file,
 * <folder>/<session id>/subagents/agent-*.jsonl (a workflow's under subagents/workflows/…), every line isSidechain.
 * Their model calls are the session's spending: nowhere else are they written (no message of theirs is a line of the
 * session's file). The local index and the plugin count them with the session's own (lib/usage.mjs counts any assistant
 * line, sidechain or not).
 *
 * A session continued in the Claude app may start with copies of the earlier session's subagent transcripts (on the
 * owner's machine: of 18 continuations and forks with subagents on both sides, 10 copied files, 281 messages): those
 * messages are the earlier session's, and are left out where the earlier one's are (subagentMessages).
 *
 * Their conversations go with the session and are shown with it (lib/slim.mjs, SUBAGENTS: the contract, whose functions
 * read no disk): this file finds what they take, the transcripts and their .meta.json, a workflow run's journal
 * (chainSubagents), feeds their lines to the session's SubagentLinks (readSubagentLines), and slims them one transcript
 * at a time (slimmedSubagents). The plugin sends them (keepplain.mjs, prepare: the folders of every file of the chain,
 * one privacy check, the biggest conversations left out over the 20 MB limit); the local index keeps them for the app
 * and its search (local/index.mjs, readSession: the session's own folder). A copy of a subagent the session it
 * continues or forked ran (the same agent-<id>.jsonl in that one's folder) is that one's: not sent, not kept here.
 */
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { slimSubagents, subagentId } from './slim.mjs';

/** The subagent transcripts of Claude Code session $id, whose file is $path: [{path, size, mtimeMs}], in a stable order. */
export function subagentFiles(path, id = basename(String(path ?? ''), '.jsonl')) {
    if (!path) return [];
    const dir = join(dirname(path), id, 'subagents');
    if (!existsSync(dir)) return [];
    const out = [];
    const walk = (folder, depth) => {
        let entries;
        try {
            entries = readdirSync(folder, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
            const file = join(folder, e.name);
            if (e.isDirectory() && depth > 0) walk(file, depth - 1);
            else if (e.isFile() && /^agent-.*\.jsonl$/.test(e.name)) {
                const stat = statSync(file, { throwIfNoEntry: false });
                if (stat) out.push({ path: file, size: stat.size, mtimeMs: stat.mtimeMs });
            }
        }
    };
    walk(dir, 3);

    return out;
}

/** Each parsed line of the transcripts $files, in their order, given to $fn. */
export async function eachSubagentLine(files, fn) {
    for (const { path } of files) {
        try {
            for await (const line of createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity })) {
                if (!line.includes('"assistant"')) continue;
                let d;
                try {
                    d = JSON.parse(line);
                } catch {
                    continue;
                }
                if (d && typeof d === 'object') fn(d);
            }
        } catch {
            // gone since it was listed: nothing of it to count
        }
    }
}

/** The ids of the model messages in the subagent transcripts of the sessions whose files are $paths. */
export async function subagentMessages(paths) {
    const ids = new Set();
    await eachSubagentLine(paths.flatMap((p) => subagentFiles(p)), (d) => {
        if (d.type === 'assistant' && typeof d.message?.id === 'string') ids.add(d.message.id);
    });

    return ids;
}

/** The ids of the subagents whose transcripts lie beside the sessions whose files are $paths (agent-<id>.jsonl). */
export function subagentIds(paths) {
    return new Set(paths.flatMap((p) => subagentFiles(p)).map((f) => agentOf(f.path)).filter(Boolean));
}

export const agentOf = (path) => subagentId(basename(path).match(/^agent-(.+)\.jsonl$/)?.[1]);
const runOf = (path) => subagentId(path.replace(/\\/g, '/').match(/\/workflows\/([^/]+)\/[^/]+$/)?.[1]);

/**
 * What a session sends and shows of its subagents (lib/slim.mjs, SUBAGENTS: the contract), read from the folders of
 * every file of its chain ($paths, oldest first): a continuation's subagents may lie beside an earlier file of it. Each
 * subagent once, as the first folder has it; none of $leaveOut (the ids of those a session beyond the chain, the one
 * it continues or forked, ran: their copies are that session's). {files: [{path, size, mtimeMs, meta}], journals: {run:
 * text}, left: the transcripts not taken (copies), for the counting of tokens}.
 */
export function chainSubagents(paths, { leaveOut = new Set() } = {}) {
    const files = [];
    const left = [];
    const journals = {};
    const taken = new Set();
    for (const path of paths) {
        for (const f of subagentFiles(path)) {
            const id = agentOf(f.path);
            if (!id || taken.has(id) || leaveOut.has(id)) {
                left.push(f);
                continue;
            }
            taken.add(id);
            let meta = null;
            try {
                meta = JSON.parse(readFileSync(f.path.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
            } catch {
                // An older subagent, written before Claude Code kept one: the session's lines say what they can.
            }
            const run = runOf(f.path);
            if (run && !(run in journals)) {
                try {
                    journals[run] = readFileSync(join(dirname(f.path), 'journal.jsonl'), 'utf8');
                } catch {
                    journals[run] = '';
                }
            }
            files.push({ ...f, meta });
        }
    }

    return { files, journals, left };
}

/**
 * Feeds the subagents' transcripts $files to $links (lib/slim.mjs SubagentLinks: a nested subagent's call, a stop, a
 * notification are in them), and their model calls to $counter (add(line)), but those of messages in $skip. One read of
 * each file, a line at a time.
 */
export async function readSubagentLines(files, links, { counter = null, skip = new Set() } = {}) {
    for (const f of files) links.meta(agentOf(f.path), f.meta);
    for (const { path } of files) {
        try {
            for await (const line of createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity })) {
                let d;
                try {
                    d = JSON.parse(line);
                } catch {
                    continue;
                }
                if (!d || typeof d !== 'object') continue;
                links.add(d);
                if (counter && d.type === 'assistant' && d.message?.usage && !(typeof d.message.id === 'string' && skip.has(d.message.id))) {
                    counter.add({ type: 'assistant', timestamp: d.timestamp, message: { id: d.message.id, model: d.message.model, usage: d.message.usage } });
                }
            }
        } catch {
            // gone since it was listed
        }
    }
}

/**
 * The heads and slimmed lines of the subagents $files (slimSubagents), each transcript read when its turn comes and let
 * go after: a session with hundreds of subagents never holds more than one of them whole. $usage(lines): a subagent's
 * own tokens. The rest of $options as slimSubagents'.
 */
export function slimmedSubagents(files, links, options = {}) {
    const lazy = files.map((f) => ({
        path: f.path,
        meta: f.meta,
        get text() {
            try {
                return readFileSync(f.path, 'utf8');
            } catch {
                return '';
            }
        },
    }));

    return slimSubagents(lazy, links, options);
}

/** The size of the transcripts of session $path's own subagents now: whether they wrote since (auto mode). */
export function subagentBytes(path, id) {
    return subagentFiles(path, id).reduce((n, f) => n + f.size, 0);
}

/**
 * Adds the model calls of session $path's subagents to $counter (a UsageCounter or the index's HourlyUsage: add(line)),
 * but those of messages in $skip (the earlier session's, copied). Only what counting reads goes in: the line's time and
 * its message's id, model and usage. How many transcripts it read.
 */
export async function countSubagents(counter, path, { skip = new Set(), files = subagentFiles(path) } = {}) {
    await eachSubagentLine(files, (d) => {
        if (d.type !== 'assistant' || !d.message?.usage) return;
        if (typeof d.message.id === 'string' && skip.has(d.message.id)) return;
        counter.add({ type: 'assistant', timestamp: d.timestamp, message: { id: d.message.id, model: d.message.model, usage: d.message.usage } });
    });

    return files.length;
}
