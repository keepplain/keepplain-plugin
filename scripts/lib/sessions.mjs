/**
 * The sessions of this folder, for `keepplain sessions` and `keepplain build` in a terminal (plan, stage 13.4): from
 * a terminal nobody knows the session id, which inside a session only the agent has.
 *
 *   Claude Code  <config>/projects/<the folder with every character but letters and digits as "-">/<id>.jsonl
 *   Codex        the rollouts of the last days whose session_meta names the folder as cwd
 *   Pi           <sessions folder>/--<the folder>--/<time>_<id>.jsonl (lib/pi.mjs)
 *   Cursor       ~/.cursor/projects/<the folder>/agent-transcripts/<id>/<id>.jsonl (lib/cursor.mjs)
 *   Antigravity  ~/.gemini/<surface>/brain/<id>/.system_generated/logs/transcript_full.jsonl, whatever the folder: the hooks
 *                note which folder it ran in (lib/antigravity.mjs)
 *   the others   wherever the agent keeps them, read into ~/.keepplain/readers/<agent>/<id>.jsonl as the lines Claude
 *                Code writes (lib/readers)
 *
 * A folder inside a repository also finds the sessions run at the repository's top. What was sent is remembered in
 * ~/.keepplain/sent.json (the send step; SENT_DAYS, then forgotten) and in auto mode's auto-sessions.json.
 */
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { autoSession, autoSessions } from './auto.mjs';
import { home, writePrivate } from './credentials.mjs';
import { projectOf, repositoryRoot, worktrees } from './git.mjs';
import { samePlace, withinPlace } from './paths.mjs';
import { antigravitySessions, describeAntigravity, findAntigravityTranscript, readAntigravityNotes, transcriptCwd } from './antigravity.mjs';
import { cursorSessions, describeCursor, findCursorTranscript } from './cursor.mjs';
import { describePi, findPiSession, piSessions } from './pi.mjs';
import { readerAgents, readerPath, readerSessions, reads } from './readers/index.mjs';
import { codexHome, configDir, findRollout, findTranscript, isCodexPrompt, lastRollout, promptText, rolloutFiles, transcriptHead, transcriptStream } from './session.mjs';

const CODEX_DAYS = 30;
export const SENT_DAYS = 90;
/** A rollout's name; one Codex has not written to for a week is compressed: ….jsonl.zst (lib/session.mjs, transcriptFile). */
const ROLLOUT = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[A-Za-z0-9-]+)?\.jsonl(?:\.zst)?$/i;

const sentFile = () => join(home(), 'sent.json');
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const normal = (path) => resolve(path).replace(/[\\/]+$/, '');

/**
 * Every agent's sessions of $folder, newest first: [{agent, id, path, mtimeMs}]. In a repository, those of its whole
 * project (grouping plan, 23.1): the main working tree and every worktree, also Claude Code's .claude/worktrees/*
 * already removed, whichever of them the command runs in. $readers: false leaves out the agents read through a reader
 * (lib/readers), for a caller that looks for one agent's sessions: some of them are listed by running the agent's command.
 */
export function folderSessions(folder, { env = process.env, now = Date.now(), readers = true } = {}) {
    const root = projectOf(folder)?.root ?? repositoryRoot(folder);
    const folders = [...new Set([folder, repositoryRoot(folder), root, ...worktrees(root)].filter(Boolean).map(normal))];
    const removed = root ? join(normal(root), '.claude', 'worktrees') : null;
    const found = [...claudeSessions(folders, configDir(env), removed), ...codexSessions(folders, codexHome(env), now, removed), ...piSessions(folders, env), ...cursorSessions(folders, env), ...antigravitySessions(folders, env), ...(readers ? readerSessions(folders, env) : [])];
    return oneFileEach(found);
}

