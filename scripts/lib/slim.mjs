// Generated from the site's resources/js/lib/slimSession.ts by `npm run plugin:sync`. Do not edit here: change the site's
// file and sync again. test/generated.test.mjs checks this hash of everything below, so an edit here fails the tests.
// sha256:5f08c54dd2409c482fe12e2d3ef4c2e5523b1283085ccf43ae3f6dae5f9eb6d0

/**
 * Claude Code and Codex sessions are mostly weight nobody reads: screenshots as base64, whole files
 * returned by tools, snapshots and bookkeeping lines. The median session is 1.4 MB, the big ones
 * run to 60 MB. We keep only what the server's TurnParser reads, cut images and long tool output,
 * and send that, so a 60 MB session uploads as about 1 MB. Anything that is not JSON lines is
 * returned unchanged.
 */
/*
 * Lines are kept by what they are, never by what they are not: Claude Code and the desktop app keep adding bookkeeping
 * lines (bridge-session with account and organization ids, frame-link, artifact-*), and a list of what to drop is
 * always one release behind. A line of a type not named here goes nowhere.
 */
/** Claude Code's conversation lines and other exports' message lines (Pi's go through slimPiMessage first): their message goes, as role and content. */
const MESSAGE_TYPES = new Set(['user', 'assistant', 'message']);
/** The Codex items the server reads (TurnParser): what was said, tool calls and their output. */
const CODEX_ITEMS = new Set(['message', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output']);
const CODEX_KEYS = ['type', 'call_id', 'role', 'content', 'name', 'arguments', 'input', 'output', 'exit_code', 'changes', 'withheld'];
/**
 * The agent's id of a tool call, as its call and its result both carry it (Claude Code's tool_use id and tool_use_id,
 * Codex's call_id, a chat's tool_calls id and tool_call_id, Pi's toolCall id and toolCallId): kept, so a result is paired
 * with its own call when the calls finished in another order than they were made (transcriptTurns.ts pairCalls). A
 * random string of the agent's, no data of the person's; anything else is no id. SessionSlimmer::callId, the same rule.
 */
export function callId(value) {
    return typeof value === 'string' && /^[\x21-\x7E]{1,200}$/.test(value) ? value : null;
}
/**
 * Other exports (older Codex rollouts, chat dumps) put a turn on the line itself. It is kept when it names a speaker
 * TurnParser knows (its role(), by role or else type), with only the keys TurnParser reads. A Codex item among them
 * (an older rollout's call or output) is slimmed like one in a payload.
 */
const SPEAKERS = new Set([
    'user', 'human', 'you',
    'assistant', 'ai', 'model', 'agent', 'claude', 'bot',
    'tool', 'function', 'tool_result', 'toolresult', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output',
]);
const TURN_KEYS = ['type', 'call_id', 'role', 'timestamp', 'ts', 'created_at', 'text', 'content', 'output', 'name', 'arguments', 'input', 'exit_code', 'changes', 'withheld'];
/**
 * Lines the plugin writes itself: what git saw change (snapshots.mjs) and the session's folders (learnFolders); and the
 * heads of a session's subagents and workflow runs (SUBAGENTS below).
 */
const OWN_LINES = new Map([
    ['git-changes', ['type', 'timestamp', 'by', 'changes', 'commits']],
    ['folders', ['type', 'timestamp', 'main', 'added']],
    ['subagent', ['type', 'id', 'parent', 'run', 'label', 'phase', 'description', 'agent_type', 'model', 'background', 'started', 'ended', 'status', 'stopped', 'task', 'report', 'fork', 'stats', 'usage', 'omitted']],
    ['workflow', ['type', 'id', 'name', 'summary', 'started', 'status']],
]);
const TOOL_LINES = 60;
const TOOL_CHARS = 8000;
/** One file change is shown whole up to here; the counts always cover all of it. */
const CHANGE_LINES = 300;
const CHANGE_CHARS = 20000;
/** What is left of a call to the KeepPlain library and of its answer: the searches and other people's sessions stay here. */
export const LIBRARY_MARKER = '[library call — not kept]';
/**
 * What the answer of a call that names a file that may hold secrets becomes (a read, a search, a shell print, an edit, a
 * Codex patch), and its input too unless the file is named by a path key.
 */
export const WITHHELD_MARKER = '[content not shown, the file may hold secrets]';
/**
 * The first `length` units of the text, one less when that would end between the two halves of a character outside the
 * basic plane (an emoji): half of one is not text, and the server drops a line that holds it.
 */
function clip(text, length) {
    const last = text.charCodeAt(length - 1);
    return text.slice(0, last >= 0xd800 && last <= 0xdbff ? length - 1 : length);
}
function cut(value, lines = TOOL_LINES) {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
    const all = text.split('\n');
    // Cut before (the plugin's lines, slimmed again on the server): the count of what was cut stays.
    const done = all.length === lines + 1 && /^… \d+ more lines$/.test(all[lines]);
    const kept = all.length > lines && !done ? `${all.slice(0, lines).join('\n')}\n… ${all.length - lines} more lines` : text;
    return kept.length > TOOL_CHARS ? `${clip(kept, TOOL_CHARS)}…` : kept;
}
function blockText(value) {
    if (!Array.isArray(value))
        return typeof value === 'string' ? value : JSON.stringify(value ?? '');
    return value
        .map((part) => (part?.type === 'image' || part?.type === 'input_image' ? '[image]' : typeof part?.text === 'string' ? part.text : ''))
        .join('\n');
}
/**
 * Codex command output: JSON with metadata.exit_code, or text starting "Exit code: N". The desktop app runs
 * tools from a script: "Script failed" counts as 1, otherwise the first non-zero "exit_code" its tools printed.
 */
function exitCode(output) {
    if (Array.isArray(output))
        output = blockText(output);
    if (typeof output !== 'string')
        return null;
    if (output.trimStart().startsWith('{')) {
        try {
            const code = JSON.parse(output).metadata?.exit_code;
            if (typeof code === 'number')
                return code;
        }
        catch {
            // not JSON after all
        }
    }
    const match = output.match(/^Exit code: (-?\d+)/m);
    if (match)
        return Number(match[1]);
    if (/^Script failed$/m.test(output))
        return 1;
    const codes = [...output.matchAll(/"exit_code":\s*(-?\d+)/g)].map((m) => Number(m[1]));
    return codes.length ? (codes.find((c) => c !== 0) ?? 0) : null;
}
/** Files whose content is secret (keys, env files, registry logins) or noise (lock files, builds, vendored code). */
export function withheldReason(path) {
    const lower = path.toLowerCase();
    const name = lower.split('/').pop() ?? '';
    // An env file under any of its names: .env, .env.local, .env-prod, prod.env.bak, and the pattern a command reads them
    // all by (`cat .env*`), which is a word of the command like a name. Not .envoy or environment.ts; not the examples.
    if (/\.env(?![a-z0-9])/.test(name) && !/\.(example|sample|dist|template)[*?]*$/.test(name))
        return 'sensitive';
    if (/^(\.npmrc|\.netrc|\.pypirc|\.pgpass|auth\.json)$/.test(name) || name.startsWith('credentials') || /^id_(rsa|dsa|ecdsa|ed25519)/.test(name))
        return 'sensitive';
    if (/\.(pem|key|p12|pfx|jks|keystore)$/.test(name))
        return 'sensitive';
    // Tokens, cloud and cluster logins, infrastructure state, password vaults, VPN profiles; prod.env like .env.
    if (/^(\.git-credentials|\.envrc|\.dev\.vars|kubeconfig|\.htpasswd|application_default_credentials\.json|local\.settings\.json|\.vault-token|\.s3cfg|\.boto|\.terraformrc|secrets\.(ya?ml|json|toml))$/.test(name) ||
        /\.(env|tfvars|tfstate|tfstate\.backup|kdbx|gpg|ovpn)$/.test(name) ||
        /(^|\/)\.ssh\/|(^|\/)\.kube\/config$|(^|\/)\.docker\/config\.json$/.test(lower))
        return 'sensitive';
    if (/^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|cargo\.lock|poetry\.lock|uv\.lock|pipfile\.lock|gemfile\.lock|go\.sum|bun\.lockb?)$/.test(name))
        return 'generated';
    if (/\.min\.(js|css)$/.test(name) || name.endsWith('.map'))
        return 'generated';
    // Case matters: Pages/Build/Show.vue is source. A build folder counts only at the project's root.
    if (/(^|\/)(vendor|node_modules|dist)\//.test(path) || path.startsWith('build/'))
        return 'generated';
    return null;
}
const LIBRARY_TOOLS = ['search_coding_agent_sessions', 'find_coding_agent_failures', 'get_coding_agent_session', 'search_my_work', 'get_task_context', 'get_session_excerpt', 'attach_session_to_task'];
/** A Codex script (the exec tool) that calls one of the library's tools. */
const LIBRARY_SCRIPT = /(?:^|[^A-Za-z0-9_]|__)(?:search_coding_agent_sessions|find_coding_agent_failures|get_coding_agent_session|search_my_work|get_task_context|get_session_excerpt|attach_session_to_task)(?![A-Za-z0-9_])/;
/** Cursor calls the tools of an MCP server through these: the server and tool are in the input. */
const MCP_WRAPPERS = ['callmcptool', 'calldynamictool'];
/** Shell tools: the command's words are checked for secret files (`cat .env`, `type prod.env`). */
const SHELL_TOOLS = ['bash', 'shell', 'sh', 'zsh', 'powershell', 'pwsh', 'cmd', 'exec', 'exec_command', 'local_shell', 'shell_command', 'container.exec', 'run_terminal_cmd', 'run_shell_command', 'terminal', 'execute_command', 'run_command'];
/** Where tools name the file they read, search or change (Antigravity's: TargetFile, AbsolutePath). */
const PATH_KEYS = ['file_path', 'filePath', 'path', 'notebook_path', 'file', 'filename', 'TargetFile', 'AbsolutePath'];
const isSecretFile = (path) => typeof path === 'string' && path !== '' && withheldReason(path.replace(/\\/g, '/')) === 'sensitive';
/**
 * The KeepPlain library's tools: mcp__…keepplain…__*, plugin_keepplain*, or one of its tool names however
 * prefixed; older Hermes versions join server and tool with one underscore (mcp_keepplain_search_…). Sessions from
 * before the rename call it coders-talk / coders_talk.
 */
export function isLibraryTool(name) {
    const lower = name.toLowerCase();
    if (/^mcp__.*(?:keepplain|coders[-_]?talk).*__/.test(lower) || /^plugin_(?:keepplain|coders[-_]talk)/.test(lower))
        return true;
    if (lower.startsWith('mcp_') && LIBRARY_TOOLS.some((tool) => lower.endsWith(`_${tool}`)))
        return true;
    return LIBRARY_TOOLS.includes(lower.split(/__|[./:]/).pop() ?? '');
}
/** A call's input as an object: parsed when it is JSON, a shell tool's raw string as its command; null otherwise. */
function callArgs(input, shell) {
    let args = input;
    if (typeof args === 'string') {
        const raw = args;
        try {
            args = JSON.parse(raw);
        }
        catch {
            args = undefined;
        }
        if (!args || typeof args !== 'object')
            args = shell ? { command: raw } : null;
    }
    return args && typeof args === 'object' && !Array.isArray(args) ? args : null;
}
/** Whether a path key of a call's input (file_path, path, paths…) names a file that may hold secrets. */
function namesSecretPath(a) {
    const paths = a.paths === undefined || a.paths === null ? [] : Array.isArray(a.paths) ? a.paths : [a.paths];
    return [...PATH_KEYS.map((k) => a[k]), ...paths].some(isSecretFile);
}
/**
 * What becomes of a call's answer: 'library' for the KeepPlain library's tools (and a Codex script that calls one),
 * 'sensitive' when the call names a file that may hold secrets, whatever it does with it (Read, Grep, Edit, `cat .env`,
 * a script's `exec_command({ cmd: "cat .env" })`); null otherwise. The same rules as the server's SessionSlimmer::callMark.
 */
export function callMark(name, input) {
    const tool = name.toLowerCase().split(/__|[/:]/).pop() ?? '';
    if (isLibraryTool(name) || (tool === 'exec' && typeof input === 'string' && LIBRARY_SCRIPT.test(input)))
        return 'library';
    if (MCP_WRAPPERS.includes(tool) && LIBRARY_SCRIPT.test(typeof input === 'string' ? input : JSON.stringify(input ?? '')))
        return 'library';
    const shell = SHELL_TOOLS.includes(tool);
    const a = callArgs(input, shell);
    if (!a)
        return null;
    if (namesSecretPath(a))
        return 'sensitive';
    if (!shell && (a.command === undefined || a.command === null) && (a.cmd === undefined || a.cmd === null))
        return null;
    // Antigravity's run_command takes CommandLine.
    let command = a.command ?? a.cmd ?? a.script ?? a.CommandLine;
    if (Array.isArray(command))
        command = command.filter((c) => typeof c === 'string').join(' ');
    if (typeof command !== 'string')
        return null;
    return command.split(/[\s;|&<>()`"'=,{}[\]]+/).some((word) => word !== '' && isSecretFile(word)) ? 'sensitive' : null;
}
/**
 * A call's input as it goes: a marker for the library; for a call on a secret file only its path keys when they name
 * it (the file by name, not the values an edit writes), else a marker, since a command or a patch carries what it
 * prints or writes; otherwise cut.
 */
function callInput(mark, input) {
    if (mark === 'library')
        return LIBRARY_MARKER;
    if (mark === 'sensitive') {
        const a = callArgs(input, false);
        return a && namesSecretPath(a) ? cut(only(a, [...PATH_KEYS, 'paths']), 40) : WITHHELD_MARKER;
    }
    return cut(input, 40);
}
/** Remembers what becomes of a call's answer, for the answer on a later line. */
function remember(ctx, id, mark) {
    if (typeof id === 'string' && id !== '') {
        if (mark)
            (ctx.marks ??= {})[id] = mark;
    }
    else {
        // A call after an answer starts a new round: calls of the last one left without an answer were interrupted.
        if (ctx.afterResult)
            ctx.queue = [];
        (ctx.queue ??= []).push(mark);
    }
    ctx.afterResult = false;
}
function recall(ctx, id) {
    ctx.afterResult = true;
    if (typeof id === 'string' && id !== '') {
        const mark = ctx.marks?.[id] ?? null;
        if (ctx.marks)
            delete ctx.marks[id];
        return mark;
    }
    return ctx.queue?.length ? (ctx.queue.shift() ?? null) : null;
}
/** An answer as it goes: a marker, or cut. */
function answer(mark, value) {
    if (mark === 'sensitive')
        return WITHHELD_MARKER;
    if (mark === 'library')
        return LIBRARY_MARKER;
    return cut(value);
}
const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '');
const within = (path, dir) => path.toLowerCase().startsWith(`${dir.toLowerCase()}/`);
const lastParts = (path, n) => path.split('/').filter(Boolean).slice(-n).join('/');
/** A drive, the file system's root or a home folder: its name says nothing, or names the person. */
const bare = (dir) => /^([a-z]:)?(\/(users|home)\/[^/]+)?$/i.test(dir) || dir === '/root';
/**
 * The folders added to a session besides the one it started in (Claude Code's /add-dir, Codex's workspace roots), each
 * with the name it is shown by: its own, numbered when an earlier one has it (the parent's name could be the person's).
 * Not a folder around the session's own or inside it, the agents' own (Codex keeps its canvases under ~/.codex), a
 * home folder or a drive: files there count as the session's own or as outside, like before.
 */
export function addedFolders(ctx) {
    const main = ctx.cwd ? norm(ctx.cwd) : '';
    const used = [main && !bare(main) ? lastParts(main, 1).toLowerCase() : ''];
    return (ctx.roots ?? [])
        .map(norm)
        .filter((dir) => !bare(dir) && !/(^|\/)\.(claude|codex)(\/|$)/i.test(dir))
        .filter((dir) => !main || (dir.toLowerCase() !== main.toLowerCase() && !within(main, dir) && !within(dir, main)))
        .map((dir) => {
        const name = lastParts(dir, 1);
        let label = name;
        for (let n = 2; used.includes(label.toLowerCase()); n++)
            label = `${name} ${n}`;
        used.push(label.toLowerCase());
        return { dir, label };
    });
}
/**
 * The repository a file outside the session's folders is in, as ctx.repositoryOf finds it, with the name its files go
 * by: its own, numbered when the session's folder, an added one or an earlier repository has it. Not a drive, a home
 * folder or the agents' own (~/.claude): their names say nothing, or name the person.
 */
function repository(path, ctx) {
    const found = ctx.repositoryOf?.(path);
    if (!found || typeof found.dir !== 'string' || !/^[0-9a-f]{64}$/.test(found.project ?? ''))
        return null;
    const dir = norm(found.dir);
    if (bare(dir) || /(^|\/)\.(claude|codex)(\/|$)/i.test(dir) || !within(path, dir))
        return null;
    const repositories = (ctx.repositories ??= []);
    const known = repositories.find((r) => r.dir.toLowerCase() === dir.toLowerCase());
    if (known)
        return known;
    const main = ctx.cwd ? norm(ctx.cwd) : '';
    const used = [main && !bare(main) ? lastParts(main, 1) : '', ...addedFolders(ctx).map((f) => f.label), ...repositories.map((r) => r.label)].map((l) => l.toLowerCase());
    const name = lastParts(dir, 1);
    let label = name;
    for (let n = 2; used.includes(label.toLowerCase()); n++)
        label = `${name} ${n}`;
    const repo = { dir, label, project: found.project };
    repositories.push(repo);
    return repo;
}
/**
 * The path inside the session's folder, or inside the added folder that holds it (the deepest one); a file in another
 * git repository, from that repository's root, under its name and with its project's key (repository); a file
 * elsewhere keeps only its last two parts, since the rest names the person. A file of an added folder that is a
 * repository's root carries its project's key too: the server files the change under that project.
 */
function changedPath(file, ctx) {
    const path = norm(file);
    const base = ctx.cwd ? norm(ctx.cwd) : '';
    if (base && within(path, base))
        return { path: path.slice(base.length + 1) };
    const folder = addedFolders(ctx)
        .filter((f) => within(path, f.dir))
        .sort((a, b) => b.dir.length - a.dir.length)[0];
    if (folder) {
        const found = ctx.repositoryOf?.(path);
        const project = found && norm(found.dir).toLowerCase() === folder.dir.toLowerCase() && /^[0-9a-f]{64}$/.test(found.project ?? '') ? found.project : null;
        return { path: path.slice(folder.dir.length + 1), root: folder.label, ...(project ? { project } : {}) };
    }
    if (!/^([a-z]:)?\//i.test(path))
        return { path: path.replace(/^\.\//, '') };
    const repo = repository(path, ctx);
    if (repo)
        return { path: path.slice(repo.dir.length + 1), root: repo.label, project: repo.project };
    return { path: `…/${lastParts(path, 2)}`, outside: true };
}
function fileChange(file, op, lines, ctx, from) {
    const where = changedPath(file, ctx);
    const body = (l) => !l.startsWith('@@');
    const change = {
        path: where.path,
        ...(where.root ? { root: where.root } : {}),
        ...(where.project ? { project: where.project } : {}),
        ...(from ? { from: changedPath(from, ctx).path } : {}),
        op,
        additions: lines.filter((l) => body(l) && l.startsWith('+')).length,
        deletions: lines.filter((l) => body(l) && l.startsWith('-')).length,
    };
    if (where.outside)
        change.outside = true;
    // Judged by the real path: a key outside the folder is still a key.
    const withheld = withheldReason(file.replace(/\\/g, '/'));
    if (withheld)
        return { ...change, withheld };
    if (lines.length === 0)
        return change;
    const all = lines.join('\n');
    const kept = lines.length > CHANGE_LINES ? lines.slice(0, CHANGE_LINES).join('\n') : all;
    change.diff = kept.length > CHANGE_CHARS ? clip(kept, CHANGE_CHARS) : kept;
    if (change.diff.length < all.length)
        change.truncated = true;
    return change;
}
/**
 * A file change seen by the plugin's git snapshots (plan, stage 11.3): paths from the repository's root, the same
 * limits and withheld files as the changes read from the session.
 */
export function gitFileChange(path, op, lines, from) {
    return fileChange(path, op, lines, {}, from);
}
/**
 * What a Claude Code Edit, MultiEdit or Write did, from the toolUseResult on the line of its tool_result. A failed
 * call has no such result, so only changes that were applied come out.
 */
function claudeChange(result, ctx) {
    if (!result || typeof result !== 'object' || Array.isArray(result))
        return null;
    const r = result;
    if (typeof r.filePath !== 'string')
        return null;
    if (r.type === 'create' && typeof r.content === 'string') {
        const lines = r.content.split('\n');
        if (lines[lines.length - 1] === '')
            lines.pop();
        return fileChange(r.filePath, 'add', [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)], ctx);
    }
    if (!Array.isArray(r.structuredPatch) || r.structuredPatch.length === 0)
        return null;
    const lines = [];
    for (const hunk of r.structuredPatch) {
        if (!hunk || !Array.isArray(hunk.lines))
            continue;
        // A hunk without line numbers (the plugin's readers write one for an agent whose edit says what changed, not where).
        const where = typeof hunk.oldStart === 'number' && typeof hunk.newStart === 'number' ? `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@` : '@@ @@';
        lines.push(where, ...hunk.lines.filter((l) => typeof l === 'string'));
    }
    return lines.length ? fileChange(r.filePath, 'update', lines, ctx) : null;
}
/** Claude Code's tools that change files. */
const CLAUDE_EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
/** What a result of an edit says when the edit was applied (Claude Code's words). */
const EDIT_APPLIED = /^(File created successfully|The file [\s\S]+ has been updated|Applied \d+ edits?|(Updated|Inserted|Deleted|Replaced) cell)/;
/**
 * The change of a Claude Code edit whose result line has no toolUseResult. Claude Code writes none on the lines of a
 * subagent's own file (every version seen, to 2.1.330; on a failed call it writes the error as a string), while the
 * session's own lines always carry one. The call is known by its id, which only a line as Claude Code wrote it has, so
 * a session slimmed before is never read this way. Every result pairs off its call (ctx.claudeEdits); only when
 * `wanted` (the line has no toolUseResult at all) does the call become a change:
 *   - a failed call (is_error, or a <tool_use_error> answer) changed nothing;
 *   - Edit: old_string as removed lines, new_string as added ones (replace_all: one replacement shown and counted);
 *     MultiEdit: a hunk per edit; Write: "File created successfully" is a new file with its content, otherwise the
 *     file's new content with before 'unknown'; NotebookEdit: the cell's new source with before 'unknown' (delete: no
 *     lines);
 *   - basis 'call' on all of them, and unconfirmed when the answer is not one that says the edit was applied.
 */
function callChange(content, ctx, wanted) {
    if (!Array.isArray(content) || !ctx.claudeEdits)
        return null;
    let change = null;
    for (const b of content) {
        if (b?.type !== 'tool_result' || typeof b.tool_use_id !== 'string')
            continue;
        const call = ctx.claudeEdits[b.tool_use_id];
        if (!call)
            continue;
        delete ctx.claudeEdits[b.tool_use_id];
        const said = blockText(b.content).trim();
        if (!wanted || b.is_error === true || said.startsWith('<tool_use_error>'))
            continue;
        change = editOfCall(call, said, ctx);
    }
    return change;
}
function editOfCall(call, said, ctx) {
    const i = call.input;
    const path = typeof i.file_path === 'string' ? i.file_path : typeof i.notebook_path === 'string' ? i.notebook_path : '';
    if (path === '')
        return null;
    const side = (text, sign) => (text === '' ? [] : text.replace(/\n+$/, '').split('\n').map((l) => sign + l));
    const hunk = (old, now) => (typeof old === 'string' && typeof now === 'string' ? ['@@ @@', ...side(old, '-'), ...side(now, '+')] : []);
    const marks = { basis: 'call' };
    let op = 'update';
    let lines;
    if (call.name === 'Write') {
        if (typeof i.content !== 'string')
            return null;
        const all = i.content.split('\n');
        if (all[all.length - 1] === '')
            all.pop();
        if (said.startsWith('File created successfully')) {
            op = 'add';
            lines = [`@@ -0,0 +1,${all.length} @@`, ...all.map((l) => `+${l}`)];
        }
        else {
            marks.before = 'unknown';
            lines = ['@@ @@', ...all.map((l) => `+${l}`)];
        }
    }
    else if (call.name === 'Edit') {
        lines = hunk(i.old_string, i.new_string);
        if (!lines.length)
            return null;
    }
    else if (call.name === 'MultiEdit') {
        lines = (Array.isArray(i.edits) ? i.edits : []).flatMap((e) => (e && typeof e === 'object' ? hunk(e.old_string, e.new_string) : []));
        if (!lines.length)
            return null;
    }
    else {
        marks.before = 'unknown';
        lines = i.edit_mode === 'delete' || typeof i.new_source !== 'string' ? [] : ['@@ @@', ...side(i.new_source, '+')];
    }
    if (!EDIT_APPLIED.test(said))
        marks.unconfirmed = true;
    return { ...fileChange(path, op, lines, ctx), ...marks };
}
/** The body of a JavaScript string literal starting at text[start] (a quote), unescaped; null when it does not end. */
function jsString(text, start) {
    const quote = text[start];
    let out = '';
    for (let i = start + 1; i < text.length; i++) {
        const c = text[i];
        if (c === quote)
            return out;
        if (quote === '`' && c === '$' && text[i + 1] === '{')
            return null;
        if (c !== '\\') {
            out += c;
            continue;
        }
        const n = text[++i];
        if (n === 'n')
            out += '\n';
        else if (n === 't')
            out += '\t';
        else if (n === 'r')
            out += '\r';
        else if (n === 'u' && /^[0-9a-f]{4}$/i.test(text.slice(i + 1, i + 5))) {
            out += String.fromCharCode(parseInt(text.slice(i + 1, i + 5), 16));
            i += 4;
        }
        else if (n === 'x' && /^[0-9a-f]{2}$/i.test(text.slice(i + 1, i + 3))) {
            out += String.fromCharCode(parseInt(text.slice(i + 1, i + 3), 16));
            i += 2;
        }
        else if (n === '\n')
            continue;
        else
            out += n ?? '';
    }
    return null;
}
/** Every string in a value that holds a patch: the raw input, shell arguments, or tools.apply_patch("…") in a script. */
function patchTexts(value, into = []) {
    if (typeof value === 'string') {
        if (!value.includes('*** Begin Patch'))
            return into;
        if (value.trimStart().startsWith('{') || value.trimStart().startsWith('[')) {
            try {
                return patchTexts(JSON.parse(value), into);
            }
            catch {
                // not JSON: a script or the patch itself
            }
        }
        const calls = [...value.matchAll(/apply_patch\s*\(\s*(["'`])/g)];
        if (calls.length) {
            for (const call of calls) {
                const body = jsString(value, (call.index ?? 0) + call[0].length - 1);
                if (body?.includes('*** Begin Patch'))
                    into.push(body);
            }
        }
        else {
            into.push(value);
        }
    }
    else if (Array.isArray(value)) {
        value.forEach((v) => patchTexts(v, into));
    }
    else if (value && typeof value === 'object') {
        Object.values(value).forEach((v) => patchTexts(v, into));
    }
    return into;
}
/** Codex apply_patch: "*** Begin Patch", then Add, Update (optionally Move to) and Delete File sections. */
function codexChanges(payload, ctx) {
    const changes = [];
    for (const text of patchTexts([payload.input, payload.arguments])) {
        for (const [, patch] of text.matchAll(/\*\*\* Begin Patch\r?\n([\s\S]*?)(?:\*\*\* End Patch|$)/g)) {
            // Asserted, not annotated: flush() reads it from a closure, and a plain null start narrows it for good.
            let file = null;
            const flush = () => {
                if (!file)
                    return;
                while (file.lines.length && file.lines[file.lines.length - 1] === '')
                    file.lines.pop();
                changes.push(fileChange(file.path, file.op, file.lines, ctx, file.from));
            };
            for (const line of patch.split(/\r?\n/)) {
                const header = line.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/);
                if (header) {
                    flush();
                    file = { path: header[2].trim(), op: header[1] === 'Add' ? 'add' : header[1] === 'Delete' ? 'delete' : 'update', lines: [] };
                }
                else if (file && line.startsWith('*** Move to: ')) {
                    file = { ...file, from: file.path, path: line.slice(13).trim(), op: 'move' };
                }
                else if (file && !line.startsWith('*** ')) {
                    file.lines.push(line);
                }
            }
            flush();
        }
    }
    return changes;
}
/** Codex keeps the conversation in response_item lines; of the rest only the person stopping a turn matters. */
function slimCodexLine(type, timestamp, payload, ctx = {}) {
    if (type === 'event_msg') {
        return payload.type === 'turn_aborted' ? { type, timestamp, payload: { type: 'turn_aborted', reason: payload.reason } } : null;
    }
    // session_meta, turn_context, compacted, world_state, token_usage_record: bookkeeping, some of it huge.
    if (type !== 'response_item')
        return null;
    const p = slimCodexItem(payload, CODEX_KEYS, ctx);
    return p ? { type, timestamp, payload: p } : null;
}
/**
 * A Codex item, from a response_item's payload or (an older rollout) the line itself, with only the given keys; null
 * when the server does not read it: reasoning, compaction, ghost_snapshot, web_search_call and whatever comes next.
 */
function slimCodexItem(item, keys, ctx) {
    if (typeof item.type !== 'string' || !CODEX_ITEMS.has(item.type))
        return null;
    const p = only(item, keys);
    if ('call_id' in p && callId(p.call_id) === null)
        delete p.call_id;
    // Developer messages are the app's instructions to the model, not the conversation.
    if (p.type === 'message' && (p.role === 'developer' || p.role === 'system'))
        return null;
    if (Array.isArray(p.content)) {
        p.content = p.content.map((b) => (b?.type === 'input_image' ? { type: 'input_text', text: '[image]' } : b));
    }
    const call = p.type === 'function_call' || p.type === 'custom_tool_call';
    // Taken before the input is cut: a patch is usually longer than 40 lines. A line slimmed before (the plugin's, which
    // the server slims again) has them already, and its input is cut.
    if (call && !Array.isArray(p.changes)) {
        const changes = codexChanges(p, ctx);
        if (changes.length)
            p.changes = changes;
    }
    // A call that names a secret file, or asks the library, has its answer replaced by a marker, and its input too
    // (callInput). A patch of a secret file carries its values in the raw patch: only its changes go, the file by name.
    let mark = null;
    if (call) {
        const secretPatch = Array.isArray(p.changes) && p.changes.some((c) => c?.withheld === 'sensitive');
        mark = secretPatch ? 'sensitive' : callMark(typeof p.name === 'string' ? p.name : '', p.arguments ?? p.input ?? null);
        remember(ctx, item.call_id, mark);
    }
    else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        mark = recall(ctx, item.call_id) ?? (p.withheld === 'sensitive' ? 'sensitive' : null);
    }
    delete p.withheld;
    if ('output' in p) {
        // The exit code sits inside the output, which is about to be cut: keep it next to it.
        const code = exitCode(p.output);
        if (code !== null)
            p.exit_code = code;
        p.output = answer(mark, Array.isArray(p.output) ? blockText(p.output) : p.output);
        if (mark === 'sensitive')
            p.withheld = 'sensitive';
    }
    if ('arguments' in p)
        p.arguments = callInput(mark, p.arguments);
    if ('input' in p)
        p.input = callInput(mark, p.input);
    return p;
}
/*
 * Hermes Agent keeps a session as OpenAI chat messages: an assistant message carries tool_calls, and each is answered
 * by a role "tool" message with its tool_call_id. They go into the shape Claude Code uses, tool_use blocks and a user
 * message with one tool_result, so the rest of the import reads Hermes like any other session.
 */
/** Hermes's file tools: what they changed rides on their answer, like a Claude Code edit's. */
const HERMES_EDITS = ['write_file', 'patch'];
/** What Hermes puts before JSON it keeps in a text column (multimodal content in state.db). */
const JSON_PREFIX = '\u0000json:';
/** Reasoning some models write into the reply itself; it goes like thinking blocks do. */
const REASONING = /<(think|REASONING_SCRATCHPAD)>[\s\S]*?<\/\1>/g;
const IMAGE_PARTS = ['image', 'image_url', 'input_image'];
function decoded(value) {
    if (typeof value !== 'string')
        return value;
    try {
        return JSON.parse(value);
    }
    catch {
        return undefined;
    }
}
/** A chat message's content as the server reads it: the text as it is, or text blocks with images as a marker. */
function chatContent(content) {
    if (typeof content === 'string' && content.startsWith(JSON_PREFIX))
        content = decoded(content.slice(JSON_PREFIX.length));
    if (content && typeof content === 'object' && !Array.isArray(content))
        content = [content];
    if (!Array.isArray(content))
        return typeof content === 'string' ? content : '';
    return content
        .map((part) => {
        if (typeof part === 'string')
            return { type: 'text', text: part };
        if (!part || typeof part !== 'object')
            return null;
        const p = part;
        if (IMAGE_PARTS.includes(p.type))
            return { type: 'text', text: '[image]' };
        return typeof p.text === 'string' ? { type: 'text', text: p.text } : null;
    })
        .filter((b) => b !== null);
}
function chatText(content) {
    const c = chatContent(content);
    return typeof c === 'string' ? c : c.map((b) => b.text).join('\n');
}
/** An assistant message's tool calls: a list, or the JSON of one as state.db keeps it. */
function chatCalls(value) {
    const calls = decoded(value);
    return Array.isArray(calls) ? calls.filter((c) => !!c && typeof c === 'object' && !Array.isArray(c)) : [];
}
/** A tool call as a tool_use block. A write_file or patch is kept until its answer says whether it ran. */
function chatCall(call, ctx) {
    // {id, type: 'function', function: {name, arguments}}; rows of older versions keep name and arguments on the call.
    const fn = call.function && typeof call.function === 'object' ? call.function : call;
    const name = typeof fn.name === 'string' && fn.name !== '' ? fn.name : 'tool';
    const input = fn.arguments ?? null;
    const mark = callMark(name, input);
    remember(ctx, call.id, mark);
    const args = callArgs(input, false);
    if (HERMES_EDITS.includes(name) && args && typeof call.id === 'string' && call.id !== '')
        (ctx.edits ??= {})[call.id] = { name, args };
    const id = callId(call.id);
    return { type: 'tool_use', ...(id ? { id } : {}), name, input: callInput(mark, input) };
}
/**
 * A unified diff as difflib writes it (--- a/path, +++ b/path, then hunks), file by file; /dev/null on one side is a
 * file added or deleted. Hunk bodies are counted off their headers, so a removed line starting "--" is not a header.
 */
function unifiedChanges(diff, ctx) {
    const changes = [];
    const side = (line) => line.slice(4).replace(/\t.*$/, '').trim();
    const unprefixed = (path) => path.replace(/^[ab]\//, '');
    let file = null;
    const flush = () => {
        if (file)
            changes.push(fileChange(file.path, file.op, file.lines, ctx));
        file = null;
    };
    let removed = 0;
    let added = 0;
    const lines = diff.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (file && (removed > 0 || added > 0)) {
            // "\ No newline at end of file" belongs to the line before it.
            if (line.startsWith('\\'))
                continue;
            file.lines.push(line);
            if (!line.startsWith('+'))
                removed--;
            if (!line.startsWith('-'))
                added--;
            continue;
        }
        const hunk = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
        if (file && hunk) {
            file.lines.push(line);
            removed = hunk[1] !== undefined ? Number(hunk[1]) : 1;
            added = hunk[2] !== undefined ? Number(hunk[2]) : 1;
        }
        else if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
            flush();
            const from = side(line);
            const to = side(lines[++i]);
            file = to === '/dev/null' ? { path: unprefixed(from), op: 'delete', lines: [] } : { path: unprefixed(to), op: from === '/dev/null' ? 'add' : 'update', lines: [] };
        }
    }
    flush();
    return changes;
}
/**
 * What a Hermes write_file (the whole file) or patch did. A patch's answer carries the unified diff it applied, with
 * line numbers; without one (older versions) the call says what it replaced: old_string with new_string, or a V4A
 * patch, which is Codex's format.
 */
function hermesChanges(edit, result, ctx) {
    const { name, args } = edit;
    const path = typeof args.path === 'string' ? args.path : '';
    if (name === 'write_file') {
        if (!path || typeof args.content !== 'string')
            return [];
        const lines = args.content.split('\n');
        if (lines[lines.length - 1] === '')
            lines.pop();
        return [fileChange(path, 'add', [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)], ctx)];
    }
    if (result.no_change === true)
        return [];
    if (typeof result.diff === 'string' && result.diff !== '')
        return unifiedChanges(result.diff, ctx);
    if (typeof args.patch === 'string')
        return codexChanges({ input: args.patch }, ctx);
    if (!path || typeof args.old_string !== 'string' || typeof args.new_string !== 'string')
        return [];
    // The call says what to replace, not where: the hunk has no line numbers.
    const side = (text, sign) => text.replace(/\n+$/, '').split('\n').map((l) => sign + l);
    return [fileChange(path, 'update', ['@@ @@', ...side(args.old_string, '-'), ...side(args.new_string, '+')], ctx)];
}
/**
 * A tool's answer as a tool_result block. Hermes tools answer in JSON (terminal {output, exit_code, error}, read_file
 * {content, …}): success false, an error or a non-zero exit_code is a failed call. A write_file or patch that ran carries
 * its change, or its changes when a patch touched several files.
 */
function chatResult(m, ctx) {
    const id = m.tool_call_id;
    const mark = recall(ctx, id);
    const text = chatText(m.content);
    const edit = typeof id === 'string' ? ctx.edits?.[id] : undefined;
    if (edit)
        delete ctx.edits[id];
    const r = text.trimStart().startsWith('{') ? decoded(text) : null;
    const result = r && typeof r === 'object' && !Array.isArray(r) ? r : {};
    const failed = result.success === false || (typeof result.error === 'string' && result.error !== '') || (typeof result.exit_code === 'number' && result.exit_code !== 0);
    const changes = edit && !failed ? hermesChanges(edit, result, ctx) : [];
    // What a person reads of the JSON: a command's output, a file's text, or the error.
    const said = [result.output, result.content, failed ? result.error : null].find((v) => typeof v === 'string' && v !== '');
    const of = callId(id);
    return {
        type: 'tool_result',
        ...(of ? { tool_use_id: of } : {}),
        content: answer(mark, typeof said === 'string' ? said : text),
        ...(mark === 'sensitive' ? { withheld: 'sensitive' } : {}),
        ...(failed ? { is_error: true } : {}),
        ...(changes.length === 1 ? { change: changes[0] } : changes.length > 1 ? { changes } : {}),
    };
}
/** One Hermes message as a Claude Code line; null for what is not the conversation (system prompts, compacted history). */
function slimChatMessage(m, ctx) {
    // Rows a compaction replaced stay in state.db with active 0; the summary that took their place is active.
    if (m.active === 0 || m.active === false)
        return null;
    const at = m.timestamp !== undefined && m.timestamp !== null ? { timestamp: m.timestamp } : {};
    if (m.role === 'user')
        return { type: 'user', ...at, message: { role: 'user', content: chatContent(m.content) } };
    if (m.role === 'tool')
        return { type: 'user', ...at, message: { role: 'user', content: [chatResult(m, ctx)] } };
    if (m.role !== 'assistant')
        return null;
    const text = chatText(m.content).replace(REASONING, '').trim();
    const content = [...(text ? [{ type: 'text', text }] : []), ...chatCalls(m.tool_calls).map((call) => chatCall(call, ctx))];
    return content.length ? { type: 'assistant', ...at, message: { role: 'assistant', content } } : null;
}
/**
 * A Hermes session as one document, its messages as lines in order: a line of `hermes sessions export` (the session
 * with its folder as cwd), the file /save writes, or an older sessions/session_*.json. null for anything else.
 */
function slimChatDocument(d, ctx) {
    if (!Array.isArray(d.messages) || 'role' in d || 'type' in d || 'message' in d || 'payload' in d)
        return null;
    if (typeof d.cwd === 'string' && d.cwd !== '')
        ctx.cwd ??= d.cwd;
    return d.messages
        .map((m) => (m && typeof m === 'object' && !Array.isArray(m) ? slimChatMessage(m, ctx) : null))
        .filter((line) => line !== null);
}
/*
 * Pi (Earendil's terminal coding agent) keeps a session as a tree of entries, a JSON line each: a header with the folder,
 * model and thinking-level changes, compactions, and {type: 'message', id, parentId, timestamp, message: {role, content}}
 * for the conversation. Its messages go into the shape Claude Code uses, so the rest of the import reads Pi like any other
 * session: toolCall blocks become tool_use blocks, a toolResult message a user message with one tool_result. Thinking, the
 * system messages (the prompt and the tools' schemas, which run long), the person's own shell commands (bashExecution)
 * and the extensions' messages stay out.
 */
/** The roles of Pi's own bookkeeping messages: none of them is the conversation. */
const PI_DROPPED_ROLES = new Set(['system', 'bashExecution', 'custom', 'branchSummary', 'compactionSummary']);
/** What Pi's write (the whole file) or edit (one or more oldText → newText replacements) does to a file, as the call says it. */
function piChange(name, path, args, ctx) {
    if (name === 'write' && typeof args.content === 'string') {
        const lines = args.content.split('\n');
        if (lines[lines.length - 1] === '')
            lines.pop();
        return fileChange(path, 'add', [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)], ctx);
    }
    if (name !== 'edit')
        return null;
    // Older versions edit once per call ({path, oldText, newText}), newer ones may bring a list ({path, edits: […]}).
    const edits = Array.isArray(args.edits) ? args.edits : [args];
    const lines = [];
    for (const edit of edits) {
        if (!edit || typeof edit !== 'object' || typeof edit.oldText !== 'string' || typeof edit.newText !== 'string')
            continue;
        // The call says what to replace, not where: the hunk has no line numbers.
        const side = (text, sign) => text.replace(/\n+$/, '').split('\n').map((l) => sign + l);
        lines.push('@@ @@', ...side(edit.oldText, '-'), ...side(edit.newText, '+'));
    }
    return lines.length ? fileChange(path, 'update', lines, ctx) : null;
}
/** The hunks of the unified patch a Pi edit result carries in details.patch (with line numbers); null without one. */
function piPatchLines(patch) {
    if (typeof patch !== 'string')
        return null;
    const lines = patch.replace(/\r\n/g, '\n').split('\n');
    const first = lines.findIndex((l) => l.startsWith('@@'));
    if (first < 0)
        return null;
    const body = lines.slice(first);
    while (body.length && body[body.length - 1] === '')
        body.pop();
    return body;
}
/** A Pi tool call as a tool_use block. A write or edit is kept until its result says whether it ran (piResult). */
function piCall(block, ctx) {
    const name = typeof block.name === 'string' && block.name !== '' ? block.name : 'tool';
    const args = block.arguments && typeof block.arguments === 'object' && !Array.isArray(block.arguments) ? block.arguments : {};
    const path = typeof args.path === 'string' ? args.path : null;
    if (path !== null && typeof block.id === 'string' && block.id !== '' && ['write', 'edit'].includes(name)) {
        (ctx.piEdits ??= {})[block.id] = { name, path, change: piChange(name, path, args, ctx) };
    }
    const mark = callMark(name, args);
    remember(ctx, block.id, mark);
    const id = callId(block.id);
    return { type: 'tool_use', ...(id ? { id } : {}), name, input: callInput(mark, args) };
}
/**
 * A Pi toolResult message as a tool_result block. isError marks a failed call. A write or edit that ran carries its
 * change: the edit's own patch when the result has one (line numbers), else what the call said.
 */
function piResult(m, ctx) {
    const id = typeof m.toolCallId === 'string' ? m.toolCallId : '';
    const failed = m.isError === true;
    const mark = recall(ctx, id);
    const call = id !== '' ? ctx.piEdits?.[id] : undefined;
    if (call)
        delete ctx.piEdits[id];
    const details = m.details && typeof m.details === 'object' && !Array.isArray(m.details) ? m.details : {};
    const patch = call && !failed && call.name === 'edit' ? piPatchLines(details.patch) : null;
    const change = failed || !call ? null : patch ? fileChange(call.path, 'update', patch, ctx) : call.change;
    const of = callId(id);
    return {
        type: 'tool_result',
        ...(of ? { tool_use_id: of } : {}),
        content: answer(mark, blockText(m.content)),
        ...(mark === 'sensitive' ? { withheld: 'sensitive' } : {}),
        ...(failed ? { is_error: true } : {}),
        ...(change ? { change } : {}),
    };
}
/** One block of a Pi message: text as it is, an image as a marker, a call as tool_use; thinking and the rest go. */
function piBlock(block, ctx) {
    if (!block || typeof block !== 'object')
        return null;
    const b = block;
    switch (b.type) {
        case 'toolCall':
            return piCall(b, ctx);
        case 'image':
        case 'tool_use':
        case 'tool_result':
            return slimBlock(b, ctx);
        case 'thinking':
        case 'redacted_thinking':
            return null;
        default:
            // text, and the input_text and output_text of other exports; textSignature and the like stay behind.
            return typeof b.text === 'string' ? { type: 'text', text: b.text } : null;
    }
}
/**
 * One entry of a Pi session as a Claude Code line; null for what is not the conversation. undefined for a message of a
 * role that is not Pi's at all (another export that also says type "message"): those are slimmed like any other line.
 */
function slimPiMessage(d, ctx) {
    const m = d.message;
    const role = m.role;
    if (typeof role !== 'string')
        return undefined;
    if (PI_DROPPED_ROLES.has(role))
        return null;
    const at = 'timestamp' in d ? { timestamp: d.timestamp } : {};
    if (role === 'toolResult')
        return { type: 'user', ...at, message: { role: 'user', content: [piResult(m, ctx)] } };
    if (role !== 'user' && role !== 'assistant')
        return undefined;
    const content = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((b) => piBlock(b, ctx)).filter((b) => b !== null) : [];
    return content.length ? { type: role, ...at, message: { role, content } } : null;
}
/*
 * Cursor (the IDE's agent and the `agent` CLI) writes one JSON line per message to
 * ~/.cursor/projects/<folder>/agent-transcripts/<id>/<id>.jsonl: {role, message: {content: [blocks]}}, and a
 * {type: "turn_ended"} line after each turn. A person's message wraps what they typed in <user_query> next to a
 * <timestamp> in words ("Monday, Aug 24, 2026, 3:01 PM (UTC-5)"); an assistant message has text (its thinking is only a
 * [REDACTED] marker) and tool_use blocks without an id. There are no tool results, no thinking, no usage and no other
 * times. The lines go into the shape Claude Code uses; a call that writes files carries the change its input describes,
 * on the tool_use block, taken as applied since nothing says otherwise.
 */
const CURSOR_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "Monday, Aug 24, 2026, 3:01 PM (UTC-5)" as an ISO time; null for any other shape. */
function cursorTime(text) {
    const m = text.trim().match(/^[A-Za-z]+, ([A-Za-z]{3}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}) ?([AaPp][Mm]) ?\(UTC([+-]\d{1,2})(?::?(\d{2}))?\)$/);
    const month = m ? CURSOR_MONTHS.indexOf(m[1].toLowerCase()) : -1;
    if (!m || month < 0)
        return null;
    const hour = (Number(m[4]) % 12) + (m[6].toLowerCase() === 'pm' ? 12 : 0);
    const offset = Number(m[7]) * 60 + (m[7].startsWith('-') ? -1 : 1) * Number(m[8] ?? 0);
    const at = Date.UTC(Number(m[3]), month, Number(m[2]), hour, Number(m[5])) - offset * 60_000;
    return Number.isFinite(at) ? new Date(at).toISOString() : null;
}
/** What a Cursor call that writes files does to them, from its input alone. */
function cursorChanges(name, input, ctx) {
    const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const path = typeof args.path === 'string' && args.path !== '' ? args.path : null;
    if (name === 'Write' && path && typeof args.contents === 'string') {
        const lines = args.contents.split('\n');
        if (lines[lines.length - 1] === '')
            lines.pop();
        return [fileChange(path, 'add', [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)], ctx)];
    }
    if (name === 'StrReplace' && path && typeof args.old_string === 'string' && typeof args.new_string === 'string') {
        // The call says what to replace, not where: the hunk has no line numbers.
        const side = (text, sign) => text.replace(/\n+$/, '').split('\n').map((l) => sign + l);
        return [fileChange(path, 'update', ['@@ @@', ...side(args.old_string, '-'), ...side(args.new_string, '+')], ctx)];
    }
    if (name === 'Delete' && path)
        return [fileChange(path, 'delete', [], ctx)];
    // ApplyPatch takes a patch in Codex's format, as a bare string.
    if (name === 'ApplyPatch')
        return codexChanges({ input }, ctx);
    return [];
}
/** A Cursor tool call as a tool_use block, with the changes it makes. Its MCP wrappers are checked for the library's tools. */
function cursorCall(block, ctx) {
    const name = typeof block.name === 'string' && block.name !== '' ? block.name : 'tool';
    const input = block.input ?? null;
    const changes = cursorChanges(name, input, ctx);
    // A patch of a secret file carries its values in the raw patch: only its changes go, the file by name.
    const mark = changes.some((c) => c.withheld === 'sensitive') ? 'sensitive' : callMark(name, input);
    remember(ctx, block.id, mark);
    const id = callId(block.id);
    return { type: 'tool_use', ...(id ? { id } : {}), name, input: callInput(mark, input), ...(changes.length === 1 ? { change: changes[0] } : changes.length > 1 ? { changes } : {}) };
}
/** One block of a Cursor assistant message: text without its [REDACTED] marker (the thinking), and calls. */
function cursorBlock(block, ctx) {
    if (!block || typeof block !== 'object')
        return null;
    const b = block;
    if (b.type === 'tool_use')
        return cursorCall(b, ctx);
    if (typeof b.text !== 'string')
        return null;
    const text = b.text.replace(/\n*\[REDACTED\]\s*$/, '').trim();
    return text === '' ? null : { type: 'text', text };
}
/**
 * One line of a Cursor transcript as a Claude Code line. The person's message is what is inside <user_query> (a message
 * without one is Cursor's own, a note that a subagent finished: it goes), timed by its <timestamp> when that reads.
 */
function slimCursorRow(d, ctx) {
    const m = d.message;
    const blocks = Array.isArray(m.content) ? m.content : typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : [];
    if (d.role === 'user') {
        const text = blocks.map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : '')).join('\n');
        const query = text.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/)?.[1] ?? (text.trimStart().startsWith('<') ? null : text.replace(/<timestamp>[^<]*<\/timestamp>/g, '').trim());
        if (!query)
            return null;
        const time = cursorTime(text.match(/<timestamp>([^<]*)<\/timestamp>/)?.[1] ?? '');
        return { type: 'user', ...(time ? { timestamp: time } : {}), message: { role: 'user', content: query } };
    }
    if (d.role !== 'assistant')
        return null;
    const content = blocks.map((b) => cursorBlock(b, ctx)).filter((b) => b !== null);
    return content.length ? { type: 'assistant', message: { role: 'assistant', content } } : null;
}
/*
 * Antigravity (Google's App, CLI and IDE) writes a step per line to
 * ~/.gemini/antigravity{,-cli,-ide}/brain/<conversation>/.system_generated/logs/transcript_full.jsonl: {step_index, source,
 * type, status, created_at, …}. A USER_INPUT holds what the person typed in <USER_REQUEST>, next to notes the agent adds
 * itself (<ADDITIONAL_METADATA>, <USER_SETTINGS_CHANGE>). A PLANNER_RESPONSE is the model's: its text in content, its
 * thinking, and tool_calls ({name, args}, without an id); the GENERIC steps after it answer those calls in order, each
 * opening with "Created At" and "Completed At". An ERROR_MESSAGE is the service retrying (a 503), not the agent failing.
 * transcript.jsonl beside it encodes every argument a second time: only the _full file is read. The steps go into the
 * shape Claude Code uses; a call that writes a file carries its change on its answer: the diff the answer shows between
 * [diff_block_start] and [diff_block_end] (with line numbers), else what the call said.
 */
