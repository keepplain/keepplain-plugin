// Which call each result answers (lib/turns.mjs, pairCalls, the site's rule): every view of a session pairs them so
// (sessions.calls, the viewer, the handoff brief). From what the rule says, each case alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pairCalls } from '../scripts/lib/turns.mjs';

const call = (name, extra = {}) => ({ role: 'tool', call: name, text: `${name} x`, flags: [], ...extra });
const result = (extra = {}) => ({ role: 'tool', text: 'out', flags: [], reply: true, ...extra });
const said = { role: 'assistant', text: 'ok', flags: [] };

test('calls made together: each result answers the call its id names, however they finished', () => {
    const turns = [call('Bash', { id: 'a' }), call('Read', { id: 'b' }), result({ of: 'b' }), result({ of: 'a' })];
    assert.deepEqual([...pairCalls(turns)], [[2, 1], [3, 0]]);
});

test('a result with no id answers the first call still waiting', () => {
    const turns = [call('Bash'), call('Read'), result(), result()];
    assert.deepEqual([...pairCalls(turns)], [[2, 0], [3, 1]]);
});

test('a run of calls ends at a turn that is not a tool\'s: a later result does not answer an earlier run\'s call', () => {
    const turns = [call('Bash'), said, result()];
    assert.deepEqual([...pairCalls(turns)], []);
});

test('a run ends where a version edited away gives way to the one that went on: their calls and results apart', () => {
    // The person edited a message back: the calls of the version left (rewound) waited for results that never came; the
    // version that went on made its own call, and its result is that call's, not the left one's.
    const turns = [call('Bash', { rewound: true }), call('Grep'), result()];
    assert.deepEqual([...pairCalls(turns)], [[2, 1]]);
    // And a result of the left version does not answer a call of the one that went on.
    const back = [call('Read'), result({ rewound: true })];
    assert.deepEqual([...pairCalls(back)], []);
});

test('a call with no output waits for none: the next result is the next call\'s', () => {
    const turns = [call('TodoWrite', { flags: ['no_output'] }), call('Bash'), result()];
    assert.deepEqual([...pairCalls(turns)], [[2, 1]]);
});