/**
 * One file for each session, newest first. A Codex thread reverted has several rollouts: the newest stands for it. A
 * Claude Code session in two project folders (it moved into a worktree and out, or the projects were copied to another
 * drive) is the largest file: Claude Code only appends, and the copy that went on holds every line of the other (all
 * 20 such sessions on the owner's computer, 2.12.2026). Changed 2.12.2026, the program's re-check, finding 13: the
 * newest stood for it, and the copies' times move on their own, so one rebuild read 2 404 turns of a session and the
 * next 1 376. Ties: the newest, then the path, so it is the same file every time.
 */
function oneFileEach(found) {
    const chosen = new Map();
    const better = (a, b) =>
        a.agent === 'claude-code'
            ? (a.size ?? 0) - (b.size ?? 0) || a.mtimeMs - b.mtimeMs || (a.path < b.path ? 1 : a.path > b.path ? -1 : 0)
            : a.mtimeMs - b.mtimeMs;
    // A Codex thread in several rollouts (pages, reverts) is its last page by their links, not by time (lib/session.mjs,
    // lastRollout; changed 2.12.2026, step 25: the time Codex sets let an earlier page stand for the thread).
    const threads = new Map();
    for (const s of found) {
        const key = `${s.agent}:${s.id}`;
        if (s.agent === 'codex') (threads.get(key) ?? threads.set(key, []).get(key)).push(s);
        const was = chosen.get(key);
        if (!was || better(s, was) > 0) chosen.set(key, s);
    }
    for (const [key, list] of threads) {
        if (list.length < 2) continue;
        const last = lastRollout(list.map((s) => s.path));
        chosen.set(key, list.find((s) => s.path === last) ?? chosen.get(key));
    }

    return [...chosen.values()].sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * Every agent's sessions on this computer, whatever folder they ran in, newest first, changed in the last $days:
 * `sessions --all`, the desktop app's list. Each with {cwd}: the folder it ran in when its file says so (Cursor's does not).
 */
export function allSessions({ env = process.env, now = Date.now(), days = CODEX_DAYS } = {}) {
    const since = now - days * 86_400_000;
    const found = [...claudeSessions(null, configDir(env), null), ...codexSessions(null, codexHome(env), now, null, days), ...piSessions(null, env), ...cursorSessions(null, env), ...antigravitySessions(null, env), ...readerSessions(null, env, { since })].filter((s) => s.mtimeMs >= since);

    return oneFileEach(found);
}

/**
 * The folder a session ran in, from the start of its file: Claude Code's lines, Codex's session_meta, Pi's header;
 * Antigravity's from what its hooks noted, else its first command.
 */
export function sessionCwd({ agent, path, id = null }) {
    if (agent === 'codex') return rolloutCwd(path);
    if (agent === 'cursor') return null;
    if (agent === 'antigravity') return readAntigravityNotes(id ?? path.replace(/\\/g, '/').split('/').at(-4))?.cwd ?? transcriptCwd(path);
    const buffer = Buffer.alloc(256 * 1024);
    let fd;
    try {
        fd = openSync(path, 'r');
        const raw = buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, 0)).match(/"cwd":"((?:[^"\\]|\\.)*)"/)?.[1];

        return raw === undefined ? null : JSON.parse(`"${raw}"`);
    } catch {
        return null;
    } finally {
        if (fd !== undefined) closeSync(fd);
    }
}

/** The file of a session by its id, for the agent that ran it; $hint is a path the agent's hook was told (Cursor's transcript). */
export function sessionPath(agent, id, env = process.env, hint = null) {
    if (agent === 'codex') return findRollout(id, codexHome(env));
    if (agent === 'pi') return findPiSession(id, env);
    if (agent === 'cursor') return findCursorTranscript(id, env, hint);
    if (agent === 'antigravity') return findAntigravityTranscript(id, env, hint);
    if (reads(agent)) return readerPath(agent, id, env);

    return findTranscript(id, configDir(env));
}

/**
 * Which agent ran the session with this id on this computer, or null. Of the agents read through a reader, only those
 * on this computer are asked: a pre-push hook asks this of every id in the pushed commits' trailers, other people's too.
 */
