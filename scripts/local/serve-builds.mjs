/**
 * What became of the sessions sent to the site, for the app's "Copy link" and "Open on the site" (lib/build-state.mjs;
 * the contract is the header of the site's BuildStateController). This server asks the site at its start, every six
 * hours, a minute after a send it notices (sent.json or auto-sessions.json changed), and when the app asks (builds.refresh,
 * at most once a minute); only with this site's sign-in and only when something was sent. The sessions' lists carry the
 * answer as last got (SessionItem.sent), and builds.changed tells the app when it changed.
 */
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { savedToken, savedUsername } from '../lib/credentials.mjs';
import { ASK_EVERY_MS, buildsAskable, buildState, refreshBuilds, REFRESH_MS } from '../lib/build-state.mjs';

const FIRST_MS = 3000;
const AFTER_SEND_MS = 60_000;
const WATCH_MS = 5000;

const mtime = (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
const sendFiles = (s) => ['sent.json', 'auto-sessions.json'].map((f) => join(s.home, f));

/** The build state as the lists read it: read again only when one of its files changed. */
export function sentStateOf(s) {
    if (!s.site) return null;
    const key = [...sendFiles(s), join(s.home, 'build-state.json'), join(s.home, 'credentials.json')].map(mtime).join(':');
    if (s.buildsCache?.key === key) return s.buildsCache.st;
    const st = buildState(s.home, s.site, savedUsername(s.site, s.home));
    s.buildsCache = { key, st };

    return st;
}

/** Asks the site, once at a time; builds.changed when the answer changed, or when the app asked ($told). */
export async function askBuilds(s, { told = false } = {}) {
    if (!s.site || s.buildsAsking) return s.buildsAsking ?? null;
    const token = savedToken(s.site, s.home);
    if (!buildsAskable(s.home, s.site, token)) return { asked: false, skipped: token ? 'nothing_sent' : 'signed_out', changed: [] };
    s.buildsAsking = refreshBuilds({ home: s.home, site: s.site, token, account: savedUsername(s.site, s.home), version: s.version })
        .catch((e) => ({ asked: true, changed: [], error: String(e?.message ?? e) }))
        .then((r) => {
            s.buildsAskedAt = Date.now();
            if (r.changed.length || told) s.notify('builds.changed', { sessions: r.changed, ...status(s), ...(r.error ? { error: r.error } : {}) });
            return r;
        })
        .finally(() => {
            s.buildsAsking = null;
        });

    return s.buildsAsking;
}

function status(s) {
    const st = sentStateOf(s);
    const iso = (t) => (t ? new Date(t).toISOString() : null);

    return {
        signed_in: Boolean(s.site && savedToken(s.site, s.home)), sent: st ? Object.keys(st.known).length : 0,
        checked_at: iso(st?.checked_at), failed: st?.failed ? { ...st.failed, at: iso(st.failed.at) } : null,
        retry_at: iso(st?.retry_at), blocked: st?.blocked ? { http: st.blocked.http, at: iso(st.blocked.at) } : null,
    };
}

/** At the start: asked shortly after, then every six hours, and a minute after a send this server notices. */
export function buildsWhileServing(s) {
    if (!s.site) return;
    let seen = sendFiles(s).map(mtime).join(':');
    const watch = setInterval(() => {
        const now = sendFiles(s).map(mtime).join(':');
        if (now === seen) return;
        seen = now;
        // A send just made: its import is being processed; until then the draft's link is the one the send got.
        clearTimeout(s.buildsAfterSend);
        s.buildsAfterSend = setTimeout(() => askBuilds(s), AFTER_SEND_MS);
        s.buildsAfterSend.unref?.();
    }, WATCH_MS);
    s.buildsTimers = [setTimeout(() => askBuilds(s), FIRST_MS), setInterval(() => askBuilds(s), REFRESH_MS), watch];
    for (const t of s.buildsTimers) t.unref?.();
}

export function stopBuilds(s) {
    for (const t of [...(s.buildsTimers ?? []), s.buildsAfterSend].filter(Boolean)) clearTimeout(t);
    s.buildsTimers = null;
}

export const BUILD_METHODS = {
    'builds.status': {
        run: (s) => status(s),
    },

    // The app shows a sent session: asked now, at most once a minute; builds.changed says how it went, not waited for.
    'builds.refresh': {
        run: (s) => {
            const recent = s.buildsAskedAt && Date.now() - s.buildsAskedAt < ASK_EVERY_MS;
            const asking = Boolean(!recent && s.site && buildsAskable(s.home, s.site, savedToken(s.site, s.home)));
            if (asking) askBuilds(s, { told: true });

            return { asking, ...status(s) };
        },
    },
};
