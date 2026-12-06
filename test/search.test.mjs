// `keepplain search` as the person reads it (scripts/local/search-cli.mjs): the search itself is serve's search.query,
// which the Bun specs cover; here, what a found session says and how it is opened.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render, resumeLine } from '../scripts/local/search-cli.mjs';

const ID = '9e3779b1-4c1d-4e8a-9b2f-0001a7c3e5d1';
const answer = {
    status: 'found',
    next_cursor: null,
    tasks: [{
        id: 't-1', title: 'Retry the payment webhook', project: { key: 'k', name: 'shop-site', root: '/w/shop-site' },
        matched_sessions: [
            { session_id: ID, title: 'Retry the payment webhook', agent: 'claude-code', agent_name: 'Claude Code', at: '2026-11-28T12:00:00Z', in: 'text', excerpt: { cursor: 8, role: 'assistant', text: 'Each retry carries the event id as an idempotency key' }, open: { folder: '/w/shop-site', terminal: ['claude', '--resume', ID], file: '/c/x.jsonl' } },
            { session_id: 'c-2', title: 'Count a payment once', agent: 'cursor', agent_name: 'Cursor', at: '2026-12-06T12:00:00Z', in: 'title', excerpt: { cursor: 0, role: 'user', text: 'Count a payment once, by its idempotency key.' }, open: { folder: '/w/shop-site', terminal: null, file: '/cursor/c-2.jsonl' } },
        ],
    }],
};

test('a found session says its agent, date, project, the words where they are, and how to open it', () => {
    const out = render(answer, { query: 'idempotency key', app: true, platform: 'linux' });
    assert.match(out, /shop-site/);
    assert.match(out, /Claude Code · 2026-11-28/);
    assert.match(out, /turn 9, agent: Each retry carries the event id as an idempotency key/);
    assert.match(out, new RegExp(`open: in /w/shop-site, claude --resume ${ID}`));
    // An agent with no way to resume known: its transcript, not a command that would not work.
    assert.match(out, /Cursor · 2026-12-06[^\n]*\n[^\n]*turn 1, you: Count a payment once[^\n]*\n +file: \/cursor\/c-2\.jsonl/);
    assert.match(out, /In the KeepPlain app: Search/);
    assert.doesNotMatch(render(answer, { query: 'x', app: false, platform: 'linux' }), /KeepPlain app/);
});

test('nothing found says so in one sentence', () => {
    assert.match(render({ status: 'not_found', tasks: [], next_cursor: null }, { query: 'kubernetes', app: false }), /^No session on this computer has "kubernetes"\./);
});

test('the resume line is the agent\'s own, its program named as PATH finds it, said when it is not here', () => {
    assert.equal(resumeLine('cursor', ID, [{ id: 'cursor', resume: null }]), null);
    assert.deepEqual(resumeLine('codex', ID, [{ id: 'codex', resume: false }]), { argv: ['codex', 'resume', ID], missing: true });
    // A program found outside PATH (the Codex desktop app's copy): by its full path, with its own words.
    const desktop = '/nowhere/.codex/plugins/.plugin-appserver/codex';
    assert.deepEqual(resumeLine('codex', ID, [{ id: 'codex', resume: [desktop, 'resume', '--no-daemon', '{session}'] }]), { argv: [desktop, 'resume', '--no-daemon', ID], missing: false });
});
