// The check of a record's source quote against its session (docs/memory-plan.md on the site, section 3, "Цитата
// источника"): what a reading of the session may say of a quote, by when it began. Record 23 of 2.12.2026 was marked
// "not found in the session" although the person had written the words: another session's index run looked for them in
// a reading taken before they were written, and nothing looked again. Run with Bun.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { PrivacyScan } from '../../scripts/lib/privacy.mjs';
import { indexAll } from '../../scripts/local/index.mjs';
import { remember, verifyCitations } from '../../scripts/local/memory-records.mjs';
import { memoryPath, openMemory } from '../../scripts/local/memory-store.mjs';

const temp = mkdtempSync(join(tmpdir(), 'kp-quote-'));
const home = join(temp, 'kp');
const dir = join(temp, 'claude', 'projects', '-quote-shop');
const saved = {};
let db;

before(async () => {
    for (const [name, value] of Object.entries({ KEEPPLAIN_HOME: home, CLAUDE_CONFIG_DIR: join(temp, 'claude'), CODEX_HOME: join(temp, 'codex') })) {
        saved[name] = process.env[name];
        process.env[name] = value;
    }
    mkdirSync(dir, { recursive: true });
    db = await openMemory(memoryPath(home));
});
after(() => {
    db?.close();
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value);
    try {
        rmSync(temp, { recursive: true, force: true });
    } catch {
        // Windows may still hold the store's files for a moment
    }
});

let n = 0;
const line = (type, sessionId, text) => {
    const uuid = `q${++n}`;
    return JSON.stringify({ type, uuid, sessionId, cwd: temp, timestamp: new Date().toISOString(), message: type === 'user' ? { role: 'user', content: text } : { role: 'assistant', content: [{ type: 'text', text }] } });
};
const file = (id) => join(dir, `${id}.jsonl`);
const write = (id, lines) => writeFileSync(file(id), `${lines.join('\n')}\n`);
const add = (id, lines) => appendFileSync(file(id), `${lines.join('\n')}\n`);
const read = (id) => indexAll({ home, sessions: [{ agent: 'claude-code', id, path: file(id) }] });
const propose = (session, quote, text) => {
    const rec = remember(db, { session_id: session, when: 'always', kind: 'fact', text, quote }, { project: { key: 'spec/quotes' }, keys: ['spec/quotes'], stacks: [], newScan: () => new PrivacyScan() });
    assert.equal(rec.error, undefined);
    return rec.id;
};
const evidence = (id) => db.query('select quote_state as state, turn, at, turn_indexed_at as reading from memory_evidence where memory = ?').get(id);
const state = (id) => [evidence(id).state, evidence(id).turn];
// A moment passes: the clock the readings and the records are told apart by counts milliseconds.
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test('words the person wrote after the index last read the session are not "not found": another session\'s run leaves the quote unchecked, and the session\'s next reading finds it', async () => {
    const quote = 'да, убираем обязательный вход';
    write('late', [line('user', 'late', 'Собери экран входа'), line('assistant', 'late', 'Экран собран. Вход оставить обязательным?')]);
    write('other', [line('user', 'other', 'Что в readme?'), line('assistant', 'other', 'Обзор.')]);
    await read('late');
    await tick();
    // The person answers, the agent proposes the record at once; no hook of this session has read its file since.
    add('late', [line('user', 'late', quote), line('assistant', 'late', 'Убираю.')]);
    const id = propose('late', quote, 'Sign-in is optional in this app.');
    assert.deepEqual(state(id), ['agent_said', null]);

    // Another session's hook runs the index; its end binds the quotes of every session the index holds.
    await read('other');
    assert.deepEqual(state(id), ['agent_said', null], 'a reading older than the record says nothing of words it cannot have');

    await read('late');
    assert.deepEqual(state(id), ['verified', 2], 'found in the person\'s turn once the session is read again');
    await read('other');
    assert.deepEqual(state(id), ['verified', 2]);
});

test('words that are nowhere in the session are "not found" once a reading that began after the record has them nowhere, and stay so; words only another wrote are not the person\'s', async () => {
    const pasted = 'Deadlock found when trying to get lock on table carts';
    write('absent', [line('user', 'absent', `Почему так:\n<pasted_content id="a1">\n${pasted}\n</pasted_content id="a1">`), line('assistant', 'absent', 'Две транзакции берут строки в разном порядке.')]);
    const missing = propose('absent', 'этих слов человек в сессии не писал', 'A fact whose quote the agent made up.');
    const paste = propose('absent', pasted, 'Carts deadlock under concurrent checkout.');
    await tick();
    await read('absent');
    assert.deepEqual(state(missing), ['not_found', null]);
    assert.deepEqual(state(paste), ['others_said', 0]);

    // Later runs, the session's own and another's, find no more than there is.
    add('absent', [line('user', 'absent', 'Хорошо, поправь порядок.'), line('assistant', 'absent', 'Поправил.')]);
    await read('absent');
    await read('other');
    assert.deepEqual(state(missing), ['not_found', null]);
    assert.deepEqual(state(paste), ['others_said', 0]);
});

