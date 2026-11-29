/**
 * What a session changed, at its turn, with the last request before it (the person's, or the message of another session
 * that ran this one): the files its agent edited and the commits it made. The part of the site's WorkMemory::rebuild
 * (and its changeOf, gitCommitOf, subjectOf, requestOf) that reads a session's turns alone; blame and "why did this
 * change" search by it (docs/local-app-plan.md, L2).
 *
 * Left for later, as the site has them from what the plugin sends beside the session: the commits of its git summary
 * that no turn shows (a commit made by hand after the session), and the folder's prefix in its repository.
 */

import { isRequest } from './viewer.mjs';

/** SessionSlimmer::SHELL_TOOLS: the tools that run a shell command. */
const SHELL_TOOLS = new Set(['bash', 'shell', 'sh', 'zsh', 'powershell', 'pwsh', 'cmd', 'exec', 'exec_command', 'local_shell', 'shell_command', 'container.exec', 'run_terminal_cmd', 'run_shell_command', 'terminal', 'execute_command', 'run_command']);

/** WorkMemory::GIT_COMMIT: a git commit in a shell command, not a dry run. */
const GIT_COMMIT = /(?:^|[;&|(\n]|\$\()\s*(?:[A-Za-z_]\w*=\S*\s+)*(?:\S*[/\\])?git(?:\.exe)?(?:\s+(?:(?:-[cC]|--git-dir|--work-tree|--namespace)(?:\s+|=)(?:[^\s"']|"[^"]*"|'[^']*')+|--?[\w.-]+(?:=(?:[^\s"']|"[^"]*"|'[^']*')+)?))*\s+commit(?![\w-])(?![^;&|\n]*\s--dry-run\b)/;

/** WorkMemory::GIT_COMMITTED: what git commit prints first, "[main abc1234] …". */
const GIT_COMMITTED = /^\[[^\]\n]* ([0-9a-f]{7,40})\]/gm;

const REQUEST_CHARS = 400;
const REQUEST_MIN = 20;
const IMAGE = String.raw`\[image\]\s*(?:<image_files>[\s\S]*?</image_files>)?`;
const CLIENT_TEXT = /^(<(?:command-|local-command|system-reminder|environment_context|user_instructions|user_shell_command|turn_aborted|bash-|task-notification)|# AGENTS\.md instructions|\[Request interrupted|\[Withheld unsafe|Caveat: The messages below|This session is being continued from a previous conversation)/u;

/** A path as git names it in its repository: forward slashes, no leading "./" or "/". */
export const gitPath = (path) => String(path).trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '').slice(0, 500);

/**
 * {kind: file|commit|call, value, op, own, cursor, request_cursor, request, turn_at} for each change of the turns. A
 * file: its path, own unless only a git snapshot saw it. A commit: its sha, own when the agent's git commit made it. A
 * call: the title of a git commit the agent ran whose commit the session never learnt (a trailer naming the session
 * finds it by the title).
 */
export function changesOf(turns) {
    const changes = [];
    let request = [null, null];
    let committing = false;
    let printed = [];
    let calls = [];
    const settle = () => {
        for (const call of calls) if (!call.printed) changes.push({ kind: 'call', value: call.subject, op: null, own: true, cursor: call.cursor, request_cursor: call.request_cursor, request: call.request, turn_at: call.turn_at });
        calls = [];
    };
    turns.forEach((turn, cursor) => {
        // A version an edit went back on: what it changed is the earlier session's, found there.
        if (turn.rewound) return;
        const at = typeof turn.at === 'number' ? Math.floor(turn.at / 1000) : null;
        if (turn.role === 'user') {
            committing = false;
            printed = [];
            settle();
            // A subagent's report or the app's event asks nothing (viewer.mjs, isRequest): the request stays the last one.
            const asked = isRequest(turn) ? requestOf(String(turn.text ?? '')) : null;
            if (asked !== null) request = [cursor, asked.slice(0, REQUEST_CHARS)];
        }
        const command = gitCommitOf(turn);
        if (command !== null) {
            committing = true;
            const subject = subjectOf(command);
            if (subject) calls.push({ cursor, subject, printed: false, request_cursor: request[0], request: request[1], turn_at: at });
        }
        // What git printed for the agent's commit.
        if (committing && turn.role === 'tool' && !turn.call && !turn.change && !turn.commit) {
            const shas = [...String(turn.text ?? '').matchAll(GIT_COMMITTED)].map((m) => m[1].toLowerCase());
            if (shas.length) {
                printed.push(...shas);
                if (calls.length) calls[calls.length - 1].printed = true;
                for (const sha of shas) changes.push({ kind: 'commit', value: sha, op: null, own: true, cursor, request_cursor: request[0], request: request[1], turn_at: at });
            }
        }
        const change = changeOf(turn, committing, printed);
        if (change) changes.push({ ...change, cursor, request_cursor: request[0], request: request[1], turn_at: at });
    });
    settle();

    // One row per file and turn, and per commit: a short sha git printed gives way to the full one a snapshot saw.
    const seen = new Set();
    const full = changes.filter((c) => c.kind === 'commit' && c.value.length === 40).map((c) => c.value);

    return changes.filter((c) => {
        if (c.kind === 'commit' && c.value.length < 40 && full.some((sha) => sha.startsWith(c.value))) return false;
        const key = `${c.kind}\0${c.value}\0${c.kind === 'file' ? c.cursor : ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/**
 * What a subagent changed (its own turns, changesOf), as the session's: at the session's turn that started it ($cursor),
 * with the session's last request before that turn, by $agent.
 */
export function subagentChanges(turns, sessionTurns, cursor, agent) {
    let request = [null, null];
    for (let i = 0; cursor !== null && i <= cursor && i < sessionTurns.length; i++) {
        const turn = sessionTurns[i];
        if (turn.rewound || turn.role !== 'user') continue;
        const asked = isRequest(turn) ? requestOf(String(turn.text ?? '')) : null;
        if (asked !== null) request = [i, asked.slice(0, REQUEST_CHARS)];
    }

    return changesOf(turns).map((c) => ({ ...c, cursor, request_cursor: request[0], request: request[1], agent }));
}

/**
 * The last request at or before turn $cursor, by the rules of changesOf: [cursor, text] or [null, null]. For what the
 * index reads beside the turns (the git snapshots: index.mjs, readTree).
 */
export function requestBefore(turns, cursor) {
    let request = [null, null];
    for (let i = 0; i <= cursor && i < turns.length; i++) {
        const turn = turns[i];
        if (turn.rewound || turn.role !== 'user') continue;
        const asked = isRequest(turn) ? requestOf(String(turn.text ?? '')) : null;
        if (asked !== null) request = [i, asked.slice(0, REQUEST_CHARS)];
    }

    return request;
}

/** WorkMemory::changeOf: the file a turn changed, or the commit a snapshot saw at it. */
function changeOf(turn, committing, printed) {
    const change = turn.change;
    if (change && typeof change.path === 'string' && change.path) {
        const path = gitPath(change.path);
        // Outside the session's folders, above them, or in another repository whose key this reading does not have.
        if (change.outside || path.startsWith('…') || `/${path}`.includes('/../') || change.root) return null;
        // Its marks as the site's FileChange has them: taken from the call's input (a subagent's), the old content not
        // known (a file written over), not confirmed by the tool's answer.
        const count = (n) => (Number.isInteger(n) && n >= 0 ? n : null);
        return {
            kind: 'file', value: path, op: typeof change.op === 'string' ? change.op.slice(0, 16) : null, own: change.source !== 'git',
            // The lines it added and removed, as its diff counts them (lib/turns.mjs, changeTurn).
            additions: count(change.additions), deletions: count(change.deletions),
            ...(change.basis === 'call' ? { basis: 'call' } : {}), ...(change.before === 'unknown' ? { before: 'unknown' } : {}), ...(change.unconfirmed === true ? { unconfirmed: true } : {}),
        };
    }
    const sha = turn.commit?.sha;
    if (typeof sha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(sha)) return null;
    const lower = sha.toLowerCase();
    const own = committing && (turn.commit.by ?? 'agent') === 'agent' && (printed.length === 0 || printed.some((short) => lower.startsWith(short)));

    return { kind: 'commit', value: lower, op: null, own };
}

/** Whether a turn is the agent's call of a tool that runs a shell command (SHELL_TOOLS). */
export const isShellCall = (turn) => Boolean(turn?.call) && SHELL_TOOLS.has(String(turn.call).toLowerCase().split(/__|[/:]/).pop());

/** The command of a shell call as typed: its input's command (or cmd), else the call's text after the tool's name. */
export function shellCommand(turn) {
    const text = String(turn?.text ?? '');
    const brace = text.indexOf('{');
    if (brace >= 0) {
        try {
            const input = JSON.parse(text.slice(brace));
            const value = input?.command ?? input?.cmd ?? input?.CommandLine ?? null;
            if (value !== null) return Array.isArray(value) ? value.filter((v) => typeof v === 'string').join(' ') : String(value);
        } catch {
            // input cut short: the raw text
        }
    }

    return text.replace(/^\S+\s*/, '');
}

/** Commands that only read what they are given (the first word of each part of a command line). */
const READERS = /^(grep|rg|egrep|cat|head|tail|less|more|wc|ls|stat|file|diff|sort|uniq|cut|tr|echo|printf|test|\[|find|cd|pwd|true|which|type|node --check|php -l|git (diff|log|show|status|blame|ls-files|grep|rev-parse)|sed -n|awk)\b/;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A program that runs a script: given inline (-c, -e), from a heredoc, or from a file. */
const INTERPRETER = /^(?:\w+=\S*\s+)*(?:\S*[\\/])?(?:python3?|py|node|bun|deno|ruby|php|perl|bash|sh|zsh|pwsh|powershell)(?:\.exe)?(?=\s|$)/;
/** What in a script writes a file: Python's open(…, "w"), write_text, Node's writeFileSync, PHP's file_put_contents. */
const SCRIPT_WRITES = /open\([^)]*['"][wax]b?\+?['"]|write_text|write_bytes|writeFileSync|writeFile\(|appendFileSync|file_put_contents|WriteAllText|Set-Content/;

/** A command line's heredocs taken out: the rest, and each body with the line that opens it. */
function heredocs(text) {
    let rest = '';
    // The part of the command line so far (since the last ;, &&, || or |): what opens a heredoc is the command of its own
    // part, not of the line (cd there; python - <<EOF).
    let part = '';
    let quote = null;
    let tags = [];
    const bodies = [];
    const put = (s) => {
        rest += s;
        part += s;
    };
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            put(c);
            if (c === '\\' && quote === '"') put(text[++i] ?? '');
            else if (c === quote) quote = null;
        } else if (c === "'" || c === '"') {
            quote = c;
            put(c);
        } else if (c === '\\') put(c + (text[++i] ?? ''));
        else if (text.startsWith('<<', i) && text[i + 2] !== '<' && text[i - 1] !== '<' && /^<<-?\s*(['"]?)[A-Za-z_]\w*\1/.test(text.slice(i, i + 80))) {
            // A heredoc's opening, outside quotes (a quoted << is a script's own); <<< is a here-string.
            const m = /^<<-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(text.slice(i, i + 80));
            put(m[0]);
            tags.push({ tag: m[2], head: part.trim() });
            i += m[0].length - 1;
        } else if (c === '\n' && tags.length) {
            // The bodies after the line that opens them (two on one line, cat <<A <<B: one after the other).
            rest += c;
            let at = i + 1;
            for (const { tag, head } of tags) {
                const body = [];
                while (at <= text.length) {
                    const end = text.indexOf('\n', at);
                    const l = text.slice(at, end < 0 ? text.length : end);
                    at = end < 0 ? text.length + 1 : end + 1;
                    if (l.trim() === tag) break;
                    body.push(l);
                }
                bodies.push({ head, body: body.join('\n') });
            }
            tags = [];
            part = '';
            i = at - 1;
        } else if (c === '\n') {
            rest += c;
            part = '';
        } else {
            put(c);
            if (c === ';' || c === '|' || c === '&') part = '';
        }
    }

    return { rest, bodies };
}

/** The parts of a command line (between &&, ||, ;, | and line ends), not split inside quotes. */
function commandParts(text) {
    const parts = [];
    let part = '';
    let quote = null;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            part += c;
            if (c === '\\' && quote === '"') part += text[++i] ?? '';
            else if (c === quote) quote = null;
        } else if (c === "'" || c === '"') {
            quote = c;
            part += c;
        } else if (c === '\\') part += c + (text[++i] ?? '');
        else if (text.startsWith('&&', i) || text.startsWith('||', i)) {
            parts.push(part);
            part = '';
            i++;
        } else if (c === ';' || c === '|' || c === '\n') {
            parts.push(part);
            part = '';
        } else part += c;
    }
    parts.push(part);

    return parts.map((p) => p.trim()).filter(Boolean);
}

/**
 * Whether a script writes the file named $file (a pattern): its path, as a whole string of the script, written by
 * open(…, "w"), writeFileSync or Path(…).write_text; held in a variable that is written so; or given to a function of
 * the script's own when the script writes. Only naming it (in a text it puts into another file, an import) is not.
 */
function scriptWrites(body, file) {
    const path = `['"\`](?:[^'"\`\\s]*[\\\\/])?${file}['"\`]`;
    const into = (what) => new RegExp(`(?:\\bopen|io\\.open|codecs\\.open)\\(\\s*${what}\\s*,\\s*(?:mode\\s*=\\s*)?['"][wax]|(?:writeFileSync|writeFile|appendFileSync|file_put_contents|WriteAllText)\\(\\s*${what}|Path\\(\\s*${what}\\s*\\)\\.write_(?:text|bytes)`);
    if (into(path).test(body)) return true;
    for (const m of body.matchAll(new RegExp(`(?<![\\w$])([A-Za-z_$][\\w$]*)\\s*=\\s*(?:Path\\(\\s*)?${path}`, 'g'))) {
        const v = escape(m[1]);
        if (into(`${v}\\b`).test(body) || new RegExp(`(?<![\\w$])${v}\\.write_(?:text|bytes)`).test(body)) return true;
    }
    for (const m of body.matchAll(new RegExp(`(?<![\\w$.])([A-Za-z_$][\\w$]*)\\(\\s*${path}`, 'g'))) {
        const f = escape(m[1]);
        if (/^(open|readFileSync|readFile|existsSync|statSync|require|Path|print|join|resolve)$/.test(m[1])) continue;
        const defined = new RegExp(`\\bdef\\s+${f}\\s*\\(|\\bfunction\\s+${f}\\s*\\(|(?<![\\w$])${f}\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[\\w$]+)\\s*=>`);
        if (defined.test(body) && SCRIPT_WRITES.test(body)) return true;
    }

    return false;
}

/**
 * Whether a shell command, by its text, writes the file named $name: 'writes' (a redirection or tee into it, sed -i or
 * perl -pi given it after their expression, a copy or move onto it, a formatter's write, a checkout or restore of it,
 * PowerShell's Set-Content, or a script that writes it by its path: scriptWrites), 'names' (it names the file and every
 * part that does only reads it, or only says it in a text it writes into another file), 'unknown' (it names the file
 * otherwise: a script or a program that may or may not write it). null when it does not name it. The parts are taken
 * as the shell takes them: a quoted ; or | does not end one, a heredoc's text is not a command.
 */
export function commandWrites(command, name) {
    const text = String(command ?? '');
    if (!name) return null;
    const file = escape(name);
    // The name as a word of the command: "pay.ts", "src/pay.ts", "'pay.ts'"; not "repay.ts" nor "pay.ts.bak".
    const named = new RegExp(`(^|[^A-Za-z0-9_.-])${file}($|[^A-Za-z0-9_-])`);
    if (!named.test(text)) return null;
    const { rest, bodies } = heredocs(text);
    const parts = commandParts(rest);
    // A heredoc's text is a script when a program reads it (python - <<EOF), or when it is put into a file that a part
    // of the same command runs (cat > fix.py <<EOF … && python fix.py); otherwise it is a file's text, which writes
    // only that file.
    const scripts = [];
    for (const { head, body } of bodies) {
        const into = /\b(?:cat|tee)\b[^<]*?>?\s*['"]?([^\s'"<>]+)['"]?\s*<</.exec(head)?.[1];
        const ran = into && parts.some((p) => INTERPRETER.test(p) && p.includes(into.split(/[\\/]/).at(-1)));
        // A shell's heredoc is a command line itself.
        if (/^(?:\S*[\\/])?(?:bash|sh|zsh)(?:\.exe)?(?=\s|$)/.test(head.trim()) && commandWrites(body, name) === 'writes') return 'writes';
        if (INTERPRETER.test(head.trim()) || ran) scripts.push(body);
    }
    if (scripts.some((s) => scriptWrites(s, file))) return 'writes';
    let script = scripts.some((s) => named.test(s));
    // Parts known to only read it: a sed -i whose expression names it, a copy from it.
    const reads = new Set();
    for (const p of parts) {
        if (!named.test(p)) continue;
        // A script given inline: python -c, node -e, bun -e, php -r.
        const inline = INTERPRETER.test(p) && /\s(?:-c|-e|-r|--eval|-Command)\s+('[^']*'|"(?:[^"\\]|\\.)*")/.exec(p);
        if (inline) {
            if (scriptWrites(inline[1].slice(1, -1).replace(/\\(["$`\\])/g, '$1'), file)) return 'writes';
            script = true;
            continue;
        }
        // A redirection into it, or tee: outside the part's quoted texts (the quotes of a path kept).
        const bare = p.replace(/'[^']*\s[^']*'|"(?:[^"\\]|\\.)*\s(?:[^"\\]|\\.)*"/g, '""');
        if (new RegExp(`>>?\\s*["']?[^\\s"'&|;]*${file}`).test(bare) || (/^tee\b/.test(p) && named.test(bare))) return 'writes';
        // sed -i and perl -pi write the files after their expression, not what the expression says.
        const inPlace = /^(?:sed\s+(?:-[a-zA-Z]*i\S*|--in-place\S*)|perl\s+-[a-zA-Z]*i\S*)(?:\s+-[a-zA-Z]+)*\s+(?:-e\s+)?('[^']*'|"(?:[^"\\]|\\.)*"|\S+)([\s\S]*)$/.exec(p);
        if (inPlace) {
            if (named.test(inPlace[2])) return 'writes';
            reads.add(p);
            continue;
        }
        // A copy or a move onto it: its last argument.
        const copy = /^(?:cp|mv|Copy-Item|Move-Item)\b([\s\S]*)$/.exec(p);
        if (copy) {
            if (named.test(copy[1].trim().split(/\s+/).at(-1) ?? '')) return 'writes';
            reads.add(p);
            continue;
        }
        // A formatter that writes, not one that checks (pint --test, black --check, php-cs-fixer --dry-run).
        if (/\bprettier\b.*--write|\beslint\b.*--fix|\bgofmt\b.*\s-w\b/.test(p)) return 'writes';
        if (/\b(pint|black|php-cs-fixer|ruff\s+format)\b/.test(p) && !/--(test|check|dry-run|diff)\b/.test(p)) return 'writes';
        if (/\bgit\s+(checkout|restore)\b|\b(Set-Content|Out-File|Add-Content)\b/.test(p)) return 'writes';
    }

    if (script) return 'unknown';

    return parts.every((p) => !named.test(p) || reads.has(p) || READERS.test(p.replace(/^(\w+=\S*\s+)+/, ''))) ? 'names' : 'unknown';
}

/** WorkMemory::gitCommitOf: the command of the agent's shell call running git commit, or null. */
export function gitCommitOf(turn) {
    if (!turn.call) return null;
    const tool = String(turn.call).toLowerCase().split(/__|[/:]/).pop();
    if (!SHELL_TOOLS.has(tool)) return null;
    const text = String(turn.text ?? '');
    let command = text;
    const brace = text.indexOf('{');
    if (brace >= 0) {
        try {
            const input = JSON.parse(text.slice(brace));
            const value = input?.command ?? input?.cmd ?? input?.CommandLine ?? '';
            command = Array.isArray(value) ? value.filter((v) => typeof v === 'string').join(' ') : String(value);
        } catch {
            // input cut short: the raw text
        }
    }

    return GIT_COMMIT.test(command) ? command : null;
}

/** WorkMemory::subjectOf: the title a git commit command gives its commit, or '' when it does not say. */
export function subjectOf(command) {
    const after = /\bgit(?:\.exe)?\b[^\n;&|]{0,200}?\scommit\b/i.exec(command);
    const rest = after ? command.slice(after.index + after[0].length) : command;
    let subject = null;
    const m = /(?:^|\s)(?:-[a-zA-Z]*m|--message)(?:=|\s*)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/u.exec(rest);
    if (m) {
        subject = m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2] !== undefined ? m[2] : m[3];
        if (/^["']?\$\(\s*cat\b[^\n]*<</.test(subject)) subject = null;
    }
    if (subject === null) {
        const h = /(?:<<-?\s*(["']?)\w+\1[^\n]*|@["'])\n\s*([^\n]*\S[^\n]*)/u.exec(rest);
        if (!h) return '';
        subject = h[2];
    }

    return subject.split('\n')[0].slice(0, 200).trim();
}

/** WorkMemory::requestOf: what the person asked in a user turn, or null when it asks nothing new. */
export function requestOf(input) {
    let text = input;
    if (text.startsWith('# Context from my IDE setup')) {
        const at = text.indexOf('## My request for Codex:');
        text = at < 0 ? '' : text.slice(at + '## My request for Codex:'.length);
    }
    if (text.startsWith('# AGENTS.md instructions')) {
        const at = text.indexOf('</INSTRUCTIONS>');
        text = at < 0 ? '' : text.slice(at + '</INSTRUCTIONS>'.length);
    }
    text = text.replace(/^(?:\s*<(environment_context|user_instructions)>[\s\S]*?<\/\1>)+/u, '');
    text = text.trim().replace(new RegExp(`^(?:\\s*${IMAGE})+|(?:\\s*${IMAGE})+\\s*$`, 'giu'), '').trim();
    if (CLIENT_TEXT.test(text)) return null;

    return text.replace(new RegExp(IMAGE, 'giu'), '').trim().length >= REQUEST_MIN ? text : null;
}
