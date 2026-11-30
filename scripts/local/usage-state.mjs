/**
 * The install's state and sizes for the daily usage report (lib/usage-metrics.mjs; the contract in lib/usage-report.mjs),
 * read at the moment the report is built: whether the local index is on, whether sessions go to the site (auto mode for
 * a connected agent), the keeping time, the agents connected; how many sessions, records in force and waiting, tasks,
 * as magnitudes only. The program as Bun runs it (its SQLite).
 */
import { existsSync } from 'node:fs';
import { autoMode } from '../lib/auto.mjs';
import { AGENTS } from '../lib/usage-report.mjs';
import { sizesOf } from '../lib/usage-metrics.mjs';
import { keepDays, localOn } from './cli.mjs';
import { memoryPath, openMemory } from './memory-store.mjs';
import { dbPath, openStore } from './store.mjs';

/** The exact counts, never sent as they are: {sessions, tasks, memory_active, memory_pending}. */
export async function usageSizes(home) {
    const n = { sessions: 0, tasks: 0, memory_active: 0, memory_pending: 0 };
    if (existsSync(dbPath(home))) {
        // A newer version's index: its counts not read as this one's.
        const opened = await openStore(dbPath(home), { readonly: true }).catch((e) => (e?.code === 'newer_store' ? null : Promise.reject(e)));
        if (opened) {
            try {
                n.sessions = opened.db.query('select count(*) as n from sessions').get().n;
                n.tasks = opened.db.query('select count(*) as n from tasks').get().n;
            } finally {
                opened.db.close();
            }
        }
    }
    if (existsSync(memoryPath(home))) {
        const db = await openMemory(memoryPath(home), { readonly: true });
        if (db) {
            try {
                n.memory_active = db.query("select count(*) as n from memories where status = 'active'").get().n;
                n.memory_pending = db.query("select count(*) as n from memories where status = 'candidate'").get().n;
            } finally {
                db.close();
            }
        }
    }

    return n;
}

/**
 * {state, size} as the report has them. $agents: the agents connected, as `keepplain status --json` tells them
 * (lib/enable.mjs, agentStatus: it asks each agent's command for its plugins, seconds), given by the caller so a
 * preview can leave the asking out.
 */
export async function usageState(home, { site, agents }) {
    const connected = AGENTS.filter((a) => agents.includes(a));

    return {
        state: { index: localOn(home), cloud: connected.some((a) => autoMode(site, a, home) !== null), keep_days: keepDays(home), agents: connected },
        size: sizesOf(await usageSizes(home)),
    };
}

/** The agents connected, by agentStatus (slow: it runs the agents' commands). */
export async function connectedAgents({ site, version }) {
    const { agentStatus } = await import('../lib/enable.mjs');

    return agentStatus({ site, version }).filter((a) => a.connected).map((a) => a.id);
}