/** What Antigravity's write_to_file (the whole file) or replace_file_content (one replacement) does, as the call says it. */
function antigravityChange(name, args, ctx) {
    const path = typeof args.TargetFile === 'string' && args.TargetFile !== '' ? args.TargetFile : null;
    if (path === null)
        return null;
    if (name === 'write_to_file' && typeof args.CodeContent === 'string') {
        const lines = args.CodeContent.split('\n');
        if (lines[lines.length - 1] === '')
            lines.pop();
        return fileChange(path, 'add', [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)], ctx);
    }
    if (name === 'replace_file_content' && typeof args.TargetContent === 'string' && typeof args.ReplacementContent === 'string') {
        // The call says what to replace, not where: the hunk has no line numbers.
        const side = (text, sign) => text.replace(/\n+$/, '').split('\n').map((l) => sign + l);
        return fileChange(path, 'update', ['@@ @@', ...side(args.TargetContent, '-'), ...side(args.ReplacementContent, '+')], ctx);
    }
    return null;
}
/** The hunks an Antigravity answer shows between [diff_block_start] and [diff_block_end]; null without any. */
function antigravityDiff(text) {
    const lines = [...text.matchAll(/\[diff_block_start\]\r?\n([\s\S]*?)\[diff_block_end\]/g)].flatMap((m) => piPatchLines(m[1]) ?? []);
    return lines.length ? lines : null;
}
/** An Antigravity call as a tool_use block; it waits in ctx.agCalls for the step that answers it. */
function antigravityCall(call, ctx) {
    if (!call || typeof call !== 'object')
        return null;
    const c = call;
    const name = typeof c.name === 'string' && c.name !== '' ? c.name : 'tool';
    const args = c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? c.args : {};
    // The steps never say the workspace; a command runs in it unless told otherwise, so the first one's folder is the session's.
    if (name === 'run_command' && typeof args.Cwd === 'string' && args.Cwd !== '')
        ctx.cwd ??= args.Cwd;
    (ctx.agCalls ??= []).push({ name, path: typeof args.TargetFile === 'string' && args.TargetFile !== '' ? args.TargetFile : null, change: antigravityChange(name, args, ctx) });
    const mark = callMark(name, args);
    remember(ctx, undefined, mark);
    return { type: 'tool_use', name, input: callInput(mark, args) };
}
/** The answer of the oldest waiting call as a tool_result; null for a step that answers none. A command that exited non-zero failed. */
function antigravityResult(d, ctx) {
    const call = ctx.agCalls?.shift();
    if (!call)
        return null;
    const mark = recall(ctx, undefined);
    const text = typeof d.content === 'string' ? d.content.replace(/^Created At: [^\n]*\n(?:Completed At: [^\n]*\n)?\n*/, '') : '';
    const code = text.match(/^The command exited with code (-?\d+)\./m);
    const failed = d.status === 'ERROR' || (typeof d.error === 'string' && d.error !== '') || (code !== null && Number(code[1]) !== 0);
    const diff = failed || call.path === null ? null : antigravityDiff(text);
    const change = failed || call.path === null ? null : diff ? fileChange(call.path, 'update', diff, ctx) : call.change;
    return {
        type: 'tool_result',
        content: answer(mark, text),
        ...(mark === 'sensitive' ? { withheld: 'sensitive' } : {}),
        ...(failed ? { is_error: true } : {}),
        ...(change ? { change } : {}),
    };
}
/**
 * One Antigravity step as a Claude Code line; null for what is not the conversation (the service's retries, the agent's
 * own steps). The model the person picks is told inside their message (USER_SETTINGS_CHANGE): its "(High)" is the effort.
 */