export function agentOfSession(id, env = process.env) {
    const read = readerAgents(env).filter((agent) => agent.present).map((agent) => agent.id);

    return ['claude-code', 'codex', 'pi', 'cursor', 'antigravity', ...read].find((agent) => sessionPath(agent, id, env)) ?? null;
}

function claudeSessions(folders, dir, removed) {
    const projects = join(dir, 'projects');
    let names;
    try {
        names = readdirSync(projects);
    } catch {
        return [];
    }
    const encode = (f) => f.replace(/[^a-zA-Z0-9]/g, '-');
    const wanted = (folders ?? []).map(encode);
    const under = removed ? `${encode(removed)}-` : null;

    return names
        .filter((name) => folders === null || wanted.some((w) => samePath(w, name)) || (under && samePath(name.slice(0, under.length), under)))
        .flatMap((name) => files(join(projects, name)).filter((f) => f.endsWith('.jsonl')).map((f) => ({ agent: 'claude-code', id: f.slice(0, -6), path: join(projects, name, f) })))
        .map(withTime)
        .filter(Boolean);
}

function codexSessions(folders, dir, now, removed, days = CODEX_DAYS) {
    // A rollout's folder is a path (not an encoded name, as Claude Code's projects are): compared as a place (lib/paths.mjs).
    const inRemoved = (cwd) => Boolean(removed) && withinPlace(cwd, removed) && !samePlace(cwd, removed);
    const oldest = new Date(now - days * 86_400_000).toISOString().slice(0, 10);
    const found = [];
    const root = join(dir, 'sessions');
    for (const year of files(root)) {
        for (const month of files(join(root, year))) {
            for (const day of files(join(root, year, month))) {
                if (`${year}-${month}-${day}` < oldest) continue;
                const names = files(join(root, year, month, day));
                for (const name of names) {
                    // Caught as Codex unpacks it to go on with it: the .jsonl is the one.
                    if (/\.zst$/i.test(name) && names.includes(name.slice(0, -4))) continue;
                    const id = name.match(ROLLOUT)?.[1];
                    const path = join(root, year, month, day, name);
                    const cwd = id ? rolloutCwd(path) : null;
                    if (cwd && (folders === null || folders.some((f) => samePlace(f, cwd)) || inRemoved(cwd))) found.push({ agent: 'codex', id, path });
                }
            }
        }
    }

    return found.map(withTime).filter(Boolean);
}

/** The cwd in the rollout's first line (session_meta), read from its start only: rollouts run to hundreds of megabytes. */
export function rolloutCwd(path) {
    try {
        const text = transcriptHead(path, 256 * 1024).toString('utf8');
        const raw = text.split('\n')[0].match(/"type":"session_meta".*?"cwd":"((?:[^"\\]|\\.)*)"/)?.[1];

        return raw === undefined ? null : JSON.parse(`"${raw}"`);
    } catch {
        return null;
    }
}

/**
 * What the list shows of a session: {prompts, firstPrompt, title}, the title the Claude app gave it (grouping plan,
 * 27.4). Reads the file line by line, parsing only the person's lines and the title's.
 */
export async function describeSession({ agent, path }) {
    if (agent === 'pi') return describePi(path);
    if (agent === 'cursor') return describeCursor(path);
    if (agent === 'antigravity') return describeAntigravity(path);
    const marker = agent === 'codex' ? '"role":"user"' : '"type":"user"';
    let prompts = 0;
    let firstPrompt = null;
    let title = null;
    // A Codex thread kept in pages is read as one (lib/session.mjs, rolloutFiles).
    for (const { path: file, until } of agent === 'codex' ? rolloutFiles(path) : [{ path, until: null }]) {
        for await (const line of createInterface({ input: transcriptStream(file), crlfDelay: Infinity })) {
            if (line.includes('"type":"custom-title"')) {
                try {
                    const t = JSON.parse(line).customTitle;
                    if (typeof t === 'string' && t.trim()) title = t.replace(/\s*\(fork\)\s*$/i, '').trim();
                } catch {
                    // a line cut short: the title stays what it was
                }
                continue;
            }
            if (!line.includes(marker)) continue;
            let d;
            try {
                d = JSON.parse(line);
            } catch {
                continue;
            }
            if (until !== null && typeof d.ordinal === 'number' && d.ordinal >= until) continue;
            const text = agent === 'codex' ? codexPrompt(d) : claudePrompt(d);
            if (text === null) continue;
            prompts++;
            firstPrompt ??= text.replace(/\s+/g, ' ').trim();
        }
    }

    return { prompts, firstPrompt, title };
}

