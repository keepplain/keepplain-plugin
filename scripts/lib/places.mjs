/**
 * Which repository, and which place on the disk, an agent's edit of a file belongs to: one rule for the index (each
 * change's project, dir and path: local/index.mjs), Blame (local/blame-edits.mjs), changes.recent and sessions.files
 * (local/serve-blame.mjs) and the send (keepplain.mjs, placeNested).
 *
 * The file belongs to the deepest git repository over it (lib/git.mjs, fileRepository): the session's own, another
 * repository inside the session's folder (a project of several repositories, a worktree under .claude/worktrees), or
 * one outside the folder. Its path is from that repository's root, its project that repository's key (a worktree's
 * is its repository's: lib/git.mjs, projectOf), its dir that root as the session spelt it. A file in no repository
 * keeps the path from the folder it was given from, with the session's project.
 */
import { fileRepository } from './git.mjs';
import { addedFolders } from './slim.mjs';

const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
const within = (path, dir) => path.toLowerCase().startsWith(`${dir.toLowerCase()}/`);

/** {dir, project, path} of the file at $file (an absolute path, as the session spelt it), or null outside git. */
export function placeOf(file, repositoryOf = fileRepository) {
    const path = norm(file);
    const repo = repositoryOf(path);
    if (!repo || typeof repo.dir !== 'string' || !/^[0-9a-f]{64}$/.test(repo.project ?? '')) return null;
    const dir = norm(repo.dir);
    if (!within(path, dir)) return null;

    return { dir, project: repo.project, path: path.slice(dir.length + 1) };
}

/**
 * The folders a reading of a session gave its changes' paths from ($ctx: lib/slim.mjs's, after the session's lines):
 * Map(root label → dir), with '' for the session's own folder. A change's file is the dir of its root and its path.
 */
export function foldersOf(ctx) {
    const map = new Map();
    if (ctx?.cwd) map.set('', norm(ctx.cwd));
    for (const f of addedFolders(ctx ?? {})) map.set(f.label, norm(f.dir));
    for (const r of ctx?.repositories ?? []) map.set(r.label, norm(r.dir));

    return map;
}

/**
 * A slimmed line's changes ($line, lib/slim.mjs's output; changed in place) whose file is in another repository inside
 * the session's folder (a repository of its own, a worktree), from that repository's root, under its name and with
 * its project's key, as slimming does for a repository outside the folder (root, project): the site files the change
 * under that project, and finds the session by the file there. The names of such repositories go in $ctx.repositories
 * beside slimming's, numbered alike when a name is taken.
 */
export function placeNested(line, ctx, repositoryOf = fileRepository) {
    const base = ctx?.cwd ? norm(ctx.cwd) : '';
    if (!base || !line || typeof line !== 'object') return line;
    const place = (change) => {
        if (!change || typeof change !== 'object' || typeof change.path !== 'string' || typeof change.op !== 'string') return;
        if (change.root || change.outside || /^([a-z]:)?\//i.test(change.path) || change.path.startsWith('…')) return;
        const found = placeOf(`${base}/${change.path}`, repositoryOf);
        // Only a repository strictly inside the folder: the folder's own (or one around it) keeps paths from the folder.
        if (!found || !within(found.dir, base)) return;
        const repo = labelled(found, base, ctx);
        change.path = found.path;
        if (typeof change.from === 'string' && within(`${base}/${change.from}`, found.dir)) change.from = `${base}/${change.from}`.slice(found.dir.length + 1);
        change.root = repo.label;
        change.project = repo.project;
    };
    const walk = (value, depth) => {
        if (depth > 6 || !value || typeof value !== 'object') return;
        if (Array.isArray(value)) {
            for (const v of value) walk(v, depth + 1);
            return;
        }
        if (value.change) place(value.change);
        if (Array.isArray(value.changes)) for (const c of value.changes) place(c);
        for (const [k, v] of Object.entries(value)) if (k !== 'change' && k !== 'changes' && typeof v === 'object') walk(v, depth + 1);
    };
    walk(line, 0);

    return line;
}

/** The repository's entry in $ctx.repositories (slimming's list): its name, numbered when the name is taken. */
function labelled(found, base, ctx) {
    const repositories = (ctx.repositories ??= []);
    const known = repositories.find((r) => r.dir.toLowerCase() === found.dir.toLowerCase());
    if (known) return known;
    const used = [base.split('/').pop(), ...addedFolders(ctx).map((f) => f.label), ...repositories.map((r) => r.label)].map((l) => String(l).toLowerCase());
    const name = found.dir.split('/').pop();
    let label = name;
    for (let n = 2; used.includes(label.toLowerCase()); n++) label = `${name} ${n}`;
    const repo = { dir: found.dir, label, project: found.project };
    repositories.push(repo);

    return repo;
}
