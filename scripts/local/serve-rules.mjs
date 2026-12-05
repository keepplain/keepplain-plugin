/**
 * The methods of serve for the app's Rules section (local/serve.mjs, the contract in its header; the rules themselves
 * and the pass with the site are rules-sync.mjs): the list, a rule written, rewritten or removed by hand, and one pass
 * with the site. A rule is a record of the memory; accepting a waiting one is memory.accept, and bringing a removed one
 * back memory.restore.
 *
 * "Sync on" is no setting of its own: the person is signed in to the site and "Get my rules from the site" is on
 * (lib/rules.mjs, rulesOn: `keepplain rules on|off`, KEEPPLAIN_RULES=0). Off, nothing here goes to the network.
 */
import { siteUrl } from '../lib/config.mjs';
import { savedToken, savedUsername } from '../lib/credentials.mjs';
import { rulesOn } from '../lib/rules.mjs';
import { RpcError, WAY } from './rpc.mjs';
import { addRule, editRule, knownStacks, listRules, removeRule, ruleOf, syncRules } from './rules-sync.mjs';

/** The site, this computer's sign-in to it, and whether the rules are kept in step with it: {site, token, on, why}. */
function syncOf(s) {
    const site = (s.site ?? siteUrl(null, false, s.env)).replace(/\/+$/, '');
    // The sign-in as every command of the program reads it (keepplain.mjs): the environment's token, else the saved one.
    const token = s.env.KEEPPLAIN_TOKEN || s.env.CLAUDE_PLUGIN_OPTION_TOKEN || savedToken(site, s.home) || '';
    const on = Boolean(token) && rulesOn(site, s.home, s.env);

    return { site, token, on, why: on ? null : token ? 'off' : 'not_signed_in' };
}

/** rules.list's answer, from the memory as it is. */
function listed(s, db, sync = syncOf(s)) {
    const found = listRules(db, { site: sync.site, home: s.home });

    // What the last pass said is told only while there are passes: off, an old failure is no news.
    return { ...found, sync: { on: sync.on, why: sync.why, ...found.sync, error: sync.on ? found.sync.error : null } };
}

/** One pass with the site when sync is on; what failed in it is kept for the list (sync.error), never thrown. */
async function pass(s, db, sync) {
    if (!sync.on) return;
    await syncRules(db, { site: sync.site, token: sync.token, account: savedUsername(sync.site, s.home), version: s.version });
}

/** What is wrong with the rule's fields, as the error the request is answered with. */
function invalid(fields) {
    const first = ['stack', 'symptom', 'avoid'].find((f) => fields[f]);

    return new RpcError(-32602, fields[first], { fields });
}

const half = (p, name) => {
    if (typeof p[name] !== 'string' || p[name].length > 2000) throw new RpcError(-32602, `${name} is a text.`, { fields: { [name]: name === 'symptom' ? 'Say what goes wrong, as the agent would notice it.' : 'Say what to do instead.' } });

    return p[name];
};

/**
 * The methods, by name (serve.mjs, METHODS). $id and $version read params.id and params.version as the memory's
 * decisions do; $turnedDown makes the error of a decision a records function turned down.
 */
export function rulesMethods({ id, version, turnedDown, projects }) {
    return {
        'rules.list': {
            run: async (s) => listed(s, await s.memory()),
        },

        // Not a decision: it sends what the person wrote and brings what the site has, as the hooks' hourly fetch does.
        'rules.sync': {
            run: async (s) => {
                const sync = syncOf(s);
                if (!sync.on) return listed(s, await s.memory(), sync);
                const db = await s.memory({ write: true });
                await pass(s, db, sync);

                return listed(s, db, sync);
            },
        },

        'rules.add': {
            decision: true,
            run: async (s, p) => {
                if (typeof p.stack !== 'string') throw invalid({ stack: 'Pick the stack from the list, or Everywhere.' });
                const input = { stack: p.stack, symptom: half(p, 'symptom'), avoid: half(p, 'avoid') };
                const sync = syncOf(s);
                const db = await s.memory({ write: true });
                const done = addRule(db, input, { newScan: s.newScan, way: WAY, stacks: knownStacks(db, sync.site) });
                if (!done.ok) throw invalid(done.fields);
                await pass(s, db, sync);

                return { rule: ruleOf(db, done.id, { site: sync.site, home: s.home }) };
            },
        },

        'rules.edit': {
            decision: true,
            run: async (s, p) => {
                const n = id(p);
                const v = version(p);
                const input = { symptom: half(p, 'symptom'), avoid: half(p, 'avoid') };
                const sync = syncOf(s);
                const db = await s.memory({ write: true });
                const done = editRule(db, n, input, { version: v, newScan: s.newScan, way: WAY, stacks: knownStacks(db, sync.site) });
                if (!done.ok && done.fields) throw invalid(done.fields);
                if (!done.ok) throw turnedDown(n, done, () => projects(db));
                await pass(s, db, sync);

                return { rule: ruleOf(db, n, { site: sync.site, home: s.home }) };
            },
        },

        'rules.remove': {
            decision: true,
            run: async (s, p) => {
                const n = id(p);
                const v = version(p);
                const sync = syncOf(s);
                const db = await s.memory({ write: true });
                const done = removeRule(db, n, { version: v, way: WAY });
                if (!done.ok) throw turnedDown(n, done, () => projects(db));
                await pass(s, db, sync);

                return { removed: true, id: n };
            },
        },
    };
}