function slimAntigravityStep(d, ctx) {
    const at = typeof d.created_at === 'string' ? { timestamp: d.created_at } : {};
    const text = typeof d.content === 'string' ? d.content : '';
    if (d.type === 'USER_INPUT') {
        // A new message: calls of the last round left without an answer were interrupted.
        ctx.agCalls = [];
        const effort = effortName(text.match(/`Model Selection` from [^\n]*? to [^\n]*?\(([A-Za-z]+)\)\./)?.[1]);
        if (effort !== null && effort !== ctx.effort) {
            ctx.effort = effort;
            ctx.effortTold = false;
        }
        const request = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/)?.[1] ?? (text.trimStart().startsWith('<') ? null : text.trim());
        return request ? { type: 'user', ...at, message: { role: 'user', content: request } } : null;
    }
    if (d.type === 'PLANNER_RESPONSE') {
        ctx.agCalls = [];
        const content = text.trim() !== '' ? [{ type: 'text', text }] : [];
        for (const call of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
            const block = antigravityCall(call, ctx);
            if (block)
                content.push(block);
        }
        return content.length ? { type: 'assistant', ...at, message: { role: 'assistant', content } } : null;
    }
    if (d.type === 'GENERIC' && d.source === 'MODEL') {
        const result = antigravityResult(d, ctx);
        return result ? { type: 'user', ...at, message: { role: 'user', content: [result] } } : null;
    }
    return null;
}
function slimBlock(block, ctx) {
    if (!block || typeof block !== 'object')
        return block;
    const b = block;
    switch (b.type) {
        case 'image':
            return { type: 'text', text: '[image]' };
        case 'thinking':
        case 'redacted_thinking':
            return null;
        case 'tool_result': {
            // is_error marks a failed tool call: the server offers it to the labeller as a possible Fail. A result slimmed
            // before (the plugin's, which the server slims again) keeps the change it carries. The answer to a call that
            // read a secret file, or asked the library, keeps only a marker.
            const mark = recall(ctx, b.tool_use_id) ?? (b.withheld === 'sensitive' ? 'sensitive' : null);
            const of = callId(b.tool_use_id);
            return {
                type: 'tool_result',
                ...(of ? { tool_use_id: of } : {}),
                content: answer(mark, blockText(b.content)),
                ...(mark === 'sensitive' ? { withheld: 'sensitive' } : {}),
                ...(b.is_error === true ? { is_error: true } : {}),
                ...spawned(b),
                ...(b.change && typeof b.change === 'object' ? { change: b.change } : {}),
                ...(Array.isArray(b.changes) ? { changes: b.changes } : {}),
            };
        }
        case 'tool_use': {
            const mark = callMark(typeof b.name === 'string' ? b.name : '', b.input);
            remember(ctx, b.id, mark);
            // An Agent or Workflow call: its result names what it started. The subagent it started, when known.
            if (typeof b.name === 'string' && SPAWN_TOOLS.has(b.name) && typeof b.id === 'string')
                (ctx.spawns ??= {})[b.id] = true;
            // An edit: its result may not say what it changed (callChange).
            if (typeof b.name === 'string' && CLAUDE_EDITS.has(b.name) && typeof b.id === 'string' && b.input && typeof b.input === 'object' && !Array.isArray(b.input))
                (ctx.claudeEdits ??= {})[b.id] = { name: b.name, input: b.input };
            const agent = subagentId(b.agent) ?? (typeof b.id === 'string' ? subagentId(ctx.subagents?.[b.id]) : null);
            const id = callId(b.id);
            // A call slimmed before keeps the changes it carries (Cursor's do: its transcript has no results to put them on).
            return {
                type: 'tool_use',
                ...(id ? { id } : {}),
                name: b.name,
                input: callInput(mark, b.input),
                ...(agent ? { agent } : {}),
                ...(b.change && typeof b.change === 'object' ? { change: b.change } : {}),
                ...(Array.isArray(b.changes) ? { changes: b.changes } : {}),
            };
        }
        default:
            return b;
    }
}
/**
 * Learns the session's folders from the lines that carry them: the one it started in (Claude Code's environment and
 * every line of it, Codex's session_meta and turn_context), and the ones added to it (the environment's
 * additionalWorkingDirectories, Codex's workspace_roots). When the added ones change, the bookkeeping line that said so
 * becomes a folders line with their names and the session's own folder's: never a path.
 */
