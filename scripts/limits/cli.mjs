/**
 * `keepplain limits`: what a Claude plan's usage limits are made of, measured on this computer
 * (docs/limits-research-plan.md on the site). A module of its own: it imports nothing from the rest of the plugin.
 *
 *   limits install     recording on: the plugin's hooks module records in every session (the Claude app runs no status
 *                      line), and the status line records in the terminal (settings.json backed up, yours kept)
 *   limits record      the status line command: reads Claude Code's JSON on stdin, keeps a sample, prints a line;
 *                      with --sample=<json> the hooks module's sample, kept only while recording is on
 *   limits enabled     exit code 0 when recording is on (the hooks module asks once a session)
 *   limits status      what has been recorded
 *   limits fit         the report [--days <n>] [--step <percent>] [--json]
 *   limits uninstall   recording off and the status line you had before, back; the samples stay
 *   limits share       the fitted numbers to the person's KeepPlain account, once [--json]; `share on` once a day from
 *                      then on (a recorded sample starts it in the background), `share off` stops it
 *
 * Nothing goes over the network unless sharing was asked for, and then only `summary()`: the plan, the windows' fitted
 * numbers and their dates. Never a session, a token count of a session, a path or a model's answer. The keepplain file
 * gives the request (`hooks.send`); this module, run as a file of its own, cannot share.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { codexDir, codexFiles, codexPlan, readCodex } from './codex.mjs';
import { setPrices } from './prices.mjs';
import { limitsDir, readSamples, record } from './samples.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILES = ['cli.mjs', 'samples.mjs', 'tokens.mjs', 'prices.mjs', 'fit.mjs', 'codex.mjs'];

/** The agents measured: Claude Code from its own samples, Codex from its rollouts (codex.mjs). */
export const AGENTS = ['claude', 'codex'];
/** How far back Codex's own history is read by default: four weekly windows. */
const CODEX_DAYS = 28;

/** Codex's samples, token rows and plan from its rollouts of the last `days`. */
export function codexData({ days = CODEX_DAYS, dir = codexDir(), now = Date.now() } = {}) {
    const since = now - days * 864e5;

    return readCodex(codexFiles(dir, since), since);
}
const MARK = 'limits record';

/** Whether a status line command is this module's: the keepplain file's `limits record`, or the copy's `cli.mjs" record`. */
export const isOurs = (cmd, dir = limitsDir()) => typeof cmd === 'string' && (cmd.includes(MARK) || cmd.includes(`${slash(join(dir, 'module', 'cli.mjs'))}" record`));

const claudeDir = (env = process.env) => env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

/** The file that says recording is on, for the hooks module; the status line wired in counts too (installs before it). */
const MARKER = 'enabled';

export function enabled({ dir = limitsDir(), claude = claudeDir() } = {}) {
    return existsSync(join(dir, MARKER)) || isOurs(readJson(join(claude, 'settings.json'), {})?.statusLine?.command, dir);
}

/** The hooks module's sample (hooks/limits.tsx), kept only while recording is on. */
export function recordSample(json, { dir = limitsDir(), claude = claudeDir() } = {}) {
    if (!enabled({ dir, claude })) return false;
    try {
        return record(JSON.parse(json), dir);
    } catch {
        return false;
    }
}
const slash = (p) => p.replace(/\\/g, '/');

/**
 * The account's plan as Claude Code keeps it in .claude.json: two fields of `oauthAccount` (organizationType,
 * organizationRateLimitTier, e.g. claude_max and default_claude_max_20x). Never the credentials file.
 */
export function planOf({ env = process.env, home = homedir() } = {}) {
    const path = env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, '.claude.json') : join(home, '.claude.json');
    const account = readJson(path, null)?.oauthAccount;

    return planFrom(account?.organizationType, account?.organizationRateLimitTier);
}

export function planFrom(type, tier) {
    const t = typeof tier === 'string' ? tier : '';
    const o = typeof type === 'string' ? type : '';
    const plan = /ultra/i.test(t + o)
        ? 'ultra'
        : /max_20x/i.test(t)
          ? 'max_20x'
          : /max_5x/i.test(t)
            ? 'max_5x'
            : /max/i.test(o)
              ? 'max'
              : /pro/i.test(o)
                ? 'pro'
                : /team/i.test(o)
                  ? 'team'
                  : /enterprise/i.test(o)
                    ? 'enterprise'
                    : null;

    return { plan, tier: /^[a-z0-9_]{1,60}$/i.test(t) ? t : null };
}

