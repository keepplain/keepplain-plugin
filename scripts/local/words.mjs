/**
 * Words as the local index keeps them and a search looks for them, the way the site's `russian` text search
 * configuration does (App\Services\Search\SessionSearch): a Cyrillic word through the Snowball russian stemmer, a Latin
 * one through Snowball english, the stop words of both dropped. The stemmers are Snowball's own JavaScript (snowball/,
 * BSD-3-Clause, see snowball/LICENSE).
 *
 * The site also finds a word inside an identifier ("matcher" in TaskMatcher) through a trigram index. Here an
 * identifier's parts go into the index beside it instead: a trigram index of a person's sessions weighs three times
 * their text (docs/local-app-plan.md, L0).
 */
import English from './snowball/english-stemmer.js';
import Russian from './snowball/russian-stemmer.js';

const russian = new Russian();
const english = new English();

// Snowball's stop lists, as PostgreSQL ships them (russian.stop, english.stop).
const STOP_RU = 'и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между';
const STOP_EN = "i me my myself we our ours ourselves you your yours yourself yourselves he him his himself she her hers herself it its itself they them their theirs themselves what which who whom this that these those am is are was were be been being have has had having do does did doing a an the and but if or because as until while of at by for with about against between into through during before after above below to from up down in out on off over under again further then once here there when where why how all any both each few more most other some such no nor not only own same so than too very s t can will just don should now";

/** Words that say nothing of the work, in either language. */
export const STOP = new Set([...STOP_RU.split(' '), ...STOP_EN.split(' ')]);

/** The phrasing of a request to go on, not what the work was (SessionSearch::FILLER). */
const FILLER = new Set(['давай', 'продолжим', 'задачу', 'задача', 'please', 'continue', 'task']);

/** Longer tokens are hashes, base64 and the like: no one searches for them by a word. */
const LONGEST = 60;

const CYRILLIC = /\p{Script=Cyrillic}/u;
const LATIN = /^[a-z0-9_]*[a-z][a-z0-9_]*$/;

/** A lowercased token's stem: russian for Cyrillic, english for Latin letters, as it is otherwise (numbers, other scripts). */
export function stem(token) {
    if (CYRILLIC.test(token)) return russian.stemWord(token.replace(/ё/g, 'е'));
    if (LATIN.test(token)) return english.stemWord(token);

    return token;
}

/** The parts of an identifier, lowercased: TaskMatcher, task_matcher and HTTPServer2 give task and matcher, http, server and 2. */
export function parts(token) {
    return token.split('_').flatMap((piece) => piece.match(/\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+|\p{N}+|\p{L}+/gu) ?? []).map((part) => part.toLowerCase());
}

/** The tokens of a text: runs of letters, digits and underscores, as they are written. */
const tokensOf = (text) => text.match(/[\p{L}\p{N}_]+/gu) ?? [];

/**
 * What the index keeps of a text: each token's stem, stop words out, and an identifier's parts beside it. One string of
 * stems separated by spaces, for an FTS5 column with the unicode61 tokenizer.
 */
export function indexText(text) {
    const out = [];
    for (const raw of tokensOf(String(text ?? ''))) {
        if (raw.length > LONGEST) continue;
        const token = raw.toLowerCase();
        if (!STOP.has(token)) out.push(stem(token));
        const split = parts(raw);
        if (split.length > 1) for (const part of split) if (!STOP.has(part)) out.push(stem(part));
    }

    return out.join(' ');
}

/**
 * The words of a query that say something (SessionSearch::words): split at spaces, commas, brackets and quotes only, so
 * identifiers, versions and paths stay whole; lowercased; without the phrasing of a request; at most 8. Each with its
 * stems (all must be in a passage), the beginning of a long Russian word, whose other aspect the stemmer gives another
 * stem ("выпускал", "выпустили"), and, for a word of four letters or more, the word itself to look for inside text.
 */
export function queryWords(query) {
    const words = String(query ?? '').slice(0, 200).toLowerCase().split(/[\s,;!?"«»()[\]{}<>]+/u)
        .map((word) => word.replace(/^[.:'`*]+|[.:'`*]+$/g, ''))
        .filter((word) => word && !FILLER.has(word));

    return [...new Set(words)].slice(0, 8).map((word) => {
        const stems = [...new Set(tokensOf(word).filter((t) => t.length <= LONGEST && !STOP.has(t)).map(stem))];
        return { word, stems, prefix: /^\p{Script=Cyrillic}{7,}$/u.test(word) ? word.slice(0, Math.max(5, word.length - 3)).replace(/ё/g, 'е') : null, like: word.length >= 4 ? word : null };
    }).filter((word) => word.stems.length > 0);
}

/** A word as an FTS5 query over indexText's column: its stems together, or a long Russian word's beginning. */
export function ftsQuery(word) {
    const quote = (s) => `"${s.replace(/"/g, '""')}"`;
    const all = word.stems.map(quote).join(' AND ');

    return word.prefix ? `(${all}) OR ${quote(word.prefix)}*` : all;
}