function learnFolders(d, type, payload, ctx) {
    const attachment = type === 'attachment' ? d.attachment : undefined;
    const env = attachment?.type === 'environment' ? attachment.snapshot : undefined;
    const started = [env?.workingDirectory, d.cwd, type === 'session_meta' || type === 'turn_context' ? payload?.cwd : null].find((c) => typeof c === 'string' && c !== '');
    if (typeof started === 'string')
        ctx.cwd ??= started;
    const added = env ? env.additionalWorkingDirectories : type === 'turn_context' ? payload?.workspace_roots : undefined;
    if (!Array.isArray(added))
        return null;
    const roots = (ctx.roots ??= []);
    for (const dir of added) {
        if (typeof dir === 'string' && dir !== '' && !roots.some((r) => norm(r).toLowerCase() === norm(dir).toLowerCase()))
            roots.push(dir);
    }
    const labels = addedFolders(ctx).map((f) => f.label);
    if (!labels.length || labels.join('\n') === ctx.announced)
        return null;
    ctx.announced = labels.join('\n');
    const main = ctx.cwd ? norm(ctx.cwd) : '';
    return { type: 'folders', ...('timestamp' in d ? { timestamp: d.timestamp } : {}), main: main && !bare(main) ? lastParts(main, 1) : null, added: labels };
}
/**
 * Who sent a Claude Code message, as its line says (turnOrigin: human, sdk, peer, scheduled, host_synthetic…;
 * promptSource: sdk, system, typed): the parser tells the person's messages from other speakers' by it
 * (transcriptTurns.ts, spoken). Kept only as a word (lower case, underscores), never as text.
 */
