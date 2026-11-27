// `keepplain index` and what the agents' hooks start with it (scripts/local/cli.mjs). Run with Bun.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { indexDue, localOn, main } from '../../scripts/local/cli.mjs';

const home = mkdtempSync(join(tmpdir(), 'kp-cli-'));
after(() => rmSync(home, { recursive: true, force: true }));

/** What main printed, parsed. */
async function run(args) {
    const lines = [];
    const log = console.log;
    console.log = (line) => lines.push(line);
    try {
        await main(args, { json: true, home });
    } finally {
        console.log = log;
    }
    return lines.map((l) => JSON.parse(l));
}

test('the hooks keep the index only once the person turns it on', async () => {
    assert.equal(localOn(home), false, 'off until turned on');
    assert.deepEqual(await run(['on']), [{ enabled: true }]);
    assert.equal(localOn(home), true);
    assert.deepEqual(await run(['off']), [{ enabled: false }]);
    assert.equal(localOn(home), false);
});

test('a running session is read again at most every five minutes, an ended one always', () => {
    const now = Date.parse('2026-11-24T10:00:00Z');
    assert.equal(indexDue('s1', { home, now }), true);
    assert.equal(indexDue('s1', { home, now: now + 60_000 }), false);
    assert.equal(indexDue('s2', { home, now: now + 60_000 }), true, 'another session has its own clock');
    assert.equal(indexDue('s1', { home, now: now + 60_000, final: true }), true);
    assert.equal(indexDue('s1', { home, now: now + 6 * 60_000 }), true);
});

test('status before anything was built, and an unknown word', async () => {
    const [status] = await run(['status']);
    assert.equal(status.sessions, 0);
    assert.equal(status.run, null);
    await assert.rejects(main(['sideways'], { json: true, home }), /index takes on, off, status, pending, refresh, prune, or nothing/);
});
