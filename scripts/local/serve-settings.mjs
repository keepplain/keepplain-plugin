/**
 * The methods of serve for the app's Settings (local/serve.mjs, the contract in its header): the privacy check tried on
 * a text the person gives (privacy.check), and the rules the site gave for the repositories of this computer
 * (rules.status). Both read what is on this computer; nothing is written, nothing is asked of the site.
 */
import { siteUrl } from '../lib/config.mjs';
import { CHECK_MAX, checkText } from '../lib/privacy-settings.mjs';
import { readRulesFile, rulesOn } from '../lib/rules.mjs';
import { RpcError } from './rpc.mjs';

const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

export const SETTINGS_METHODS = {
    'privacy.check': {
        run: (s, p) => {
            const text = p?.text;
            if (typeof text !== 'string' || text.length > CHECK_MAX) throw new RpcError(-32602, `text is a text of at most ${CHECK_MAX} characters.`);

            // The check a session gets (the person's words, user name and kept values): a fresh one, so nothing of an
            // earlier text is in it.
            return checkText(text, s.newScan());
        },
    },

    'rules.status': {
        run: (s) => {
            const site = (s.site ?? siteUrl(null, false, s.env)).replace(/\/+$/, '');
            const state = readRulesFile(s.home);
            // The repositories asked for this site (rules.json: "<site>|<path>"), the latest check first, one never
            // checked last.
            const when = (e) => (Number.isFinite(e.checked_at) && e.checked_at > 0 ? e.checked_at : -Infinity);
            const repositories = Object.entries(state.repos)
                .filter(([key]) => key.slice(0, key.lastIndexOf('|')) === site)
                .sort(([, a], [, b]) => (when(b) === when(a) ? 0 : when(b) - when(a)))
                .map(([key, e]) => ({
                    root: key.slice(key.lastIndexOf('|') + 1), stacks: e.facts?.stacks ?? [], owner: e.facts?.owner ?? null,
                    rules: Array.isArray(e.records) ? e.records.length : Number(e.rules) || 0,
                    sections: (e.sections ?? []).filter((x) => x.rules).map(({ scope, stack, label, rules }) => ({ scope: scope === 'team' ? 'team' : 'personal', stack: stack ?? null, label: label ?? null, rules })),
                    team: e.team ? { name: e.team.name ?? null, slug: e.team.slug ?? null, applies: Boolean(e.team.applies) } : null,
                    off_on_site: e.off === true, checked_at: iso(e.checked_at),
                }));
            const on = rulesOn(site, s.home, s.env);

            return {
                on, off_by: on ? null : s.env.KEEPPLAIN_RULES === '0' ? 'environment' : 'computer', site,
                checked_at: repositories[0]?.checked_at ?? null, repositories,
            };
        },
    },
};