const round = (v, digits = 4) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(digits)) : null);
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

function windowSummary(w) {
    // No fit: why, and how many steps it could have used; never a number of a window that holds two answers.
    if (!w?.enough) return { enough: false, steps: w?.intervals ?? 0, ...(w?.absent ? { absent: true } : {}), ...(w?.reason ? { reason: w.reason, usable: w.usable ?? 0 } : {}) };
    const part = (p) =>
        p
            ? {
                  miss: round(p.error),
                  weights: Object.fromEntries(Object.entries(p.weights).map(([name, v]) => [name, { weight: round(v.relative), low: round(v.low), high: round(v.high), share: round(v.share), thin: Boolean(v.thin) }])),
              }
            : null;

    return {
        enough: true,
        steps: w.kept,
        risen: round(w.risen, 1),
        from: iso(w.from),
        to: iso(w.to),
        dollars_per_percent: round(w.m0.dollarsPerPercent),
        low: round(w.m0.low),
        high: round(w.m0.high),
        days: w.m0.days ?? null,
        miss: round(w.m0.error),
        tokens_per_percent: w.tokensPerPercent ? Math.round(w.tokensPerPercent) : null,
        kinds: part(w.kinds),
        models: part(w.families),
        outside: w.outside ?? 0,
        outliers: w.outliers ?? 0,
        falls: w.falls ?? 0,
    };
}

/**
 * What `limits share` sends: the report's fitted numbers, the plan and the Claude Code version. Nothing per session.
 * method, how the numbers were made; a site keeps the medians of one method apart from another's:
 *   1  (until 1.12.2026) dollars_per_percent by least squares on the kept steps, after a start at the median price;
 *      the weights of kinds and models against that.
 *   2  (1.12.2026) dollars_per_percent is what a typical 1% of the work costs: L1, a median of the steps' prices by their
 *      dollars (fit.mjs, fitSteps); the weights against the price of the kept work together (its rise over its dollars).
 *   3  (2.12.2026) dollars_per_percent is what a percent took of the work here at its mix: the kept steps' dollars over
 *      their rise, the steps read with the plan's weights of the models (fit.mjs, fitSteps); low and high its 90% band
 *      over days resampled, days how many; the weights of kinds and models against their mean at that mix, so that,
 *      spread by share, they make 1.00 exactly. A window with no fit sends {enough: false, steps, reason, usable}:
 *      reason few, outside, unpriced, or ambiguous (the steps hold two answers: neither price is sent), and no number.
 * The plan as a name (planFrom: pro, max_5x, max_20x…), not the account's raw tier (changed 1.12.2026: the site kept
 * it and read it nowhere; the plan says what the medians are grouped by).
 */
export function summary(report, { agent = 'claude', plan = null, version = null } = {}) {
    return {
        method: 3,
        agent,
        plan,
        agent_version: version,
        samples: report.samples,
        responses: report.responses,
        from: iso(report.first),
        to: iso(report.last),
        five_hour: windowSummary(report.five_hour),
        seven_day: windowSummary(report.seven_day),
        five_hour_windows_per_week: round(report.fiveHourWindowsPerWeek, 2),
    };
}

/** Sharing once a day: on, when it last went, and when it was last tried (a failed try waits an hour). */
const SHARE = 'share.json';
const SHARE_EVERY_MS = 24 * 3600_000;
const SHARE_RETRY_MS = 3600_000;

export const shareState = (dir = limitsDir()) => ({ on: false, sentAt: null, triedAt: null, url: null, error: null, ...readJson(join(dir, SHARE), {}) });

function saveShare(dir, patch) {
    mkdirSync(dir, { recursive: true });
    const next = { ...shareState(dir), ...patch };
    writeFileSync(join(dir, SHARE), JSON.stringify(next, null, 2));

    return next;
}