function sender(d) {
    const word = (value) => typeof value === 'string' && /^[a-z][a-z_]{0,31}$/.test(value);
    return { ...(word(d.turnOrigin) ? { turnOrigin: d.turnOrigin } : {}), ...(word(d.promptSource) ? { promptSource: d.promptSource } : {}) };
}
/** An effort as the agents name it ("high", "xhigh", Pi's "off"); null for anything else. */
function effortName(value) {
    const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return /^[a-z][a-z0-9_-]{0,19}$/.test(name) ? name : null;
}
/**
 * Learns the effort the model runs at from the lines that name it: Claude Code's assistant lines (a subagent's say its
 * own), Codex's turn_context, Pi's thinking_level_change, and a line slimmed before. A new one is told on the next kept
 * line as effort, so the server knows from which turn on it held.
 */
function learnEffort(d, type, payload, ctx) {
    const effort = effortName(type === 'turn_context' ? payload?.effort : type === 'thinking_level_change' ? d.thinkingLevel : d.isSidechain === true ? null : d.effort);
    if (effort === null || effort === ctx.effort)
        return;
    ctx.effort = effort;
    ctx.effortTold = false;
}
/**
 * One session line, slimmed; null when nothing in it is kept. The plugin streams big files through this, passing the
 * same ctx for every line of a session: it learns the session's folders and the model's effort from the lines that
 * carry them.
 */
