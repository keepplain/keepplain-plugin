// Grouping the local index's sessions into tasks (scripts/local/tasks.mjs), with the site's weights. Run with Bun.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openStore } from '../../scripts/local/store.mjs';
import { groupTasks } from '../../scripts/local/tasks.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-tasks-'));
after(() => rmSync(temp, { recursive: true, force: true }));
const H = 3_600_000;
const t0 = Date.parse('2026-10-01T09:00:00Z');

async function grouped(rows) {
    const { db } = await openStore(join(temp, `${rows.length}-${Math.random()}.db`));
    const insert = db.query('insert into sessions (id, agent, path, project, title, first_prompt, started_at, source_mtime, source_size, indexed_at, signals, continues, fork_of) values (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?)');
    for (const r of rows) insert.run(r.id, 'claude-code', `${r.id}.jsonl`, r.project ?? 'p1', r.title ?? null, r.prompt ?? `work ${r.id}`, r.at, JSON.stringify(r.signals ?? {}), r.continues ?? null, r.fork_of ?? null);
    const summary = groupTasks(db);
    const sessions = Object.fromEntries(db.query('select id, task, task_link, task_score, maybe_task from sessions').all().map((r) => [r.id, r]));
    const tasks = db.query('select * from tasks').all();
    db.close();

    return { summary, sessions, tasks };
}

test('a continuation or a fork goes with the session it comes from, whatever it shares', async () => {
    const { sessions } = await grouped([
        { id: 'a', at: t0, signals: { branch: 'feat/login' } },
        { id: 'b', at: t0 + 30 * 24 * H, continues: 'a' },
        { id: 'c', at: t0 + 31 * 24 * H, fork_of: 'b' },
    ]);
    assert.equal(sessions.b.task, 't-a');
    assert.equal(sessions.b.task_link, 'continues');
    assert.equal(sessions.c.task, 't-a');
    assert.equal(sessions.c.task_link, 'fork');
});

test('sessions sharing a branch of their own and files join; the main branch alone does not', async () => {
    const files = ['app/Login.php', 'routes/api.php', 'tests/LoginTest.php'];
    const { sessions, tasks } = await grouped([
        { id: 'a', at: t0, title: 'Login throttling', signals: { branch: 'feat/login', files } },
        { id: 'b', at: t0 + 5 * H, signals: { branch: 'feat/login', files } },
        { id: 'c', at: t0 + 6 * H, signals: { branch: 'main', files: ['README.md'] } },
    ]);
    assert.equal(sessions.b.task, 't-a');
    assert.equal(sessions.b.task_link, 'score');
    assert.ok(sessions.b.task_score >= 0.6);
    assert.equal(sessions.c.task, 't-c', 'nothing in common: a task of its own');
    assert.equal(tasks.find((t) => t.id === 't-a').title, 'Login throttling', "the agent's name for its first session");
});

test('a doubtful match starts its own task and keeps the candidate, as the site does without its model', async () => {
    // Two files of four in common (0.2) and an hour after it (0.1): between the thresholds (0.3 and 0.6).
    const { sessions, summary } = await grouped([
        { id: 'a', at: t0, signals: { files: ['a.php', 'b.php', 'c.php'] } },
        { id: 'b', at: t0 + H, signals: { files: ['a.php', 'b.php', 'd.php'] } },
    ]);
    assert.equal(sessions.b.task, 't-b');
    assert.equal(sessions.b.maybe_task, 't-a');
    assert.ok(sessions.b.task_score >= 0.3 && sessions.b.task_score < 0.6, String(sessions.b.task_score));
    assert.equal(summary.asked, 1);
});

test('another project, or a task quiet for longer than the window, is never joined', async () => {
    const same = { branch: 'feat/x', files: ['a.php', 'b.php', 'c.php'] };
    const { sessions } = await grouped([
        { id: 'a', at: t0, signals: same },
        { id: 'b', at: t0 + H, project: 'p2', signals: same },
        { id: 'c', at: t0 + 20 * 24 * H, signals: same },
    ]);
    assert.equal(sessions.b.task, 't-b');
    assert.equal(sessions.c.task, 't-c');
});

test('the same sessions give the same task ids every time', async () => {
    const rows = [{ id: 'a', at: t0, signals: { branch: 'feat/y' } }, { id: 'b', at: t0 + H, signals: { branch: 'feat/y', keys: ['ABC-12'] } }];
    assert.deepEqual((await grouped(rows)).sessions, (await grouped(rows)).sessions);
});