export const shareDue = (dir = limitsDir(), now = Date.now()) => {
    const s = shareState(dir);
    return s.on && (!s.sentAt || now - s.sentAt >= SHARE_EVERY_MS) && (!s.triedAt || now - s.triedAt >= SHARE_RETRY_MS);
};

/**
 * Whether to start `limits share --auto` now: due, and marked as tried, so the samples and hooks in the meantime start
 * nothing more. A Claude Code sample asks (`record`), and so does the end of a Codex turn (lib/hooks.mjs), which keeps
 * its limits without any recording.
 */
export function claimShare(dir = limitsDir(), now = Date.now()) {
    try {
        if (!shareDue(dir, now)) return false;
        saveShare(dir, { triedAt: now });
        return true;
    } catch {
        return false;
    }
}

/**
 * The fitted numbers, sent through `send` (the keepplain file's request to the site), one share per agent with
 * samples: Claude Code's (its own recorder), Codex's when its rollouts hold any. None with samples: nothing is sent
 * ({sent: false, payloads: []}; changed 1.12.2026, a share of nothing went). The state says how it went.
 */
export async function shareNow(send, { dir = limitsDir(), claude = claudeDir(), env = process.env, now = Date.now(), fit = fitCommand, codex = codexDir(env) } = {}) {
    saveShare(dir, { triedAt: now });
    const payloads = [];
    const report = await fit([], { dir, claude });
    const version = [...readSamples(dir)].reverse().find((s) => s.v)?.v ?? null;
    if (report.samples) payloads.push(summary(report, { plan: planOf({ env }).plan, version }));
    const c = await fit([], { agent: 'codex', codex });
    if (c.samples) payloads.push(summary(c, { agent: 'codex', plan: codexPlan(c.plan), version: c.version }));
    if (!payloads.length) return { sent: false, url: null, payload: null, payloads: [], failed: [] };
    // Each agent's share goes on its own: one the site turns down does not hold back the other, nor make every hour
    // send the one that went again. The day counts as sent when one went; only when none did is it tried in an hour.
    let url = null;
    const sent = [];
    const errors = [];
    for (const payload of payloads) {
        try {
            url = (await send(payload))?.url ?? url;
            sent.push(payload);
        } catch (e) {
            errors.push(e);
        }
    }
    const error = errors.length ? errors.map((e) => e.message).join('; ') : null;
    if (!sent.length) {
        saveShare(dir, { error });
        throw errors[0];
    }
    saveShare(dir, { sentAt: now, url, error });

    return { sent: true, url, payload: sent[0], payloads: sent, failed: errors.map((e) => e.message) };
}

function readJson(path, fallback) {
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
        return fallback;
    }
}

/** The status line command: keep a sample, then show what the status line showed before, or the two windows. */
export function recordCommand(stdin, { dir = limitsDir(), env = process.env, out = process.stdout } = {}) {
    let input = null;
    try {
        input = JSON.parse(stdin);
    } catch {}
    try {
        if (input) record(input, dir);
    } catch {}
    const chain = readJson(join(dir, 'chain.json'), null)?.statusLine;
    if (chain?.command) {
        const shell = env.SHELL && existsSync(env.SHELL) ? env.SHELL : null;
        const run = shell ? spawnSync(shell, ['-c', chain.command], { input: stdin, encoding: 'utf8', timeout: 8000, env }) : spawnSync(chain.command, { shell: true, input: stdin, encoding: 'utf8', timeout: 8000, env });
        if (run.stdout) out.write(run.stdout);
        return;
    }
    const l = input?.rate_limits;
    const parts = [];
    if (typeof l?.five_hour?.used_percentage === 'number') parts.push(`5h ${l.five_hour.used_percentage}%`);
    if (typeof l?.seven_day?.used_percentage === 'number') parts.push(`week ${l.seven_day.used_percentage}%`);
    out.write(parts.length ? `${parts.join(' · ')}\n` : '\n');
}

/** Whether this file runs from a folder on disk (node) or from inside the single keepplain file (Bun). */
const onDisk = () => existsSync(join(HERE, 'samples.mjs'));