export function slimLine(d, ctx = {}) {
    const type = d.type;
    const payload = d.payload && typeof d.payload === 'object' && !Array.isArray(d.payload) ? d.payload : null;
    learnEffort(d, type, payload, ctx);
    const slim = slimKept(d, type, payload, ctx);
    if (slim && ctx.effort !== undefined && !ctx.effortTold) {
        slim.effort = ctx.effort;
        ctx.effortTold = true;
    }
    return slim;
}
function slimKept(d, type, payload, ctx) {
    const folders = learnFolders(d, type, payload, ctx);
    if (folders)
        return folders;
    // Codex rollout: {timestamp, type: 'response_item', payload: {...}}
    if (payload)
        return slimCodexLine(type, d.timestamp, payload, ctx);
    // Antigravity: {step_index, source, type: 'USER_INPUT' | 'PLANNER_RESPONSE' | …, created_at, …}
    if (typeof d.step_index === 'number' && typeof d.source === 'string' && typeof type === 'string' && /^[A-Z][A-Z_]*$/.test(type))
        return slimAntigravityStep(d, ctx);
    // Claude Code: {type, timestamp, message: {role, content}}, plus big copies like toolUseResult we skip.
    // isMeta marks messages Claude Code wrote in the person's name (skill bodies, caveats): the server skips them.
    // rewound is the plugin's own mark on a line a later edit of a sent message left behind (the number of that edit).
    if (d.message && typeof d.message === 'object') {
        if (type === 'message') {
            const pi = slimPiMessage(d, ctx);
            if (pi !== undefined)
                return pi;
        }
        // Cursor: the role is on the line itself, and there is no type.
        if (type === undefined && (d.role === 'user' || d.role === 'assistant'))
            return slimCursorRow(d, ctx);
        if (type !== undefined && !MESSAGE_TYPES.has(type))
            return null;
        const m = d.message;
        const content = Array.isArray(m.content) ? m.content.map((b) => slimBlock(b, ctx)).filter(Boolean) : m.content;
        // The change an edit made rides on its result; a line carries one tool result, so there is no doubt whose.
        // Without a toolUseResult (a subagent's file), the call says what it changed.
        const asked = callChange(m.content, ctx, d.toolUseResult === undefined);
        const change = claudeChange(d.toolUseResult, ctx) ?? asked;
        const results = Array.isArray(content) ? content.filter((b) => b?.type === 'tool_result') : [];
        if (change && results.length === 1)
            results[0].change = change;
        // The subagent an Agent call started, or the run a Workflow call did: on its result, as the call's line says.
        const spawn = spawnOf(d.toolUseResult);
        if (spawn && results.length === 1 && Array.isArray(m.content) && m.content.some((b) => isSpawnResult(b, ctx))) {
            // A run is named on the first answer that gives its id: the call that started it, or the one that resumed it
            // in a session where it did not start. Later calls about it (its status) name nothing.
            const run = typeof spawn.run === 'string' ? spawn.run : null;
            if (!run || !ctx.runsNamed?.[run])
                Object.assign(results[0], spawn);
            if (run)
                (ctx.runsNamed ??= {})[run] = true;
        }
        const rewound = Number.isInteger(d.rewound) && d.rewound > 0 ? { rewound: d.rewound } : {};
        const sub = subagentId(d.sub) ? { sub: d.sub } : {};
        return { type, timestamp: d.timestamp, ...(d.isMeta === true ? { isMeta: true } : {}), ...sender(d), ...rewound, ...sub, message: { role: m.role, content } };
    }
    // Hermes's gateway transcripts (sessions/<id>.jsonl): a chat message per line, with its tool calls or the call it answers.
    if (type === undefined && ('tool_calls' in d || 'tool_call_id' in d))
        return slimChatMessage(d, ctx);
    const own = typeof type === 'string' ? OWN_LINES.get(type) : undefined;
    if (own)
        return only(d, own);
    // An older Codex rollout: the item is the line itself.
    if (typeof type === 'string' && CODEX_ITEMS.has(type))
        return slimCodexItem(d, TURN_KEYS, ctx);
    const speaker = typeof d.role === 'string' ? d.role : type;
    return typeof speaker === 'string' && SPEAKERS.has(speaker.toLowerCase()) ? only(d, TURN_KEYS) : null;
}
/** The keys that are present, in the order given. */
function only(d, keys) {
    return Object.fromEntries(keys.filter((k) => k in d).map((k) => [k, d[k]]));
}
/**
 * The slim JSON lines of a session, or null when the text is not JSON lines: then it goes as it is.
 * Also used by the Claude Code plugin (keepplain-plugin, scripts/lib/slim.mjs via `npm run plugin:sync`). `ctx` may
 * come with what the caller knows before the first line (SlimContext.subagents, repositoryOf).
 */
