/**
 * What became of the sessions this computer sent to the site: their Build's state and links, for the desktop app's
 * "Copy link" and "Open on the site" (the contract is the header of the site's BuildStateController:
 * POST /api/v1/builds/state {sessions: [≤ 500 ids], etag?} → {etag, unchanged, sessions: {id: slug|null}, builds}).
 *
 * Asked only with this site's sign-in, and only when something was sent (sent.json, auto-sessions.json): otherwise not a
 * single request. ~/.keepplain/build-state.json keeps the answer, shown with when it was checked while the site cannot
 * be reached:
 *   {site, account, checked_at, failed: {at, error}|null, blocked: {token, http, at}|null, retry_at,
 *    etags: {<hash of a batch's ids>: etag}, sessions: {id: slug|null}, builds: {slug: Build},
 *    known: {id: {at, url, how}}, gone: {id: at}}
 * known: the sends themselves, copied from sent.json (forgotten there after 90 days) and auto-sessions.json (two weeks),
 * kept here with no time limit, so a session keeps its link for as long as its Build is on the site; a session the site
 * answers null for (deleted there) is kept 30 days more in gone, for the app to say "Deleted on the site", then dropped.
 * The account the answer is of: another sign-in starts afresh.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BATCH = 500;
const GONE_MS = 30 * 86_400_000;
const TIMEOUT_MS = 20_000;
/** The app's asking (builds.refresh): at most this often. */
export const ASK_EVERY_MS = 60_000;
/** On its own: every six hours. */
export const REFRESH_MS = 6 * 3_600_000;

const stateFile = (home) => join(home, 'build-state.json');

function readJson(path) {
    try {
        const v = JSON.parse(readFileSync(path, 'utf8'));
        return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
        return null;
    }
}

function writeJson(path, data) {
    mkdirSync(join(path, '..'), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(data));
    renameSync(temp, path);
}

const tokenMark = (token) => createHash('sha256').update(String(token)).digest('hex').slice(0, 16);
const batchKey = (ids) => createHash('sha256').update(ids.join('\n')).digest('hex').slice(0, 16);

/** The sends of $site this computer remembers now: {id: {at, url, how}}, from sent.json and auto-sessions.json. */
export function sentNow(home, site) {
    const out = {};
    for (const [id, s] of Object.entries(readJson(join(home, 'sent.json'))?.[site] ?? {})) {
        if (typeof s?.at === 'number') out[id] = { at: s.at, url: typeof s.url === 'string' ? s.url : null, how: s.how === 'past' ? 'past' : 'manual' };
    }
    for (const [id, s] of Object.entries(readJson(join(home, 'auto-sessions.json'))?.[site] ?? {})) {
        const at = s?.sent?.at;
        if (typeof at === 'number' && !(out[id]?.at >= at)) out[id] = { at, url: typeof s.sent.url === 'string' ? s.sent.url : out[id]?.url ?? null, how: 'auto' };
    }

    return out;
}

/** The state kept, of $site and $account (another one's is none), with the sends remembered now merged in. */
export function buildState(home, site, account = null) {
    let st = readJson(stateFile(home));
    if (!st || st.site !== site || (account && st.account && st.account !== account)) st = { site, account, sessions: {}, builds: {}, etags: {}, known: {}, gone: {} };
    st.account ??= account;
    for (const k of ['sessions', 'builds', 'etags', 'known', 'gone']) st[k] ??= {};
    for (const [id, s] of Object.entries(sentNow(home, site))) {
        const was = st.known[id];
        if (!was || s.at >= was.at) st.known[id] = { at: s.at, url: s.url ?? was?.url ?? null, how: s.how };
    }

    return st;
}

/**
 * A sent session as the app shows it: {sent_at, draft_url, how, build: Build & {slug, checked_at} | null,
 * deleted_on_site}, or null when this computer did not send it. draft_url is the link of the draft the send made (null
 * once the site says the Build is gone); build is the site's answer as last got (checked_at when).
 */
export function sentSession(st, id) {
    const known = st.known[id];
    if (!known) return null;
    const slug = st.sessions[id];
    const b = slug ? st.builds[slug] : null;
    const gone = slug === null && st.gone[id] !== undefined;

    return {
        sent_at: new Date(known.at).toISOString(), how: known.how, draft_url: gone ? null : known.url,
        build: b ? { slug, ...b, checked_at: st.checked_at ? new Date(st.checked_at).toISOString() : null } : null,
        deleted_on_site: gone,
    };
}