/** What settings.json's statusLine runs: the installed keepplain, or a copy of this module that outlives plugin updates. */
function command(dir) {
    if (!onDisk()) return `"${slash(process.execPath)}" ${MARK}`;
    const module = join(dir, 'module');
    mkdirSync(module, { recursive: true });
    for (const f of FILES) copyFileSync(join(HERE, f), join(module, f));
    return `"${slash(process.execPath)}" "${slash(join(module, 'cli.mjs'))}" record`;
}

export function install({ dir = limitsDir(), claude = claudeDir() } = {}) {
    const path = join(claude, 'settings.json');
    const settings = readJson(path, {});
    mkdirSync(dir, { recursive: true });
    const current = settings.statusLine;
    const ours = isOurs(current?.command, dir);
    if (current && !ours) writeFileSync(join(dir, 'chain.json'), JSON.stringify({ statusLine: current, savedAt: new Date().toISOString() }, null, 2));
    // No status line of the person's now: one an earlier install kept is not theirs to get back (2.12.2026).
    else if (!ours) rmSync(join(dir, 'chain.json'), { force: true });
    const had = existsSync(path);
    if (had) copyFileSync(path, join(dir, 'settings.json.bak'));
    // A settings.json this made (there was none): uninstall takes it away again when nothing else came into it.
    else if (!ours) writeFileSync(join(dir, CREATED), new Date().toISOString() + '\n');
    settings.statusLine = { ...(current && !ours ? current : {}), type: 'command', command: command(dir) };
    mkdirSync(claude, { recursive: true });
    writeLike(path, settings);
    writeFileSync(join(dir, MARKER), new Date().toISOString() + '\n');

    return { settings: path, command: settings.statusLine.command, chained: readJson(join(dir, 'chain.json'), null)?.statusLine?.command ?? null, refreshed: Boolean(ours) };
}

export function uninstall({ dir = limitsDir(), claude = claudeDir() } = {}) {
    const path = join(claude, 'settings.json');
    const settings = readJson(path, null);
    const marked = existsSync(join(dir, MARKER));
    rmSync(join(dir, MARKER), { force: true });
    if (!isOurs(settings?.statusLine?.command, dir)) {
        // The status line was changed by hand since: the file is the person's now.
        rmSync(join(dir, CREATED), { force: true });
        return { changed: marked, restored: null };
    }
    const before = readJson(join(dir, 'chain.json'), null)?.statusLine;
    if (before) settings.statusLine = before;
    else delete settings.statusLine;
    // As the file was: a settings.json install made goes when nothing else is in it; otherwise written in its own
    // indent and line endings (changed 2.12.2026, the program's re-check, finding 7: it was rewritten, or left as {}).
    if (existsSync(join(dir, CREATED)) && !Object.keys(settings).length) rmSync(path, { force: true });
    else writeLike(path, settings);
    rmSync(join(dir, CREATED), { force: true });
    // Given back: kept no longer, so a later install without a status line of the person's does not bring it back.
    rmSync(join(dir, 'chain.json'), { force: true });

    return { changed: true, restored: before?.command ?? null };
}

/** The mark that install made settings.json (none was there). */
const CREATED = 'settings-created';

/**
 * Writes $value to the JSON file $path in the indent, line endings and last newline the file has (two spaces, LF and
 * a newline for a file not there yet): a person's own settings.json stays as they keep it, but for the key changed.
 */
