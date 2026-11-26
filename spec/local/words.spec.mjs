// The local index's words (scripts/local/words.mjs) against what the site's `russian` text search configuration gives
// for the same words. Run with Bun: bun test spec.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ftsQuery, indexText, parts, queryWords, stem, STOP } from '../../scripts/local/words.mjs';

test('Russian and English words stem as PostgreSQL stems them', () => {
    const cases = {
        выпускал: 'выпуска', выпустили: 'выпуст', сертификаты: 'сертификат', сертификатов: 'сертификат', тарифам: 'тариф',
        лимиты: 'лимит', ёлка: 'елк', issue: 'issu', issued: 'issu', issuing: 'issu', certificates: 'certif', billing: 'bill',
    };
    for (const [word, want] of Object.entries(cases)) assert.equal(stem(word), want, word);
    assert.equal(stem('2026'), '2026', 'numbers stay');
    assert.equal(stem('日本'), '日本', 'other scripts stay');
});

test('stop words of both languages are left out, the rest kept in order', () => {
    assert.equal(indexText('Как я выпускал сертификат для the issued certificates?'), 'выпуска сертификат issu certif');
    for (const word of ['как', 'для', 'the', 'and']) assert.ok(STOP.has(word), word);
});

test('an identifier is kept whole and in its parts', () => {
    assert.deepEqual(parts('TaskMatcher'), ['task', 'matcher']);
    assert.deepEqual(parts('work_memory'), ['work', 'memory']);
    assert.deepEqual(parts('HTTPServer2'), ['http', 'server', '2']);
    assert.deepEqual(parts('plain'), ['plain']);
    const text = indexText('class TaskMatcher in SessionSearch.php').split(' ');
    for (const s of ['taskmatch', 'task', 'matcher', 'sessionsearch', 'session', 'search', 'php']) assert.ok(text.includes(s), `${s} in ${text}`);
});

test('a hash or base64 run is not a word', () => {
    assert.equal(indexText('x'.repeat(61)), '');
    assert.equal(indexText(`commit ${'a'.repeat(40)}`), `commit ${'a'.repeat(40)}`);
});

test('a query keeps identifiers, versions and paths whole, drops fillers and stop words, at most 8 words', () => {
    const words = queryWords('Давай продолжим: next.js 15 upgrade, "TaskMatcher" и как выпускал');
    assert.deepEqual(words.map((w) => w.word), ['next.js', '15', 'upgrade', 'taskmatcher', 'выпускал']);
    assert.deepEqual(words.find((w) => w.word === 'next.js').stems, ['next', 'js']);
    assert.equal(words.find((w) => w.word === 'выпускал').prefix, 'выпус');
    assert.equal(words.find((w) => w.word === 'upgrade').prefix, null);
    assert.equal(words.find((w) => w.word === '15').like, null, 'too short to look for inside text');
    assert.equal(queryWords('one two three four five six seven eight nine ten').length, 8);
    assert.deepEqual(queryWords('как я его делал').map((w) => w.word), ['делал'], 'only the word that says something');
    // Not every pronoun is a stop word in PostgreSQL's list, and the site searches with that list: "это" stays.
    assert.deepEqual(queryWords('это').map((w) => w.word), ['это']);
});

test('the FTS5 query needs every stem, or the prefix of a long Russian word', () => {
    const [next, sell] = queryWords('next.js выпустили');
    assert.equal(ftsQuery(next), '"next" AND "js"');
    assert.equal(ftsQuery(sell), '("выпуст") OR "выпуст"*');
    assert.equal(ftsQuery({ stems: ['a"b'], prefix: null }), '"a""b"');
});
