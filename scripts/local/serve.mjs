/**
 * `keepplain serve --stdio`: the one long-lived process the KeepPlain app (keepplain-desktop) gets its data through
 * (docs/local-app-plan.md on the site, section 2 and stage L3). JSON-RPC 2.0 on stdin and stdout, one message a line, as
 * `keepplain mcp` speaks; no port. It lives while stdin is open and keeps its stores open meanwhile, so a screen asking
 * again does not start the program again. Only the installed program (Bun) runs it: under Node it refuses at start.
 *
 * Methods are kept in groups (METHODS below), each over a store the server holds open: the memory's (memory.db) here;
 * search, sessions, tasks and the index's own state in serve-index.mjs, over the local index (local.db, store.mjs); the
 * storage (space taken, clearing, keeping time) and the statistics of tokens and cost in serve-storage.mjs.
 *
 * ── Messages ────────────────────────────────────────────────────────────────────────────────────────────────────────
 * A request: {"jsonrpc": "2.0", "id": 1, "method": "memory.inbox", "params": {}}. params is an object, or left out.
 * The answer: {"jsonrpc": "2.0", "id": 1, "result": {...}} or {"jsonrpc": "2.0", "id": 1, "error": {code, message, data?}}.
 * Requests are answered one at a time, in the order they came; none takes long (what does, an index run, a count of
 * what waits, runs in a process of its own and is told by notifications). A message without an id (a notification) is
 * ignored: nothing is done, nothing is answered. A batch (a JSON array) is not taken.
 * The server sends notifications of its own, lines without an id: {"jsonrpc": "2.0", "method": "index.progress",
 * "params": {...}}. They come between answers, never inside one; the ones there are are listed under "Notifications".
 * All times are ISO strings in UTC, or null.
 *
 * error.message is a sentence a person can be shown as it is. error.code:
 *   -32700  the line is not JSON                          -32600  not a request (no method, a batch, params not an object)
 *   -32601  no such method                                -32602  a parameter is missing or wrong; message says which
 *   -32603  KeepPlain failed (message says how)
 *   -32001  refused: decisions are not taken from an agent's shell (below); data: {variables: [names]}
 *   -32002  no such record (or session, or task); data: {id}
 *   -32003  stale: the record changed since the app showed it; data: {record} (as it is now: show it again)
 *   -32004  the record is not in a state this decision applies to; data: {why, record}. why is its status (active,
 *           candidate, archived, superseded) or: not_confirmed (takeBack of a record nobody confirmed), no_request
 *           (declineArchive with no agent request open), not_flagged (clearCheck on a record with no mark), not_site
 *           (acceptSite on a record that is not a site rule), not_last (memory.unaccept after the person changed the
 *           record), unchanged (memory.edit with the same text), not_asked (tasks.decide: data {why, session}),
 *           not_answered (tasks.withdraw: data {why, session}), indexing
 *           (storage.clear of the index while an index run holds it: data {why, run}; clear once it is over), team
 *           (rules.edit or rules.remove of a team's rule), not_rule (of a record that is no rule)
 *   -32006  the file cannot be blamed (blame.file); data: {why, file, lines?}
 *   -32007  the file changed on the disk since blame.file read it (blame.history: new 30.11.2026); data: {why: "changed",
 *           file}: ask blame.file again
 *   -32008  (new 30.11.2026) a store of this computer was written by a newer version of KeepPlain than this program;
 *           data: {store: "local.db" | "tree.db", schema (the file's), reads (this program's)}. This program neither
 *           empties it nor writes into it (it emptied it, and the newer one emptied it back: the app and the agents'
 *           plugin are updated apart). Every method that reads the index (search, sessions, tasks, blame.edits,
 *           blame.history) or writes it (index.run, storage.clear, storage.restore, tasks.decide) answers so; the memory,
 *           blame.file, storage.usage (without the index's sessions) and the rest go on. Say "This index was written by a
 *           newer version of KeepPlain: update the app" (index.status says the same in newer). The agents' hooks skip
 *           their index runs quietly then; `keepplain index` tells the person to update.
 *   -32009  (new 3.12.2026) not signed in, and what was asked goes with an account; data: {why: "not_connected", site}.
 *           usage.consent {on: true} answers so (the reports go with an account: none without one); the switch stays off.
 *   -32005  the index of this computer's sessions is not built yet; data: {built: false}. Every method of search,
 *           sessions, tasks and stats answers it until the first index.run is done; index.status says how far it is.
 *
 * ── What a record looks like (Record) ────────────────────────────────────────────────────────────────────────────────
 *   {id, status: candidate|active|superseded|archived, kind: fact|decision|procedure|preference,
 *    scope: project|stack|everywhere, project: Project|null (for scope project), stack: slug|null,
 *    text, reason|null, quote|null (the person's words it came from), quote_state: agent_said|verified|others_said|
 *    not_found|person_said|null (verified: found in the person's words in its session; others_said: found there only
 *    in what someone else wrote, another session's message, a paste, the agent; not_found: a reading of the session
 *    that began after the record was proposed has the words nowhere; agent_said: not checked yet, the session not read
 *    since the record was proposed), version (the text's version: what a decision names), source: agent|person|site, agent|null (the
 *    client that proposed it, as it named itself: claude_plugin, codex_plugin, ...), agent_name|null (that agent's name to
 *    show), session_id|null (the session it was proposed in), site_id|null,
 *    triggers: {label, keywords, paths}|null (its area, memory-scope part 2: null, the whole project, given at every
 *    session's start; else a part of it, given in full when a prompt has two of its keywords or names one of its paths (a
 *    folder by the start of the path) and only named at the start: label its short name for the person ("Send screen"),
 *    keywords and paths lists of strings; label may be missing on a record from before 03.12.2026 and on the site's
 *    rules, whose keywords are the stack's topics), replaces: id|null, superseded_by: id|null, check: {reason}|null (the "check"
 *    mark: in force but not given until the person clears it), pinned, archive_reason|null, why it is in the archive:
 *    rejected (the person turned the candidate down), taken_back (the person undid their confirmation: memory.takeBack,
 *    or "drop N" in the chat), removed (the default of memory.archive) or the reason given there, expired and crowded_out
 *    (a candidate nobody decided on, by time or by newer ones), revised (its agent dropped or rewrote it); superseded for
 *    a record replaced. confirmed_by: app|cli|chat|null (how the person confirmed
 *    it or added it: the app marks those not decided in the app), confirmed_version|null,
 *    created_at, updated_at, confirmed_at: ISO time|null, edited_at: ISO time|null (when the person last rewrote the
 *    text: memory.edit; the text is theirs from then, the quote is where the record came from)}
 *   Project: {key, keys, name|null, root|null}: key and name and folder as last seen; keys, every key the project has had
 *   (its origin's address, or its folder's path without one). A project is named by any of its keys in params.
 *   InboxItem: Record & {replaces_record: Record|null (a replacement: the record it would switch off, shown beside it),
 *   deferred_at: ISO|null (the person skipped this version)}.
 *
 * ── Methods ─────────────────────────────────────────────────────────────────────────────────────────────────────────
 * serve.hello {app?: version} → {server: "keepplain", version, protocol: 1, methods: [names], decisions: {allowed: true} |
 *   {allowed: false, why, variables}}. Call it first: decisions.allowed false means this process was started from an
 *   agent's environment and every decision below will be refused (-32001); reads still answer. app: the app's own
 *   version ("0.4.0"), for the daily usage report's "app"; kept only when the person turned the reports on.
 *
 * Reads (never refused):
 * memory.inbox {} → {candidates: [InboxItem], site: {count, records: [InboxItem]}, flagged: [InboxItem],
 *   archive_requests: [InboxItem & {request: {at, session_id, reason, agent, agent_name}}], counts: Counts}. request.agent:
 *   the agent that asked (an agent id: claude-code, codex, ...; null when neither it nor the index says). Everything
 *   that waits for the person, every project at once: the agents' proposals (with the record a replacement would replace), the site's rules
 *   as one group, records in force flagged "check", and agents' requests to archive a record in force. In each list what
 *   the person has not looked at comes first, oldest first; what they skipped (memory.defer) after it.
 * memory.list {project?: key, status?: "all" | status | [statuses] (default ["candidate", "active"]),
 *   area?: "all" | "own" (default "all"), limit?: 1..1000 (default 200), offset?: 0..} → {records: [Record], total}.
 *   Without project, every record of the memory. With it, what a session of that project is given or offered: its own
 *   records, its stacks' (when its folder is on this computer) and everywhere's; area "own" keeps only its own. Waiting
 *   first, then in force, then the rest; the newest first within each. -32602 for an unknown project.
 * memory.get {id} → Record's details as `keepplain memory show --json` gives them (status first, text, reason, scope,
 *   triggers, anchors, evidence with the quotes and their state (evidence[].turn: the cursor of the turn the quote is in,
 *   as sessions.turns gives that session now, null when it is in none; bound again whenever the index reads the
 *   session anew), history: [{at, event, version, by, way, session_id,
 *   text, note?, agent, agent_name}]) with project: Project|null and edited_at (Record's: when the person last rewrote
 *   the text; added 29.11.2026). history[].way is how each step was taken: app, cli,
 *   chat, mcp (an agent), rules-fetch (the site), disk, queue, turn. history[].agent: on a step an agent took (by
 *   "agent": proposed, revised, rejected, archive_proposed), the agent id: as the agent named itself, else the one that
 *   proposed the record, else the agent of the step's session in the index; null on the person's and the system's steps,
 *   and where nothing says. event "unarchived" is memory.restore (note: what the record went back to). -32002 when there
 *   is no such record.
 * memory.counts {project?: key} → Counts: {waiting (the agents' candidates), site_waiting, active, flagged,
 *   archive_requests, skipped (records in force that did not fit a session's budget: a sign to clean)}. With project, of
 *   what its sessions are given (its records, its stacks', everywhere's), as memory.list; without, of the whole memory.
 * memory.projects {} → {projects: [Project & {here: whether its folder is on this computer, stacks: [slug], counts:
 *   Counts}]}. stacks: what its repository is built on (lib/stacks.mjs: laravel, php, nextjs, ...), read from its folder
 *   when it is on this computer, [] otherwise: the stacks whose records its sessions are given, and those memory.add can
 *   take for scope stack.
 * memory.settings {} → {chat}: whether a `keep N` typed in an agent's chat decides (`keepplain memory chat`).
 *
 * Decisions (the person's; refused with -32001 in an agent's environment; each one written to the record's history with
 * way "app"):
 * memory.accept {id, version, triggers?} → {record: Record, superseded: id|null}. Confirms a candidate as the app showed
 *   it: version is the Record's version the person read, and a text changed since is not confirmed (-32003). A
 *   replacement, once confirmed, switches the record it replaces to superseded (superseded names it). triggers: the area
 *   to confirm it with, as memory.triggers takes it (narrow or widen and confirm in one step); left out, the area stays
 *   as the agent proposed it. Refused with the accept (nothing changes) when the accept is.
 * memory.triggers {id, triggers: null | {label, keywords, paths}} → {record}. Sets a record's area (Record.triggers): null
 *   for the whole project, or a part of it — label (a short name, at most 60 characters) and at least one keyword or
 *   path. A candidate or a record in force; only the person changes it (an agent proposes, revise_memory does not touch
 *   it). History: event "area" (by person, way app), its note the area now and before ("Send screen (keywords: send,
 *   отправка; paths: resources/js/compose); was: always"). -32602 for a malformed area, with the reason; -32004
 *   unchanged for the same area, site for a rule from the site (its area comes with it), or the status for a superseded or
 *   archived record.
 * memory.reject {id, version} → {record}. A candidate to the archive (rejected). -32003 as for accept.
 * memory.defer {id, version?} → {record}. Skip: nothing changes but its place in the inbox. A candidate or a record in
 *   force (flagged, or with an archive request).
 * memory.acceptSite {records: [{id, version}]} → {accepted: [id], refused: [{id, code, message}]}. Accepts the site's
 *   rules the app listed, each at the version shown; one that changed or was decided meanwhile is refused alone and the
 *   others are accepted. The site group's "accept all" passes every rule it shows; leaving one out keeps it waiting.
 * memory.takeBack {id} → {record, restored: id|null}. Undoes a confirmation (of any way: app, cli, chat): the record goes
 *   to the archive and, for a replacement, the record it superseded is in force again (restored). -32004 not_confirmed for
 *   a record the person added themself: archive it instead.
 * memory.unaccept {id} → {record, restored: id|null}. The Undo of an Accept: the record waits for the person's decision
 *   again, as it was before it — a candidate at the same version, text and quote, back in the inbox (not the archive,
 *   which takeBack is), what the accept noted forgotten, and for a replacement the record it superseded in force again
 *   (restored). Available while the confirmation is the person's last step on the record (its history ends with
 *   "confirmed", or only the agents' and the system's steps follow), whichever way it was confirmed: show the Undo for a
 *   record in force whose last person step is "confirmed". -32004 not_last once the person did anything else to it
 *   since (pinned, edited, archived, cleared a check): takeBack and archive are left; not_confirmed for one never
 *   confirmed (added by the person). History: event "unaccepted" (by person, way app).
 * memory.edit {id, version, text} → {record}. The person rewrites a record's text (a candidate or one in force), at the
 *   version the app showed (-32003 when it changed since). The text gets the next version; the history keeps who, when
 *   and the text before (event "edited", by person, way app, note "was: …"). What stays: the status (a candidate still
 *   waits — accept it at the new version; a record in force stays in force, confirmed at the new version), kind, area,
 *   triggers, anchors, and the source quote with its state: they say where the record came from (the person's words in
 *   a session), not who wrote the text now. Record.edited_at says the text is the person's own since then; no agent can
 *   change it after that (revise_memory refuses). The text goes through the same checks as an agent's (-32602 with the
 *   reason); -32004 unchanged for the same text, or the status for a superseded or archived record.
 * memory.archive {id, version?, reason?} → {record}. Takes a record of any status but archived out of use; reason (short
 *   text, default "removed") is kept. With version, a text changed since is not archived (-32003). Also the "yes" to an
 *   agent's archive request.
 * memory.restore {id, version?} → {record, superseded: id|null}. Takes a record out of the archive, back to what it was
 *   when it went there (its history says): a candidate turned down (rejected), expired or crowded out waits for the
 *   person's decision again; a record that was in force (archived, or taken_back) is in force again, and if it replaces a
 *   record in force now, that one is superseded again (superseded names it), as confirming it did. The undo of reject,
 *   archive and takeBack. -32004 for a record not in the archive; with version, -32003 as for archive.
 * memory.declineArchive {id} → {record}. Keeps a record an agent asked to archive: the request leaves the inbox.
 * memory.clearCheck {id} → {record}. Clears the "check" mark: the record is given to sessions again.
 * memory.pin {id, pinned: boolean} → {record}. A pinned record is never offered for the archive.
 * memory.add {kind, text, reason?, quote?, scope?: project|stack|everywhere (default project), project?: key (required
 *   for scope project; for scope stack, the project it is added from, kept as where it came from), stack?: slug
 *   (required for scope stack: one of memory.projects' stacks, or any stack's slug)} → {record}. A record of the person's
 *   own, in force at once. A stack's record is given to the sessions of every project on that stack. Text and reason go
 *   through the same checks as an agent's (no links, no commands, no secrets: -32602 with the reason); a decision needs
 *   its reason.
 * memory.settings {chat: boolean} → {chat}. Turns confirming in the agent's chat on or off.
 *
 * ── The index: what its answers are made of ─────────────────────────────────────────────────────────────────────────
 * The index (local.db) holds this computer's sessions of every agent, read by `keepplain index` from the agents' own
 * files: each session's turns, its words for search, the files and commits it changed, and the grouping into tasks. Every
 * text in it went through the privacy check before it was kept (the person's secrets replaced with [REDACTED:…], home
 * folders shortened to ~), the agent's name for a session too; nothing here reads an agent's file again. Texts come as
 * kept: only hidden characters (zero-width, bidi, tag) are taken out. Links and commands stay: the person reads their own
 * sessions (agents get the same text through `keepplain mcp` cleaned further: lib safety.mjs).
 *
 * IndexProject: {key, name|null, root|null, here}. key as the index has it: projectOf's (lib/git.mjs), the hash of the
 *   repository's origin, or of its folder without one, the same key memory.projects names a project by (the index keeps
 *   no older keys: a repository that got an origin is two projects here). name: the memory's name for it (its
 *   repository's folder) or the folder most of its sessions ran in; root: that folder (a worktree under .claude/worktrees
 *   is its repository's); here: whether root is on this computer. Pass key wherever a method takes project.
 * SessionItem: {id, agent, agent_name, title|null, title_from: agent|prompt|message|scheduled|null, project:
 *   IndexProject|null, cwd|null, started_at, ended_at, at, turns, prompts, messages, task: {id, title}|null, task_link,
 *   doubt: {task, title, score}|null, first_prompt_title|null, files_changed, files_outside, tokens}. New 1.12.2026
 *   (sessions.list, its trees too): first_prompt_title, the first line of the person's prompts that says something, the
 *   person's own words, never a summary: of the first prompt, else the next one's (changed 1.12.2026, schema 24: only the
 *   first was looked at); not "[image]" and the like (what brackets hold is left out), not a /command, not one word, not
 *   a bare link, not files named alone ("@notes.md": Claude Code's mention of a file it attaches; changed 1.12.2026), cut
 *   at 120 characters; not the frame around the person's words (Codex's IDE context and the files
 *   mentioned or pasted: the request after "## My request:"; a KeepPlain handoff brief: its task; the Claude app's reply
 *   to a quote: the comment and the quoted lines). null when no prompt has such a line, or when the session's first
 *   message was not the person's: another session's, a scheduled run's, or that of the agent, program or session that
 *   started it (started_by kind subagent, a Codex guardian; program; session, its brief or a copy of the starting
 *   session's history: changed 2.12.2026, the name was that copy's first prompt). files_changed: how many different files it changed in its
 *   folders, as sessions.files lists them in files (its subagents' with them, what the git snapshots saw a command write
 *   too; one path in two of its folders is two files); files_outside (new 1.12.2026): how many outside them, as
 *   sessions.files lists them in outside. Their sum is the count the session's head shows. tokens: what its usage
 *   counted, subagents' with it (sessions.get's tokens.total).
 *   agent: claude-code, codex, cursor, pi, antigravity or a reader's id; agent_name to show. title: the agent's own name
 *   for the session (title_from agent), else the viewer's title: what its first prompt is about in one line (prompt; a
 *   stop before it is none), in a session another one ran the first message it was sent (message), else a scheduled
 *   task's "Scheduled run · <name>" (scheduled). That line, as a prompt's in sessions.get (changed 1.12.2026: its first
 *   line, a reply's "<!-- reply -->" too): the line first_prompt_title takes, without the frame; where no line says
 *   something, the first line of the person's words ("ok", "/compact"), else of the quote they replied to; cut at 120.
 *   None from a first prompt that is not the person's (started_by kind session, subagent or program: a brief, a Codex
 *   guardian's review, a copy of the starting session's history): title null and title_from null then (changed
 *   2.12.2026: that text was the title). at: its last activity, what lists are ordered by. turns: how many turns it has
 *   (prompts, replies, tool calls, results, changed files); prompts: how many of them are the person's prompts, and
 *   messages how many other sessions sent (the stats of sessions.get). task_link, how it came into its task: new (it began it), score (it shared enough with it),
 *   continues / fork (it continues or forks a session of it), subagent (a subagent its session ran: started_by kind
 *   subagent, a Codex guardian; new 28.11.2026), agent (an agent attached it, attach_session_to_task),
 *   person (the person said so, tasks.decide). doubt: the grouping was unsure it belongs to that other task
 *   (tasks.doubts); null otherwise.
 *   And who started it (changed 28.11.2026: started_by, children and subagents are new): started_by: StartedBy|null,
 *   children: how many sessions of the index it started (its direct children), subagents: how many subagents a Claude
 *   Code session ran (the Agent tool: their calls and reports are among its turns; they are no sessions of the index;
 *   their tokens are the session's, in stats.usage since 28.11.2026, and told apart there: total.subagents).
 *   sent (new 29.11.2026): Sent|null, the session sent to the site from this computer (null: never, as far as this
 *   computer remembers).
 * Sent: {sent_at, how: manual|auto|past, draft_url|null, build: Build|null, deleted_on_site}: when it was last sent, how
 *   (the send step, auto mode, the import of past sessions), the link of the draft that send made (null once the site
 *   says its Build is gone), and the Build as the site last said, checked_at when (null: not asked yet, or signed out
 *   before; draft_url is what there is then). deleted_on_site: the site had a Build for it and now has none ("Deleted on
 *   the site"). The link is kept for as long as the Build is on the site, past the 90 days sent.json keeps a send.
 * Build: {slug, state: draft|published|unpublished|hidden|deleted|unavailable, title|null, space: null | {team, name},
 *   url|null, edit_url|null, share: null | {url, audience: anyone|team|team_admins}, published_at|null, updated_at,
 *   checked_at}: as the site's POST /api/v1/builds/state answers it (BuildStateController's header). For the screen:
 *   label by state (Draft, Published, Unpublished, Hidden by moderators, Deleted on the site, No longer available) and
 *   space.name for a team's; "Copy link" only when share is not null, copying share.url, said honestly by audience
 *   (anyone: "Anyone with the link can open it"; team: "Everyone in {team} can open it"; team_admins: "{team}'s owners
 *   and admins can open it"); "Open on the site" when url is not null; "Edit draft" when edit_url and state is draft or
 *   unpublished. checked_at: show it when the site could not be asked since (builds.status failed).
 * StartedBy: {kind, id|null, title|null, cursor|null}: the session that started this one. kind: session (in the Claude
 *   app, with start_session: a side session, a task it proposed and the person started, a hand-off; also a session whose
 *   first message says another one started it), subagent (a Codex subagent: its "guardian" that reviews an action),
 *   program (a Claude Code session a program ran, claude -p, in another session's scratchpad). id: that session, in the
 *   index; null when the index does not have it (removed, older than the keeping time, on another computer, or not
 *   named anywhere): show "started by another session" and no link. title: its title as its SessionItem has it (null
 *   with id null). cursor: its turn that started this one (open it there: sessions.turns {id, cursor}), null when no
 *   turn of it says. A continuation (continues, fork_of: resume, fork) is not a child: it stays a session of its own in
 *   the lists, with its predecessor in sessions.get. A conversation's later sessions (a child continued) are children of
 *   the same session as its first. A session started by another has no cycle above it: the index cuts one when the
 *   records would make it.
 * TaskItem: {id, title, project: IndexProject|null, created_at, updated_at, sessions, agents: [agent], doubts}. A task's
 *   id is its first session's ("t-" and its id), so it stays the same from one indexing to the next; title is its first
 *   session's title (or a task number its prompts name). updated_at: when its last session began. sessions: how many;
 *   doubts: how many of its sessions the grouping was unsure of.
 * Doubt: {session: SessionItem, task: TaskItem|null, candidate: TaskItem & {recent: [SessionItem]}|null, score}. Without a
 *   model the grouping cannot settle a session that shares something with an earlier task but not enough (score between
 *   its thresholds, 0.3 to 0.6 of 1): it starts a task of its own (task) and names the one it may belong to (candidate,
 *   with its three newest sessions). The person answers with tasks.decide.
 * Turn: a turn as the index keeps it, which is the site's TranscriptTurn (resources/js/lib/transcriptTurns.ts) that its
 *   viewer draws (transcriptHtml.ts): {role: user|assistant|tool, text, at: ms|null, flags: [tool_error, interrupted],
 *   call?: the tool's name (text is the name, a space and its input), reply?: true (the result of the call before it),
 *   change?: {path, root?, from?, op: add|update|delete|move, additions, deletions, withheld?, truncated?, outside?,
 *   source?, by?, basis?: "call", before?: "unknown", unconfirmed?: true} (a file changed: text is the diff, or a note
 *   when there is none to show; basis "call": taken from the call's input, as every edit of a subagent's is, its
 *   transcripts holding no result to take it from: an Edit's hunk is "@@ @@", without line numbers; before "unknown":
 *   a file written over, its new content only, nothing known of what it replaced (deletions 0); unconfirmed: the
 *   tool's answer did not say it applied. Draw them as the site does: "new content only", "as asked, not confirmed";
 *   new 29.11.2026), commit?: {sha, subject, by},
 *   origin?: {kind: session|subagent|app|scheduled, name?, id?, session?}, pasted?: [[from, to]], sub?: the subagent an
 *   Agent call (or its result) started, run?: the workflow run a Workflow call's result started (Subagents)}, and three fields of
 *   ours: cursor (its place in the session, from 0: what search and excerpts point at), on the person's prompts prompt
 *   (it is the n-th: the viewer's anchor kt-p-<n> and its "n of N"), and on the messages other sessions sent message
 *   (the m-th of them: the anchor kt-m-<m>). origin, on a user turn the person did not write: another session's message
 *   (session; name its title, id its address, session its id when the address is a pipe; a session another one started
 *   has its first message so, with neither), a subagent's report (subagent), the app's event (app; name
 *   side-sessions-event or ci-monitor-event), a scheduled task's run (scheduled; name the task's); its text is that
 *   message alone. pasted: the lines of the person's text, [from, to) of text split at "\n", that they pasted rather
 *   than wrote. Both as the site's TranscriptTurn has them, to be drawn with its viewer as they are. A prompt is what
 *   the viewer counts as one (its isPrompt; viewer.mjs): a turn of the person's (no origin) that is not a stop
 *   (interrupted, drawn "Stopped by the user") nor a version an edit went back on (rewound, drawn "earlier version,
 *   edited away"); those stay among the turns, without a number. A message (isMessage) is a turn with origin session
 *   that is not rewound. rewound: true (the turn of the site's TranscriptTurn) is on the turns an
 *   edit of a sent message in the Claude app went back on. Such an edit starts a session of its own (it continues the
 *   earlier one); its turns begin with the earlier session's lines the edit left behind, rewound, then the edited
 *   message, as the site shows the conversation the plugin sends. They are not searched (no excerpt points at them),
 *   nor counted (stats, prompts, the session's times and files): they are the earlier session's, found there too.
 * Run: {status, pid|null, scope: all|sessions, rebuild, started_at, finished_at|null, total, done, indexed, failed,
 *   recounted, error|null}: an index run, the last one or the one going on. status: starting (this server started it and it has not
 *   begun: it waits up to a minute for another run, a hook's, to end), listing (it lists the agents' folders, seconds),
 *   running (done of total sessions looked at, indexed of them read because they were new or changed, failed),
 *   done, failed (error), stopped (its process is gone half way: the next run goes on where it stopped), busy (it waited
 *   for another run in vain). scope sessions: a run of the agent's hook for the session it ended (its total is 1); every
 *   hook run after the app's leaves its own Run in index.status. recounted: sessions whose tokens it counted again from
 *   their files because the price table's long-context threshold for their model changed (stats.usage), after the rest;
 *   a run of everything only (scope all: index.run, `keepplain index`), never a hook's. New 28.11.2026: removed, the
 *   sessions it took out for the keeping time (also one set while it went: it reads the time again at its end), and
 *   upgrade: {from, to} on the run that reads the index again after an update of the program changed its schema (below,
 *   index.status upgrade), null on any other. A hook that meets the index held by a run leaves its session to that run,
 *   which reads it at its end when its file changed since: a session's end is never lost to a run going on.
 *   New 30.11.2026: failures: {disk_full, locked, other}, the sessions it could not write (failed) by why: disk_full,
 *   the disk had no room (SQLite's "database or disk is full", a file not written); locked, another program held the
 *   index longer than it waited; other. Say it in words, not by error's text: disk_full "The disk is full: N sessions
 *   are not read. Free some space and read them" (index.run); locked "N sessions waited for another program: read
 *   them again" (index.run). They wait in the index meanwhile (IndexState.failed), and the next run reads them, none
 *   by itself: nothing starts a run but the app (index.run), an agent's hook (its own session) and the terminal.
 *   error_kind: of a run that failed as a whole (status failed), the same kinds, null otherwise. state_unwritten:
 *   disk_full|locked|other|null, the run's state could not be written at some moment (what was told meanwhile was
 *   behind); the state is written over in place, so its end is told on a full disk too, but a disk with no room even
 *   for the first write of a run leaves the last run's word there: index.finished's index is then what to go by.
 * Count: {found, indexed, waiting, new, changed, agents: {agent: waiting}, ms, at}: the agents' sessions on this
 *   computer (found), the index's (indexed), and those a run would read (waiting: new, or changed since they were read).
 *
 * ── Methods of the index ─────────────────────────────────────────────────────────────────────────────────────────────
 * Each of search, sessions and tasks answers -32005 while there is no index; -32602 names a parameter that is wrong,
 * or a project the index does not have.
 *
 * search.query {query?: text, project?: key, scope?: "project" | "all", task?: id, paths?: [path], commit?: sha,
 *   limit?: 1..10 (default 10), cursor?: n} → {status: found | not_found | not_found_in_project, tasks: [SearchTask],
 *   words_matched?: all | all_but_one | none, paths?, next_cursor: n|null, scope: project|all, ms}.
 *   The search the agents' search_my_work runs (memory.mjs), made to be asked at every key the person presses: query in
 *   the person's words, Russian or English, matched by the words' stems (another form of a word finds it; a translation
 *   does not); an identifier's parts too ("matcher" finds TaskMatcher). Tasks best first: those holding every word, and
 *   those missing one (words_matched all_but_one: the best ones miss a word); a word in a session's title counts more
 *   than one in its text. scope "project" (the default when project is given) searches that project only, "all" every
 *   project; task keeps to one task. Without words, with project or task: its tasks, the last active first.
 *   "Why did this change": paths, or commit (with project, its folder on this computer is asked for the commit's
 *   Agent-Session trailers and title), find the sessions that changed the file or made the commit, the words (if any)
 *   among them. A path is taken as the index keeps it (from its repository's root) when one is so; else by whole parts
 *   at its end (changed 29.11.2026): a file's name, its last parts, or a longer path that ends with it (an absolute
 *   one), backslashes as slashes; never a piece of a part ("a.py" finds no "scenes_a.py"). paths: [{given, found:
 *   [path], files: [{path, sessions: [{session_id, title, agent, agent_name, at, started_by, task, cursor, op, own,
 *   subagent?, subagent_description?}], more}]}] (new 29.11.2026; title to started_by added 29.11.2026, named as a
 *   matched session is, by one rule), each
 *   path given and the files it named: several when a name fits files in other folders or repositories, none when
 *   nothing fits. The tasks page by next_cursor, but a task shows three of its sessions, so a file may have sessions no
 *   card shows: files gives, per file, the sessions that changed it (within the scope; the newest first, each at its
 *   last edit of the file: cursor, op, own, subagent when a subagent made it, and subagent_description its name as an
 *   excerpt's subagent.description gives it, subagentName), up to 50, more how many beyond. A file's sessions are
 *   reached and named there, whatever the cards show.
 *   Paging: next_cursor, passed back as cursor, gives the next tasks. ms: the time the search took in this process.
 *   SearchTask: {id, title, project: IndexProject|null, updated_at, agent, agent_name, matched_sessions: [{session_id,
 *   title, agent, agent_name, at, in: title|text|change, started_by: StartedBy|null (a hit in a session another one
 *   started: say whose, "in a session started by <title>"), excerpt?: {cursor, text_offset, role, from?: {kind, name?},
 *   pasted?, text} (from and pasted: the Turn's origin and pasted, on a user turn), change?: {path,
 *   commit, op, cursor, request: {cursor, text}|null, found_by: commit|agent_session|path, own, subagent?: agent id (a
 *   subagent made it: cursor is the session's turn that started it), subagent_description? (its name: subagentName, as
 *   excerpt.subagent.description), basis?, before?, unconfirmed? (the change's marks, as on its Turn), files?: [{path,
 *   op, cursor, own, subagent?, subagent_description?, basis?, before?, unconfirmed?}] (found by paths:
 *   every file of them the session changed, each at its last edit; change itself is the last of those; two files of one
 *   name are two entries)}, rejected?: {by, note?},
 *   superseded?: {reason}, note?}]} (up to three sessions, best first). excerpt is where in the session the words are:
 *   cursor the turn (open the session there: sessions.turns {cursor}), text_offset where in that turn's text, text about
 *   320 characters around them ("…" where cut). In a subagent's conversation (new 29.11.2026: their words are searched
 *   too) excerpt has subagent: {id, description, cursor, text_offset, unplaced?}: cursor and text_offset 0 are the
 *   session's turn that started it (its block; for one no call starts, unplaced true, the session's last turn, after
 *   which their group is drawn), subagent.cursor and subagent.text_offset its turn and the place in it
 *   (sessions.subagent {cursor}); role is that turn's (a user turn there is its task or its lead's message, never the
 *   person's). Show it as "Subagent · <description>, turn <n>": description is its name as the site's renderer gives it
 *   (subagentName: its description, its label, the first line of its task, else "Subagent"; changed 29.11.2026). What a subagent edited is among the session's changes, at
 *   the turn that started it: search by paths finds the session there. change: the turn (cursor) that changed the file or made the commit, the
 *   last request before it (the person's prompt, another session's message or a scheduled run; not a subagent's
 *   report nor the app's event), own (the session made it, not only saw it). rejected / superseded / note: that
 *   part of the work was later found wrong (the agent marked its turn, its commit was reverted, the file was deleted or
 *   its lines rewritten); such a session comes lower, never hidden: show it marked.
 *
 * sessions.projects {} → {projects: [IndexProject & {sessions, tasks, last_at}]}: the projects the index has sessions
 *   of, the last active first. A session in no project (a scratch folder, the home folder) is in no list by project.
 * sessions.list {project?: key, agent?: agent | [agent], since?: time, until?: time, task?: id, sort?: "active" |
 *   "started" | "prompts", query?: text (0..200), limit?: 1..500 (default 100), offset?: 0..} → {sessions: [SessionItem], total,
 *   found}. Newest first (by at); since and until (an ISO time or milliseconds) bound at, until excluded. Without
 *   filters, every session of the index: there is no limit of days. A session indexed while the person scrolls comes
 *   first and moves the rest down by one; total says how many there are. New 1.12.2026: sort, what the list is ordered
 *   by, the most first: active (its last activity, at: the default, as before), started (when it began), prompts (how
 *   many prompts of the person's); ties by at. query: the sessions whose title as the list shows it (title, its first
 *   prompt's line as title has it, first_prompt_title), task's title, or project's name or folder holds it, any case of any
 *   letters; limit and offset page what it takes. total: how many sessions the other filters take; found: how many of
 *   them the query takes too (total without one): "found of total".
 * sessions.list {…the same, tree: true} → {sessions: [Tree], total, found}. Each session under the one that started it,
 *   in one answer: the list to draw with children folded under their parent and unfolded in place. The filters choose
 *   sessions as above; each chosen one comes in its tree (the session at its top in the index, and everything between):
 *   a child the filters take whose parent they do not take comes under that parent all the same, the parent marked
 *   matched false (draw it dimmed: "found inside"). Tree: SessionItem & {matched: whether the filters take it, nested:
 *   [Tree] (its children that are shown: those the filters take and those above one they take), oldest started first}.
 *   Trees come by their top session's own key of sort (changed 1.12.2026: by the latest at of the sessions in a tree
 *   the filters take, whatever was asked); query chooses sessions as the filters do; limit and offset count trees (a
 *   page never cuts one: all of a tree's shown sessions come with it); total: how many trees, found: how many sessions
 *   the filters take. Fold by SessionItem.children (all its children in the index) and nested (those shown): a parent
 *   with children 3 and nested 1 under a filter has two more that the filters did not take. A session whose parent is
 *   not in the index is the top of its tree, started_by.id null. Without tree (or false) the list is flat as above,
 *   each session with started_by and children. Changed 28.11.2026: tree is new.
 * sessions.get {id} → {session: SessionItem & {continues: id|null, fork_of: id|null, source_present: bool|null, app_conversation: string|null,
 *   started_in: app|ide|cli|exec|null}, stats: {prompts, messages,
 *   replies, calls, files, started_at, ended_at}, redacted: {values, home_paths}, prompts: [{kind: "prompt", cursor, n,
 *   text} | {kind: "message", cursor, m, from: name|null, text}], total}. What the viewer shows above the turns, of the
 *   whole session: stats as the site's transcriptStats counts them (prompts the person's, messages those other sessions
 *   sent); redacted, how many values the privacy check replaced and home folders it shortened when the session was
 *   indexed (the viewer's line "N values replaced with [REDACTED]"); prompts, the list to jump by, as the site's
 *   renderTranscriptToc has it: in the session's order, each prompt of the person's with what it is about in one line
 *   (SessionItem's title rule: not a reply's comment and quote nor Codex's frame; changed 1.12.2026, its first line was
 *   given; up to 90 characters, "…" past them), its turn and its number (n: the prompt of the Turn at cursor, its anchor kt-p-<n>), and where they came
 *   the messages other sessions sent, not numbered among the prompts: m, the message of the Turn at cursor (its anchor
 *   kt-m-<m>), from, the sending session's name (drawn "Session · <from>", or "Session" without one). stats.prompts is
 *   how many prompts, stats.messages how many messages; total, how many turns there are. The turns come apart: sessions.turns. -32002 for an unknown id.
 *   Also (new 28.11.2026) parent: SessionItem|null, the session that started it as the lists give it (session.started_by
 *   says how, and with id null that one is not in the index), and children: [SessionItem & {cursor}], the sessions it
 *   started, in the order they were started, each with cursor: its own turn that started that one (null when no turn
 *   says; a turn may start several), to draw "started <child>" at that turn of the viewer. continued_by: [SessionItem &
 *   {how: continues | fork}] (new 28.11.2026): the sessions that go on from this one, a resume (continues: their
 *   session.continues is this one) or a fork (fork_of), the oldest first; with session.continues and fork_of, the head's
 *   "continued from … / continued in …". tokens: {total, subagents} (new 28.11.2026): its tokens as stats.usage counts
 *   them, and the part its subagents spent.
 *   session.source_present (new 2.12.2026), for "continue it in its agent": whether the session's own file is, at this
 *   answer, where its agent keeps it, and is a file (the path is not given). An agent removes its files on its own
 *   (Claude Code those older than cleanupPeriodDays, 30 days unless set; `claude --resume <id>` then finds no
 *   conversation), and the index keeps sessions longer. true or false for Claude Code and Pi (the file the index read,
 *   or, gone, the same session's file elsewhere where the agent keeps it: a Claude Code session in two project folders
 *   is there while either is) and Codex (the rollout, a compressed .zst too). null where the program cannot tell: a
 *   Codex thread only in archived_sessions; Cursor and Antigravity (the index reads a transcript the agent writes
 *   beside the conversation, and the agent goes on from its own store); the agents read through a reader (the index's
 *   file is the program's own copy). false: the agent no longer has it; null, as without the field (an older program):
 *   not known.
 *   session.app_conversation and session.started_in (new 2.12.2026), to open the session in its agent's app, ids only:
 *   app_conversation, a Claude Code session's conversation in the Claude app, local_… (its link
 *   claude://claude.ai/epitaxy/<it>): the one whose record names the session, as its Claude Code session or an earlier
 *   one of it (a rewind, a resume in the app); from the app's records the index copied (app_sessions), checked at the
 *   answer against the record itself. Named by none: the conversation of the session that continues it (its lines are
 *   copied there; not a fork), through such sessions up to the first a conversation names, when that is one. null for
 *   a session begun in a terminal and not taken into the app, one whose record the index has not read yet (a run of
 *   everything reads them all; a session's own run, the one its hook starts, reads the record of the conversation the
 *   app says it runs in and every record that named no session when it was read: changed 2.12.2026, a record read
 *   while the app wrote it stayed so until a run of everything), one the app
 *   no longer has or no longer names it (and nothing that continues it is named), one two conversations name (which
 *   shows it is not known), and every other agent. A Codex thread is the session's own id (the rollout's session_meta id, which its file name
 *   carries: codex://threads/<id>); started_in says where it was begun, by the rollout's originator: app (Codex's
 *   desktop app), ide (its editor extension), cli (its terminal), exec (`codex exec`, a program's run); null for an
 *   originator not known here, a rollout no longer there, and every other agent.
 *   subagents: Subagents (new 29.11.2026): a Claude Code session's subagents and workflow runs, to draw it as the site
 *   does (see Subagents below). With them stats.calls and stats.files are the whole session's (its own and its
 *   subagents', a file both changed once) and stats has subagents (how many), subagent_calls and subagent_files (their
 *   part), as the site's transcriptStats(turns, subagents) counts them; prompts and messages stay the session's own.
 * Subagents (new 29.11.2026): {subagents: [SubagentHead], workflows: [WorkflowHead]}, both empty for a session without
 *   (every agent but Claude Code). The site's Subagents object (resources/js/lib/transcriptHtml.ts; lib/turns.mjs,
 *   sessionSubagents; the contract: lib/slim.mjs, SUBAGENTS) with its turns left out: a session may have hundreds of
 *   subagents, each with a conversation of its own (sessions.subagent gives it, in parts).
 *   SubagentHead: the site's SubagentView ({id, parent: agent id|null (a nested one: the subagent that started it),
 *   run: run id|null (a workflow run's agent), label, phase, description (all three empty for the agents of a run an
 *   older Claude Code made: its journal and .meta.json hold none), agentType, model, background: true|false|null,
 *   started, ended: ms|null, status: done|failed|stopped|running|no_report, task, report, stats: {calls, files, lines},
 *   usage (its tokens, SessionUsage form)|null, omitted: null}) without turns, task and report only their first line
 *   that is not empty, up to 300 characters (what the folded block shows: transcriptHtml.ts, gist; changed 29.11.2026,
 *   a session of 929 agents gave 2.5 MB), cut: {task, report} (true: there is more of it, in sessions.subagent), and
 *   cursor: the session's Turn that started it (its Agent call; a nested one's, the call of the top subagent it is drawn
 *   inside; a workflow agent's, its run's Workflow result), null for one no call starts; unplaced (changed 29.11.2026):
 *   true for those, by the site's rule (lib/turns.mjs unplacedSubagents over the session's turns and every subagent's:
 *   a block goes where an Agent or Task call names it, a run's where the Workflow call that began it is answered; a
 *   nested one whose call is not in its parent's conversation is unplaced too, a workflow agent goes with its run).
 *   The app gathers the heads and runs with unplaced true and draws them after the session's last part
 *   (renderUnplacedSubagents, "Subagents no call of this session names"). turn_count (new 29.11.2026): its turns as
 *   the renderer counts them (subagentTurnCount: what it was told and said, not its tool calls and their answers), the
 *   site's SubagentView.turnCount, the same before it is opened, in parts and whole. files_outside (new 29.11.2026,
 *   the site's SubagentView.filesOutside): how many of the files it changed are outside the project, over its whole
 *   conversation, as the renderer counts a whole one (transcriptHtml.ts subCounts: a file once by root/path, its change
 *   outside), so a block read in part says ", k outside the project" as it will once read whole. fork?: {call, copied} (new
 *   29.11.2026): a fork (agentType fork) began with a copy of its parent's conversation up to call; those copied lines
 *   are not kept nor counted (lib/slim.mjs forkOwn): its turns, stats and usage are its own. report_cursor (new 29.11.2026): the session's Turn its report came in as (a user turn of
 *   origin subagent, its id), to lead from the block to the report and back without reading the whole session; null
 *   when none holds it (a foreground one's report comes with its call; an older background one's notification is no
 *   turn), report_at (new 29.11.2026): that turn's time, ms|null (the app's reported: {at} for "Report came at 14:07 ↓
 *   below"; null with a report_cursor: "Report came later ↓ below"), stopped?: {at: ms, prompt: n|null} (new 29.11.2026,
 *   the site's SubagentView.stopped): a stopped one's, when it was stopped (the TaskStop call's time, or the
 *   notification's when Claude Code killed it; no field without a time) and in which of the person's prompts (the last
 *   they sent by then, as the renderer counts it over the whole session: "Stopped by the session at 14:12 (prompt 2)";
 *   null before the first), turns: how many Turns sessions.subagent gives (every
 *   line of its conversation, tool calls and answers too: to read it in parts; not turn_count, 553 against 60), usd: its tokens priced by the table stats.usage prices with
 *   (null: no tokens, usage null, or a model without a price). WorkflowHead: the site's WorkflowView ({id, name, summary, started, status}) and
 *   cursor. In the order the plugin sends them (by when they started, a run before its agents).
 *   To draw: the app's Subagents is {subagents: heads with turns: [] until opened, workflows, price: (usage) => the usd
 *   of the head whose usage it is}, passed the same object to every renderTurns part (context.subagents). An Agent
 *   call's Turn carries sub (the subagent it started) and a Workflow call's result run, so the block stands at its
 *   call; a block opened fetches sessions.subagent and puts its turns, its whole task and its whole report in that head
 *   (turns, task, report), then draws the part again: the open block shows them whole (its "Task from …" and "Report").
 *   Folded, the block's third line for a subagent without a report ("Last said") comes from its turns: none until
 *   it is opened.
 *   Running: a subagent of a session still going (its file written within 15 minutes) that has not reported and wrote
 *   within 15 minutes; read again with the session as it grows (sub_bytes).
 * sessions.subagent {id, agent, cursor?: n, before?: n, limit?: 1..500 (default 100)} → {session_id, agent, cursor,
 *   task, report (whole: up to 2000 and 4000 characters, as the plugin sends them), from, to, total, turns: [Turn], next_cursor: n|null, before: n|null} (new 29.11.2026): a part of subagent agent's
 *   conversation, paged as sessions.turns pages the session's, but cut at limit inside a run of tool turns too (never
 *   between a call and its result; changed 29.11.2026: a subagent's conversation is mostly one such run, and came whole):
 *   the app puts the parts together in the head's turns and draws the subagent whole. cursor (of the answer) is the session's turn that
 *   started it (SubagentHead.cursor). Its turns are read by the same rules as the session's; its task and its lead's
 *   messages are user turns but never the person's prompts: no Turn here has prompt or message. -32002 for an unknown
 *   session, or a subagent (or a workflow run's id) it does not have.
 * sessions.turns {id, cursor?: n, before?: n, limit?: 1..500 (default 100)} → {session_id, from, to, total, turns:
 *   [Turn], next_cursor: n|null, before: n|null}. A part of a session's turns, never all of a long one at once (a
 *   session can have tens of thousands): turns from..to-1. With cursor (default 0), from it on; with before, the ones
 *   above it (not both). The viewer draws a run of tool turns as one block (each call with its result), so a part never
 *   cuts one: it starts where the run its first turn is in starts (from may be less than cursor) and goes on to the run's
 *   end, up to 400 turns past limit; it also ends early once its text passes 2 million characters. next_cursor, passed as
 *   cursor, is the part below; before, passed as before, the part above. To open at a search hit, cursor =
 *   excerpt.cursor, and the turn whose cursor it is holds the words. -32002 for an unknown id.
 * sessions.turns {id, kind: "prompt", cursor?: n, limit?: 1..500 (default 100)} → {session_id, total, turns: [Turn &
 *   {cursor, prompt: n}], next_cursor: n|null} (new 1.12.2026): the person's prompts alone, each whole (every line of
 *   it, as the Turn has it), with its place and its number (the n of sessions.get's prompts); not the messages other
 *   sessions sent. total: how many prompts the session has; those from cursor on (a turn's place, default 0), limit of
 *   them, fewer once their text passes 2 million characters (one at least); next_cursor, passed as cursor, the next
 *   ones. before is refused with kind.
 * sessions.find {id, query: text (1..200), cursor?: n, limit?: 1..500 (default 50)} → {session_id, total, items:
 *   [{cursor, in: "prompt"|"message"|"reply"|"call"|"output", offset, excerpt, mark: [start, end], rewound?: true}],
 *   next_cursor: n|null} (new 1.12.2026): the session's turns whose text holds query, in any case of any letters (as
 *   it is, not by words: "логин" finds "ЛОГИНА"), in order. A turn once, at its first match: cursor its place (open
 *   it: sessions.turns {id, cursor}), offset the match's place in its text, excerpt the text around it on one line (an
 *   ellipsis where it goes on) and mark where in excerpt the match is, to mark it. in, by who wrote the turn: the
 *   person's (prompt; a stop too), another speaker's message (another session's, a subagent's report, the app's, a
 *   scheduled task's), the agent's reply, its call (the tool and its input), what a tool gave back (a change's diff
 *   too). rewound: a turn of the version an edit in the Claude app went back on, which this session starts with (changed
 *   1.12.2026: such a prompt, and a stop, was "output", and so was a message of a speaker not a session). total: how many turns hold it; the items from cursor on, limit
 *   of them; next_cursor, passed as cursor, the next ones. The session's own turns, not its subagents'. From the index
 *   alone, no model. -32002 for an unknown id.
 * sessions.calls {id, failed?: true|false, cursor?: n, limit?: 1..500 (default 100)} → {session_id, calls, failed,
 *   items: [{cursor, tool, summary, failed, at, result_cursor: n|null, output_head: text|null, no_output?: true,
 *   rewound?: true}], next_cursor: n|null} (new 1.12.2026): the agent's calls of tools in order, each with its result
 *   as the viewer pairs them (lib/turns.mjs, pairCalls): within a run of tool turns (it ends at a turn that is not a
 *   tool's, or where rewound changes), a result names its call by id where the agent wrote one (Claude Code, Codex),
 *   so calls made at once get each its own result however they finished; a result without one answers the first call
 *   still waiting. calls and failed: how many there are, and how many failed (its result flagged tool_error), in the whole
 *   session. failed true: the failed ones alone. summary: what the call did on one line, up to 200 characters: a shell
 *   call's command as typed, another's file, pattern, address or task from its input, else its input; output_head: the
 *   first 300 characters of its result (an edit's: its diff), null with none; no_output: its result had nothing to
 *   read. cursor its turn, result_cursor its result's. The items from cursor on, limit of them; next_cursor, passed as
 *   cursor, the next ones. The session's own calls, not its subagents' (sessions.subagent). -32002 for an unknown id.
 * sessions.changes {id, limit?: 1..500 (default 100), offset?: 0..} → {session_id, total, changes: [{cursor, path,
 *   root?, dir?, op, additions, deletions, diff: text|null, truncated?: true, withheld?: sensitive|generated|limit,
 *   outside?: true, subagent?: id, sub_cursor?: n, by_command?: true, at}], next_offset: n|null} (new 1.12.2026): every
 *   change of a file the session made, in its order, each with its diff as the index keeps it: its own turns' (not
 *   those a continued session copied), its subagents' (cursor: the session's turn that started the subagent,
 *   sub_cursor its own turn: sessions.subagent), and what the git snapshots saw a command of the agent's write
 *   (by_command, path from its repository's root, dir that root; cursor the command's turn). outside: a file outside
 *   the session's folders, its path hidden ("…/notes.md"). diff null: none kept (withheld says why); truncated: a part
 *   of it, as the index kept it: at most 300 lines and 20,000 characters (lib/slim.mjs; changed 1.12.2026: "cut here at
 *   200,000", which no diff of the index reaches). An answer stops growing once its diffs pass 2
 *   million characters (one change at least): next_offset, passed as offset, the rest. -32002 for an unknown id.
 *
 * tasks.list {project?: key, limit?: 1..500 (default 100), offset?: 0..} → {tasks: [TaskItem & {recent:
 *   [SessionItem]}], total}: every task (of a project, or of all), the last active first, each with its three newest
 *   sessions.
 * tasks.get {id} → {task: TaskItem, sessions: [SessionItem], doubts: [Doubt]}: the task, all its sessions (newest first),
 *   and the doubts it is in: its own sessions that may belong to another task, and other tasks' sessions that may
 *   belong to this one. -32002 for an unknown id.
 * tasks.doubts {project?: key, limit?, offset?} → {doubts: [Doubt], total}: the sessions the grouping left to the person,
 *   newest first. One answered goes from the list (tasks.decide), and is back when the answer is taken back
 *   (tasks.withdraw).
 *
 * index.status {} → {enabled, built, sessions, tasks, doubts, agents: [{agent, agent_name, sessions}], bytes, run:
 *   Run|null, index: IndexState|null (new 30.11.2026, under blame.edits; null with no index), waiting: Count|null,
 *   counting}. enabled: whether the agents' hooks keep the index up to date (`keepplain
 *   index on`); built: whether there is an index (none on a computer where nothing ran yet: sessions 0, the first
 *   index.run builds it); bytes, the index file with its journal; run, the last or running run (a run in progress is
 *   also told by notifications from this call on); waiting, the last index.count's answer, null until one came or once
 *   a run ended since (ask again); counting, whether one goes on. Answers at once, index or not.
 *   newer (new 30.11.2026): {store, schema, reads} | null, a store a newer version of KeepPlain wrote (-32008): built
 *   false and no counts then for local.db; show "This index was written by a newer version of KeepPlain: update the
 *   app" and no run button (index.run answers -32008).
 *   upgrade (new 28.11.2026): {from, to, at, sessions_before} | null. An update of the program that changes the index's
 *   schema empties it at the first open (an agent's hook, this server, the agents' `keepplain mcp`): from, the schema it
 *   had; to, this one; at, when it was emptied; sessions_before, how many sessions it held. Whoever opened it starts the
 *   run that reads everything again (a hook in the background, this server as index.run does, the oldest first); that
 *   run is Run.upgrade and is followed by index.progress and index.finished as any other. Until it ends, all of it read,
 *   upgrade stays: show "The index is being rebuilt after an update: run.done of run.total" (a session list then holds
 *   only what is read so far), however the run is going. A run stopped half way is started again by the next opening or
 *   index.status (it goes on where it stopped). With no run going yet (the first moments after this server started it,
 *   run is still the hook's) show the same, without a number.
 * index.count {} → {started}: counts what waits (Count), in a process of its own: it lists every agent's folders, which
 *   takes seconds (2-3 s for 2000 sessions). The answer is index.counted. false when a count goes on already.
 * index.run {rebuild?: boolean} → {started, run: Run}: starts an index run, in a process of its own as the agents' hooks
 *   start theirs, and answers at once (run.status starting); index.progress and index.finished follow. Started from the
 *   app it outlives it: closing the app does not stop it, and the next server finds it in index.status. Only one run
 *   goes at a time: with one going, started is false and run is that one (its progress is followed from then on).
 *   rebuild: the index emptied, in place, and every session read again (the agents' links to tasks and the person's
 *   answers stay); it reads as an empty index that fills up while it goes. The first build reads the oldest first (the
 *   grouping needs a conversation's earlier part before its continuation), a later one the newest first.
 *   A run that could not be started is -32603 with why (data {why: "not_started"}; changed 1.12.2026: it answered
 *   started true and run null, and nothing followed). On Windows it is started through Windows PowerShell where Windows
 *   keeps it (lib/detached.mjs), whatever PATH says.
 *
 * Decisions of the index (the person's; refused with -32001 in an agent's environment, as the memory's):
 * tasks.decide {session: id, task: id, same: boolean} → {session: SessionItem, task: TaskItem|null, regrouped}. The
 *   person's answer to a Doubt: same true, the session is part of task (the candidate's id), and goes into it; false,
 *   it is not, and is not asked about that task again. The answer is kept in the memory's file (memory.db, task_choices),
 *   not the index, so a rebuild keeps it, and the grouping is made again at once: session and task are as they are now
 *   (regrouped false: an index run was writing; the grouping at its end applies the answer). Answering again about the
 *   same task replaces the answer with the other one; to undo it, tasks.withdraw. -32002 for an unknown session; -32004
 *   why not_asked: the session is not asked about that task, and was never answered about it (data.session, as it is
 *   now).
 * tasks.withdraw {session: id, task: id} → {session: SessionItem, task: TaskItem|null, regrouped}, as tasks.decide. The
 *   person takes back their answer about that task: it is removed from memory.db, so the grouping, made again at once
 *   (regrouped false as above), and every rebuild after are as if they had never answered; a doubt the scores leave is
 *   in tasks.doubts again. No history of answers is kept: task_choices holds the last answer only. -32002 for an
 *   unknown session; -32004 why not_answered: there is no answer about that task to take back (none, or one about
 *   another task; data.session, as it is now).
 * index.enable {on: boolean} → {enabled}. Whether the agents' hooks keep the index up to date (`keepplain index on|off`).
 *   Written at once; the agents' KeepPlain server (their MCP: the program's own with the index on, the site's with it
 *   off) follows in a process of its own, since it runs the agents' own programs (seconds): index.refreshed after.
 *
 * ── Storage: the space KeepPlain takes, clearing, the keeping time ───────────────────────────────────────────────────
 * KeepPlain's folder (~/.keepplain) holds five parts. Only KeepPlain's copies are ever removed here: the agents' own
 * session files are read, never written or removed, and the memory is never cleared.
 *   index      local.db: the sessions as KeepPlain read them. "Clear" empties it; the next index.run reads back every
 *              session its agent still keeps. A session whose file its agent removed since (gone: Claude Code removes its
 *              sessions after 30 days unless told otherwise) is in the index alone and does not come back. The agents'
 *              links to tasks stay, and the person's answers on doubtful tasks are in the memory.
 *   memory     memory.db: the records, their history and quotes, the answers on doubtful tasks. Never cleared here.
 *   snapshots  the state of the working tree at each turn of a session (kept 14 days), what /keepplain:build shows as
 *              changed per turn. Cleared, it does not come back; a session running now starts its snapshots again.
 *   readers    the sessions of the agents read through a reader (Copilot, Gemini CLI, OpenCode, ...), as KeepPlain wrote
 *              them out. Cleared, each is written again from the agent's own store when its session is next listed (an
 *              index run, a session's start), as long as the agent keeps it; the index keeps what it read either way.
 *   other      the program itself (bin, plugin), settings and sign-in, logs, small files of the hooks. Not cleared.
 * PartAgents: [{agent, agent_name, sessions, files?, bytes}]; PartProjects: [{project: IndexProject|null, sessions,
 *   files?, bytes}] (project null: sessions in no project). The biggest first.
 *
 * storage.usage {} → {home, total, parts: {index, memory, snapshots, readers, worktree, other}, at, ms}: bytes on disk, by part.
 *   index: {bytes (the file with its journal), sessions, gone (sessions whose agent's file is no longer on this computer:
 *   what a clear loses for good), attributed, shared, agents: PartAgents, projects: PartProjects}. A session's bytes are
 *   its turns as kept (compressed) and its lines' ids: attributed in all; shared, the rest of the file (the words for
 *   search, the grouping, free pages), which is not any one session's.
 *   memory: {bytes, records}.
 *   worktree (new 29.11.2026): {bytes, sessions, intervals, cleared, restorable, snapshotted}: what the git snapshots saw change
 *   between sessions' turns (tree.db), kept for good beside the index: it lives on after the snapshots go (14 days) and
 *   through every rebuild and clear of the index, and is what Blame's lines by an agent's command or by hand come from,
 *   and (new 30.11.2026) what a send to the site puts of the working tree's changes into a session (local/tree-lines.mjs),
 *   so one sent after its snapshots went still has them. Its own line on the Storage screen. A clear of it holds
 *   (changed 30.11.2026, it was undone by the next reading): a session cleared stays cleared through every reading of the
 *   index (a run, a rebuild, a new schema) and every send; Blame says snapshots "cleared" for what it saw up to the
 *   clear, and a session sent goes without those changes of its working tree. What its snapshots see after the clear (it
 *   went on) is kept as any. The snapshots themselves are not touched by it: they stay in the person's repository's
 *   folder for 14 days, so storage.restore can bring what they saw back, and only it. cleared: the sessions cleared;
 *   restorable: of those, the ones whose snapshots are still there (the button's count). snapshotted (new 2.12.2026):
 *   of the sessions not cleared (sessions), the ones whose snapshots are there now, by the same test: how many Bring back
 *   would return if the part were cleared now (the rest would not come back). The keeping time takes a session's part
 *   with it.
 *   snapshots, readers: {bytes, files, sessions, agents: PartAgents, projects: PartProjects, not_indexed: {sessions,
 *   files, bytes}}: each file is its session's (by its name); agent and project as the index has that session. A
 *   reader's files are by agent always (their folder says), a snapshot's only when its session is in the index; what the
 *   index does not have is in not_indexed, by no project.
 *   other: {bytes, items: [{name, bytes, files}]}, the folder's other entries.
 *   It lists the folder and asks the index; on 2000 sessions (a 350 MB index) it answers in about 120 ms, so it is a
 *   read like the others, no notification.
 * storage.keep {} → {days: null | 30 | 90 | 365, choices: [{days, sessions, bytes}], pruning}. How long the index keeps
 *   a session: days null (the default), every session; otherwise a session whose file last changed more than that many
 *   days ago goes from the index, and is not read into it again until its agent writes to it again (or the time is
 *   changed). choices: what each choice would take out of the index now (sessions, and the bytes of their turns), for
 *   the person to see before choosing. Only the index is kept by this time, and with a session the worktree part's facts of
 *   it go too: the memory's records and their quotes stay, and so do the agents' files. pruning: the time is being
 *   applied now (storage.pruned follows).
 *
 * Decisions of the storage (the person's; refused with -32001 in an agent's environment):
 * storage.clear {parts: ["index" | "snapshots" | "readers" | "worktree"]} → {cleared: [{part, bytes, files, failed}], usage}. Removes
 *   those parts of KeepPlain's copies (above: what comes back and what does not), and answers with storage.usage as it
 *   is after. bytes: what it gave back (the index is emptied in place and made small: other programs hold it open);
 *   failed: files that could not be removed (held open by a session writing them now). "worktree" alone empties
 *   tree.db of what the snapshots saw and keeps which sessions had snapshots and when they were cleared
 *   (usage.parts.worktree.cleared); it holds until storage.restore (above). With "index" too (everything), tree.db goes
 *   whole. The one answer here that takes
 *   seconds (3.5 s for a 480 MB index): show the person it is going on. "memory", or anything else, is
 *   refused (-32602). The index is not cleared while an index run holds it: -32004 why indexing. Show storage.usage first:
 *   index.gone is what a clear of the index loses for good.
 * storage.restore {parts: ["worktree"]} (new 30.11.2026) → {restored: [{part: "worktree", sessions, gone, intervals,
 *   run: {pid, error?}|null, ms}], usage}. Brings back what the git snapshots saw of the cleared sessions whose
 *   snapshots are still there (14 days): their facts written again from the snapshots and their mark taken away.
 *   sessions: how many came back; gone: cleared, their snapshots gone, not to be brought back (they stay cleared);
 *   intervals: the stretches written. The index reads those sessions again in a run of its own started at once (run;
 *   index.progress and index.finished follow): Blame's answers by a command or by hand come back as it reads them (about
 *   half a second a session). run.error (new 1.12.2026), with pid null: why that run could not be started. -32004 why indexing while an index run holds the index; -32602 for any other part.
 * storage.keep {days: null | 30 | 90 | 365} → as storage.keep {}. Sets the keeping time. A shorter one is applied at
 *   once, in a process of its own (`keepplain index prune`; storage.pruned when it is done), or by the run this server
 *   has on its way (storage.pruned {by_run} after it), and again at every index run and every start of this server.
 * stats.prices {online: boolean} → as stats.prices {}. Whether the program may ask the site for its price table at all
 *   (on by default). Off, it never asks: the costs are at the table last got (from "saved") or the program's own.
 *
 * ── Statistics: tokens and cost ─────────────────────────────────────────────────────────────────────────────────────
 * The tokens are counted as the site counts a session's (lib/usage.mjs, from the site's sessionUsage.ts): read from the
 * session's file when it is indexed, per model and per quarter hour they were spent in (since schema 24; per hour before). Of each model call: input (what was not
 * read from the cache), cache_write (put in the cache), cache_read (read from it), output. Codex counts its input with the
 * cached part in it; here it is apart, as for the others. A session continued from another counts only its own part.
 * A Claude Code session's subagents (the Agent tool, workflows: transcripts of their own beside its file) spent tokens
 * too: they are the session's, in the hours they ran (since 28.11.2026; before, they were nowhere: on the owner's machine
 * some 7.6 billion tokens, about 17 % of the cost). A continuation that copied the earlier session's subagent
 * transcripts does not count them again. A Codex subagent (the guardian) is a session of its own, with its own tokens,
 * none of them in its parent's.
 * Cursor's files carry no counts (without_tokens says how many sessions gave none). Of the cache written, Claude Code
 * says which part is for five minutes and which for an hour (cache_write_5m, cache_write_1h; the rest has no known
 * lifetime: Codex, Pi, Hermes). A call whose whole prompt (input, cache read and written) is over the model's long-context
 * threshold is counted apart (long_tokens: those calls' tokens, a part of the four, and only those paid at the upper
 * prices: of models whose entry in the table has a long tier now; calls told apart by a threshold the table no longer
 * has are at the lower prices, not in long_tokens, and wait to be counted again: recount_waiting).
 * The cost is at list prices, by the site's rule (lib/usage.mjs, usageCost; its header is the contract): five minutes and
 * an hour of cache each at its own price, a write of no known lifetime at five minutes' (note cache_ttl_unknown), a call
 * past the threshold all at the upper prices, its output too. The table is the site's (pricing.mjs: from the site, else
 * the one last got from it, else the program's own; prices says which). A model not in it has no price: its tokens are
 * counted, its cost is not (usd null, its tokens in unpriced), never guessed.
 * Spend: {input, cache_write, cache_read, output, tokens (the four's sum), cache_write_5m, cache_write_1h, long_tokens,
 *   usd: dollars of the priced tokens | null when none is priced, unpriced: the tokens of models without a price, notes:
 *   [what the figure could not know]}. usd with unpriced > 0 is a part of the cost. notes, as the site has them:
 *   cache_ttl_unknown (cache written with no lifetime given, priced at five minutes, where an hour costs more),
 *   long_context_unknown (the model has a threshold, the counts do not say which calls passed it: Hermes's totals; all at
 *   the lower prices; also a session counted before its model had a threshold, until it is counted again),
 *   long_threshold_changed (counted at another threshold than the table's now: priced by the split as counted, until it
 *   is counted again, or for good when its file is gone); new 1.12.2026 (schema 24: the index keeps the calls of fast
 *   mode apart, and whether the agent said the speed): fast_unknown (the model has a fast price, its agent did not say
 *   which calls ran fast: all at the normal price), fast_price_unknown (calls in fast mode of a model the table has no
 *   fast price for: at the normal price), priced_by_family (the model took another model's entry, its family's price:
 *   gpt-5.1-codex-mini as gpt-5-1 before the table had its own). A call in fast mode is at the fast price, its cache at
 *   the normal cache's share of the input, across its whole context (never long). A session counted at another threshold than the table has now,
 *   its file still there, is counted again at the next run of everything (index.run; Run.recounted), not by the agents'
 *   hooks: a threshold of a common model can mean hundreds of sessions and minutes of work (752 sessions, 155 s here).
 * PriceSource: {from: "site" (the site answered the last time it was asked) | "saved" (the table it last sent: it did not
 *   answer since, or asking is off, or the table is from another address than the one this server asks) | "built_in"
 *   (the program's own: it was never reached), version (the table's, an ISO time), site: the address it came from | null,
 *   fetched_at: when that table came | null, checked_at: when the site last said it is current | null, failed_at: when
 *   asking it last failed, since then | null, failed: that failure, {at, site: the address asked, error: what went wrong,
 *   a sentence ("Unable to connect…", "the site answered 503", "no answer in 10 s", "the answer is not a price table")} |
 *   null, online: whether asking is on}. A server pointed at another address than the one asked last asks it at its
 *   start, without waiting out the hour.
 *
 * stats.usage {since?: time, until?: time, project?: key, agent?: agent | [agent], model?: model | [model], tz?: zone} →
 *   {period: {since, until, tz}, total: Spend, sessions (how many spent tokens in it), days: [{date: "YYYY-MM-DD"} &
 *   Spend] (oldest first, days with none left out), projects: [{project: IndexProject|null} & Spend], models: [{model,
 *   name, price_key, price_entry, price: Price|null} & Spend], agents: [{agent, agent_name} & Spend], without_tokens:
 *   {sessions, agents: [{agent, agent_name, sessions}]}, prices: PriceSource, recount_waiting, ms}. total and each of
 *   models also have subagents: {tokens, usd}, the part of them Claude Code's subagents spent (in tokens and in usd: 0
 *   with none, null when none of it is priced), to say "of which subagents" (new 28.11.2026). Price: the model's entry in the table, dollars per
 *   million tokens: {input, output, cache_read, cache_write_5m, cache_write_1h, long: null | {above (tokens of prompt),
 *   input, output, cache_read, cache_write_5m, cache_write_1h}}, null where the provider sells no such price (a missing
 *   cache price is the input's, a missing hour the five minutes', a missing long one the lower one's); price_key, the
 *   model as the table names it ("claude-opus-5-5"); price_entry, the key of the entry it is priced by (the longest key
 *   price_key starts with), null with no price. by_family (new 1.12.2026, lib/usage.mjs byFamily): the model is priced
 *   as its family ("claude-opus-4-8" by "claude-opus-4"), which the screen should say ("priced as Opus 4"); a model's
 *   own key without its date is no family (price_entry other than price_key does not say it, by_family does). recount_waiting: the
 *   sessions of the whole index (not only the period) counted at another threshold than the table's (not those of a
 *   model whose entry has no threshold now: all of it is at the lower prices, the cost is right), which the next run
 *   of everything counts again; their cost has the notes meanwhile. Shown after a restart too: it is read from the index
 *   and the table, not kept from a notification. Everything the screen shows for a period, at once: the
 *   lists by the most tokens first. since and until (an ISO time or ms, until excluded) take the quarter hours that
 *   start in them; without them, everything the index has. A date alone ("2026-11-01") is that day's start in tz (since 28.11.2026;
 *   it was UTC's midnight). project, agent and model narrow every list (model as models[].model
 *   gives it: the id the agent wrote). tz, the time zone the days are the person's days in (default this computer's): an
 *   quarter hour belongs to the day it starts in, so a day of any time zone is whole (by the hour, before schema 24, up
 *   to 45 minutes went to the day beside it in a zone like +5:45). name: the model as people say it ("Opus 5.5"). without_tokens: the sessions of
 *   the period (by their last activity) with no counts at all (not given with model). -32005 without an index.
 *   Changed on 28.11.2026: usd is by the rule above (it was cache writes as input, one price a model), price is the whole
 *   entry (it was {input, cache_read, output}, the same keys still there), and cache_write_5m, cache_write_1h,
 *   long_tokens, notes, price_key, price_entry, prices (with failed) and recount_waiting are new; nothing was taken away.
 *   Also (new 1.12.2026) kinds: [{kind, tokens, usd}], the period's spend by kind of token, always these six in this
 *   order: input, cache_write_5m, cache_write_1h, cache_write_unknown (the cache written for a time the agent did not
 *   say: priced as five minutes', with the note cache_ttl_unknown where the hour costs more), cache_read, output. Priced
 *   by the same table and rules as total (the long-context part of each kind at its upper price), so their tokens add
 *   up to total.tokens and their usd to total.usd (to a millionth of a dollar); a model with no price gives its tokens
 *   and no cost (usd null: none of the kind's tokens priced; 0: no tokens of it). And days[].sessions: how many
 *   sessions spent tokens in that day (one with calls on two days counts on both).
 * stats.prices {} → {prices: PriceSource, online, url: what is asked | null, asking}. Where the price table is from. The
 *   site is asked (GET <site>/api/v1/pricing) by this server only: shortly after its start and every three hours while it
 *   runs, never more than once an hour, in the background (nothing waits for it); the index runs and the agents' hooks
 *   never ask it. The request carries Accept, User-Agent (keepplain/<version>), and If-None-Match / If-Modified-Since
 *   from the last answer: no token, no cookie, nothing of the person or the computer but the address it comes from.
 *   A failure leaves the table as it was (failed_at). The screen can say: "Prices: KeepPlain's table of <version>, checked
 *   <checked_at>", and offer the switch below.
 * stats.prices {refresh: true} → as stats.prices {}, asking: true: the site asked now, whatever the hour; stats.prices
 *   (the notification) says how it went. Not a decision.
 *
 * ── The daily usage report (only with the person's consent) ─────────────────────────────────────────────────────────
 * What it holds, how the site checks it and what it answers: lib/usage-report.mjs (the site's contract, synced); how it is
 * counted, kept and sent: lib/usage-metrics.mjs. Off until the person says yes: then nothing is counted, no file is
 * written, nothing is sent. The program sends, not the app: this server at its start and every hour, and, while the app
 * is closed, `keepplain usage send` the agents' hooks start in the background once a day it is due. A report is of a UTC
 * day that is over, sent after it; a day nothing was counted sends nothing; the last 7 days are sent when missed.
 * What the app counts (usage.count) is what only it sees: the screens shown and the actions taken in it, and that it
 * found the program older than it needs. The program counts the rest itself: the hooks' memory and rules given to each
 * agent and the hooks that failed, failed index runs, its own restarts (a server that ended unasked, started again),
 * keepplain blame (which the Blame screen runs).
 * For the app (the site's handover has the owner's texts): ask once after sign-in, both answers of equal weight, nothing
 * chosen before (usage.consent); Settings: a switch "Send daily usage reports" (usage.consent), "Show what is sent"
 * (usage.preview: each report as the JSON that goes, JSON.stringify(report, null, 2), with notes beside its keys, and
 * usage.sent, the last week's), "Turn off and delete what was sent" (usage.forget).
 * UsageStatus: {on, install|null, since|null, account|null, site, signed_in, sending, next_at|null, retry_at|null,
 *   blocked: {http, at}|null, forget_waiting, allowed: {screens, actions, faults}}: allowed (added 29.11.2026), what
 *   usage.count takes, from the contract (lib/usage-report.mjs), known before any refusal; install, the random id made at the yes (deleted at the no); account, the
 *   account it is of (another sign-in makes a new id); next_at, when the server tries again; retry_at, the site asked to
 *   wait (429); blocked, the site refused the token (401, 403: nothing goes until another sign-in); forget_waiting,
 *   installs whose reports the site could not be asked to delete yet (asked again at the next send).
 * Day: {day, status, at, report, result?, problems?, http?, error?}: what became of a day's report. status: sent
 *   (result: created, replaced, unchanged), rejected (the site refused it, problems; not sent again), invalid (it did
 *   not pass the contract's check here, problems; not sent), empty (nothing counted), waiting (sent again later: the day
 *   not over by the site's clock, a 429, a refused token), failed (no answer; again within the hour). report: the JSON
 *   as it went (or would have).
 * usage.status {} → UsageStatus.
 * usage.count {screen: id} | {action: id} | {fault: "program_outdated"} → {counted}. One a call. screen: a screen shown
 *   (welcome, home, memory, memory-record, sessions, session, tasks, task, search, stats, blame, limits, storage,
 *   settings); action: app_start, search, search_empty, session_open, memory_accept, memory_reject, task_answer,
 *   session_send, link_copy, site_open (UsageStatus.allowed.actions). The program counts the others itself, so the app
 *   never sends them (refused): blame (keepplain blame), and since 29.11.2026 what the person does through this
 *   server's methods, each counted once when it answers without an error: memory.add (memory_add), memory.edit
 *   (memory_edit), memory.archive (memory_archive), memory.restore (memory_restore), memory.unaccept (memory_unaccept),
 *   tasks.withdraw (task_withdraw), storage.clear (storage_clear), storage.keep (storage_keep), index.run (index_run, or
 *   index_rebuild with rebuild; only when it started a run). A value not in those lists is refused (-32602, data.allowed): the site refuses a whole
 *   day's report for one value it does not know, so a new screen goes to the site's contract first. counted false: the
 *   reports are off, nothing was counted (not an error).
 * usage.preview {} → {on, install, next: [{day, report, problems}], today: {day, report}, sent: [Day], notes}: what
 *   goes next, as it would go now (the days over and not sent; problems, what the site's check would say), today's so
 *   far, the last week's, and notes: a line for each key of a report (FIELD_NOTES), to show beside the JSON. With the
 *   reports off it is what a report would hold (install null), for the question before the yes; its app is the version
 *   the app gave serve.hello, kept in this process only until the yes (changed 29.11.2026: null before). Takes a few seconds the
 *   first time (the agents connected are asked of their commands; then kept 10 minutes).
 * usage.sent {} → {sent: [Day]}: the last week's, newest first.
 * Decisions (the person's; -32001 from an agent's environment):
 * usage.consent {on: boolean} → UsageStatus. on true: a new install id, counting starts; false: nothing more is counted
 *   or sent, the id and the counts not sent are deleted (what was sent stays shown in usage.sent). on true while not
 *   signed in (status.signed_in false): -32009 not_connected, nothing made. Signing out (keepplain logout) turns the
 *   reports off as false does, and a consent given under another account than the one signed in sends nothing and is
 *   turned off at the next send: the reports are an account's, never carried over to another one.
 * usage.forget {} → {deleted: n|null, asked, waiting, status: UsageStatus}: off as usage.consent {on: false}, the site
 *   asked to delete what this computer sent (POST /api/v1/usage/forget), and the kept reports deleted. asked false: the
 *   site could not be asked now (no network, signed out); it is asked again at the next send, and waiting says so.
 *
 * ── What became of the sessions sent ────────────────────────────────────────────────────────────────────────────────
 * The sessions' lists (SessionItem.sent) and sessions.get carry it; lib/build-state.mjs keeps the site's answer. Asked
 * only with this site's sign-in and when something was sent from this computer: at this server's start, every six
 * hours, a minute after a send this server notices, and on builds.refresh. The site down: what was got stays, with its
 * checked_at. 401/403: no more asking until another sign-in; 429: not before the site's retry_after.
 * BuildsStatus: {signed_in, sent (how many sessions this computer sent), checked_at|null, failed: {at, error, http?}|null,
 *   retry_at|null, blocked: {http, at}|null}.
 * builds.status {} → BuildsStatus.
 * builds.refresh {} → BuildsStatus & {asking}: the site asked now, when a sent session is on screen; at most once a
 *   minute (asking false: asked within the minute, or nothing to ask). Not waited for: builds.changed says how it went.
 *
 * ── Blame: the agent's edit behind each line of a file (new 29.11.2026; serve-blame.mjs) ────────────────────────────
 * The answer `keepplain blame <file> --json` gives (lib/blame.mjs), in two steps so the code shows at once: blame.file
 * waits for git blame alone (a fifth of a second on this computer, whatever the size); blame.edits for the rest of git
 * (the commits' times and trailers, the file's history: started with the first step) and the index (a third of a
 * second to half a second). The two answers together are the command's: commits[sha] of the first with the second's
 * fields, lines[i] of the first with the second's lines[i]. How a line is bound to an edit: scripts/local/blame-edits.mjs.
 * blame.file {file: absolute path, from?: n, to?: n} → {ticket, file (its path in the repository), root, rev: "HEAD",
 *   lines: [{n, commit: sha, text}], commits: {sha: Commit}, tracked?: false, ignored?: boolean}. tracked false (new
 *   30.11.2026): git does not track the file (new and not added yet, or, ignored true, one its .gitignore leaves out;
 *   or a repository with no commit yet): every line is not committed (the sha of forty zeros), put to the edits after
 *   the last commit as any such line, and it has no Earlier versions (blame.history gives the block as all new). It
 *   was -32603 before. from and to (together): only those lines, as git blame
 *   -L; a file of more than 10 000 lines needs them. Commit: {short, subject (null for the lines not committed: sha of
 *   forty zeros), author, author_time, committed_at: null, path (the file's name in that commit), agent_sessions: [],
 *   sessions: [], closed: [], none: "unknown" | "uncommitted", local: null} (committed_at, agent_sessions and the
 *   sessions come with blame.edits). -32006 the file cannot be blamed: data {why, file, lines?}; why: not_found (said
 *   first, also outside git: changed 30.11.2026), folder, binary (new 30.11.2026: a zero byte in its first 8000 bytes,
 *   as git tells it), not_git (not in a git repository), not_in_repository, too_long (lines: how many it has; ask for a
 *   part). -32602 for a path that is not absolute, from and to apart or reversed, more than 10 000 lines at a time
 *   (changed 30.11.2026: a part too), or from past the file's end (data {lines}: it was -32603); a part of more than
 *   10 000 lines whose to is past the end of a shorter file says "to is past the file's end" (data {lines}), not "too
 *   many" (changed 30.11.2026); within 10 000, to past the end gives the lines up to the end, as git does. file may be Git Bash's
 *   (/f/…, /cygdrive/f/…, /tmp/…) or this computer's own share (\\localhost\F$\…): taken as its Windows path. The usage report's actions.blame.
 * blame.edits {ticket} → {ticket, status: "ok", indexing: Run|null (an index run going on: sessions it has not read
 *   yet are missing from this answer; ask again once index.finished comes), index: IndexState, changed (new
 *   30.11.2026: true when the file changed on the disk since blame.file read it; this answer is of the ticket's lines,
 *   as shown: say so and offer blame.file again), project: key|null, commits: {sha: {committed_at, agent_sessions (its
 *   Agent-Session trailers), sessions: [CommitSession], closed: [], none, local: null, shown}}, lines: [LineEdit],
 *   edits: {key: Edit}, kept_since: ISO|null, summary: [{kind, lines}], sessions: [CommitSession & {key, lines, closed,
 *   local}]} (closed, local: booleans, the summary's own marks, unlike commits[sha].closed, a list: closed true for a
 *   teammate's private session, key its url; local true for a session of this computer the site does not have, key
 *   "local:<id>"; here local is always false, and closed true only for a session the site named: team blame below). The
 *   second step of the blame.file that gave ticket; a ticket is kept 10 minutes (the last eight), for blame.edits
 *   (asked again, the same answer: changed 30.11.2026, it was taken once) and blame.history: -32002 otherwise (ask
 *   blame.file again). -32005 without an index. kept_since: since when the index holds this
 *   project's sessions (its first session here, or the start of the keeping time, the later). summary and sessions
 *   count the lines by the edit behind each (kind: the edit's agent, none for a line no agent edit wrote, uncommitted
 *   for one not committed that none wrote either; sessions: those whose edits wrote lines, the most lines first), not
 *   by commit.
 *   Team blame (new 7.12.2026, lib/blame-team.mjs; the site's docs/team-blame-plan.md): team: {status, asked} says
 *   whether the site was asked about the commits no session here surely made (none, or only edits_before or path; site:
 *   its origin, when asked):
 *   status ok (asked: how many; 0 when none needed it), off (the person turned it off), not_signed_in, signed_out (the
 *   sign-in was not accepted), unsafe_site (not https), not_team (a repository of no team: nothing was sent), no_project,
 *   unreachable, rate_limited (the site asks to wait; no ask until then). Say something only for ok with asked,
 *   signed_out, unsafe_site, unreachable and rate_limited. commits[sha].team: [TeamSession] the person reads there,
 *   beside sessions (never in them: sessions are the index's, opened here); commits[sha].closed: [{agent, author, team,
 *   url, found_by}] a teammate's session they may only see. TeamSession: {id (the site's, not an agent session id:
 *   never open it here), remote: true, agent, agents, title, url (a page of the site, or null), own, found_by, at,
 *   author, mine (the person's own sent from another computer), session_ids? (mine only)}. A line no edit here wrote of
 *   such a commit: none team_session. In summary and sessions such a session counts with remote: true. All words
 *   from the site come without control characters; url is checked to be the site's own page: open it with the site's
 *   origin checked again, and show the words escaped.
 *   CommitSession: {id, agent, agents, title, url: null, own, found_by: commit (it made the commit) | agent_session (its
 *   trailer) | edits_before (a commit by hand, or one whose trailer names no session here: its agent edited the file
 *   after the commit before, within 7 days, up to this one; the site's ChangeSearch::editsBefore and its name, but every
 *   such session, the latest edit first, where the site gives the last one; changed 29.11.2026: an edit, never a change
 *   only the git snapshots saw, which Edit.found_by snapshots_before tells apart) | path, at, cursor (its last edit of the
 *   file then), request: {cursor, text}|null (the person's request before that edit), subagent?, basis?, before?,
 *   unconfirmed?}. none: null (sessions found), not_found, not_sent (a trailer names a session the index does not
 *   have), uncommitted, not_asked (beyond the 300 newest commits), not_read_yet (see IndexState).
 *   IndexState (new 30.11.2026): {complete, why, sessions, failed}. complete false while the index has not read this
 *   computer's sessions through: why new (made, its first run of everything not over), cleared (the app's "Clear the
 *   index", not read back), rebuild (a rebuild going on, or stopped before its end), upgrade (emptied by an update of
 *   the program), failed (sessions a run, any run, could not write wait to be read again), stopped (a run of
 *   everything did not get to its end: its process went, or its end could not be written; what it was to read is not
 *   known to be read); sessions, how many it holds now. A run of everything that read them all, none failing, makes it
 *   complete; a failed session also goes from the note once any run reads it (a hook's run, its own); stopped goes
 *   at the end of the next run of everything. failed:
 *   {sessions, disk_full, locked, other} | null, the sessions waiting and why (Run.failures), whatever why is: show
 *   "The disk is full: N sessions are not read. Free some space and read them" (index.run) for disk_full. Also in
 *   index.status (index) and index.finished (index). Meanwhile an edit found is still told, but no answer rests on none being found: a line that would be
 *   no_session, before_index, not_in_edits, uncommitted, by_hand or session_gone is not_read_yet (its hand kept, its
 *   snapshots and last left out), and so is a commit's none where no session was found: say the index has not read
 *   the sessions of that time yet, never "by hand" or "no session". shown: {agent, mark, text, more}, the command's
 *   gutter for the commit.
 *   LineEdit, in the order of the lines: {n, edit: key, match, hunk}, {n, edit: null, none: "by_hand" | "between_turns",
 *   hand: key, match, hunk} or {n, edit: null, none, snapshots?, last?}. match, how sure
 *   the binding is, the surest first:
 *     text: the edit's diff, laid over the file with its context, holds this line at this one place;
 *     neighbors: a blank line or a bracket between two lines the edit holds so, in the same commit;
 *     repeated: the edit wrote this text, but at several places alike (a "return null;"): one of them is this one,
 *       near where its hunk lies for sure (changed 29.11.2026: within the hunk's length of its lines at one place; a
 *       blank line or a bracket never so, only in a run with its neighbours or as neighbors); also (new 30.11.2026) a
 *       line the edit holds by a shorter run of its diff, its longest lying on a block like it that a later edit wrote
 *       over (that later edit holds those lines): the edit wrote it here or there, not checked;
 *     script (new 30.11.2026): a line no edit holds, whose text the first shell command of its scope's sessions in its
 *       time holds word for word, a command that writes the file by its text or names it and writes something (a Python
 *       heredoc that replaces a block, a script the session wrote and then ran: command.script): likely that command's,
 *       not checked (it may hold the text only to find it). Never a common text: three words of two letters or more at
 *       least ("return false;", "continue;" stay not_in_edits). edit is then an Edit with basis "command" and no hunks;
 *       say "written by a command of the agent's (not checked)" with its command;
 *     past_cut: the edit made the file (or wrote it over whole) and is the only such of the line's commit, but its
 *       diff is kept only in part and the line is past it: likely its, not checked (on this computer's index, eight
 *       lines in ten of a diff cut on purpose were the edit's; the others changed after it, none was another edit's).
 *       Changed 29.11.2026: never a change the git snapshots saw, whose maker is told only by the lines it holds (by
 *       hand only when nobody else was at work): a line past its cut is cut, or, in a commit no session made, no_session.
 *   hunk: which of edit.hunks holds it. An edit is an edit of the agent's (a call: Edit, Write, a patch, a subagent's)
 *   or, new 29.11.2026 (schema 21), what the plugin's git snapshots saw change between the session's turns (basis
 *   "snapshot"): a call's edit at the same place wins, and so does another session's edit at that time. Changed
 *   29.11.2026 (schema 22): a snapshot sees the whole working tree, which sessions of any folder write into (a sync run
 *   from another repository), so its change is this session's agent's only when a command of its (or a subagent's)
 *   there writes the file by its text (command.writes "writes"), or no other session of this computer was at work in
 *   the interval; when exactly one other session at work ran a command that writes the file by its text, the change
 *   is that session's (seen_in: the session whose snapshots saw it); otherwise who did it is not known. none, why no
 *   edit: by_hand (the snapshots saw it change between the agent's stop and the person's next prompt, and no session
 *   of this computer, of any folder, was at work then: hand is that change, an Edit with by "person"), between_turns
 *   (the same interval, others at work: by hand or by one of them), during_turns (the agent's own interval, no command
 *   of its writing the file, others at work: its agent or one of them); with both, hand is the change and its others:
 *   [{id, agent, title, names: "path" | "folder" | null}] the sessions at work then (names: their turns there name the
 *   file, or the working tree's folder), for "by hand, or one of: …".
 *   not_in_edits
 *   (the agents' edits and snapshots of its commit, or since the last commit, wrote other lines; snapshots: whether
 *   the sessions of its scope had snapshots at all: true, and none saw it change (changed outside every session's
 *   turns, or by a program); false, nothing to tell by, so never "by hand"; "cleared" (new 29.11.2026), they had,
 *   and what they saw the person cleared (storage.clear "worktree"), so whether they held the line is not known: not
 *   "no snapshots"), cut (an edit's diff is kept only in part: not checked; also, new 29.11.2026, a line of a commit
 *   no session made when an interval of the snapshots in its window has its diff cut: the file changed then, the line
 *   put to nobody, last that interval),
 *   withheld (the file may hold secrets: its edits' content is not kept), before_index (its commit is older than
 *   kept_since: KeepPlain held no sessions of the project when it was written), no_session (no session behind its
 *   commit, in the time the index holds), session_gone (its trailer names a session not on this computer),
 *   not_indexed_yet (its trailer names a session whose file is on this computer and the index has not read yet: during
 *   the first build, or before the next run), not_read_yet (the index has not read the sessions through: IndexState),
 *   not_asked,
 *   uncommitted (not committed, and no agent edit of the file since its last commit; snapshots as above, of the
 *   sessions of this working tree since that commit). last: {edit: key, wrote?: text}:
 *   with not_in_edits, the edit that wrote at this place and what it wrote there (the file has something else now:
 *   "the agent wrote = 3, the file has = 4"); with cut, the edit cut short.
 *   Edit: {key, session, agent, title, cursor (the session's turn of the edit; open the session there: sessions.turns
 *   {id, cursor}), subagent?: {id, name, cursor (its own turn: sessions.subagent)}, path (the name it had then), op,
 *   at, own, found_by (always one of these for an edit that holds a line; as its commit's CommitSession; edits_before also for an edit of another session in the commit's
 *   time, where its trailer's session wrote no such line: a session that committed what its side sessions wrote;
 *   snapshots_before (new 29.11.2026) for what the git snapshots saw change in an interval of a session's in that same
 *   time, not an edit (also for a commit no session is known to have made, sessions [], for a line put to another
 *   session's command, seen_in, which the commit does not name, and with by_hand,
 *   between_turns, during_turns): show it apart from edits_before, "found by what the snapshots saw", not "by an
 *   edit"; the site gives no such answer, its edits_before having no snapshots of that time to look in;
 *   after_last_commit for one not committed yet, by a session of this working tree), request: {cursor, text, at (when
 *   it was sent), from: person (prompt: its number among the person's) | session (message: its number; by: the sending
 *   session's name, by_id: its address (local_…), by_session: its id in the index; from the message's tag, else, for
 *   the first message of a session another one started, from that session: sessions.parent and its title; null where
 *   neither says) | null}|null (the request is one of 20 characters or more, as search takes it; null for the
 *   person's change of an interval longer than 30 minutes, changed 30.11.2026: when in it they made it is not known,
 *   and the prompt that ended it says nothing of why), then: {cursor,
 *   prompt, text, at}|null (the person's last
 *   prompt between the request and the edit, a short one: "go on"), prompts (how many the session has: "prompt 3 of
 *   6"), said: the agent's last words before the edit (after the request; up to 400 characters)|null, hunks: [{header
 *   ("@@ -12,6 +12,9 @@", null where the edit gave no line numbers: a subagent's, Cursor's), old_start, new_start
 *   (null then too), at (changed 29.11.2026: the file's line of the first of its added lines that is in the file now at
 *   one place only; a blank line or a bracket the diff writes at several places alike no longer says where it is),
 *   lines: ["+…", "-…", " …"], places: [n|null] (beside lines: for each added line, the file's line it is at now, at one
 *   place only; null for the others; mark the chosen lines by these) (lines and places null, with at null, for a hunk
 *   none of whose lines is in the file now at one place: the whole diff is the turn's text in sessions.turns)}], truncated? (the
 *   diff is cut at 300 lines or 20 000 characters), withheld?, before?: "unknown" (a file written over: only its new
 *   content), unconfirmed? (the tool's answer did not say it applied), basis?: "call" (read from the call, not from
 *   what the tool did) | "snapshot" (what the git snapshots saw) | "command" (new 30.11.2026, match script: a shell
 *   command of the agent's, no diff, hunks []; command: {cursor, text, command, writes: "writes" | "unknown", script:
 *   the turn that wrote the script it ran | null}), additions, deletions, lines (how many of the file's
 *   lines it holds now)}; and from the snapshots: by: agent | person, between: {from, to} (the two snapshots, ISO),
 *   command (agent): {cursor, subagent?: {id, cursor} (a subagent's: its own turn), text (the call, cut short),
 *   command (as it was typed, up to 2000 characters), writes: "writes" (its text writes the file: a redirection or tee
 *   into it, sed -i given it after the expression, a copy onto it, a formatter's write and not its check, a script that
 *   writes it by its path) | "names" (it names the file, and only reads it or says it in a text it writes elsewhere) |
 *   "unknown" (it names it otherwise: a script or program that may write it)}|null, the agent's shell call in the
 *   interval that names
 *   the file, one that writes it first (null: none named it); subagents: [{id, name}] the session's subagents at work
 *   in the interval (an edit of theirs that holds the line wins over the snapshot, as the session's own); seen_in?: the
 *   session whose snapshots saw a change put to another session's command; others (with between_turns, during_turns)
 *   as above. cursor is the agent's last turn in the interval (the command's, for another session's), or for the
 *   person's change the prompt it led to (request then is that prompt; said and then null). Its key names it for this
 *   answer only.
 * blame.history {ticket, from, to, limit?: 1..50 (default 10), before?: key} (new 30.11.2026) → {ticket, file, from, to,
 *   head: {from, to}|null, indexing: Run|null, index: IndexState (its lines and commits told as blame.edits tells
 *   them), versions: [Version], next: key|null}. Blame's Earlier versions: what the
 *   block of lines from..to of a blame.file's answer (its line numbers) was before, the newest version first. How it
 *   is worked out (scripts/lib/blame-history.mjs): the block mapped onto HEAD (git diff -U0 HEAD; head, where it is
 *   there, null when every line of it is new), then git log -L of that block, which follows the block through each
 *   change and the file through renames; each commit's hunk of the block is a version, and its added lines are put to
 *   their edits as a blame of that commit would put them (the same rules as blame.edits: an edit, a snapshot's
 *   change, by_hand, between_turns, during_turns, or why there is none). Within one commit, the edits of its scope that
 *   changed the place one after another (an edit, then one over it, committed together) are versions of their own, in
 *   the order of their turns: what git cannot know. Paged by commits: limit commits (the change not committed yet
 *   counts as one), a commit's steps never apart; next, the key to give as before for the next page, null at the end.
 *   The first page of a block: 0.42 s in the median, 0.47 s at worst (12 blocks of this computer's files with the
 *   longest past, up to 29 versions), two thirds of it git (git diff and one git log -L for the whole past, read once
 *   a ticket and block; the commits' times in one run); the same block again on that ticket, 0.11 s.
 *   Version: {key, kind: "uncommitted" | "commit" | "step", commit: null (uncommitted) | {sha, short, subject, author,
 *   author_time, path (the file's name then), from_path? (the name it had before, when this commit renamed it),
 *   committed_at, agent_sessions, sessions: [CommitSession], closed, none, local, shown, diff? (with a step: the whole
 *   commit's hunk, as below)}, step?: {n (1: the first of the commit's edits at this place), of, began_at (new 30.11.2026: the
 *   time the steps go by, a call's, or the start of the interval a snapshot's change was seen in; that edit's at is the
 *   interval's end and may come after the next step's: show the step's time as began_at, or the span to its at)}, edit? (with a step:
 *   the key of its edit, in edits), diff: {hunks: [{header (an edit's, null for git's), old_start, old_count,
 *   new_start, new_count (every hunk alike, a step's too, as git's: the file's lines then; a new file written whole
 *   0,0 and 1,n; null only for an edit that gave no line numbers: a subagent's, Cursor's), lines: [" kept" |
 *   "-removed" | "+added"], focus: {from, to} | null (changed 30.11.2026: which of its lines are at the block asked
 *   about, indices into lines, to show first and mark: git's hunk and the change not committed are the block alone,
 *   all of them; a step's edit's hunk may be far larger, its part is the lines it added that the commit's lines hold
 *   with the block's other lines the hunk shows beside them, or, a step another wrote over (lines []), the lines it
 *   added that the later step removed; with the lines removed right beside the part; null
 *   when none of what is kept of the hunk is there, past a cut)}], truncated?: true (an edit's diff kept only in
 *   part)} | null (why: "withheld", its content not kept), lines: [LineEdit & {text}] (the lines the version added,
 *   numbered as the file was then; a step's, those its edit holds, the newest with those no step holds), edits: {key:
 *   Edit} (those the lines name, and a step's edit)}. A version that only removed lines has lines []: its diff shows
 *   them. -32602 for from or to not lines of that blame, reversed, or a before not of this block; -32603 when git
 *   could not read the past; -32007 when the file changed on the disk since blame.file read it (changed 30.11.2026:
 *   the past was read from the file as it is now with the ticket's line numbers, two texts mixed): ask blame.file again.
 * changes.recent {project?: key, limit?: 1..200 (default 30)} → {files: [{path, project: Project, file: absolute
 *   path|null (on this computer: changed 30.11.2026, where its edits were made, the latest first, that has the file,
 *   else in the project's folder; a worktree's file in that worktree, not in its repository's main folder), at (the
 *   last edit), edits, by_command (how many of them the
 *   git snapshots saw, by a command of the agent's; one an edit shows too is counted once, as the edit), additions,
 *   deletions (their lines, summed over the edits), sessions: [{id, agent, agent_name, title, at}] (the five latest), more, agents,
 *   uncommitted: true|false|null (git status of the folder file is in; null when it is not here)}]}: the files agents
 *   edited, the latest first. A file is its repository's (changed 30.11.2026, schema 23): path from that repository's
 *   root, project that repository's, also when the session ran in a folder around it (a project of several
 *   repositories, a worktree under .claude/worktrees) or edited it from another folder. A file on this disk in no git
 *   repository (an agent's notes in a folder added to its session) is not listed (changed 30.11.2026: Blame answered
 *   "not in a git repository" on a click): sessions.files has it, repository false. -32602 for an unknown project.
 * sessions.files {id} → {session_id, files: [{path, op (its last edit's), ops, edits, additions, deletions, cursor
 *   (its last edit's turn), first_cursor, at, own, by_session (the session's agent edited it, not only its subagents),
 *   by_command (the git snapshots saw the agent change it by a command, no edit of its showing it), subagents: [{id,
 *   name}], file: absolute path|null, repository: true|false|null}]}: the files the session changed, in the order it
 *   first did; path from the root of the repository the file is in (changed 30.11.2026, as changes.recent), file where
 *   it was edited; repository (new 30.11.2026), whether that file is in a git repository (false: Blame cannot tell of
 *   it, show it without the way into Blame; null: not on this disk). Also (new 1.12.2026) outside: [{path, subagent?:
 *   id}], the files it changed outside its folders, their paths hidden ("…/notes.md"), from its turns and its
 *   subagents' (subagent: only a subagent changed it). files and outside together are the files the session changed:
 *   the head counts files.length + outside.length, from this one answer. sessions.get's stats.files counts the changes
 *   of the turns (outside ones too), so not what the git snapshots saw a command write: those are in files
 *   (by_command), and the two numbers differ by them.
 *   -32002 for an unknown id.
 *
 * ── Settings: the privacy check on a text, the site's rules (new 1.12.2026; serve-settings.mjs) ─────────────────────
 * Both read what is on this computer: nothing is written, nothing is asked of the site, no index is needed.
 * privacy.check {text: up to 200,000 characters} → {text, found: [{type, label, count, values, kept}], paths, words}:
 *   the text as the check a session gets leaves it (lib/privacy-settings.mjs, privacyScan: the person's words to hide
 *   from privacy.json, the user name, the values kept by --keep), for "Try it on a text" beside the list of words.
 *   found, by kind (type as [REDACTED:<type>] names it, label in words: "GitHub token"): count the places, values how
 *   many different ones, kept the places left as they are, as the person chose (kept.json); never a value. paths: home
 *   folders shortened to ~; words: how many words to hide there are. The text is not kept and does not leave the
 *   computer; `keepplain privacy check --stdin [--json]` is the same. -32602 for a text that is not one or is longer; a
 *   privacy.json that cannot be read answers -32603 with what is wrong in it (a session would not be sent either).
 * rules.status {} → {on, off_by: "computer"|"environment"|null, site, checked_at, repositories: [{root, stacks, owner,
 *   rules, sections: [{scope: personal|team, stack, label, rules}], team: {name, slug, applies}|null, off_on_site,
 *   checked_at}]}: the rules the site gave for the repositories of this computer, from what the last fetch of each kept
 *   (rules.json; the hourly fetch at a session's start, or `keepplain rules --refresh`), the latest check first.
 *   rules: how many the site has for that repository (each goes into the memory as a candidate; a session gets the
 *   accepted ones); sections: by stack and whose (only those with rules); team: the GitHub owner's team, applies
 *   false when the team gives its rules to no session; off_on_site: the person turned rules off for their account on
 *   the site (it gives none). checked_at: when the site was last asked, of the repository and of all. on: whether the
 *   site is asked on this computer (`keepplain rules on|off`, or KEEPPLAIN_RULES=0: off_by environment); off, a session
 *   asks the site nothing about rules, the check of a team's block in a repository included (changed 1.12.2026: that
 *   one went on): the block works as written, the person is not told when the team changes it. A repository
 *   not seen for 30 days is dropped from rules.json, and its entry with it. Of this site (the server's) only.
 *
 * ── Rules: the person's rules, written by hand and in step with the site (new 5.12.2026; serve-rules.mjs) ───────────
 * A rule is a record of the memory (kind procedure) and reaches sessions as records do: one for every session at each
 * session's start, a stack's with the prompt it matters for, in a repository on that stack. Nothing here changes that.
 * The person writes rules by hand whether or not they have an account. With sync on, the rules are also kept in step
 * with the site's Your rules (rules-sync.mjs: one pass sends what was written, edited and removed here and brings what
 * the site has). Sync on is no setting of its own: the person is signed in and "Get my rules from the site" is on
 * (rules.status's on). A rule written first and sync turned on later goes to the site at the next pass, once.
 * RuleView: {id (the record's: memory.get, memory.accept, memory.restore take it), version (the record's: what a
 *   decision names), stack: "*" (every session) | slug | null (a team's rule of a stack this computer no longer knows),
 *   label ("Everywhere", "Laravel"; null with stack null), symptom (what goes wrong), avoid (what to do instead), line
 *   (the text a session gets: "<symptom without its last dot> — <avoid>"), from: "you" (written here, or the person's
 *   own rule from the site) | "team", team: the team's name|null, origin: "hand" (written on this computer) | "site",
 *   status: "active" | "waiting" (a rule from the site not accepted on this computer yet: memory.accept {id, version}
 *   accepts it), editable (false for a team's rule: it changes by a proposal on the site), replaces: id|null (a waiting
 *   rule that is the site's new text of a rule in force here: accepted, it takes that one's place; removed, the text
 *   in force stays and is sent to the site over the new one), site: null (not on the site) | {id (the site's; null
 *   when the site refused a rule it never had), state: "synced" | "pending" (a change made here is not sent yet) |
 *   "refused" (the site did not take the text, or the stack is full there: the rule stays in force on this computer and
 *   is not sent again until it is edited), reason: the site's words for a refusal|null}}.
 * rules.list {} → {sync: {on, why: null | "not_signed_in" | "off", site: host, synced_at: ms|null (a number, not an ISO
 *   string: when the last pass went through), error: null | {kind: "offline" | "unauthorized" | "rate_limited" |
 *   "server", message}: how the last pass failed (null once one goes through, and while sync is off)}, rules:
 *   [RuleView], stacks: [{value, label}], limit}. Reads the memory, never the network. rules: every rule waiting or in
 *   force, the teams' too; removed ones are not listed; each stack's together, Everywhere first, in the order they were
 *   made. stacks: what a rule may be for, the first {"*", "Everywhere"}: the last list the site gave, else the
 *   program's own. limit: how many rules a stack may hold on the site (12 until it says).
 * rules.sync {} → as rules.list, after one pass with the site; with sync off it asks nothing and answers as rules.list.
 *   Never an error for the network or the site: sync.error says it. It waits for the site (each request up to 10 s; a
 *   failed one ends the pass), and the requests after it wait with it: call it without holding the screen.
 *
 * Decisions (the person's; -32001 in an agent's environment; written to the record's history with way "app"). With
 * sync on each one makes a pass at once, and answers when it is over; what could not be sent stays pending.
 * rules.add {stack: "*" | one of stacks, symptom, avoid} → {rule: RuleView}. In force at once. -32602 with data
 *   {fields: {stack | symptom | avoid: what is wrong}} (message: the first of them): symptom 3..200 characters, avoid
 *   3..240, each brought to one line, no link, no secret, nothing that talks to the agent; a stack not in the list; a
 *   rule with the same symptom on that stack (fields.symptom).
 * rules.edit {id, version, symptom, avoid} → {rule: RuleView}. The text gets the record's next version; a rule in force
 *   stays in force, a waiting one waits. -32003 when the record changed since; -32602 as rules.add; -32004 unchanged,
 *   team, not_rule, or the status of a record archived or replaced.
 * rules.remove {id, version} → {removed: true, id}. The record goes to the archive: memory.restore {id} is the undo.
 *   With sync on the rule is deleted on the site; restored after that, it is sent again as a new rule at the next pass
 *   (rules.sync). A waiting rule with replaces is only turned down (above). -32003, -32004 as rules.edit.
 *
 * ── Notifications ────────────────────────────────────────────────────────────────────────────────────────────────────
 * index.progress {run: Run}: a run going on did more, at most twice a second; listing, then running with done of total.
 * index.finished {run: Run, index: IndexState|null}: the run is over: done, failed, stopped, or busy. Its sessions, tasks
 *   and doubts are in the lists from now on (before that too, as they are read: the lists show what the index has at
 *   the moment). index (new 30.11.2026), read from the index itself, not from the run's state file: the sessions it
 *   could not write and why (failed), told even when that file was not written (a full disk); null when the index
 *   could not be opened.
 * index.counted {count: Count|null, error?}: index.count's answer.
 * index.refreshed {enabled, ok}: the agents' server follows the switch (ok false: the program that did it failed; the
 *   switch itself is set).
 * memory.changed {counts: Counts, at}: another program changed the memory (an agent proposed a record or asked to
 *   archive one, the person answered in an agent's chat or the terminal, an index run checked quotes or let candidates
 *   expire), at most once a second; counts are the whole memory's. The decisions taken through this server do not send
 *   it (their answers say what changed). Read again what is on screen.
 * storage.pruned {removed, keep_days, ms?, busy?, by_run?, error?}: the keeping time was applied (storage.keep, or this
 *   server's start): removed sessions went from the index. busy: an index run held the index; it applies the time itself
 *   at its end, and then a second storage.pruned comes with by_run true and removed, what that run took out (right after
 *   its index.finished). Set while a run this server started is on its way (starting or reading: index.run), the time
 *   is that run's to apply, and only the one storage.pruned {by_run: true, removed} comes, after its index.finished; a
 *   run that ends busy or failed did not apply it, and the time is then applied on its own (storage.pruned as above).
 *   Read storage.usage and the lists again then.
 * usage.sent {sent: [{day, status, result?, problems?, http?}], status: UsageStatus}: this server sent the reports due
 *   (or tried: the statuses say). Read usage.sent again if it is on screen.
 * builds.changed {sessions: [id], ...BuildsStatus, error?}: what the site says of the sessions sent changed (sessions:
 *   whose), or the app asked (builds.refresh), however it went. Read the lists again (SessionItem.sent).
 * stats.prices {prices: PriceSource, asked: {asked, status: 200 | 304 | "failed", changed, thresholds_changed, error?},
 *   thresholds_changed}: the site sent another price table, or prices.from changed (the site's now, or no longer), or
 *   prices.failed did (another address or reason failed; the same failure again an hour later is not news), or the app
 *   asked (stats.prices {refresh}, however it went).
 *   Read stats.usage again. thresholds_changed: a model's long-context threshold moved; the sessions counted at the old
 *   one are counted again at the next run of everything (index.run starts one; stats.usage's recount_waiting says how
 *   many wait, also once this notification is long gone).
 *
 * ── The bar against an agent deciding for the person ────────────────────────────────────────────────────────────────
 * An agent has a shell, and can start `keepplain serve --stdio` and send memory.accept as well as the app can. The
 * terminal's commands bar that by asking at the keyboard (memory-cli.mjs); a pipe has no keyboard. Here the bar is the
 * environment: every agent KeepPlain knows marks the commands it runs (lib/agent-env.mjs: CLAUDECODE, CODEX_THREAD_ID,
 * CURSOR_AGENT, PI_SESSION_ID, ANTIGRAVITY_CONVERSATION_ID, ...), and the app removes exactly those before it starts the
 * program. With any of them set, this process answers reads and refuses every decision (-32001). It stops an agent that
 * runs the command as it finds it. It does not stop one that clears the variables first, an agent that sets none of them
 * (the readers' agents are not known to), nor one that writes memory.db itself: a bar, not a boundary (the memory plan,
 * section 6). What is left after it is the history: every decision here is written with way "app", the app shows how
 * each record was confirmed, and an agent's decision through a cleaned environment is indistinguishable from the app's.
 *
 * Of the index's methods, two are the person's to take: the answer about a doubtful task (tasks.decide, and taking it
 * back, tasks.withdraw), which no
 * indexing can read back and which outlives every rebuild, and turning the index on or off (index.enable), which
 * changes what every agent's hooks do and which server its tools go to. Both are barred like the memory's decisions.
 * Searching and reading are not decisions. Neither is an index run, a rebuild or a count: they read the agents' files
 * and write only what can be built from them again (the agents' links to tasks and the person's answers stay), and an
 * agent's shell can run `keepplain index` the same, so a bar here would bar nothing.
 *
 * Of the storage's, both changes are the person's: storage.clear (the index's sessions whose agent's file is gone, the
 * snapshots: what it removes may not come back) and setting the keeping time (storage.keep with days: it takes sessions
 * out of the index for good, while it stays). Reading the space taken, the keeping time and the statistics are reads.
 * So is asking the site for its price table now (stats.prices {refresh}); whether the program goes to the network for it
 * at all is the person's (stats.prices {online}), as it is the local version's one request there with the cloud off.
 * The daily usage report goes to the site only with the person's consent, and giving it and taking it back
 * (usage.consent, usage.forget) are the person's decisions: an agent that switched them on would send what the person did
 * not agree to send. Counting (usage.count) and reading are not: they do nothing without the consent.
 * Writing, rewriting and removing a rule (rules.add, rules.edit, rules.remove) are the person's as the memory's
 * decisions are: a rule is a record in force. A pass with the site (rules.sync) is not: it sends what the person wrote
 * and brings the site's rules to wait for them, which the agents' hooks do every hour.
 */
import { existsSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { agentId } from '../lib/agent.mjs';
import { agentMarkers } from '../lib/agent-env.mjs';
import { detectStacks } from '../lib/stacks.mjs';
import { privacyScan } from '../lib/privacy-settings.mjs';
import { captureMainBranch, clearCheck, setPinned } from './memory-lifecycle.mjs';
import {
    archive, confirm, counts, declineArchive, defer, getMemory, inboxAll, KINDS, personAdd, projectOf, projects, reject, restore, setTriggers, shown, takeBack,
    triggersOf, unaccept, editRecord,
} from './memory-records.mjs';
import { chatConfirmOn, setChatConfirm } from './memory-settings.mjs';
import { memoryPath, openMemory } from './memory-store.mjs';
import { RpcError, WAY } from './rpc.mjs';
import { agentName, closeIndex, heldIndex, INDEX_METHODS, stopWatching } from './serve-index.mjs';
import { askPricesWhileServing, pruneAtStart, STORAGE_METHODS, stopAskingPrices } from './serve-storage.mjs';
import { BUILD_METHODS, buildsWhileServing, stopBuilds } from './serve-builds.mjs';
import { BLAME_METHODS } from './serve-blame.mjs';
import { rulesMethods } from './serve-rules.mjs';
import { SETTINGS_METHODS } from './serve-settings.mjs';
import { countMethod, noteApp, stopUsage, USAGE_METHODS, usageWhileServing } from './serve-usage.mjs';

export { RpcError, WAY };

export const PROTOCOL = 1;

const LIST_LIMIT = 200;
const STATUSES = ['candidate', 'active', 'superseded', 'archived'];
/** How often the memory's file is looked at for another process's change (memory.changed). */
const MEMORY_WATCH_MS = 1000;

/**
 * The agent an agent's client names ("claude_plugin", "codex-plugin", "cursor_plugin": what it passes the memory's tools),
 * as an agent id (claude-code, codex, ...); null for nothing.
 */
export function clientAgent(client) {
    const v = String(client ?? '').trim().toLowerCase().replace(/[-_]plugin$/, '').replace(/_/g, '-');
    if (!v) return null;

    return agentId(v) ?? v;
}

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const parse = (json) => {
    try {
        return json ? JSON.parse(json) : null;
    } catch {
        return null;
    }
};

/** A record as the app gets it (Record in the header), from a row of memories (shown); $project its Project or null. */
export function view(m, project = null) {
    if (!m) return null;

    return {
        id: m.id, status: m.status, kind: m.kind, scope: m.scope, project: m.scope === 'project' ? project : null, stack: m.stack ?? null,
        text: m.text, reason: m.reason ?? null, quote: m.quote ?? null, quote_state: m.quote_state ?? null, version: m.version,
        source: m.source, agent: m.agent ?? null, agent_name: m.agent ? agentName(clientAgent(m.agent)) : null, session_id: m.session ?? null, site_id: m.site_id ?? null,
        triggers: parse(m.triggers), replaces: m.replaces ?? null, superseded_by: m.superseded_by ?? null,
        check: m.check_flag ? { reason: m.check_reason } : null, pinned: Boolean(m.pinned), archive_reason: m.archive_reason ?? null,
        confirmed_by: m.confirmed_by ?? null, confirmed_version: m.confirmed_version ?? null,
        created_at: iso(m.created_at), updated_at: iso(m.updated_at), confirmed_at: iso(m.confirmed_at), edited_at: iso(m.edited_at),
    };
}

/** {agent, agent_name} of an agent id, or nulls. */
const named = (agent) => ({ agent: agent ?? null, agent_name: agent ? agentName(agent) : null });

/* ── Parameters ── */

const params = (p) => (p === undefined || p === null ? {} : p);
function id(p) {
    const n = p.id;
    if (!Number.isInteger(n) || n < 1) throw new RpcError(-32602, 'id is the number of a record: a whole number from 1.');
    return n;
}
function version(p, required = true) {
    if (p.version === undefined || p.version === null) {
        if (required) throw new RpcError(-32602, 'version is the version of the record the person was shown (Record.version): a decision names it.');
        return null;
    }
    if (!Number.isInteger(p.version) || p.version < 1) throw new RpcError(-32602, 'version is a whole number from 1 (Record.version).');
    return p.version;
}
/** params.triggers as a record's area (Record.triggers): undefined when left out, null for the whole project. */
function area(p, required = false) {
    if (p.triggers === undefined) {
        if (required) throw new RpcError(-32602, 'triggers is the area of the record: null for the whole project, or {label, keywords, paths} for a part of it.');
        return undefined;
    }
    if (p.triggers !== null && (typeof p.triggers !== 'object' || Array.isArray(p.triggers))) throw new RpcError(-32602, 'triggers is null (the whole project) or {label, keywords, paths} (a part of it).');
    const t = triggersOf(p.triggers, 'triggers');
    if (!t.ok) throw new RpcError(-32602, t.why);

    return t.value;
}
function text(p, name, max) {
    const v = p[name];
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string' || v.length > max) throw new RpcError(-32602, `${name} is a text of at most ${max} characters.`);
    return v;
}

/** The sentence for a decision a records function turned down ({why, record}), as the error it is answered with. */
function turnedDown(n, done, known) {
    const record = done.record ? view(done.record, done.record.scope === 'project' ? projectOf(known(), done.record.project) : null) : null;
    switch (done.why) {
        case 'missing': return new RpcError(-32002, `There is no record #${n}.`, { id: n });
        case 'stale':
        case 'changed': return new RpcError(-32003, `#${n} changed since it was shown (it is version ${record?.version} now): show it again and decide on what it says now.`, { record });
        case 'active': return new RpcError(-32004, `#${n} is in force already.`, { why: done.why, record });
        case 'candidate': return new RpcError(-32004, `#${n} is still waiting for a decision.`, { why: done.why, record });
        case 'archived': return new RpcError(-32004, `#${n} is in the archive.`, { why: done.why, record });
        case 'superseded': return new RpcError(-32004, `#${n} was replaced${record?.superseded_by ? ` by #${record.superseded_by}` : ''}.`, { why: done.why, record });
        case 'not_confirmed': return new RpcError(-32004, `#${n} was added, not confirmed, so there is no confirmation to take back: archive it instead.`, { why: done.why, record });
        case 'no_request': return new RpcError(-32004, `No agent asked to archive #${n}, or the request was declined already.`, { why: done.why, record });
        case 'not_flagged': return new RpcError(-32004, `#${n} has no "check" mark.`, { why: done.why, record });
        case 'not_site': return new RpcError(-32004, `#${n} is not a rule from the site.`, { why: done.why, record });
        case 'not_last': return new RpcError(-32004, `#${n} was changed after it was accepted, so the accept cannot be undone: take it back or archive it instead.`, { why: done.why, record });
        case 'unchanged': return new RpcError(-32004, `#${n} says that already.`, { why: done.why, record });
        case 'site': return new RpcError(-32004, `#${n} is a rule from the site: its area comes with it.`, { why: done.why, record });
        case 'team': return new RpcError(-32004, `#${n} is a team's rule: it changes by a proposal on the site.`, { why: done.why, record });
        case 'not_rule': return new RpcError(-32004, `#${n} is a record of the memory, not a rule: change it in Memory.`, { why: done.why, record });
        default: return new RpcError(-32004, `#${n} could not be changed (${done.why}).`, { why: done.why, record });
    }
}

/* ── Methods ── */

/**
 * The methods, by name: run(server, params) answers the result or throws an RpcError; decision: the person's, refused
 * in an agent's environment (the header). A new group (search, sessions, ...) is a new set of entries here.
 */
export const METHODS = {
    'serve.hello': {
        run: (s, p) => {
            // The app's own version, for the usage report's "app" (kept only with the person's consent).
            if (typeof p?.app === 'string') noteApp(s, p.app);

            return { server: 'keepplain', version: s.version, protocol: PROTOCOL, methods: Object.keys(METHODS), decisions: s.decisions() };
        },
    },

    'memory.inbox': {
        run: async (s) => {
            const db = await s.memory();
            const box = inboxAll(db);
            const item = (m) => ({
                ...view(m, m.project), replaces_record: m.replaces_record ? view(m.replaces_record, m.replaces_record.scope === 'project' ? m.project : null) : null,
                deferred_at: iso(m.deferred_at),
                ...(m.request ? { request: { at: iso(m.request.at), session_id: m.request.session ?? null, reason: m.request.note ?? null } } : {}),
            });
            // The agent that asked: as it named itself, or the agent of the session it asked in.
            const requests = [];
            for (const m of box.archive_requests) {
                const r = item(m);
                Object.assign(r.request, named(await s.agentOf(m.request.agent, m.request.session)));
                requests.push(r);
            }

            return {
                candidates: box.candidates.map(item),
                site: { count: box.site.length, records: box.site.map(item) },
                flagged: box.flagged.map(item),
                archive_requests: requests,
                counts: counts(db),
            };
        },
    },

    'memory.list': {
        run: async (s, p) => {
            const db = await s.memory();
            const statuses = p.status === undefined ? ['candidate', 'active'] : p.status === 'all' ? null : [p.status].flat();
            if (statuses && (!statuses.length || statuses.some((x) => !STATUSES.includes(x)))) throw new RpcError(-32602, `status is "all", or one or more of ${STATUSES.join(', ')}.`);
            const area = p.area ?? 'all';
            if (!['all', 'own'].includes(area)) throw new RpcError(-32602, 'area is "all" (the project, its stacks and everywhere) or "own" (the project\'s own records).');
            const limit = p.limit ?? LIST_LIMIT;
            const offset = p.offset ?? 0;
            if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RpcError(-32602, 'limit is a whole number from 1 to 1000.');
            if (!Number.isInteger(offset) || offset < 0) throw new RpcError(-32602, 'offset is a whole number from 0.');
            const where = [];
            const binds = [];
            if (statuses) {
                where.push(`status in (${statuses.map(() => '?').join(',')})`);
                binds.push(...statuses);
            }
            if (p.project !== undefined) {
                const project = s.project(db, p.project);
                const keys = project.keys.map(() => '?').join(',');
                if (area === 'own') {
                    where.push(`(scope = 'project' and project in (${keys}))`);
                    binds.push(...project.keys);
                } else {
                    const stacks = s.stacks(project);
                    where.push(`((scope = 'project' and project in (${keys}))${stacks.length ? ` or (scope = 'stack' and stack in (${stacks.map(() => '?').join(',')}))` : ''} or scope = 'everywhere')`);
                    binds.push(...project.keys, ...stacks);
                }
            }
            const sql = where.length ? `where ${where.join(' and ')}` : '';
            const total = db.query(`select count(*) as n from memories ${sql}`).get(...binds).n;
            const ids = db.query(`select id from memories ${sql} order by case status when 'candidate' then 0 when 'active' then 1 else 2 end, id desc limit ? offset ?`).all(...binds, limit, offset);
            const known = projects(db);

            return { records: ids.map(({ id: n }) => { const m = shown(db, n); return view(m, projectOf(known, m.project)); }), total };
        },
    },

    'memory.get': {
        run: async (s, p) => {
            const n = id(p);
            const db = await s.memory();
            const record = getMemory(db, n);
            if (record.error) throw new RpcError(-32002, `There is no record #${n}.`, { id: n });
            const m = shown(db, n);
            // Each step an agent took names the agent: as it named itself, else the one that proposed the record (the
            // step of its proposal), else the agent of the session the step was taken in, as the index knows it.
            for (const step of record.history) {
                const agent = step.by === 'agent' ? await s.agentOf(step.agent ?? (step.event === 'proposed' && step.session_id === m.session ? m.agent : null), step.session_id) : null;
                Object.assign(step, named(agent));
            }

            // When the person last rewrote the text (Record.edited_at), as memory.inbox and the decisions give it.
            return { ...record, edited_at: iso(m.edited_at), project: m.scope === 'project' ? projectOf(projects(db), m.project) : null };
        },
    },

    'memory.counts': {
        run: async (s, p) => {
            const db = await s.memory();
            if (p.project === undefined) return counts(db);
            const project = s.project(db, p.project);

            return counts(db, { keys: project.keys, stacks: s.stacks(project) });
        },
    },

    'memory.projects': {
        run: async (s) => {
            const db = await s.memory();

            return {
                projects: projects(db).map((project) => {
                    const stacks = s.stacks(project);
                    return { ...project, here: Boolean(project.root && existsSync(project.root)), stacks, counts: counts(db, { keys: project.keys, stacks }) };
                }),
            };
        },
    },

    'memory.settings': {
        // Reading is a read; turning it on or off is the person's (a decision).
        decision: (p) => p.chat !== undefined,
        run: (s, p) => {
            if (p.chat !== undefined) {
                if (typeof p.chat !== 'boolean') throw new RpcError(-32602, 'chat is true or false.');
                setChatConfirm(p.chat, s.home);
            }

            return { chat: chatConfirmOn(s.home) };
        },
    },

    'memory.accept': {
        decision: true,
        run: async (s, p) => {
            const n = id(p);
            const v = version(p);
            const triggers = area(p);
            const db = await s.memory({ write: true });
            const done = confirm(db, n, { way: WAY, version: v, triggers });
            if (!done.ok) throw turnedDown(n, done, () => projects(db));
            // The "check" mark's anchors are read in the record's own repository, when its folder is on this computer.
            const project = done.record.scope === 'project' ? projectOf(projects(db), done.record.project) : null;
            if (project?.root && existsSync(project.root)) captureMainBranch(db, n, project.root);

            return { record: s.record(db, n), superseded: done.superseded ?? null };
        },
    },

    'memory.triggers': {
        decision: true,
        run: async (s, p) => {
            const triggers = area(p, true);

            return s.decide(p, (db, n) => setTriggers(db, n, triggers, { way: WAY }));
        },
    },

    'memory.reject': {
        decision: true,
        run: async (s, p) => s.decide(p, (db, n) => reject(db, n, { way: WAY, version: version(p) })),
    },

    'memory.defer': {
        decision: true,
        run: async (s, p) => s.decide(p, (db, n) => defer(db, n, { way: WAY, version: version(p, false) })),
    },

    'memory.acceptSite': {
        decision: true,
        run: async (s, p) => {
            if (!Array.isArray(p.records) || !p.records.length) throw new RpcError(-32602, 'records is the list of the site\'s rules the app showed: [{id, version}].');
            const wanted = p.records.map((r) => ({ id: id(r ?? {}), version: version(r ?? {}) }));
            const db = await s.memory({ write: true });
            const accepted = [];
            const refused = [];
            for (const r of wanted) {
                const m = shown(db, r.id);
                const done = m && m.source !== 'site' ? { ok: false, why: 'not_site', record: m } : confirm(db, r.id, { way: WAY, version: r.version });
                if (done.ok) accepted.push(r.id);
                else {
                    const e = turnedDown(r.id, done, () => projects(db));
                    refused.push({ id: r.id, code: e.code, message: e.message });
                }
            }

            return { accepted, refused };
        },
    },

    'memory.takeBack': {
        decision: true,
        run: async (s, p) => {
            const n = id(p);
            const db = await s.memory({ write: true });
            const done = takeBack(db, n, { way: WAY });
            if (!done.ok) throw turnedDown(n, done, () => projects(db));

            return { record: s.record(db, n), restored: done.restored ?? null };
        },
    },

    'memory.unaccept': {
        decision: true,
        run: async (s, p) => {
            const n = id(p);
            const db = await s.memory({ write: true });
            const done = unaccept(db, n, { way: WAY });
            if (!done.ok) throw turnedDown(n, done, () => projects(db));

            return { record: s.record(db, n), restored: done.restored ?? null };
        },
    },

    'memory.edit': {
        decision: true,
        run: async (s, p) => {
            const n = id(p);
            const v = version(p);
            const words = text(p, 'text', 2000);
            if (!words?.trim()) throw new RpcError(-32602, 'text is the record\'s new text.');
            const db = await s.memory({ write: true });
            const done = editRecord(db, n, { text: words, version: v, way: WAY, newScan: s.newScan });
            if (!done.ok && done.why === 'invalid') throw new RpcError(-32602, done.message);
            if (!done.ok) throw turnedDown(n, done, () => projects(db));

            return { record: s.record(db, n) };
        },
    },

    'memory.archive': {
        decision: true,
        run: async (s, p) => {
            const reason = text(p, 'reason', 200)?.trim() || 'removed';

            return s.decide(p, (db, n) => archive(db, n, { way: WAY, reason, version: version(p, false) }));
        },
    },

    'memory.restore': {
        decision: true,
        run: async (s, p) => {
            const n = id(p);
            const db = await s.memory({ write: true });
            const done = restore(db, n, { way: WAY, version: version(p, false) });
            if (!done.ok) throw turnedDown(n, done, () => projects(db));

            return { record: s.record(db, n), superseded: done.superseded ?? null };
        },
    },

    'memory.declineArchive': {
        decision: true,
        run: async (s, p) => s.decide(p, (db, n) => declineArchive(db, n, { way: WAY })),
    },

    'memory.clearCheck': {
        decision: true,
        run: async (s, p) => s.decide(p, (db, n) => clearCheck(db, n, { way: WAY })),
    },

    'memory.pin': {
        decision: true,
        run: async (s, p) => {
            if (typeof p.pinned !== 'boolean') throw new RpcError(-32602, 'pinned is true (pin) or false (unpin).');

            return s.decide(p, (db, n) => setPinned(db, n, p.pinned, { way: WAY }));
        },
    },

    'memory.add': {
        decision: true,
        run: async (s, p) => {
            const scope = p.scope ?? 'project';
            if (!['project', 'stack', 'everywhere'].includes(scope)) throw new RpcError(-32602, 'scope is project, stack or everywhere.');
            if (!KINDS.includes(p.kind)) throw new RpcError(-32602, `kind is one of ${KINDS.join(', ')}.`);
            const args = { kind: p.kind, scope, text: text(p, 'text', 2000), reason: text(p, 'reason', 2000), quote: text(p, 'quote', 2000), stack: text(p, 'stack', 40) };
            const db = await s.memory({ write: true });
            let project = null;
            if (scope === 'project' && p.project === undefined) throw new RpcError(-32602, 'A record of a project needs project: the key of one of memory.projects.');
            if (scope === 'stack' && !args.stack) throw new RpcError(-32602, 'A record of a stack needs stack: a slug, as memory.projects lists the stacks of a project.');
            // A stack's record may name the project it was added from; it holds wherever the stack is.
            if (scope !== 'everywhere' && p.project !== undefined) project = s.project(db, p.project);
            const done = personAdd(db, args, { project, newScan: s.newScan, way: WAY });
            if (done.error) throw new RpcError(-32602, done.error);

            return { record: s.record(db, done.record.id) };
        },
    },

    // Search, sessions, tasks and the index: serve-index.mjs.
    ...INDEX_METHODS,

    // Storage and statistics: serve-storage.mjs.
    ...STORAGE_METHODS,

    // The daily usage report, with the person's consent: serve-usage.mjs.
    ...USAGE_METHODS,

    // What became of the sessions sent to the site: serve-builds.mjs.
    ...BUILD_METHODS,

    // Blame: the edit behind each line, and the files agents changed: serve-blame.mjs.
    ...BLAME_METHODS,

    // Settings: the privacy check tried on a text, and the rules the site gave: serve-settings.mjs.
    ...SETTINGS_METHODS,

    // The Rules section: the person's rules, by hand and in step with the site: serve-rules.mjs.
    ...rulesMethods({ id, version, turnedDown, projects }),
};

/**
 * The server: the stores it holds and how a request is answered. $home is KeepPlain's folder; $env the environment it was
 * started in (the bar against an agent's decisions, in the header; the processes it starts get it too); $newScan the
 * privacy scan of the person's settings; $notify(method, params) sends the app a notification (index runs, counts).
 */
export class Server {
    constructor({ home, version = '0', env = process.env, newScan = privacyScan, notify = () => {}, site = null } = {}) {
        this.home = home;
        this.version = version;
        // The KeepPlain site (lib/config.mjs, siteUrl), asked for nothing but its price table (pricing.mjs).
        this.site = site;
        this.askingPrices = null;
        this.pricesTimers = null;
        this.env = env;
        this.newScan = newScan;
        this.notify = notify;
        this.markers = agentMarkers(env);
        this.held = null;
        // The index (serve-index.mjs): the open store, the run watched, the count of what waits.
        this.index = null;
        this.watch = null;
        this.counting = null;
        this.lastCount = null;
        this.refreshing = null;
        // Storage (serve-storage.mjs): the keeping time applied in a process of its own.
        this.pruning = null;
    }

    decisions() {
        return this.markers.length
            ? { allowed: false, why: `This keepplain serve was started from an agent's environment (${this.markers.join(', ')}): decisions are the person's, taken in the KeepPlain app.`, variables: this.markers }
            : { allowed: true };
    }

    /**
     * The memory's store, open for as long as the server runs. Hooks, agents' servers and the terminal write it at the
     * same time; each function of memory-records.mjs is one short transaction, and WAL lets the reads go on beside them. A
     * store that is not there yet is read as empty and made by the first decision; one replaced on disk (a new file) is
     * noticed by its inode and opened again.
     */
    async memory({ write = false } = {}) {
        const file = memoryPath(this.home);
        const stat = statSync(file, { throwIfNoEntry: false });
        if (!stat && !write) {
            if (this.held?.ino !== 'empty') {
                this.held?.db.close();
                this.held = { db: await openMemory(':memory:'), ino: 'empty' };
            }
            return this.held.db;
        }
        if (stat && this.held && this.held.ino === stat.ino) return this.held.db;
        this.held?.db.close();
        this.held = null;
        const db = await openMemory(file);
        this.held = { db, ino: statSync(file).ino };

        return db;
    }

    /**
     * The agent (its id) of a step an agent took: the client it named itself ($client), else the agent of $session as the
     * index has it; null when neither says.
     */
    async agentOf(client, session) {
        const named = clientAgent(client);
        if (named || !session) return named;
        try {
            return (await heldIndex(this)).query('select agent from sessions where id = ?').get(session)?.agent ?? null;
        } catch {
            // no index yet
            return null;
        }
    }

    /** The Project a key names (any key it has had), or -32602 when the memory knows no such project. */
    project(db, key) {
        if (typeof key !== 'string' || !key) throw new RpcError(-32602, 'project is the key of a project, as memory.projects gives it.');
        const found = projects(db).find((p) => p.keys.includes(key));
        if (!found) throw new RpcError(-32602, `The memory knows no project "${key}".`);

        return found;
    }

    /** The stacks of a project's repository, when its folder is on this computer: its stack records are its sessions'. */
    stacks(project) {
        return project.root && existsSync(project.root) ? detectStacks(project.root) : [];
    }

    /** Record $n as the app gets it. */
    record(db, n) {
        const m = shown(db, n);

        return view(m, m?.scope === 'project' ? projectOf(projects(db), m.project) : null);
    }

    /** A decision on record params.id by $act(db, id), answered with {record}, or the error it was turned down with. */
    async decide(p, act) {
        const n = id(p);
        const db = await this.memory({ write: true });
        const done = act(db, n);
        if (!done.ok) throw turnedDown(n, done, () => projects(db));

        return { record: this.record(db, n) };
    }

    /** The answer to one message (an object parsed from a line), or null for a notification. */
    async handle(message) {
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            return { jsonrpc: '2.0', id: null, error: { code: -32600, message: Array.isArray(message) ? 'Batches are not taken: send one request a line.' : 'A request is a JSON object.' } };
        }
        const { id: rid, method } = message;
        if (rid === undefined || rid === null) return null;
        const answer = (body) => ({ jsonrpc: '2.0', id: rid, ...body });
        if (typeof method !== 'string') return answer({ error: { code: -32600, message: 'A request names its method.' } });
        const entry = Object.hasOwn(METHODS, method) ? METHODS[method] : null;
        if (!entry) return answer({ error: { code: -32601, message: `There is no method "${method}".` } });
        if (message.params !== undefined && message.params !== null && (typeof message.params !== 'object' || Array.isArray(message.params))) {
            return answer({ error: { code: -32600, message: 'params is an object.' } });
        }
        const p = params(message.params);
        try {
            const decision = typeof entry.decision === 'function' ? entry.decision(p) : Boolean(entry.decision);
            if (decision && this.markers.length) throw new RpcError(-32001, `${this.decisions().why} Nothing was changed.`, { variables: this.markers });

            const result = await entry.run(this, p);
            // What the person did through it, for the usage report (with their consent only): serve-usage.mjs.
            try {
                countMethod(this, method, p, result);
            } catch {
                // a count that fails never fails the answer
            }

            return answer({ result });
        } catch (e) {
            if (e instanceof RpcError) return answer({ error: { code: e.code, message: e.message, ...(e.data === undefined ? {} : { data: e.data }) } });
            // A store a newer version of KeepPlain wrote (store.mjs, NewerStore): its own code, for the app to say "update".
            if (e?.code === 'newer_store') return answer({ error: { code: -32008, message: e.message, data: { store: e.store, schema: e.schema, reads: e.reads } } });

            return answer({ error: { code: -32603, message: `KeepPlain could not answer: ${e?.message ?? e}` } });
        }
    }

    /**
     * Tells the app when another process changed the memory (memory.changed): an agent proposed or asked, the person
     * answered in the chat or the terminal, an index run checked quotes. The file is looked at every MEMORY_WATCH_MS;
     * this server's own decisions are on its own connection, which `pragma data_version` does not count.
     */
    watchMemory() {
        if (this.memoryWatch) return;
        const file = memoryPath(this.home);
        let last = null;
        const tick = async () => {
            try {
                if (!statSync(file, { throwIfNoEntry: false })) {
                    last = 'none';
                    return;
                }
                const db = await this.memory();
                const seen = `${this.held.ino}:${db.query('pragma data_version').get().data_version}`;
                if (last !== null && seen !== last) this.notify('memory.changed', { counts: counts(db), at: new Date().toISOString() });
                last = seen;
            } catch {
                // a memory being made or replaced: looked at again next time
            }
        };
        this.memoryWatch = setInterval(tick, MEMORY_WATCH_MS);
        this.memoryWatch.unref?.();
        tick();
    }

    close() {
        if (this.memoryWatch) clearInterval(this.memoryWatch);
        this.memoryWatch = null;
        stopAskingPrices(this);
        stopUsage(this);
        stopBuilds(this);
        this.held?.db.close();
        this.held = null;
        stopWatching(this);
        closeIndex(this);
    }
}

/** Serves on $input and $output until $input ends. */
export async function serve({ home, input = process.stdin, output = process.stdout, version = '0', env = process.env, site = null } = {}) {
    const send = (message) => output.write(`${JSON.stringify(message)}\n`);
    const server = new Server({ home, version, env, site, notify: (method, params) => send({ jsonrpc: '2.0', method, params }) });
    // The keeping time the person set is applied when the app starts (the owner's decision 7), as at every index run.
    pruneAtStart(server);
    server.watchMemory();
    // The site's price table, in the background (serve-storage.mjs): the program's one request to the network for it.
    askPricesWhileServing(server);
    // The daily usage report, with the person's consent, and what became of the sessions sent (both in the background).
    usageWhileServing(server);
    buildsWhileServing(server);
    try {
        for await (const line of createInterface({ input, crlfDelay: Infinity })) {
            if (!line.trim()) continue;
            let message;
            try {
                message = JSON.parse(line);
            } catch {
                send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'The line is not JSON: send one JSON-RPC request a line.' } });
                continue;
            }
            const reply = await server.handle(message);
            if (reply) send(reply);
        }
    } finally {
        server.close();
    }
}

/** `keepplain serve --stdio`, from scripts/keepplain.mjs. */
export async function main(args, { home, version = '0', Failure = Error, site = null } = {}) {
    if (!args.includes('--stdio')) throw new Failure('keepplain serve --stdio: the process the KeepPlain app reads its data through, JSON-RPC on stdin and stdout. The app starts it; it takes no other way to talk.');
    const { available } = await import('./store.mjs');
    const ready = await available();
    if (!ready.ok) throw new Failure(ready.why.replace('The local index needs', 'keepplain serve needs'));
    await serve({ home, version, site });
}