function writeLike(path, value) {
    let text = null;
    try {
        text = readFileSync(path, 'utf8');
    } catch {}
    const indent = text?.match(/^\{\r?\n([ \t]+)\S/)?.[1] ?? '  ';
    const eol = text?.includes('\r\n') ? '\r\n' : '\n';
    const last = text === null || /\r?\n$/.test(text) ? eol : '';
    writeFileSync(path, JSON.stringify(value, null, indent).replace(/\n/g, eol) + last);
}

/** What recording has: its samples and the last limits; Codex's, those of its rollouts of the weeks before $now. */
export function status({ dir = limitsDir(), claude = claudeDir(), agent = 'claude', codex = codexDir(), now = Date.now() } = {}) {
    if (agent === 'codex') {
        // Nothing to install: Codex writes the limits into every session itself.
        const { samples, plan } = codexData({ dir: codex, now });
        const last = samples.at(-1);
        return {
            agent,
            installed: true,
            samples: samples.length,
            first: samples[0]?.at ?? null,
            last: last?.at ?? null,
            fiveHour: last?.h ?? null,
            week: last?.w ?? null,
            changes: { fiveHour: changes(samples, 'h'), week: changes(samples, 'w') },
            plan: codexPlan(plan),
            share: shareState(dir),
        };
    }
    const samples = readSamples(dir);
    const line = readJson(join(claude, 'settings.json'), {})?.statusLine?.command ?? null;
    const last = samples.at(-1);

    return {
        agent,
        installed: enabled({ dir, claude }),
        statusLine: isOurs(line, dir),
        samples: samples.length,
        first: samples[0]?.at ?? null,
        last: last?.at ?? null,
        fiveHour: last?.h ?? null,
        week: last?.w ?? null,
        changes: { fiveHour: changes(samples, 'h'), week: changes(samples, 'w') },
        plan: planOf().plan,
        share: shareState(dir),
    };
}

const changes = (samples, k) => samples.reduce((n, s, i) => n + (i && s[k] && samples[i - 1][k] && s[k][0] !== samples[i - 1][k][0] ? 1 : 0), 0);

const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '—');
const money = (v) => (v === null || v === undefined ? '—' : v >= 100 ? `$${Math.round(v)}` : `$${v.toFixed(2)}`);
const big = (v) => (v === null ? '—' : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${Math.round(v / 1e3)}K`);
const pct = (v) => `${Math.round(v * 100)}%`;
const NAMES = { input: 'uncached input', write: 'cache writes', read: 'cache reads', output: 'output' };
/** The models' weights a fit read the steps with (fit.mjs, fitSteps), the told ones: "fable 1.84, opus 0.73". */
const modelWeights = (w) => Object.entries(w).filter(([, v]) => v !== 1).map(([f, v]) => `${f} ${v.toFixed(2)}`).join(', ');

const WHO = { claude: { agent: 'Claude Code', api: 'Claude API', plan: 'Claude plan:', elsewhere: 'claude.ai, another computer' }, codex: { agent: 'Codex', api: 'OpenAI API', plan: 'ChatGPT plan in Codex:', elsewhere: 'ChatGPT, Codex cloud, another computer' } };

function windowText(w, title, who = WHO.claude) {
    if (w.absent) return [`${title}: none. ${who.agent} got no such window for this account, so the plan has none now.`];
    if (!w.enough) {
        // Why: too few steps of the percent yet; or steps enough, none of them priceable (no list price for the models
        // that ran here) or none with work on this computer (the percent rose elsewhere). Only the first passes with
        // work; the reason says what would help.
        const steps = `${w.intervals} step${w.intervals === 1 ? '' : 's'} of 1%`;
        if (w.reason === 'unpriced') return [`${title}: none of the ${steps} can be fitted: ${w.unpricedSteps} had work here only by models without a list price (named below), ${w.outside} none at all. A price for those models would do; more work with them will not.`];
        if (w.reason === 'ambiguous') {
            const { dollars: byD, steps: byS } = w.readings;
            return [
                `${title}: no one answer yet: the steps say two things.`,
                `  By the dollars of the work here: 1% ≈ ${money(byD.dollarsPerPercent)} (90%: ${money(byD.low)} to ${money(byD.high)}), from ${byD.steps} steps with ${money(byD.dollars)} of it.`,
                `  By the steps: 1% ≈ ${money(byS.dollarsPerPercent)} (90%: ${money(byS.low)} to ${money(byS.high)}), from ${byS.steps} steps with ${money(byS.dollars)} of it.`,
                // The models' weights were read in (fit.mjs, fitSteps): what parts the two is not the mix of models.
                ...(w.models ? [`  Read with the plan's weights of the models (${modelWeights(w.models)}): the models run here do not explain the two.`] : []),
                `  Either most of the percent rose by use elsewhere (${who.elsewhere}) while you worked here (then the first), or the plan counted much of the work here for little (then the second). More work in ${who.agent} here, with no use elsewhere at the same time, tells them apart.`,
            ];
        }
        if (w.reason === 'outside') return [`${title}: none of the ${steps} can be fitted: ${w.usable ? `only ${w.usable} had work on this computer, 3 are needed;` : 'not one had work on this computer:'} the percent rose by use elsewhere (${who.elsewhere}). Work in ${who.agent} here is what it is fitted on.`];
        return [`${title}: not enough yet: ${steps} so far, 3 are needed. Work some more and run it again.`];
    }
    const out = [
        `${title}`,
        // The kept work's dollars over its rise (fit.mjs, fitSteps): what a percent took of this work at its mix of models
        // and kinds, and the window a hundred of it (changed 2.12.2026: a typical step's price, more than the window held).
        `  1% of your work here ≈ ${money(w.m0.dollarsPerPercent)} at ${who.api} list prices (90%: ${money(w.m0.low)} to ${money(w.m0.high)}, over ${w.m0.days} day${w.m0.days === 1 ? '' : 's'}); the whole window, at this mix of work, ≈ ${money(w.m0.dollarsPerPercent * 100)}`,
        `  1% ≈ ${big(w.tokensPerPercent)} tokens at this mix of models and kinds`,
        `  Fitted on ${w.kept} steps (${w.risen.toFixed(1)}% in all, ${day(w.from)} to ${day(w.to)}), typical miss ${pct(w.m0.error)}; left out: ${w.outside} with no local work (use elsewhere), ${w.unpricedSteps ? `${w.unpricedSteps} with work only by models without a list price, ` : ''}${w.outliers} far from that price (the plan counted a heavy answer for little, or the percent rose by use elsewhere while little ran here)`,
    ];
    if (w.weightSteps && w.kept < w.weightSteps) out.push(`  Token kinds and models: from ${w.weightSteps} steps (${w.kept} so far); fewer fit noise.`);
    for (const [label, part] of [['Token kinds', w.kinds], ['Models', w.families]]) {
        if (!part) continue;
        // The weights against their mean at this mix: spread by spend they make 1.00. A model's own 1% is the mix's over
        // its weight: what a percent takes of work all of that model.
        out.push(`  ${label} against list price (1.00 = counted as priced, the mean at this mix), typical miss ${pct(part.error)}:`);
        for (const [name, v] of Object.entries(part.weights)) {
            const own = label === 'Models' && !v.thin && v.relative > 0 ? `; 1% of its work ≈ ${money(w.m0.dollarsPerPercent / v.relative)}` : '';
            out.push(`    ${(NAMES[name] ?? name).padEnd(15)} ${v.relative.toFixed(2)}  (${v.low.toFixed(2)} to ${v.high.toFixed(2)})  ${pct(v.share)} of spend${v.thin ? ', too little to tell' : own}`);
        }
    }
    if (w.falls) out.push(`  The percent fell ${w.falls} time(s) where no reset time came with it: each is taken as a reset.`);
    if (w.stale) out.push(`  ${w.stale} sample(s) lower than one before them in the same window were left out: another session's older answer.`);

    return out;
}