export function slimJsonl(text, ctx = {}) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
    // A single JSON document is slimmed only when it is a Hermes session; anything else (a chat array or metadata)
    // goes as it is, and the server decides.
    if (lines.length < 2)
        return slimDocument(text);
    const out = [];
    let parsed = 0;
    let sessions = 0;
    for (const line of lines) {
        let d;
        try {
            d = JSON.parse(line);
        }
        catch {
            continue;
        }
        parsed++;
        if (!d || typeof d !== 'object' || Array.isArray(d))
            continue;
        // `hermes sessions export` writes a session per line, its messages inside. Without --session-id it writes every
        // session, the most recently active first: that one is the session, the others are not part of it.
        const many = slimChatDocument(d, ctx);
        if (many) {
            if (!sessions++)
                out.push(...many.map((l) => JSON.stringify(l)));
            continue;
        }
        const slim = slimLine(d, ctx);
        if (slim)
            out.push(JSON.stringify(slim));
    }
    return parsed < lines.length * 0.8 ? slimDocument(text) : out.join('\n');
}
/** A Hermes session kept as one JSON document (pretty-printed, so not JSON lines), as JSON lines; null for anything else. */
function slimDocument(text) {
    if (!text.trimStart().startsWith('{'))
        return null;
    const d = decoded(text);
    const lines = d && typeof d === 'object' && !Array.isArray(d) ? slimChatDocument(d, {}) : null;
    return lines ? lines.map((l) => JSON.stringify(l)).join('\n') : null;
}
/*
 * SUBAGENTS — THE CONTRACT (29.11.2026). App\Services\Import\SessionSlimmer keeps the same lines, transcriptTurns.ts
 * (sessionSubagents) and App\Services\Import\TurnParser (subagents) read them, tests/Fixtures/slim/claude-code-subagents.*
 * hold a session all of them agree on.
 *
 * Claude Code runs a subagent (the Agent tool, once Task) in a transcript of its own beside the session's file:
 * <folder>/<session id>/subagents/agent-<id>.jsonl, with agent-<id>.meta.json ({toolUseId: the Agent call that started
 * it, description, agentType, model, requestShape: foreground|background, parentAgentId for one another subagent started,
 * finished}); a workflow run's agents under subagents/workflows/<run id>/, with the run's journal.jsonl ({type: started,
 * agentId, label, phase}, {type: result, agentId, result}, {type: failed, agentId}). Nothing of their conversations is
 * in the session's own file: only the call, its result ({agentId} or {runId}) and the report the subagent hands back.
 *
 * What goes is ONE session file, as before: the session's own slimmed lines, then for each subagent its head and its
 * slimmed lines, all through the same privacy check (one report for all of it), packed and limited as one upload:
 *
 *   - the session's Agent call keeps whose it is: the tool_use block gets "agent": "<id>" (SlimContext.subagents, from
 *     the .meta.json files: SubagentLinks.meta) and so does its tool_result (from the line's toolUseResult.agentId, so a
 *     file sent without its subagents still says which call started one); a Workflow call's tool_result gets "run",
 *     on the first answer in the session that gives the run's id only: the call that started it, or the one that
 *     resumed it (its input's resumeFromRunId) in a session where it did not start; later calls about the run (its
 *     status, a second resume) name nothing. The run's block goes where "run" is (transcriptTurns.ts);
 *   - a workflow run: {"type": "workflow", "id": "<run id>", "name", "summary", "started", "status"};
 *   - a subagent: {"type": "subagent", "id": "<agent id>", "parent": "<agent id>" | null (the session started it),
 *     "run": "<run id>" | null, "label"?, "phase"? (a workflow agent's: its journal's; an older run's journal has
 *     none, and where its agents would be named alike the sender makes the label, nameRunAgents), "description",
 *     "agent_type", "model" (the one it ran at: its .meta.json's, else its first answer's; a fork's .meta.json says
 *     "inherit", so a fork's is its first answer's),
 *     "background": true | false | null, "started", "ended" (ISO times of its first and last line), "status",
 *     "stopped"? (a stopped one's: the ISO time the session stopped it, its TaskStop call's, else that of the
 *     notification saying it was stopped or killed; absent when neither is in the session's lines),
 *     "task" (its first message, the task it was given, up to 2,000 characters; a fork's without the frame Claude Code
 *     puts before it, <fork-boilerplate>, which transcriptTurns.ts drops from the turn too), "report" (what it handed back: its
 *     SubagentHandback message, a workflow's result, or its last words once done; up to 4,000; null without one),
 *     "fork"?: {"call": "<tool_use id>", "copied": n} (a fork, .meta.json isFork: it began with its parent's — "parent",
 *     or the session's — conversation up to that call; those n lines are a copy and are not sent, forkOwn),
 *     "stats": {"calls", "files", "lines"} (its tool calls but the hand-back, files it changed, conversation lines sent),
 *     "usage": its own tokens in sessionUsage.ts's form, or null, "omitted"?: {"reason": "limit", "bytes"}};
 *   A fork's times, stats, usage and lines are its own, from after the copy; the session's tokens (the "usage" field
 *   sent beside the file) count each message once, so they do not change.
 *   - its lines: each line slimmed like the session's (slimLine), with "sub": "<agent id>"; what its lead sent it while
 *     it ran (queued_command) as messages of the user role. A nested subagent's call is in its parent subagent's lines.
 *     Claude Code writes no toolUseResult on a subagent's lines (an edit's result is only its words), so the change of
 *     its Edit, MultiEdit, Write or NotebookEdit comes from the call (callChange): "basis": "call", hunks without line
 *     numbers, "before": "unknown" where what it replaced is not known, "unconfirmed" when the answer does not say it
 *     was applied; a failed one is no change. It rides on the result like any change, so the head's stats.files and the
 *     session's changed files count it.
 *   Order: the session's lines, then the heads, each subagent's lines after its head; workflow heads before their
 *   agents; subagents by when they started. An id is [A-Za-z0-9_-]{1,64}; anything else is dropped.
 *
 * status: done (it reported, finished, or its notification said completed), failed (an error ended it), stopped (the
 * session or the person stopped it: TaskStop, a stopped or killed notification), running (no report yet, the session is
 * still going and the subagent wrote within RUNNING_MS), no_report (none of these: the file ends before it reported).
 * A later send of the same session replaces all of its subagents.
 *
 * The limit: the upload as a whole (the plugin's 20 MB packed). Over it, the conversations of the biggest subagents go
 * first (largestSubagents, joinSubagents' omit): their heads stay, with omitted. Never one subagent's part of a
 * conversation.
 *
 * Who does what. Nothing here reads a disk: the caller finds the files (lib/subagents.mjs subagentFiles in the
 * plugin, a dropped folder in the browser) and passes their text. A sender:
 *   1. feeds every raw line of the session (all files of its chain) to a SubagentLinks, and each subagent's .meta.json
 *      to links.meta(id, meta);
 *   2. slims the session with ctx.subagents = links.calls (slimJsonl(text, ctx), or slimLine per line);
 *   3. slimSubagents(files, links, {journals, usage, live, ctx}) — files of subagents a continuation copied from the
 *      session it continues are not given (they are that session's);
 *   4. appends joinSubagents(parts, omit) to the slimmed session, checks the whole for privacy, packs it, and while it is
 *      over the limit adds the next of largestSubagents(parts) to omit and joins again;
 *   5. says what goes: parts.heads.length subagents, omit.size of their conversations left out by the limit.
 * The token counts sent beside the file (the "usage" field) stay as they are: the session's with its subagents'.
 */
/** What Claude Code puts before a fork's task: how to behave as a fork, not the task. */
const FORK_FRAME = /^\s*<fork-boilerplate>[\s\S]*?<\/fork-boilerplate>\s*/;
/** The tools that start a subagent or a workflow run: their call and its result keep whose it is. */
const SPAWN_TOOLS = new Set(['Agent', 'Task', 'Workflow']);
/** How long a subagent of a session still going may be quiet and still be told as running. */
export const RUNNING_MS = 15 * 60 * 1000;
const SUBAGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
export function subagentId(value) {
    return typeof value === 'string' && SUBAGENT_ID.test(value) ? value : null;
}
/** What a block slimmed before says it started. */
function spawned(b) {
    const agent = subagentId(b.agent);
    const run = subagentId(b.run);
    return { ...(agent ? { agent } : {}), ...(run ? { run } : {}) };
}
/** What the result of an Agent or Workflow call says it started (Claude Code's toolUseResult). */
function spawnOf(result) {
    if (!result || typeof result !== 'object')
        return null;
    const r = result;
    const agent = subagentId(r.agentId);
    const run = subagentId(r.runId);
    return agent ? { agent } : run ? { run } : null;
}
function isSpawnResult(block, ctx) {
    const b = block;
    return !!b && b.type === 'tool_result' && typeof b.tool_use_id === 'string' && ctx.spawns?.[b.tool_use_id] === true;
}
const NOTE = /<task-notification>([\s\S]*?)<\/task-notification>/g;
const noteTag = (body, tag) => body.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1]?.trim() ?? null;
/**
 * What a session's own lines say about the subagents and workflow runs it started: fed every raw line of the session
 * (before slimming), and each subagent's .meta.json. calls is what slimming needs (SlimContext.subagents).
 */
