/**
 * Sessions grouped into tasks, the way the site's TaskMatcher does it, with the same scoring and weights (lib/grouping.mjs,
 * synced from the site with config/grouping.json): first a certain link (the session it continues or forks), else the
 * project's open tasks scored by what they share (git, branch, the agent's name for it, task numbers, files, a recent
 * session), the best over the attach threshold taking it.
 *
 * No model here. Where the site asks one (a best score between the thresholds), a session starts its own task and keeps
 * the candidate (sessions.maybe_task) for the person to join it in one click: precision over recall, as on the site.
 *
 * The whole grouping is made again after each indexing run, in the order the sessions began: it is cheap, and a task's
 * id is its first session's, so ids stay put from one run to the next. What a person chose will be kept apart (L3).
 */
import { GROUPING_CONFIG, decide, scoreTask } from '../lib/grouping.mjs';

const DAY = 86_400_000;

/** Groups every session of the index into tasks. {tasks, sessions, attached, asked}. */
export function groupTasks(db, config = GROUPING_CONFIG) {
    const sessions = db.query('select id, project, title, first_prompt, started_at, source_mtime, signals, continues, fork_of from sessions order by coalesce(started_at, source_mtime), id').all();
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
        if (chosen.has(s.id) && tasks.has(chosen.get(s.id))) {
            [task, link, score] = [tasks.get(chosen.get(s.id)), 'agent', null];
        } else if (linked) {
            [task, link, score] = [tasks.get(linked), s.continues && taskOf.get(s.continues) === linked ? 'continues' : 'fork', 1];
        } else if (s.project) {
            const open = (byProject.get(s.project) ?? []).filter((t) => at - t.last_at < config.window_days * DAY && at >= t.first_at);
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