export function render(r) {
    const who = WHO[r.agent] ?? WHO.claude;
    const lines = [`${who.plan} ${r.plan ?? 'plan unknown'}, limits from ${r.samples} samples (${day(r.first)} to ${day(r.last)}) and ${r.responses} responses on this computer.`, ''];
    lines.push(...windowText(r.seven_day, 'Weekly window', who), '');
    lines.push(...windowText(r.five_hour, 'Five-hour window', who));
    if (r.fiveHourWindowsPerWeek) lines.push('', `A week holds about ${r.fiveHourWindowsPerWeek.toFixed(1)} five-hour windows of the same work.`);
    if (r.otherQuotas) lines.push('', `${r.otherQuotas} snapshot(s) of another quota than Codex's own (a model's) were left out.`);
    const unpriced = Object.entries(r.unpriced ?? {});
    if (unpriced.length) lines.push('', `No list price for ${unpriced.map(([m, n]) => `${m} (${n} answers)`).join(', ')}: their tokens count for nothing here, so a percent looks cheaper than it is where they ran.`);
    // What is left out of use elsewhere, and what is not (changed 2.12.2026: "left out as noise" promised more).
    lines.push('', `List prices are the yardstick, not what the plan costs. Use of this account elsewhere (${who.elsewhere}) is left out where a whole step rose by it; while work ran here it cannot be told apart, and a percent then looks cheaper than it is.`);

    return lines.join('\n');
}