export class SubagentLinks {
    /** The session's Agent calls by tool_use id, and the subagent each started. */
    calls = {};
    /** Workflow runs the session started, by run id. */
    runs = {};
    /** The time of the session's last line. */
    last = null;
    names = {};
    launched = {};
    errors = new Set();
    stops = new Set();
    /** When the session stopped one, by subagent id, tool_use id or task id: a TaskStop call's time, or a notification's. */
    stoppedAt = {};
    reported = new Set();
    notes = {};
    /** One parsed raw line of the session, or of a subagent (a nested subagent's call is in its parent's lines). */
    add(d) {
        if (!d || typeof d !== 'object')
            return;
        if (typeof d.timestamp === 'string' && d.isSidechain !== true)
            this.last = d.timestamp;
        const m = d.message;
        const blocks = m && Array.isArray(m.content) ? m.content : [];
        if (d.type === 'assistant') {
            for (const b of blocks) {
                if (b?.type !== 'tool_use' || typeof b.id !== 'string' || typeof b.name !== 'string')
                    continue;
                this.names[b.id] = b.name;
                const input = (b.input ?? {});
                const stopped = subagentId(input.task_id) ?? subagentId(input.shell_id);
                if (b.name === 'TaskStop' && stopped) {
                    this.stops.add(stopped);
                    if (typeof d.timestamp === 'string')
                        this.stoppedAt[stopped] ??= d.timestamp;
                }
            }
        }
        if (d.type === 'user') {
            const r = (d.toolUseResult ?? null);
            for (const b of blocks) {
                if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') {
                    const name = this.names[b.tool_use_id];
                    const agent = r ? subagentId(r.agentId) : null;
                    const run = r ? subagentId(r.runId) : null;
                    if (agent && (name === 'Agent' || name === 'Task')) {
                        this.calls[b.tool_use_id] = agent;
                        this.launched[agent] = { background: r.status === 'async_launched' || r.isAsync === true, done: r.status === 'completed' };
                    }
                    if (run && name === 'Workflow') {
                        const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 300) : null);
                        this.runs[run] = { name: text(r.workflowName), summary: text(r.summary), task: text(r.taskId), at: typeof d.timestamp === 'string' ? d.timestamp : null };
                    }
                    if (b.is_error === true && (name === 'Agent' || name === 'Task'))
                        this.errors.add(b.tool_use_id);
                }
                else if (b?.type === 'text' && typeof b.text === 'string')
                    this.said(b.text, d.timestamp);
            }
            if (m && typeof m.content === 'string')
                this.said(m.content, d.timestamp);
        }
        const a = d.attachment;
        if (d.type === 'attachment' && a?.type === 'queued_command' && typeof a.prompt === 'string')
            this.said(a.prompt, d.timestamp);
    }
    /** A subagent's .meta.json: the call that started it. */
    meta(id, meta) {
        const call = meta && typeof meta === 'object' ? meta.toolUseId : null;
        if (typeof call === 'string' && call !== '' && subagentId(id))
            this.calls[call] = id;
    }
    /** Whether the session started it in the background, when its lines say. */
    background(id) {
        return this.launched[id]?.background ?? null;
    }
    /** How a subagent ended, from what the session saw and what its own files say. */
    status(id, call, own, live, now) {
        const note = this.notes[id] ?? (call ? this.notes[call] : undefined);
        if (this.stops.has(id) || note === 'stopped' || note === 'killed')
            return 'stopped';
        if (note === 'failed' || (call !== null && this.errors.has(call)) || own.journal === 'failed')
            return 'failed';
        if (this.reported.has(id) || note === 'completed' || this.launched[id]?.done || own.handback || own.finished || own.journal === 'result')
            return 'done';
        if (live && own.last !== null && now - Date.parse(own.last) < RUNNING_MS)
            return 'running';
        return 'no_report';
    }
    /** How a workflow run ended, by its notification; else from its agents. */
    runStatus(run, agents) {
        const task = this.runs[run]?.task;
        const note = this.notes[run] ?? (task ? this.notes[task] : undefined);
        if (note === 'completed')
            return 'done';
        if (note === 'failed')
            return 'failed';
        if (note === 'stopped' || note === 'killed')
            return 'stopped';
        if (agents.includes('running'))
            return 'running';
        return agents.length && agents.every((s) => s === 'done' || s === 'failed') ? 'done' : 'no_report';
    }
    /** When the session stopped it (a stopped one): its TaskStop call's time, else that of the notification saying so. */
    stopTime(id, call) {
        return this.stoppedAt[id] ?? (call ? this.stoppedAt[call] : undefined) ?? null;
    }
    said(text, at) {
        for (const m of text.matchAll(/<agent-message from="([^"]{1,64})"/g))
            this.reported.add(m[1]);
        for (const m of text.matchAll(NOTE)) {
            const status = noteTag(m[1], 'status');
            if (!status)
                continue;
            for (const key of [noteTag(m[1], 'task-id'), noteTag(m[1], 'tool-use-id')]) {
                if (!key)
                    continue;
                this.notes[key] = status;
                if ((status === 'stopped' || status === 'killed') && typeof at === 'string')
                    this.stoppedAt[key] ??= at;
            }
        }
    }
}
/** How many subagents and workflow runs a session's own lines (its file as written) say it started. */
export function subagentsStarted(text) {
    const links = new SubagentLinks();
    for (const d of parsedLines(text))
        links.add(d);
    return Object.keys(links.calls).length + Object.keys(links.runs).length;
}
const clipText = (value, max) => {
    if (typeof value !== 'string')
        return null;
    const text = value.trim();
    return text === '' ? null : text.length > max ? `${clip(text, max)}…` : text;
};
/** The text of a message: a string, or its text blocks. */
function messageText(m) {
    const content = m && typeof m === 'object' ? m.content : null;
    if (typeof content === 'string')
        return content;
    return Array.isArray(content) ? content.map((b) => (b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n') : '';
}
function parsedLines(text) {
    const out = [];
    for (const line of text.split(/\r?\n/)) {
        if (line.trim() === '')
            continue;
        try {
            const d = JSON.parse(line);
            if (d && typeof d === 'object' && !Array.isArray(d))
                out.push(d);
        }
        catch {
            // not a JSON line
        }
    }
    return out;
}
/** The heads and slimmed lines of a session's subagents (the contract above). */
/**
 * The agents of an older workflow run have no description and their journal no label, and their tasks begin alike
 * (often wholly alike): named by their task's first line (up to 60 characters), they would all be called the same. Such
 * an agent whose name its run shares gets a label: that line and its place among the run's agents sent with the
 * session, by when it started — the order its run's block lists them — "You are a senior architect doing ONE slice… ·
 * #17". Heads in order of their start.
 */
function nameRunAgents(heads) {
    const nameOf = (h) => {
        const line = (typeof h.task === 'string' ? h.task : '').split('\n').find((l) => l.trim() !== '')?.trim().replace(/\s+/g, ' ') ?? '';
        return line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line || 'Subagent';
    };
    const runs = new Map();
    for (const h of heads)
        if (typeof h.run === 'string')
            runs.set(h.run, [...(runs.get(h.run) ?? []), h]);
    for (const agents of runs.values()) {
        const unnamed = agents.filter((h) => !h.description && !h.label);
        const seen = new Map();
        for (const h of unnamed)
            seen.set(nameOf(h), (seen.get(nameOf(h)) ?? 0) + 1);
        for (const h of unnamed)
            if (seen.get(nameOf(h)) > 1)
                h.label = `${nameOf(h)} · #${agents.indexOf(h) + 1}`;
    }
}
/**
 * A fork's own lines (its .meta.json says isFork): Claude Code starts its file with a copy of its parent's conversation
 * (the same messages, the parent's ids), up to and with the call that started the fork; the next line answers that call
 * and gives the fork its task. What it did is after the call: the copy goes, and so does the call's answer (the task
 * stays). copied: the conversation lines (user and assistant) of the copy. Without the call in the file, null: kept
 * whole.
 */
function forkOwn(all, call) {
    const names = (d, type, key) => (d.type === 'user' || d.type === 'assistant') && Array.isArray(d.message?.content) && d.message.content.some((b) => b?.type === type && b[key] === call);
    let at = -1;
    all.forEach((d, i) => {
        if (names(d, 'tool_use', 'id'))
            at = i;
    });
    if (at < 0)
        return null;
    const lines = [];
    for (const d of all.slice(at + 1)) {
        if (!names(d, 'tool_result', 'tool_use_id')) {
            lines.push(d);
            continue;
        }
        const m = d.message;
        const content = m.content.filter((b) => !(b?.type === 'tool_result' && b.tool_use_id === call));
        if (content.length)
            lines.push({ ...d, message: { ...m, content } });
    }
    return { lines, copied: all.slice(0, at + 1).filter((d) => d.type === 'user' || d.type === 'assistant').length };
}
export function slimSubagents(files, links, options = {}) {
    const now = options.now ?? Date.now();
    const journals = {};
    for (const [run, text] of Object.entries(options.journals ?? {})) {
        const agents = (journals[run] = new Map());
        for (const j of parsedLines(text)) {
            const id = subagentId(j.agentId);
            if (!id)
                continue;
            const entry = agents.get(id) ?? {};
            if (j.type === 'started')
                Object.assign(entry, { label: clipText(j.label, 120) ?? undefined, phase: clipText(j.phase, 80) ?? undefined });
            if (j.type === 'result')
                Object.assign(entry, { end: 'result', result: typeof j.result === 'string' ? j.result : JSON.stringify(j.result ?? null) });
            if (j.type === 'failed')
                entry.end = 'failed';
            agents.set(id, entry);
        }
    }
    const found = [];
    for (const file of files) {
        const path = file.path.replace(/\\/g, '/');
        const all = parsedLines(file.text);
        const id = subagentId(path.match(/(?:^|\/)agent-([^/]+)\.jsonl$/)?.[1]) ?? subagentId(all.find((l) => l.agentId)?.agentId);
        if (!id)
            continue;
        const run = subagentId(path.match(/(?:^|\/)workflows\/([^/]+)\//)?.[1]);
        const meta = (file.meta && typeof file.meta === 'object' ? file.meta : {});
        // A fork begins with a copy of its parent's conversation: what it did is what comes after.
        const forked = meta.isFork === true && typeof meta.toolUseId === 'string' ? forkOwn(all, meta.toolUseId) : null;
        const lines = forked ? forked.lines : all;
        const journal = run ? journals[run]?.get(id) : undefined;
        const times = lines.map((l) => l.timestamp).filter((t) => typeof t === 'string');
        const call = Object.entries(links.calls).find(([, agent]) => agent === id)?.[0] ?? (typeof meta.toolUseId === 'string' ? meta.toolUseId : null);
        // The slimmed conversation, named like the session's: its folders, its repositories.
        const parent = options.ctx ?? {};
        const ctx = { cwd: parent.cwd, roots: parent.roots, announced: parent.announced, repositoryOf: parent.repositoryOf, repositories: parent.repositories, subagents: links.calls };
        const out = [];
        let handback = null;
        let lastWords = null;
        let task = null;
        let model = null;
        let calls = 0;
        const changed = new Set();
        for (const d of lines) {
            if (d.type === 'assistant' && d.message && typeof d.message === 'object') {
                const m = d.message;
                if (model === null && typeof m.model === 'string' && m.model !== '<synthetic>')
                    model = m.model;
                for (const b of Array.isArray(m.content) ? m.content : []) {
                    if (b?.type === 'tool_use' && b.name === 'SubagentHandback')
                        handback = typeof b.input?.message === 'string' ? b.input.message : handback;
                }
                const said = messageText(m).trim();
                if (said !== '')
                    lastWords = said;
            }
            if (task === null && d.type === 'user' && d.isMeta !== true)
                task = clipText(forked ? messageText(d.message).replace(FORK_FRAME, '') : messageText(d.message), 2000);
            // What the lead sent while it ran: a message of the user role.
            const a = d.attachment;
            const line = d.type === 'attachment' && a?.type === 'queued_command' && typeof a.prompt === 'string' ? { type: 'user', timestamp: d.timestamp, message: { role: 'user', content: a.prompt } } : d;
            const slim = slimLine({ ...line, sub: id }, ctx);
            if (!slim || slim.sub !== id)
                continue;
            for (const b of Array.isArray(slim.message?.content) ? slim.message.content : []) {
                if (b?.type === 'tool_use' && b.name !== 'SubagentHandback')
                    calls++;
                const change = (b?.change ?? null);
                if (b?.type === 'tool_result' && change && typeof change.path === 'string')
                    changed.add(`${change.root ?? ''}/${change.path}`);
            }
            out.push(JSON.stringify(slim));
        }
        const status = links.status(id, call, { handback: handback !== null, finished: meta.finished === true, last: times.at(-1) ?? null, journal: journal?.end ?? null }, options.live === true, now);
        const report = handback ?? journal?.result ?? (status === 'done' ? lastWords : null);
        const background = meta.requestShape === 'background' ? true : meta.requestShape === 'foreground' ? false : run ? null : links.background(id);
        const head = {
            type: 'subagent',
            id,
            parent: subagentId(meta.parentAgentId),
            run,
            ...(journal?.label ? { label: journal.label } : {}),
            ...(journal?.phase ?? clipText(meta.workflowPhase, 80) ? { phase: journal?.phase ?? clipText(meta.workflowPhase, 80) } : {}),
            description: clipText(meta.description, 200) ?? journal?.label ?? '',
            agent_type: clipText(meta.agentType, 64),
            model: clipText(meta.model === 'inherit' ? null : meta.model, 64) ?? clipText(model, 64),
            background,
            started: times[0] ?? null,
            ended: times.at(-1) ?? null,
            status,
            ...(status === 'stopped' && links.stopTime(id, call) ? { stopped: links.stopTime(id, call) } : {}),
            task,
            report: clipText(report, 4000),
            ...(forked ? { fork: { call: meta.toolUseId, copied: forked.copied } } : {}),
            stats: { calls, files: changed.size, lines: out.length },
            usage: options.usage ? (options.usage(lines) ?? null) : null,
        };
        found.push({ head, lines: out, started: times[0] ?? '' });
    }
    found.sort((a, b) => (a.started < b.started ? -1 : a.started > b.started ? 1 : 0));
    nameRunAgents(found.map((f) => f.head));
    // Its keys in the contract's order (a label set by nameRunAgents comes after run).
    for (const f of found)
        f.head = only(f.head, OWN_LINES.get('subagent'));
    const heads = [];
    const byId = {};
    const runsDone = new Set();
    for (const { head, lines } of found) {
        const run = head.run;
        if (run && !runsDone.has(run)) {
            runsDone.add(run);
            const info = links.runs[run];
            const statuses = found.filter((f) => f.head.run === run).map((f) => f.head.status);
            heads.push({ type: 'workflow', id: run, name: info?.name ?? null, summary: info?.summary ?? null, started: info?.at ?? head.started, status: links.runStatus(run, statuses) });
        }
        heads.push(head);
        byId[head.id] = lines;
    }
    return { heads, lines: byId };
}
/** The subagents' lines to append to the slimmed session: heads in order, each subagent's lines after it, but those in omit (head kept, with omitted). */
export function joinSubagents(parts, omit = new Set()) {
    const out = [];
    for (const head of parts.heads) {
        const lines = head.type === 'subagent' ? (parts.lines[head.id] ?? []) : [];
        const gone = head.type === 'subagent' && omit.has(head.id);
        out.push(JSON.stringify(gone ? { ...head, stats: { ...head.stats, lines: 0 }, omitted: { reason: 'limit', bytes: lines.reduce((n, l) => n + l.length + 1, 0) } } : head));
        if (!gone)
            out.push(...lines);
    }
    return out.join('\n');
}
/** The subagents whose conversations go first when the upload is over its limit: the biggest first. */
export function largestSubagents(parts) {
    const size = (id) => (parts.lines[id] ?? []).reduce((n, l) => n + l.length + 1, 0);
    return Object.keys(parts.lines)
        .filter((id) => size(id) > 0)
        .sort((a, b) => size(b) - size(a) || (a < b ? -1 : 1));
}
/**
 * A session file and its subagents' as one slimmed text (steps 1–4 of the contract, without the privacy check and the
 * packing): what the browser does with a dropped session folder. `omit` as joinSubagents'.
 */
export function slimWithSubagents(main, files, options = {}) {
    const links = new SubagentLinks();
    for (const d of parsedLines(main))
        links.add(d);
    for (const file of files) {
        const id = subagentId(file.path.replace(/\\/g, '/').match(/(?:^|\/)agent-([^/]+)\.jsonl$/)?.[1]);
        if (id)
            links.meta(id, file.meta);
        // A nested subagent's call is in its parent subagent's lines (every one of them isSidechain).
        for (const d of parsedLines(file.text))
            links.add(d);
    }
    const ctx = { subagents: links.calls };
    const slim = slimJsonl(main, ctx);
    const parts = slimSubagents(files, links, { ...options, ctx });
    if (slim === null || !parts.heads.length)
        return { text: slim, parts, links };
    return { text: `${slim}\n${joinSubagents(parts, options.omit)}`, parts, links };
}
export async function slimSession(file) {
    if (!/\.jsonl?$/i.test(file.name))
        return file;
    const slim = slimJsonl(await file.text());
    return slim === null ? file : new File([slim], file.name.replace(/\.json$/i, '.jsonl'), { type: 'application/x-ndjson' });
}