/** Whether there is anything to ask: a sign-in and a send remembered. */
export function buildsAskable(home, site, token) {
    return Boolean(token) && Object.keys(buildState(home, site).known).length > 0;
}

/**
 * Asks the site what became of the sessions sent (in batches of 500 in a fixed order, each with its etag), and keeps the
 * answer. {asked, changed: [id], skipped?, http?, error?}. 401 or 403: not again with this token (a new sign-in asks
 * again); 429: not before retry_after; no answer: the answer kept stays, with failed.
 */
export async function refreshBuilds({ home, site, token, account = null, version = '0', request = null, now = Date.now() } = {}) {
    const st = buildState(home, site, account);
    const ids = Object.keys(st.known).sort();
    if (!token) return { asked: false, skipped: 'signed_out', changed: [] };
    if (!ids.length) return { asked: false, skipped: 'nothing_sent', changed: [] };
    if (st.blocked?.token === tokenMark(token)) return { asked: false, skipped: 'unauthorized', changed: [] };
    if ((st.retry_at ?? 0) > now) return { asked: false, skipped: 'rate_limited', changed: [] };
    request ??= (await import('./http.mjs')).request;
    delete st.blocked;
    // Each session's Build as it was before this asking: what changed is told against it, whatever batch answered.
    const seenAs = (id) => JSON.stringify([st.sessions[id] ?? null, st.sessions[id] ? st.builds[st.sessions[id]] ?? null : null, st.gone[id] !== undefined]);
    const prior = new Map(ids.map((id) => [id, seenAs(id)]));
    const etags = {};
    let failed = null;
    for (let i = 0; i < ids.length; i += BATCH) {
        const batch = ids.slice(i, i + BATCH);
        const key = batchKey(batch);
        const body = { sessions: batch, ...(st.etags[key] ? { etag: st.etags[key] } : {}) };
        let response;
        let answer = null;
        try {
            response = await request(`${site}/api/v1/builds/state`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': `keepplain/${version}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
            answer = await response.json().catch(() => null);
        } catch (e) {
            failed = { at: now, error: e?.name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS / 1000} s` : String(e?.message ?? e).slice(0, 200) };
            break;
        }
        if (response.status === 401 || response.status === 403) {
            st.blocked = { token: tokenMark(token), http: response.status, at: now };
            failed = { at: now, error: `the site answered ${response.status}`, http: response.status };
            break;
        }
        if (response.status === 429) {
            const wait = Number(answer?.error?.retry_after ?? response.headers?.get?.('retry-after') ?? 3600);
            st.retry_at = now + (Number.isFinite(wait) && wait > 0 ? wait : 3600) * 1000;
            failed = { at: now, error: 'the site asked to wait', http: 429 };
            break;
        }
        if (response.status !== 200 || typeof answer?.etag !== 'string') {
            failed = { at: now, error: `the site answered ${response.status}`, http: response.status };
            break;
        }
        etags[key] = answer.etag;
        if (answer.unchanged) continue;
        for (const id of batch) {
            const slug = answer.sessions?.[id] ?? null;
            // Was on the site, is not now: deleted there.
            if (slug === null && st.sessions[id]) st.gone[id] = now;
            if (slug) delete st.gone[id];
            st.sessions[id] = slug;
        }
        for (const [slug, b] of Object.entries(answer.builds ?? {})) st.builds[slug] = b;
    }
    if (!failed) {
        st.etags = etags;
        st.checked_at = now;
        st.failed = null;
        // Builds no session points at any more, and the sessions deleted on the site long enough ago.
        const used = new Set(Object.values(st.sessions).filter(Boolean));
        for (const slug of Object.keys(st.builds)) if (!used.has(slug)) delete st.builds[slug];
        for (const [id, at] of Object.entries(st.gone)) {
            if (now - at > GONE_MS) {
                delete st.gone[id];
                delete st.known[id];
                delete st.sessions[id];
            }
        }
    } else {
        st.failed = failed;
    }
    st.asked_at = now;
    writeJson(stateFile(home), st);
    const changed = ids.filter((id) => st.known[id] && prior.get(id) !== seenAs(id));

    return { asked: true, changed, ...(failed ? { error: failed.error, http: failed.http ?? null } : {}) };
}