export async function fitCommand(args, { dir = limitsDir(), claude = claudeDir(), agent = 'claude', codex = codexDir() } = {}) {
    const { report } = await import('./fit.mjs');
    const { readRows, transcriptFiles } = await import('./tokens.mjs');
    const opt = (name) => {
        const i = args.indexOf(name);
        return i >= 0 ? Number(args[i + 1]) : undefined;
    };
    const days = opt('--days');
    if (agent === 'codex') {
        const c = codexData({ dir: codex, days: days || CODEX_DAYS });
        const version = c.samples.findLast((s) => s.v)?.v ?? null;
        return { ...report(c.samples, c.rows, { step: opt('--step') || undefined }), agent, plan: codexPlan(c.plan), version, otherQuotas: c.otherQuotas };
    }
    let samples = readSamples(dir);
    if (days) samples = samples.filter((s) => s.at >= Date.now() - days * 864e5);
    const since = (samples[0]?.at ?? Date.now()) - 3600_000;
    const rows = samples.length ? readRows(transcriptFiles(claude, since), since) : [];

    return { ...report(samples, rows, { step: opt('--step') || undefined }), agent, plan: planOf().plan };
}

/**
 * hooks, from the keepplain file: send(payload) posts the summary to the site and answers {url}; spawnShare() starts
 * `keepplain limits share --auto` in the background; site is the site's address, for the messages; signedIn false and
 * notConnected() the refusal of share and share on before a sign-in (share off goes).
 */