test('a "not found" noted against a reading older than the record, as the program before this rule left it, is looked for again and found; one a later reading gave rises only when the words appear in the person\'s turn', async () => {
    const quote = 'очередь писем только через redis, не через базу';
    write('healed', [line('user', 'healed', quote), line('assistant', 'healed', 'Понял, redis.')]);
    const id = propose('healed', quote, 'Mail is queued through redis, not the database.');
    await tick();
    await read('healed');
    assert.deepEqual(state(id), ['verified', 0]);
    // What record 23 looked like in the store: not_found, no turn, its reading older than the record itself.
    db.query("update memory_evidence set quote_state = 'not_found', turn = null, turn_indexed_at = at - 180000 where memory = ?").run(id);
    await read('other');
    assert.deepEqual(state(id), ['verified', 0], 'the next run of any session looks for it in the reading the index holds');

    // An agent that writes its session late: the reading after the record has no such words yet.
    const late = 'кэш сбрасываем только командой, руками не трогаем';
    write('slow', [line('user', 'slow', 'Настрой кэш'), line('assistant', 'slow', 'Настроил.')]);
    const slow = propose('slow', late, 'The cache is cleared only by the command.');
    await tick();
    await read('slow');
    assert.deepEqual(state(slow), ['not_found', null]);
    add('slow', [line('user', 'slow', 'Что записал?'), line('assistant', 'slow', `Записал: ${late}`)]);
    await read('slow');
    assert.deepEqual(state(slow), ['others_said', 3], 'the agent repeating the words does not make them the person\'s');
    add('slow', [line('user', 'slow', late)]);
    await read('slow');
    assert.deepEqual(state(slow), ['verified', 4]);
});

test('verifyCitations: a reading that began before the record was proposed can find the person\'s words, and says nothing else; one that began after it says all three', () => {
    const quote = 'тесты гоняем только в контейнере';
    const turns = (person) => [{ role: 'assistant', text: `Записываю: ${quote}`, at: 1, flags: [] }, { role: 'user', text: person, at: 2, flags: [] }];
    const id = propose('unit', quote, 'Tests run only in the container.');
    const at = evidence(id).at;

    assert.equal(verifyCitations(db, 'unit', turns('ладно'), { indexedAt: at - 10, readAt: at - 20 }), 1);
    assert.deepEqual(state(id), ['agent_said', null], 'in the agent\'s text only, in a reading older than the record: no verdict, and no turn');
    assert.equal(evidence(id).reading, at - 10, 'the reading that looked is noted: the same one is not looked through again');

    // A reading that ended after the record but began before it is as old as its beginning.
    verifyCitations(db, 'unit', turns('ладно'), { indexedAt: at + 50, readAt: at - 1 });
    assert.deepEqual(state(id), ['agent_said', null]);

    verifyCitations(db, 'unit', turns('ладно'), { indexedAt: at + 60, readAt: at });
    assert.deepEqual(state(id), ['others_said', 0]);

    const own = 'сборку перед отправкой проверяем на чистой машине';
    const second = propose('unit-own', own, 'A build is checked on a clean machine before it is sent.');
    const at2 = evidence(second).at;
    verifyCitations(db, 'unit-own', turns(own), { indexedAt: at2 - 10, readAt: at2 - 20 });
    assert.deepEqual(state(second), ['verified', 1], 'the person\'s words are theirs in whatever reading has them');

    // A later reading that has the words no more (an edit went back on them): the state stays, the turn is none.
    const gone = [{ role: 'user', text: 'другое', at: 1, flags: [] }];
    for (const session of ['unit', 'unit-own']) verifyCitations(db, session, gone, { indexedAt: at2 + 1000, readAt: at2 + 900 });
    assert.deepEqual([state(id), state(second)], [['others_said', null], ['verified', null]], 'what was found once is left as it was checked');

    // A "not found" or "not the person's" the older program noted against a reading older than the record was no
    // check: before a reading that can tell, the quote is again as the agent said it.
    db.query("update memory_evidence set quote_state = 'not_found', turn_indexed_at = at - 180000 where memory = ?").run(id);
    db.query("update memory_evidence set quote_state = 'others_said', turn = 0, turn_indexed_at = at - 180000 where memory = ?").run(second);
    verifyCitations(db, 'unit', gone, { indexedAt: at - 5, readAt: at - 6 });
    verifyCitations(db, 'unit-own', gone, { indexedAt: at2 - 5, readAt: at2 - 6 });
    assert.deepEqual([state(id), state(second)], [['agent_said', null], ['agent_said', null]]);
});
