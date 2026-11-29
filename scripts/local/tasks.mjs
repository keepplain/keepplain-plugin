/**
 * Sessions grouped into tasks, the way the site's TaskMatcher does it, with the same scoring and weights (lib/grouping.mjs,
 * synced from the site with config/grouping.json): first a certain link (the session it continues or forks; the one a
 * subagent ran for: children.mjs, parent_kind subagent, a link of the index only), else the
 * project's open tasks scored by what they share (git, branch, the agent's name for it, task numbers, files, a recent
 * session), the best over the attach threshold taking it.
 *
 * No model here. Where the site asks one (a best score between the thresholds), a session starts its own task and keeps
 * the candidate (sessions.maybe_task) for the person to join it in one click: precision over recall, as on the site.
 *
 * The whole grouping is made again after each indexing run, in the order the sessions began: it is cheap, and a task's
 * id is its first session's, so ids stay put from one run to the next.
 *
 * The person's answers to those doubtful cases (the app's Tasks screen) are kept in the memory's file (memory-store.mjs,
 * task_choices), not in the index: a rebuild of the index cannot read them back from the agents' files. Each is for one
 * session and the task it was asked about. "The same task" puts the session there (task_link 'person') before anything
 * else, when that task still exists; "not the same" keeps it out of that task, whatever the scores say later, and it is
 * not asked about that task again. A task the answer names that no longer exists (its first session now went elsewhere)
 * leaves the session to the scores. An answer taken back (withdrawChoice) is gone: the scores decide again, and a doubt
 * they leave is asked again.
 */
import { GROUPING_CONFIG, decide, scoreTask } from '../lib/grouping.mjs';

const DAY = 86_400_000;

/** The person's answers, from the memory's store ($memory, or null when there is none): Map session → {task, same}. */
export function taskChoices(memory) {
    if (!memory) return new Map();
    try {
        return new Map(memory.query('select session, task, same from task_choices').all().map((r) => [r.session, { task: r.task, same: Boolean(r.same) }]));
    } catch {
        // A memory read-only and older than the table: no answers yet.
        return new Map();
    }
}

/** Keeps the person's answer for $session: it is ($same) or is not part of $task. $way: how it was given (app). */
export function chooseTask(memory, { session, task, same, way, now = Date.now() }) {
    memory.query('insert into task_choices (session, task, same, way, at) values (?, ?, ?, ?, ?) on conflict (session) do update set task = excluded.task, same = excluded.same, way = excluded.way, at = excluded.at')
        .run(session, task, same ? 1 : 0, way, now);
}

/**
 * Takes back the person's answer for $session about $task: the row goes, so the grouping (and every rebuild after) is
 * made as if they had never answered. Whether there was such an answer.
 */
export function withdrawChoice(memory, { session, task }) {
    return memory.query('delete from task_choices where session = ? and task = ?').run(session, task).changes > 0;
}

