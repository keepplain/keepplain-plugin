/**
 * `keepplain memory`: the memory's records from a terminal (docs/memory-plan.md on the site, stages M0 and M2).
 *
 *   keepplain memory list [--all] [--everywhere]   the records of this folder's project, its stacks and everywhere:
 *                                                  waiting for a decision and in force (--all: the archive too)
 *   keepplain memory add --kind K --text "..."     a record of the person's own, confirmed at once
 *   keepplain memory review [--all]                the inbox, one record at a time: keep, drop or skip; this folder's
 *                                                  project, or with --all (and outside a project) every project's
 *   keepplain memory confirm <id>                  shows a candidate and asks whether to keep it
 *   keepplain memory archive <id> [--reason "..."] takes a record out of use
 *   keepplain memory show <id>                     a record with where it came from and its history
 *   keepplain memory pin <id> | unpin <id>         keep a record from ever being offered for the archive, or undo that
 *   keepplain memory area <id> --always | --label "..." [--keywords "a, b"] [--paths "x/, y.js"]
 *                                                  who it is given to: every session of the project, or a part of it,
 *                                                  named at the start and given when the work reaches it
 *   keepplain memory check <id>                    clear a record's "check" mark, so it is given again (stage M3)
 *   keepplain memory forget                        archive expired candidates; offer the records activity has left behind
 *   keepplain memory export                        every record with its versions, evidence and quotes
 *   keepplain memory chat [on|off]                 whether an agent names each record it proposes and a `keep N` typed
 *                                                  in its chat confirms it (memory-settings.mjs). Off by default: the
 *                                                  agents propose silently, and the person decides at the start of a
 *                                                  session, where the waiting records are listed, or here, in review
 *
 * add, review, confirm, archive, pin, area, check and forget are a person's decision, so they run only in an interactive terminal
 * (and all but add, pin and area ask at the keyboard): there is no --yes, and no way to answer through a pipe. An agent has a shell and may get a terminal too, so
 * this is a bar and not a boundary: the history keeps that the record was decided here, and which agent's environment
 * the command ran in. list, show and export take --json.
 */
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { home as keepplainHome } from '../lib/credentials.mjs';
import { projectOf, repositoryRoot } from '../lib/git.mjs';
import { detectStacks } from '../lib/stacks.mjs';
import { privacyScan } from '../lib/privacy-settings.mjs';
import { describe } from './memory-hooks.mjs';

/** The agents' own variables found in the environment: a command an agent started carries them. */
export function agentEnvironment(env = process.env) {
    return Object.keys(env).filter((name) => name === 'CLAUDECODE' || /^(?:CLAUDE_CODE|CODEX|CURSOR)_/.test(name)).sort();
}

function askAtKeyboard(question) {
    return new Promise((resolve) => {
        const lines = createInterface({ input: process.stdin, output: process.stdout });
        lines.question(question, (answer) => {
            lines.close();
            resolve(answer);
        });
    });
}

/** The value of a --flag in the arguments, or null. */
const flag = (args, name) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 && args[at + 1] && !args[at + 1].startsWith('--') ? args[at + 1] : null;
};

