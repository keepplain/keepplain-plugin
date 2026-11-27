/**
 * What an agent tells the commands it runs about itself: the variables Claude Code, Codex, Pi, Cursor and Antigravity
 * put into the environment of their shell. A person's own terminal and the KeepPlain app have none of them (the app
 * removes them before it starts the program: AGENT_VARIABLES in keepplain-desktop's src/main/cli.mjs, the same list with
 * ELECTRON_RUN_AS_NODE). Read by handoff (a window it opens is not the agent's session) and by `keepplain serve` (a
 * decision on the memory is not taken from an agent's shell). Only these names: a person's own settings such as
 * CODEX_HOME or CLAUDE_CODE_USE_BEDROCK say nothing about who runs the command.
 */
export const AGENT_VARIABLES = ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE', 'CURSOR_AGENT', 'CURSOR_TRACE_ID', 'CURSOR_TRANSCRIPT_PATH', 'ANTIGRAVITY_CONVERSATION_ID'];

/** The agents' variables set in $env, sorted: empty when no agent's shell started this process. */
export const agentMarkers = (env = process.env) => AGENT_VARIABLES.filter((name) => env[name] !== undefined && env[name] !== '').sort();
