/**
 * `keepplain usage`: the daily usage report without the app (the owner's decision: consent can be given in a terminal
 * too). The report, what it holds and what is done with it: lib/usage-metrics.mjs and the contract, lib/usage-report.mjs.
 *
 *   keepplain usage on        shows what each day's report holds (today's so far, as it would go) and asks at the
 *                             keyboard: a person's decision, so a terminal only, no --yes, no piped answer (as the
 *                             memory's decisions, memory-cli.mjs): an agent or a script cannot say yes for the person;
 *                             signed in only (not_connected): the reports go with an account, none without one
 *   keepplain usage off       no more counting or sending; the install id and the counts not sent are deleted
 *   keepplain usage show      what goes in the next report (the days over and not sent, as they would go now, and today's
 *                             so far), and what went in the last week, as it is
 *   keepplain usage forget    off, and the site asked to delete what this computer sent (POST /api/v1/usage/forget)
 *   keepplain usage send      sends what is due now (what the agents' hooks start in the background once a day)
 *
 * Every form takes --json, for the app ({on, install, ...}); `on --json` refuses, as there is no keyboard to ask at.
 */
import { createInterface } from 'node:readline';
import { home as keepplainHome } from '../lib/credentials.mjs';
import { FIELD_NOTES } from '../lib/usage-report.mjs';
import { forgetUsage, sendDue, setUsageConsent, usageConsent, usagePreview, usageReports } from '../lib/usage-metrics.mjs';
import { connectedAgents, usageState } from './usage-state.mjs';

function askAtKeyboard(question) {
    return new Promise((resolve) => {
        const lines = createInterface({ input: process.stdin, output: process.stdout });
        lines.question(question, (answer) => {
            lines.close();
            resolve(answer);
        });
    });
}

/** The state for a preview: as a report would have it now, the agents asked of (seconds) only when $agents is not given. */
async function previewState(home, site, version, agents = null) {
    return usageState(home, { site, agents: agents ?? (await connectedAgents({ site, version })) });
}

/** The reports as a person reads them in a terminal: each as the JSON that goes, the notes once. */
function printReports(preview) {
    const lines = [];
    const show = (title, report) => lines.push(title, JSON.stringify(report, null, 2), '');
    for (const n of preview.next) show(`Next to go, for ${n.day}${n.problems.length ? ` (it would not pass the site's check: ${n.problems.map((p) => `${p.path || 'report'} ${p.code}`).join(', ')}; it is not sent)` : ''}:`, n.report);
    show(`Today so far (${preview.today.day}, goes tomorrow if anything is counted):`, preview.today.report);
    lines.push('What each part says:', ...Object.entries(FIELD_NOTES).map(([k, v]) => `  ${k.padEnd(10)} ${v}`), '');
    if (preview.sent.length) {
        lines.push('The last week:');
        for (const s of preview.sent) lines.push(`  ${s.day}  ${s.status}${s.result ? ` (${s.result})` : ''}${s.problems?.length ? `: ${s.problems.map((p) => `${p.path || 'report'} ${p.code}`).join(', ')}` : ''}`);
    } else lines.push('Nothing was sent in the last week.');
    console.log(lines.join('\n'));
}

export async function main(args, { json = false, home = keepplainHome(), Failure = Error, interactive = false, site, version, token = null, account = null, ask = askAtKeyboard, notConnected = null } = {}) {
    const what = args.find((a) => !a.startsWith('--')) ?? 'show';
    const out = (data, text) => (json ? console.log(JSON.stringify(data)) : console.log(text));
    if (what === 'on') {
        // The reports go with an account (the owner's decision, 3.12.2026: the account is optional, and without one nothing
        // is counted or sent): not asked, and no install id made, before a sign-in. As send says it.
        if (!token) throw notConnected?.() ?? Object.assign(new Failure('Usage reports go with your KeepPlain account: without one nothing is counted or sent. Sign in first (keepplain login).'), { kind: 'not_connected' });
        if (json || !interactive) throw Object.assign(new Failure('Sending usage reports is your decision, asked at the keyboard: run keepplain usage on in a terminal, or turn it on in the KeepPlain app. It takes no --yes and no piped answer.'), { kind: 'needs_person' });
        if (usageConsent(home)) return out({ on: true }, 'Usage reports are on already: keepplain usage show says what goes, keepplain usage off stops them.');
        const preview = usagePreview(home, { version, ...(await previewState(home, site, version)) });
        console.log([
            'Once a day KeepPlain can send the site one short report of the day before: which versions you run, your system, its',
            'language, how KeepPlain is set up, rough sizes (such as "100-999 sessions"), how many times each screen was opened',
            'and each action taken, how often your memory and rules reached an agent, and how often something failed.',
            'It never holds your sessions, prompts, code, file or project names, paths, searches, or ids of sessions or tasks.',
            'A day you did not use KeepPlain sends nothing. This is today\'s, as it would go now (the id is made when you say yes):',
            '',
        ].join('\n'));
        printReports({ ...preview, next: [], sent: [] });
        const answer = String(await ask('Send daily usage reports? Type yes to turn them on: ')).trim().toLowerCase();
        if (answer !== 'yes' && answer !== 'y') return console.log('Nothing changed: no reports are sent.');
        const consent = setUsageConsent(home, true, { site, account });

        return console.log(`Usage reports are on (install ${consent.install}). keepplain usage show says what goes; keepplain usage off stops them.`);
    }
    if (what === 'off') {
        setUsageConsent(home, false);
        return out({ on: false }, 'Usage reports are off: nothing is counted or sent, and the install id and the counts not sent are deleted. What was sent stays on the site: keepplain usage forget asks it to delete that.');
    }
    if (what === 'forget') {
        const r = await forgetUsage({ home, site, token, version });
        return out({ on: false, ...r }, r.asked ? `Usage reports are off, and the site deleted what this computer sent (${r.deleted} report${r.deleted === 1 ? '' : 's'}).` : 'Usage reports are off. The site could not be asked to delete what was sent now; it is asked again the next time KeepPlain can reach it.');
    }
    if (what === 'send') {
        const r = await sendDue({ home, site, token, version, account, gather: () => previewState(home, site, version) });
        return out(r, r.sent.length ? r.sent.map((s) => `${s.day}: ${s.status}${s.result ? ` (${s.result})` : ''}`).join('\n') : `Nothing to send${r.skipped ? ` (${r.skipped})` : ''}.`);
    }
    if (what === 'show') {
        const preview = usagePreview(home, { version, ...(await previewState(home, site, version)) });
        if (json) return console.log(JSON.stringify({ ...preview, notes: FIELD_NOTES, waiting: usageReports(home).forget?.length ?? 0 }));
        console.log(preview.on ? `Usage reports are on (install ${preview.install}).\n` : 'Usage reports are off: nothing is counted or sent (keepplain usage on). This is what a report would hold.\n');
        return printReports(preview);
    }
    throw new Failure(`usage takes on, off, show, forget or send: not "${what}".`);
}