export async function main(args, { json = false, home = keepplainHome(), Failure = Error, interactive = false, cwd = process.cwd(), ask = askAtKeyboard, env = process.env } = {}) {
    const out = (data, text) => console.log(json ? JSON.stringify(data) : text);
    const [what, id] = args.filter((a) => !a.startsWith('--'));

    if (what === 'chat') {
        // A setting, like `index on`: it needs no store.
        const { chatConfirmOn, setChatConfirm } = await import('./memory-settings.mjs');
        if (id === 'on' || id === 'off') setChatConfirm(id === 'on', home);
        else if (id !== undefined) throw new Failure('Use: keepplain memory chat on, or keepplain memory chat off.');
        const on = chatConfirmOn(home);

        return out({ chat: on }, on
            ? 'An agent names the number of each record it proposes, and typing "keep N" or "drop N" alone as a message in its chat decides on it (Claude Code, Codex and Cursor). Turn it off with: keepplain memory chat off'
            : 'Agents propose records for the memory silently and go on with the work. You decide on them at the start of your next session in the project, where they are listed with "keep N" and "drop N" (Claude Code, the Codex CLI), or with: keepplain memory review. A "keep N" on a record the start of the session did not list is not a decision. To have the agent name each record as it proposes it: keepplain memory chat on');
    }

    const { available } = await import('./store.mjs');
    const ready = await available();
    if (!ready.ok) throw new Failure(ready.why.replace('local index', 'memory'));
    const { memoryPath, openMemory, projectKeys } = await import('./memory-store.mjs');
    const { acceptAllSite, archive, confirm, exportAll, getMemory, inbox, list, pendingSiteCount, personAdd, shown, waitingAll } = await import('./memory-records.mjs');
    const { captureMainBranch, clearCheck, expireCandidates, setPinned, staleActive } = await import('./memory-lifecycle.mjs');
    const file = memoryPath(home);
    const project = () => projectOf(cwd);
    const stacks = () => detectStacks(cwd);
    const root = () => repositoryRoot(cwd);
    const keysOf = (db, p) => (p ? projectKeys(db, p, { note: false }) : null);
    const noteEnv = () => {
        const agents = agentEnvironment(env);
        return agents.length ? `environment: ${agents.join(', ')}` : null;
    };

    if (what === undefined || what === 'list') {
        const db = existsSync(file) ? await openMemory(file, { readonly: true }) : null;
        const p = args.includes('--everywhere') ? null : project();
        const records = db ? list(db, keysOf(db, p), { all: args.includes('--all'), stacks: stacks() }) : [];
        db?.close();
        const data = { project: p ? { key: p.key, name: p.name } : null, records: records.map((m) => ({ id: m.id, status: m.status, kind: m.kind, scope: m.scope, stack: m.stack, text: m.text, reason: m.reason, quote: m.quote, quote_state: m.quote_state, project: m.project, confirmed_by: m.confirmed_by, created_at: m.created_at, confirmed_at: m.confirmed_at })) };
        const where = p ? `of ${p.name}` : 'of every project';
        if (!records.length) return out(data, `The memory holds no records ${where}.`);
        const group = (status, title) => {
            const of = records.filter((m) => (status ? m.status === status : !['candidate', 'active'].includes(m.status)));
            return of.length ? [title, ...of.map((m) => `${describe(m)}${status ? '' : `\n   ${m.status}${m.archive_reason ? `: ${m.archive_reason}` : ''}`}`)] : [];
        };

        return out(data, [
            ...group('candidate', `Waiting for your decision ${where} (keepplain memory review, or confirm <number>):`),
            ...group('active', `In force ${where}: every new session there starts with these.`),
            ...group(null, 'Archive:'),
        ].join('\n'));
    }

    if (what === 'show') {
        if (!/^\d{1,9}$/.test(id ?? '')) throw new Failure('Which record: keepplain memory show <number>.');
        const db = existsSync(file) ? await openMemory(file, { readonly: true }) : null;
        const record = db ? getMemory(db, id) : { error: `There is no record #${id}.` };
        db?.close();
        if (record.error) throw new Failure(record.error);
        if (json) return out(record, '');
        return console.log([
            `#${record.id} (${record.kind}, ${record.scope}${record.stack ? `: ${record.stack}` : ''}) — ${record.status}`,
            `  ${record.text}`,
            record.reason ? `  Why: ${record.reason}` : null,
            record.triggers ? `  When: ${record.triggers.label ? `${record.triggers.label}: ` : ''}${[...(record.triggers.keywords ?? []), ...(record.triggers.paths ?? [])].join(', ')}` : '  When: always (every session of the project)',
            record.anchors.length ? `  Anchors: ${record.anchors.map((a) => `${a.value} (${a.role})`).join(', ')}` : null,
            `  History: ${record.history.map((e) => `${e.event} (${e.by}/${e.way})`).join(' → ')}`,
        ].filter(Boolean).join('\n'));
    }

    if (what === 'export') {
        const db = existsSync(file) ? await openMemory(file, { readonly: true }) : null;
        const all = db ? exportAll(db) : [];
        db?.close();
        if (json) return out({ records: all }, '');
        return console.log(all.length ? `${all.length} record(s). Pass --json for the full export.` : 'The memory holds no records.');
    }

    if (what === 'add') {
        const kind = flag(args, 'kind');
        const text = flag(args, 'text');
        if (!kind || !text) throw new Failure('keepplain memory add --kind <fact|decision|procedure|preference> --text "..." [--reason "..."] [--scope stack --stack <slug>] [--quote "..."]');
        // The record is in force at once, so this is a person's decision like confirm: an agent's shell, which has no
        // terminal, cannot make a record of its own active this way (it proposes with remember instead).
        if (!interactive) throw new Failure('Adding a record puts it in force at once, which is your decision: run keepplain memory add in a terminal. An agent proposes a record with the remember tool, and you decide on it.');
        const db = await openMemory(file);
        try {
            const done = personAdd(db, { kind, text, reason: flag(args, 'reason'), scope: flag(args, 'scope') ?? 'project', stack: flag(args, 'stack'), quote: flag(args, 'quote') }, { project: project(), newScan: privacyScan, note: noteEnv() });
            if (done.error) throw new Failure(done.error);

            return out({ id: done.record.id, status: done.record.status }, `Added #${done.record.id}, in force.`);
        } finally {
            db.close();
        }
    }

    if (what === 'review') {
        if (!interactive) throw new Failure('Reviewing records is your decision, asked at the keyboard: run keepplain memory review in a terminal. It takes no --yes and no piped answer.');
        if (args.includes('--yes')) throw new Failure('review takes no --yes: it asks at the keyboard.');
        if (!existsSync(file)) return console.log('The memory holds no records waiting for your decision.');
        const db = await openMemory(file);
        try {
            const note = noteEnv();
            // The site's rules are reviewed as one group with "accept all" (plan, section 3): review --site does only
            // that; a plain review offers it after the records the agents proposed.
            const siteOnly = args.includes('--site');
            const pendingSite = pendingSiteCount(db);
            if (siteOnly) {
                if (!pendingSite) return console.log('No rules from the site are waiting to be accepted.');
                const answer = String(await ask(`Accept all ${pendingSite} rule(s) from the site? Every session here will start with them. Type yes: `)).trim().toLowerCase();
                if (answer !== 'yes' && answer !== 'y') return console.log('Left waiting.');
                return console.log(`Accepted ${acceptAllSite(db, { note })} rule(s) from the site.`);
            }
            // In a project's folder, what waits for that project; with --all, or in a folder that is no project, what
            // waits in every project, each named, so nothing proposed elsewhere is left where the person never looks.
            const p = project();
            const everywhere = args.includes('--all') || !p;
            const waiting = waitingAll(db);
            const candidates = everywhere ? waiting : inbox(db, keysOf(db, p), stacks()).candidates.filter((m) => m.source !== 'site');
            const elsewhere = waiting.length - candidates.length;
            if (!candidates.length && !pendingSite) return console.log(elsewhere > 0 ? `Nothing waits for your decision in ${p.name}. ${elsewhere} record(s) wait in other projects: keepplain memory review --all` : 'The memory holds no records waiting for your decision.');
            let kept = 0;
            let dropped = 0;
            if (candidates.length) {
                console.log(`${candidates.length} record(s) waiting${everywhere ? ' in every project' : ''}. For each: keep, drop, or skip.`);
                for (const m of candidates) {
                    const fresh = shown(db, m.id);
                    if (!fresh || fresh.status !== 'candidate') continue;
                    // With the record it would replace, when it names one: keeping it switches that one off.
                    console.log(`\n${everywhere ? `${m.project_name ?? (fresh.scope === 'stack' ? `stack ${fresh.stack}` : fresh.scope)}\n` : ''}${describe({ ...fresh, replaces_record: m.replaces_record })}`);
                    const answer = String(await ask('keep / drop / skip (k/d/s)? ')).trim().toLowerCase();
                    if (answer === 'k' || answer === 'keep') {
                        const done = confirm(db, m.id, { way: 'cli', note, version: fresh.version });
                        if (done.ok) {
                            // The "check" mark's anchors are read in the record's own repository: this folder's for a
                            // review of one project, the project's last seen folder for a review of all (when it is there).
                            const at = everywhere ? (m.project_root && existsSync(m.project_root) ? m.project_root : null) : root();
                            if (at) captureMainBranch(db, m.id, at);
                            kept++;
                        } else console.log(`  keep did nothing (${done.why}).`);
                    } else if (answer === 'd' || answer === 'drop') {
                        if (archive(db, m.id, { reason: 'rejected', session: note }).ok) dropped++;
                    } // anything else: skip, it stays a candidate.
                }
            }
            if (pendingSite) {
                const answer = String(await ask(`\n${pendingSite} rule(s) from the site also wait. Accept all? Type yes: `)).trim().toLowerCase();
                if (answer === 'yes' || answer === 'y') kept += acceptAllSite(db, { note });
            }

            return console.log(`\nkeep: ${kept}, drop: ${dropped}, the rest left waiting.${elsewhere > 0 ? ` ${elsewhere} more wait in other projects: keepplain memory review --all` : ''}`);
        } finally {
            db.close();
        }
    }

    if (what === 'confirm') {
        if (!/^\d{1,9}$/.test(id ?? '')) throw new Failure('Which record: keepplain memory confirm <number> (keepplain memory list shows them).');
        if (!interactive) throw new Failure('Confirming a record is your decision, asked at the keyboard: run keepplain memory confirm in a terminal. It takes no --yes and no piped answer.');
        if (!existsSync(file)) throw new Failure(`There is no record #${id}.`);
        const db = await openMemory(file);
        try {
            const record = shown(db, id);
            if (!record) throw new Failure(`There is no record #${id}.`);
            if (record.status !== 'candidate') throw new Failure(record.status === 'active' ? `#${id} is in force already.` : `#${id} is in the archive (${record.archive_reason ?? record.status}).`);
            console.log(describe(record));
            const answer = String(await ask('Keep it? Every new session in its project will start with it. Type yes: ')).trim().toLowerCase();
            if (answer !== 'yes' && answer !== 'y') return console.log('No keep: it stays a candidate.');
            const done = confirm(db, id, { way: 'cli', note: noteEnv(), version: record.version });
            if (!done.ok) throw new Failure(`#${id} changed while you were deciding (${done.why}), so keep did nothing.`);
            captureMainBranch(db, id, root());

            return console.log(`keep ${id} done.`);
        } finally {
            db.close();
        }
    }

    if (what === 'archive') {
        if (!/^\d{1,9}$/.test(id ?? '')) throw new Failure('Which record: keepplain memory archive <number>.');
        if (!interactive) throw new Failure('Archiving a record is your decision, asked at the keyboard: run keepplain memory archive in a terminal. It takes no --yes.');
        if (!existsSync(file)) throw new Failure(`There is no record #${id}.`);
        const db = await openMemory(file);
        try {
            const record = shown(db, id);
            if (!record) throw new Failure(`There is no record #${id}.`);
            if (record.status === 'archived') throw new Failure(`#${id} is in the archive already.`);
            console.log(describe(record));
            const answer = String(await ask('Take it out of use? It stops being given to sessions. Type yes: ')).trim().toLowerCase();
            if (answer !== 'yes' && answer !== 'y') return console.log('Left as it was.');
            const done = archive(db, id, { reason: flag(args, 'reason') ?? 'removed', session: noteEnv() });
            if (!done.ok) throw new Failure(`#${id} could not be archived (${done.why}).`);

            return console.log(`Archived #${id}.`);
        } finally {
            db.close();
        }
    }

    if (what === 'pin' || what === 'unpin') {
        if (!/^\d{1,9}$/.test(id ?? '')) throw new Failure(`Which record: keepplain memory ${what} <number>.`);
        // What stays in the memory is the person's to say (plan, section 6: an agent cannot pin): a terminal, as for archive.
        if (!interactive) throw new Failure(`Pinning a record is your decision: run keepplain memory ${what} in a terminal.`);
        if (!existsSync(file)) throw new Failure(`There is no record #${id}.`);
        const db = await openMemory(file);
        try {
            const done = setPinned(db, id, what === 'pin');
            if (!done.ok) throw new Failure(`There is no record #${id}.`);

            return out({ id: Number(id), pinned: done.pinned }, done.pinned ? `Pinned #${id}: it is never offered for the archive.` : `Unpinned #${id}.`);
        } finally {
            db.close();
        }
    }

    if (what === 'area') {
        // Who a record is given to (memory-scope part 2): the whole project, or a part of it named and given by its words
        // and paths. What a session is given is the person's to say, as pin: a terminal, the flags are the decision.
        const usage = 'keepplain memory area <number> --always (every session of the project), or --label "Send screen" --keywords "send, отправка" --paths "resources/js/compose" (a part of it: given when a prompt has two of its words or names one of its paths)';
        if (!/^\d{1,9}$/.test(id ?? '')) throw new Failure(`Which record: ${usage}.`);
        const always = args.includes('--always');
        const named = ['label', 'keywords', 'paths'].some((name) => args.includes(`--${name}`));
        if (always === named) throw new Failure(`Use: ${usage}.`);
        if (!interactive) throw new Failure(`Who a record is given to is your decision: run keepplain memory area in a terminal.`);
        const { triggersOf } = await import('./memory-records.mjs');
        const items = (name) => (flag(args, name) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        const area = always ? { ok: true, value: null } : triggersOf({ label: flag(args, 'label') ?? '', keywords: items('keywords'), paths: items('paths') }, 'the area');
        if (!area.ok) throw new Failure(area.why.replace(/the area\.(label|keywords|paths)/g, '--$1'));
        if (!existsSync(file)) throw new Failure(`There is no record #${id}.`);
        const { setTriggers } = await import('./memory-records.mjs');
        const db = await openMemory(file);
        try {
            const done = setTriggers(db, id, area.value, { way: 'cli', note: noteEnv() });
            if (!done.ok) {
                const why = { missing: `There is no record #${id}.`, unchanged: `#${id} is given that way already.`, site: `#${id} is a rule from the site: its area comes with it.` }[done.why];
                throw new Failure(why ?? `#${id} is ${done.why}: only a record waiting or in force has an area to change.`);
            }
            const t = done.record.triggers ? JSON.parse(done.record.triggers) : null;

            return out({ id: Number(id), triggers: t }, t
                ? `#${id} is given for ${t.label}: named at the start of a session, in full when a prompt has two of its words${t.paths.length ? ' or names one of its paths' : ''}.`
                : `#${id} is given to every session of its project, at the start.`);
        } finally {
            db.close();
        }
    }

    if (what === 'check') {
        // Clear a record's "check" mark: it starts being given again. A person's decision, so it asks at the keyboard.
        if (!/^\d{1,9}$/.test(id ?? '')) throw new Failure('Which record: keepplain memory check <number> (it clears the "check" mark).');
        if (!interactive) throw new Failure('Clearing a check mark is your decision, asked at the keyboard: run keepplain memory check in a terminal. It takes no --yes.');
        if (!existsSync(file)) throw new Failure(`There is no record #${id}.`);
        const db = await openMemory(file);
        try {
            const record = getMemory(db, id);
            if (record.error) throw new Failure(record.error);
            if (!record.check) throw new Failure(`#${id} has no check mark.`);
            console.log(`#${id} is flagged: ${record.check.reason}`);
            console.log(`  ${record.text}`);
            const answer = String(await ask('Clear the mark? It will be given to sessions again. Type yes: ')).trim().toLowerCase();
            if (answer !== 'yes' && answer !== 'y') return console.log('Left flagged.');
            if (!clearCheck(db, id).ok) throw new Failure(`#${id} could not be cleared.`);

            return console.log(`Cleared the check mark on #${id}.`);
        } finally {
            db.close();
        }
    }

    if (what === 'forget') {
        // The records a forget offer has earned (plan, section 3): candidates expire on their own; triggered records with
        // no match or open for the thresholds are offered, the person archives or keeps. Needs the index for session counts.
        if (!interactive) throw new Failure('Forgetting records is your decision, asked at the keyboard: run keepplain memory forget in a terminal. It takes no --yes.');
        if (!existsSync(file)) return console.log('The memory holds no records.');
        const { dbPath, openStore } = await import('./store.mjs');
        const db = await openMemory(file);
        // A newer version's index: the counts that need it are left out, the records' own steps go on.
        const idx = existsSync(dbPath(home)) ? await openStore(dbPath(home)).then((o) => o.db, (e) => {
            if (e?.code === 'newer_store') return null;
            throw e;
        }) : null;
        try {
            const expired = expireCandidates(db);
            if (expired.length) console.log(`${expired.length} undecided candidate(s) older than 30 days were archived.`);
            const p = project();
            const stale = idx ? staleActive(db, idx, { keys: keysOf(db, p), stacks: stacks() }) : [];
            if (!stale.length) return console.log('No records in force have earned a forget offer.');
            console.log(`${stale.length} record(s) have not matched a prompt nor been opened for a while. For each: archive or keep.`);
            let archived = 0;
            for (const s of stale) {
                const record = shown(db, s.id);
                if (!record || record.status !== 'active') continue;
                console.log(`\n${describe(record)}\n   ${s.sessions} sessions and ${Math.round((Date.now() - s.since) / 86_400_000)} days without a match or open.`);
                const answer = String(await ask('archive / keep (a/k)? ')).trim().toLowerCase();
                if (answer === 'a' || answer === 'archive') {
                    if (archive(db, s.id, { reason: 'stale', session: noteEnv() }).ok) archived++;
                }
            }

            return console.log(`\nArchived ${archived}, the rest stay in force.`);
        } finally {
            idx?.close();
            db.close();
        }
    }

    throw new Failure(`memory takes list, add, review, confirm <number>, archive <number>, show <number>, pin <number>, unpin <number>, area <number>, check <number>, forget, export or chat [on|off]: not "${what}".`);
}