export async function main(args = [], hooks = {}) {
    const [cmd, ...rest] = args;
    // The prices stats.usage counts with, from the keepplain file (prices.mjs); none in a copy run as a file of its own.
    if (hooks.prices && cmd !== 'record') setPrices(await hooks.prices());
    const json = rest.includes('--json');
    // One object a line, as every --json command answers (the desktop app reads them so).
    const print = (value, text) => console.log(json ? JSON.stringify(value) : text);
    if (cmd === 'record') {
        const given = rest.find((a) => a.startsWith('--sample='));
        if (given) recordSample(given.slice('--sample='.length));
        else recordCommand(readFileSync(0, 'utf8'));
        // Once a day while sharing is on; the child marks the try, so samples in the meantime start nothing.
        try {
            if (hooks.spawnShare && claimShare()) hooks.spawnShare();
        } catch {}
        return;
    }
    if (cmd === 'share') {
        const [what] = rest.filter((a) => !a.startsWith('--'));
        if (!hooks.send) throw new Error('Sharing goes through keepplain: run keepplain limits share.');
        if (rest.includes('--auto')) {
            const s = shareState();
            if (s.on && (!s.sentAt || Date.now() - s.sentAt >= SHARE_EVERY_MS)) await shareNow(hooks.send).catch(() => {});
            return;
        }
        if (what === 'off') {
            const was = shareState().on;
            saveShare(limitsDir(), { on: false });
            return print({ on: false }, was ? `Sharing off. What was sent stays in your account until you delete it: ${hooks.site ?? ''}/limits/mine` : 'Sharing was not on.');
        }
        // The numbers go to an account: not signed in, neither sent nor switched on (3.12.2026; a silent on:true, sent:false
        // looked done). hooks.notConnected, from the keepplain file, says it as send does.
        if (hooks.signedIn === false) throw hooks.notConnected?.() ?? Object.assign(new Error('Sharing sends to your KeepPlain account: sign in first (keepplain login).'), { kind: 'not_connected' });
        // On first: a first send that fails (offline, the site busy) is tried again within the hour, while you work.
        if (what === 'on') saveShare(limitsDir(), { on: true });
        let r;
        try {
            r = await shareNow(hooks.send);
        } catch (e) {
            if (what === 'on') e.message = `Sharing is on, but this send failed: ${e.message} It is tried again within the hour while you work; keepplain limits share off stops it.`;
            throw e;
        }
        if (!r.sent) {
            return print({ ...r, on: what === 'on' || shareState().on }, `Nothing recorded yet, so nothing was sent.${what === 'on' ? ' Sharing is on: once a day, once there are samples (keepplain limits install records Claude Code; Codex keeps its own). keepplain limits share off stops it.' : ' keepplain limits install starts recording Claude Code; Codex keeps its own.'}`);
        }
        const line = (p) => {
            const w = p.seven_day.enough ? p.seven_day : p.five_hour.enough ? p.five_hour : null;
            return `  ${p.agent === 'codex' ? 'Codex' : 'Claude Code'}: plan ${p.plan ?? 'unknown'}, ${p.samples} samples${w ? `, 1% ≈ ${money(w.dollars_per_percent)}` : ', not enough steps for a fit yet'}`;
        };
        return print(
            { ...r, on: what === 'on' || shareState().on },
            [
                'Sent to your KeepPlain account:',
                ...r.payloads.map(line),
                ...r.failed.map((m) => `  Not sent: ${m}`),
                'Only the fitted numbers and their dates went; no session, no path, no tokens of a session.',
                what === 'on' ? 'From now on once a day, while recording. keepplain limits share off stops it.' : null,
                r.url ? `Yours: ${r.url}` : null,
            ]
                .filter(Boolean)
                .join('\n'),
        );
    }
    if (cmd === 'enabled') {
        const on = enabled();
        if (!json) console.log(on ? 'on' : 'off');
        else console.log(JSON.stringify({ enabled: on }));
        process.exitCode = on ? 0 : 1;
        return;
    }
    if (cmd === 'install') {
        const r = install();
        return print(r, `${r.refreshed ? 'Refreshed' : 'Installed'}: recording the plan's limits on this computer.\n  In the Claude app: the KeepPlain plugin's hooks module, from its next session.\n  In the terminal: the status line, ${r.command}${r.chained ? `\n  It still shows what your status line showed: ${r.chained}` : ''}\nSamples go to ${limitsDir()}.`);
    }
    if (cmd === 'uninstall') {
        const r = uninstall();
        return print(r, r.changed ? `Recording off${r.restored ? `; your status line is back: ${r.restored}` : ''}. The samples stay in ${limitsDir()}.` : 'Nothing to remove: recording was not on.');
    }
    const agent = rest.find((a) => a.startsWith('--agent='))?.slice('--agent='.length) ?? 'claude';
    if (!AGENTS.includes(agent)) throw new Error(`Unknown agent ${agent}: claude or codex.`);
    if (cmd === 'status') {
        const s = status({ agent });
        if (agent === 'codex') return print(s, `Codex keeps its limits in every session: ${s.samples} samples in the last ${CODEX_DAYS} days, ${day(s.first)} to ${day(s.last)}; last: five-hour ${s.fiveHour ? `${s.fiveHour[0]}%` : '—'}, week ${s.week ? `${s.week[0]}%` : '—'}. Changes seen: five-hour ${s.changes.fiveHour}, week ${s.changes.week}. Plan: ${s.plan ?? 'unknown'}.`);
        return print(s, `${s.installed ? 'Recording' : 'Not recording (keepplain limits install)'}. ${s.samples} samples, ${day(s.first)} to ${day(s.last)}; last: five-hour ${s.fiveHour ? `${s.fiveHour[0]}%` : '—'}, week ${s.week ? `${s.week[0]}%` : '—'}. Changes seen: five-hour ${s.changes.fiveHour}, week ${s.changes.week}. Plan: ${s.plan ?? 'unknown'}. Sharing: ${s.share.on ? `on${s.share.sentAt ? `, last sent ${day(s.share.sentAt)}` : ''}${s.share.error ? ` (last try failed: ${s.share.error})` : ''}` : 'off'}.`);
    }
    if (cmd === 'fit') {
        const r = await fitCommand(rest, { agent });
        return print(r, render(r));
    }
    console.log('keepplain limits install | status | fit [--days <n>] [--step <percent>] [--json] | share [on|off] | uninstall; status and fit take --agent=codex');
}

// Run as a file of its own (the copy the status line runs); inside the single keepplain file every module is the entry.
if (process.argv[1] && /[\\/]cli\.mjs$/.test(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv.slice(2)).catch((e) => {
        if (process.argv[2] !== 'record') console.error(e.message);
        process.exitCode = process.argv[2] === 'record' ? 0 : 1;
    });
}