/** Groups every session of the index into tasks; $choices, the person's answers (taskChoices). {tasks, sessions, attached, asked}. */
export function groupTasks(db, config = GROUPING_CONFIG, { choices = new Map() } = {}) {
    const sessions = db.query('select id, project, title, first_prompt, started_at, source_mtime, signals, continues, fork_of, parent, parent_kind from sessions order by coalesce(started_at, source_mtime), id').all();
    const taskOf = new Map();
    const tasks = new Map();
    const byProject = new Map();
    const placed = [];
    let [attached, asked] = [0, 0];
    // What an agent attached (attach_session_to_task): kept like a certain link, into its task once that one exists.
    const chosen = new Map(db.query('select session, task from session_links').all().map((r) => [r.session, r.task]));

    for (const s of sessions) {
        const at = s.started_at ?? s.source_mtime;
        const sig = parseSignals(s.signals);
        const session = { keys: sig.keys ?? [], files: sig.files ?? [], branch: sig.branch ?? null, head_start: sig.head_start ?? null, title: sig.title ?? null, prs: [], started_at: new Date(at).toISOString() };
        let task = null;
        let link = null;
        let score = null;
        let maybe = null;
        // A certain link: the session it continues or forks, grouped before it.
        const linked = [s.continues, s.fork_of].map((id) => (id ? taskOf.get(id) : null)).find(Boolean);
        const person = choices.get(s.id);
        if (person?.same && tasks.has(person.task)) {
            [task, link, score] = [tasks.get(person.task), 'person', null];
        } else if (chosen.has(s.id) && tasks.has(chosen.get(s.id)) && !(person && !person.same && person.task === chosen.get(s.id))) {
            // An agent's link, unless the person said no to that very task: their answer wins (an older link, or one
            // made before attach asked for it, does not take the session where they said it does not belong).
            [task, link, score] = [tasks.get(chosen.get(s.id)), 'agent', null];
        } else if (linked) {
            [task, link, score] = [tasks.get(linked), s.continues && taskOf.get(s.continues) === linked ? 'continues' : 'fork', 1];
        } else if (s.parent_kind === 'subagent' && s.parent && taskOf.has(s.parent)) {
            // A subagent another session ran for its work (Codex's guardian that reviews its action: children.mjs) is
            // part of that session's task. Not a session the Claude app started: an orchestrator hands out other work.
            [task, link, score] = [tasks.get(taskOf.get(s.parent)), 'subagent', 1];
        } else if (s.project) {
            // A task the person said this session is not part of is not offered to it.
            const open = (byProject.get(s.project) ?? []).filter((t) => at - t.last_at < config.window_days * DAY && at >= t.first_at && !(person && !person.same && t.id === person.task));
            const scored = open.map((t) => ({ task: t, score: scoreTask(session, signalsOf(t), config) }));
            const decision = decide(scored, config);
            if (decision.action === 'attach') {
                [task, link, score] = [decision.task, 'score', decision.score.score];
                attached++;
            } else if (decision.action === 'ask') {
                [maybe, score] = [decision.task.id, decision.score.score];
                asked++;
            }
        }
        if (!task) {
            task = { id: `t-${s.id}`, project: s.project, title: taskTitle(s, sig), first_at: at, last_at: at, keys: [], files: new Set(), branches: new Set(), titles: [], sessions: [] };
            tasks.set(task.id, task);
            if (s.project) byProject.set(s.project, [...(byProject.get(s.project) ?? []), task]);
            link ??= 'new';
        }
        task.sessions.push(s.id);
        task.last_at = Math.max(task.last_at, at);
        for (const key of session.keys) if (!task.keys.includes(key)) task.keys.push(key);
        for (const file of session.files) task.files.add(file);
        if (session.branch) task.branches.add(session.branch);
        if (session.title) task.titles.push(session.title);
        taskOf.set(s.id, task.id);
        placed.push([task.id, link, score, maybe, s.id]);
    }

    db.transaction(() => {
        db.exec('delete from tasks');
        const insert = db.query('insert into tasks (id, project, title, keys, created_at, updated_at) values (?, ?, ?, ?, ?, ?)');
        for (const t of tasks.values()) insert.run(t.id, t.project, t.title, JSON.stringify(t.keys), t.first_at, t.last_at);
        const update = db.query('update sessions set task = ?, task_link = ?, task_score = ?, maybe_task = ? where id = ?');
        for (const row of placed) update.run(...row);
    })();

    return { tasks: tasks.size, sessions: sessions.length, attached, asked };
}

/** A task as scoreTask reads it (TaskMatcher's candidate signals). */
function signalsOf(task) {
    return { keys: task.keys, files: [...task.files], branches: [...task.branches], head_ends: [], titles: task.titles, prs: [], last_at: new Date(task.last_at).toISOString() };
}

const parseSignals = (text) => {
    try {
        return JSON.parse(text ?? '{}') ?? {};
    } catch {
        return {};
    }
};

/** A new task's name: the agent's name for its first session, its task number, else the first prompt's first line. */
function taskTitle(s, sig) {
    if (s.title) return s.title;
    if (sig.keys?.length) return sig.keys[0];
    const first = String(s.first_prompt ?? '').split('\n').map((line) => line.trim()).find(Boolean) ?? '';

    return first.length > 90 ? `${first.slice(0, 89)}…` : first || 'Untitled session';
}