function claudePrompt(d) {
    return d?.type === 'user' && !d.isMeta ? promptText(d?.message?.content) : null;
}

function codexPrompt(d) {
    const p = d?.type === 'response_item' ? d.payload : null;
    if (p?.type !== 'message' || p.role !== 'user' || !isCodexPrompt(p.content)) return null;

    return p.content.filter((b) => typeof b?.text === 'string' && !b.text.trimStart().startsWith('<')).map((b) => b.text).join(' ');
}

/** When a session was sent to $site last, by the send step or auto mode, or null. */
export function sentAt(site, id) {
    const manual = readSent()[site]?.[id]?.at ?? 0;
    const auto = autoSession(site, id)?.sent?.at ?? 0;

    return Math.max(manual, auto) || null;
}

/** The link of the draft the send step made of a session, while it is remembered; null otherwise. */
export function sentUrl(site, id) {
    const url = readSent()[site]?.[id]?.url;

    return typeof url === 'string' ? url : null;
}

/**
 * Remembered after the send step: the draft's link and when, and where it went ($about: {space, agent, how}: how is
 * 'past' for the import of past sessions, which leaves it here so a later import never sends it again); sends older
 * than SENT_DAYS are forgotten then.
 */
export function markSent(site, id, url, now = Date.now(), about = {}) {
    const all = readSent();
    (all[site] ??= {})[id] = { at: now, url, ...Object.fromEntries(Object.entries(about).filter(([, v]) => v != null)) };
    const since = now - SENT_DAYS * 86_400_000;
    for (const [where, sent] of Object.entries(all)) {
        const kept = Object.entries(sent ?? {}).filter(([, s]) => typeof s?.at === 'number' && s.at >= since);
        if (kept.length) all[where] = Object.fromEntries(kept);
        else delete all[where];
    }
    writePrivate(sentFile(), JSON.stringify(all, null, 2));
}

/**
 * The session that left this computer last for $site, by the send step, auto mode or the import of past sessions:
 * {session_id, agent, at, url, space, how: 'manual'|'auto'|'past'}, or null. space is {type: 'personal'|'team', name} as the site answered; null when an older version sent it.
 */
export function lastSent(site) {
    const manual = Object.entries(readSent()[site] ?? {})
        .filter(([, s]) => typeof s?.at === 'number' && s.url)
        .map(([id, s]) => ({ session_id: id, agent: s.agent ?? null, at: s.at, url: s.url, space: s.space ?? null, how: s.how === 'past' ? 'past' : 'manual' }));
    const auto = Object.entries(autoSessions(site))
        .filter(([, s]) => typeof s?.sent?.at === 'number')
        .map(([id, s]) => ({ session_id: id, agent: s.agent ?? 'claude-code', at: s.sent.at, url: s.sent.url ?? null, space: s.sent.space ?? null, how: 'auto' }));

    return [...manual, ...auto].sort((a, b) => b.at - a.at)[0] ?? null;
}

function readSent() {
    try {
        return existsSync(sentFile()) ? JSON.parse(readFileSync(sentFile(), 'utf8')) : {};
    } catch {
        return {};
    }
}

function files(dir) {
    try {
        return readdirSync(dir);
    } catch {
        return [];
    }
}

function withTime(s) {
    try {
        const stat = statSync(s.path);
        return { ...s, mtimeMs: stat.mtimeMs, size: stat.size };
    } catch {
        return null;
    }
}
