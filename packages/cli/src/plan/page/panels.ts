import { burnDown, priority, type Ranked } from '../rank.js';
import { BANNED_ACTIONS, HARD_LIMITS, TUNABLE } from '../../work/limits.js';
import { costsOf, summarize } from './factory.js';
import { sampleSources, tunerIsOn } from './guard.js';
import { BOARD_PANELS } from './board-panels.js';
import { SECTION_PANELS } from './sections.js';
import { interviewPanel, sourcesPanel, strategyPanel } from './sources-panel.js';
import { barsSvg, paceOf, series } from './flow.js';
import { changeProduct } from './product.js';
import { empty, esc, inline, n0, n1, table as rawTable, tile, usd, when, type Col } from './html.js';
import type { PanelSetting, PlanData } from './types.js';

// One function per panel id. Each takes the plan data and its setting from the layout and returns the HTML inside the panel.
// A panel never reads the disk, the clock or the network, so the page is a function of the data alone.

type Render = (d: PlanData, s: PanelSetting) => string;

const opt = (s: PanelSetting, k: string, fallback: number): number => {
  const v = s.options[k];
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
};

const str = (s: PanelSetting, k: string): string => (typeof s.options[k] === 'string' ? (s.options[k] as string) : '');
/** A table with the columns and the first sort the panel's layout options name. */
const tbl = (s: PanelSetting, heads: readonly string[], rows: readonly (readonly Col[])[], id: string): string => rawTable(heads, rows, id, { columns: str(s, 'columns'), sort: str(s, 'sort') });

const where = (r: Ranked) => `<code>${esc(r.file)}#L${r.line}</code>`;
const rankedRows = (rows: readonly Ranked[]): Col[][] => rows.map((r, i) => [
  { head: 'rank', v: i + 1, html: String(i + 1) },
  { head: 'task', html: `<b>${esc(r.ref)}</b>${r.launch ? ' <span class="chip">launch</span>' : ''}` },
  { head: 'repo', html: esc(r.repo) },
  { head: 'what', html: inline(r.text) },
  { head: 'frees', v: r.frees, html: String(r.frees) },
  { head: 'source', html: where(r) },
]);
const RANK_HEADS = ['#', 'Task', 'Repo', 'What', 'Frees', 'Source'];

/**
 * The sample data marker: a line shown whenever any figure on the page comes from a file that says it is sample data (see
 * sampleSources in guard.ts). It is a line of the summary panel, which the guard keeps on the page, and it takes no option.
 */
export function sampleMarker(d: PlanData): string {
  const from = sampleSources(d.factory, d.settings);
  if (!from.length) return '';
  return `<p class="meta" id="sample-data"><b>Sample data.</b> Some figures on this page come from example data, not from real runs or bills: ${from.map((f) => `<code>${esc(f)}</code>`).join(', ')}. Do not read them as results.</p>`;
}

const summary: Render = (d, s) => `${sampleMarker(d)}${summaryBody(d, s)}`;

const summaryBody: Render = (d) => {
  const p = priority(d.tasks);
  if (!p.total) return empty('The plan has no tasks yet.');
  const pct = Math.round((p.done / p.total) * 100);
  const whole = d.changes.filter((c) => d.tasks.some((t) => t.change === c.id) && d.tasks.every((t) => t.change !== c.id || t.done)).length;
  const open = d.tasks.filter((t) => !t.done);
  return `<div class="tiles">${[
    tile(n0(d.changes.length), 'changes', 'Folders under openspec/changes/ with a task list.'),
    tile(n0(whole), 'changes with every task done'),
    tile(`${n0(p.done)} of ${n0(p.total)}`, `tasks done (${pct}%)`, 'Done tasks over all tasks, from the ticks in openspec/changes/*/tasks.md.'),
    tile(n0(p.open), 'tasks open'),
    tile(n0(open.filter((t) => t.kind === 'operator').length), 'open operator steps agents run'),
    tile(n0(open.filter((t) => t.kind === 'owner').length), 'open steps only the owner can take'),
    tile(n0(p.ready), 'open agent tasks ready', 'Nothing written in the plan holds them back.'),
    tile(n0(p.waiting), 'held back by a written wait'),
    tile(n0(p.dependenciesWritten), 'dependencies written', 'Only waits written in the task text are counted, so the ranking undercounts.'),
  ].join('')}</div>`;
};

const burndownPanel: Render = (d, s) => {
  const p = priority(d.tasks);
  const pace = d.flow ? paceOf(d.flow) : null;
  if (!pace) return empty(d.flow ? 'No task was added or finished in the last 29 days of git history, so there is nothing to project.' : 'There is no git history here, so the pace is not known and there is nothing to project.');
  const days = opt(s, 'days', 30);
  const b = burnDown(p.open, pace.finishedPerDay, pace.addedPerDay, days);
  return `<p>In the 7 days to ${esc(pace.end)}: ${n0(pace.finished)} finished (${n1(pace.finishedPerDay)} a day) and ${n0(pace.added)} added (${n1(pace.addedPerDay)} a day).</p>
<p>Clearing ${n0(p.open)} open tasks in ${days} days, with that intake, takes about ${n0(b.need)} finished a day${b.factor ? `, ${n1(b.factor)} times the pace now` : ''}. ${b.clearsInDays ? `At the pace now the list clears in about ${n0(b.clearsInDays)} days.` : 'At the pace now it does not clear: more is added than is finished.'}</p>`;
};

const timeline: Render = (d, s) => {
  if (d.flow && !Object.keys(d.flow.days).length) return empty('No task was added or finished in the last 29 days of git history, so there is no timeline.');
  if (!d.flow) return empty('There is no git history here, so there is no timeline. A shallow clone, or a folder with no commits, has none.');
  const pts = series(d.flow, opt(s, 'window', 28));
  return `${barsSvg(pts)}<p class="key"><i style="background:#2a5d9f"></i>added<i style="background:var(--accent)"></i>finished, per UTC day, from the git history of the task files</p>`;
};

const startNext: Render = (d, s) => {
  const p = priority(d.tasks, { startTop: opt(s, 'top', 10) });
  if (!p.startNext.length) return empty('No agent task is ready to start.');
  return `<p class="meta">Ready agent tasks, ranked: the ones that free other tasks first, then launch tasks, then the order of the plan.</p>${tbl(s, RANK_HEADS, rankedRows(p.startNext), 'start-next')}`;
};

const forAPerson: Render = (d, s) => {
  const p = priority(d.tasks, { top: opt(s, 'top', 10) });
  if (!p.people) return empty('No open task needs a person.');
  const rows = p.personFrees.length ? p.personFrees : [];
  const sit = p.sittings.map((x) => [
    { head: 'where', html: esc(x.where) }, { head: 'kind', html: esc(x.kind) },
    { head: 'count', v: x.count, html: String(x.count) }, { head: 'frees', v: x.frees, html: String(x.frees) },
  ] as Col[]);
  return `${rows.length ? `<p class="meta">The ones that free the most other tasks first.</p>${tbl(s, RANK_HEADS, rankedRows(rows), 'for-a-person')}` : '<p class="meta">None of the open person tasks frees another by a written dependency.</p>'}
<h3>Biggest sittings</h3>${rawTable(['Where', 'Kind', 'Open tasks', 'Frees'], sit, 'sittings')}`;
};

const NO_FACTORY = 'No factory record yet. Workers write `openspec/factory/runs.jsonl`, one line per run; until a worker has run, this panel has nothing to show.';

/** One line under the worker figures: what the recorded sessions add up to, kept out of those figures. */
function sessionLine(d: PlanData): string {
  const t = d.factory.sessionTotals;
  if (!t) return '';
  return `<p class="meta">Recorded sessions, not counted in the worker figures: ${n0(t.interactive)} interactive and ${n0(t.agents)} agent, ${n0(t.tokens)} tokens, ${t.costUsd === null ? 'no cost reported' : usd(t.costUsd)}.</p>`;
}

const factorySummary: Render = (d, s) => {
  const f = summarize(d.factory.runs, opt(s, 'window', 7));
  if (!f) return d.factory.sessionTotals ? sessionLine(d) : empty(NO_FACTORY);
  return `<div class="tiles">${[
    tile(n0(f.runs), 'worker runs', `Runs from ${f.windowFrom} to ${f.windowTo}, read from openspec/factory/runs.jsonl.`),
    tile(n0(f.finished), 'tasks finished'),
    tile(f.finishedPerWorkerHour === null ? 'none' : n1(f.finishedPerWorkerHour), 'tasks finished per worker hour', 'Finished runs over the hours all runs took.'),
    tile(f.costedRuns ? usd(f.costUsd) : 'none', 'cost in the window', 'The costUsd of each run, added up.'),
    tile(f.costPerFinished === null ? 'none' : usd(f.costPerFinished), 'cost per task finished'),
    tile(`${n0(f.stopped)} and ${n0(f.failed)}`, 'runs stopped and failed'),
  ].join('')}</div><p class="meta">Window: ${esc(f.windowFrom)} to ${esc(f.windowTo)}, UTC.${d.factory.skipped ? ` ${d.factory.skipped} line(s) of the record could not be read and were left out.` : ''}</p>${sessionLine(d)}`;
};

const factoryHours: Render = (d, s) => {
  const f = summarize(d.factory.runs, opt(s, 'window', 7));
  if (!f) return empty(NO_FACTORY);
  const total = f.minutes.finished + f.minutes.stopped + f.minutes.failed;
  if (!total) return empty('The runs in the window took no time.');
  const parts: [string, number, string][] = [['Runs that finished a task', f.minutes.finished, 'var(--accent)'], ['Runs stopped at the budget', f.minutes.stopped, '#c9a13b'], ['Runs that failed', f.minutes.failed, '#9b3a3a']];
  const pct = (m: number) => Math.round((m / total) * 100);
  return `<div class="bar" role="img" aria-label="${esc(parts.map(([n, m]) => `${n} ${pct(m)} percent`).join(', '))}">${parts.map(([n, m, c]) => `<span style="width:${((m / total) * 100).toFixed(1)}%;background:${c}" title="${esc(n)}: ${pct(m)}%"></span>`).join('')}</div>
<div class="legend">${parts.map(([n, m, c]) => `<span><i style="background:${c}"></i>${esc(n)} ${pct(m)}%</span>`).join('')}</div>`;
};

/** The newest sessions with a source label, in their own table so they are never read as worker runs. */
function sessionTable(d: PlanData, s: PanelSetting): string {
  const list = d.factory.sessions ?? [];
  if (!list.length) return '';
  const rows = list.slice(-opt(s, 'top', 15)).reverse().map((r) => [
    { head: 'when', v: Date.parse(r.at), html: when(r.at) }, { head: 'source', html: `<span class="chip">${esc(r.source)}</span>` }, { head: 'repo', html: esc(r.repo) },
    { head: 'task', html: esc(r.task) }, { head: 'result', html: esc(r.result) }, { head: 'minutes', v: r.minutes, html: n0(r.minutes) },
    { head: 'tokens', v: r.tokens ?? 0, html: r.tokens === null ? '' : n0(r.tokens) }, { head: 'cost', v: r.costUsd ?? 0, html: r.costUsd === null ? '' : usd(r.costUsd) },
  ] as Col[]);
  return `<h4>Sessions and their agents</h4>${rawTable(['When', 'Source', 'Repo', 'Task', 'Result', 'Minutes', 'Tokens', 'Cost'], rows, 'factory-sessions')}`;
}

const factoryRuns: Render = (d, s) => {
  if (!d.factory.runs.length) return sessionTable(d, s) || empty(NO_FACTORY);
  const rows = d.factory.runs.slice(-opt(s, 'top', 15)).reverse().map((r) => [
    { head: 'when', v: Date.parse(r.at), html: when(r.at) }, { head: 'worker', html: esc(r.worker) }, { head: 'repo', html: esc(r.repo) },
    { head: 'task', html: esc(r.task) }, { head: 'outcome', html: `<span class="chip">${r.outcome}</span>` },
    { head: 'minutes', v: r.minutes, html: n0(r.minutes) }, { head: 'cost', v: r.costUsd, html: r.costUnknown ? 'not reported' : usd(r.costUsd) },
  ] as Col[]);
  return `${tbl(s, ['When', 'Worker', 'Repo', 'Task', 'Outcome', 'Minutes', 'Cost'], rows, 'factory-runs')}${sessionTable(d, s)}`;
};

const factoryMeasures: Render = (d, s) => {
  if (!d.factory.measures) return empty('No measures yet. Put named figures in `openspec/factory/measures.json` and they show here.');
  return tbl(s, ['Measure', 'Value'], Object.entries(d.factory.measures).map(([k, v]) => [{ head: 'm', html: esc(k) }, { head: 'v', html: esc(v) }] as Col[]), 'factory-measures');
};

/**
 * The notice of the fixed limits of the tuner, built from the package's own limits so it can never say a number the code does not hold.
 * It is part of the tuning log panel and takes no option, so a layout cannot turn it off; the guard keeps the panel on the page whenever
 * the tuner is on.
 */
export function limitsNotice(): string {
  const h = HARD_LIMITS;
  const bans = BANNED_ACTIONS.map((b) => b.text).join(', ');
  return `<p class="meta" id="tuner-limits"><b>Fixed limits.</b> The tuner cannot change these, and neither can a policy file: at most ${h.prCap} open pull requests per author, at most ${h.maxWorkers} workers at once, ${h.budgetMinutes.min} to ${h.budgetMinutes.max} minutes for one worker, at most ${h.maxBatch} tasks in a batch. A worker never does these: ${esc(bans)}. The tuner may change only ${TUNABLE.map((t) => `<code>${esc(t)}</code>`).join(', ')}, inside the ranges of the factory section. Value weights, launch flags, needed-by dates, working hours and the cost ceiling are a person's call; a tuner suggestion that touches one becomes a proposal.</p>`;
}

const factoryTuning: Render = (d, s) => {
  const learner = d.factory.learner ?? [];
  const notice = tunerIsOn(d.factory) ? limitsNotice() : '';
  if (!d.factory.tuning.length && !learner.length) return `${notice}${empty('No tuning log yet. Changes a tuner suggests go in `openspec/factory/tuning.jsonl`.')}`;
  type Row = { at: string; cells: Col[]; key: string };
  const steps: Row[] = d.factory.tuning.map((t) => ({ at: t.at, key: t.change, cells: [
    { head: 'when', v: Date.parse(t.at), html: when(t.at) }, { head: 'change', html: inline(t.change) }, { head: 'kept', html: t.step ?? (t.kept ? 'kept' : 'reverted') }, { head: 'note', html: inline(t.note) },
  ] }));
  // A learner move is a change of model for a class of task, so its row says "model" and names the models; it is never a number.
  const moves: Row[] = learner.map((m) => ({ at: m.at, key: `${m.class} ${m.step}`, cells: [
    { head: 'when', v: Date.parse(m.at), html: when(m.at) },
    { head: 'change', html: `<span class="chip">model</span> ${m.step === 'reverted' ? 'back to' : 'for'} <code>${esc(m.class)}</code>: ${m.from ? `<code>${esc(m.from)}</code> to ` : ''}<code>${esc(m.to)}</code>` },
    { head: 'kept', html: m.step }, { head: 'note', html: inline(m.note) },
  ] }));
  const rows = [...steps, ...moves].sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key)).slice(-opt(s, 'top', 10)).reverse().map((r) => r.cells);
  return `${notice}${tbl(s, ['When', 'Change', 'Result', 'Note'], rows, 'factory-tuning')}`;
};

const typedCosts: Render = (d, s) => {
  const c = costsOf(d.settings.costs);
  if (!c) return empty('No costs file yet. Run `policyascode setup --step costs` to type each vendor\'s monthly bill into `openspec/costs.json`. Typed bills are marked approximate; nothing here is read from a vendor.');
  if (!c.vendors.length) return empty('`openspec/costs.json` is there but holds no vendor with a monthly bill, so there is nothing to show. The step above writes the shape this panel reads.');
  const rows = c.vendors.map((v) => [
    { head: 'vendor', html: esc(v.vendor) },
    { head: 'bill', v: v.usd, html: usd(v.usd) },
    { head: 'source', html: 'typed by a person' },
    { head: 'label', html: '<span class="chip">typed</span> <span class="chip">approximate</span>' },
  ] as Col[]);
  const total = c.vendors.reduce((n, v) => n + v.usd, 0);
  return `<p class="meta"><b>${usd(total)} a month across ${c.vendors.length} vendor${c.vendors.length === 1 ? '' : 's'}</b>, all typed and approximate. Nothing here is verified against a bill or a key.</p>${tbl(s, ['Vendor', 'Bill a month', 'Source', 'Label'], rows.slice(0, opt(s, 'top', 20)), 'factory-costs')}${c.claimsMore ? '<p class="meta">The file says some figures were checked or came from another source. This page cannot check a bill, so it shows every figure as typed.</p>' : ''}${c.vendors.length > opt(s, 'top', 20) ? `<p class="meta">${c.vendors.length - opt(s, 'top', 20)} more vendor(s) not shown.</p>` : ''}`;
};

/** The bills read from the accepted sources, and the latest of each vendor added up. Typed bills are shown apart, never added to them. */
function invoiceCosts(d: PlanData, s: PanelSetting): string {
  const bills = (d.sources ?? []).flatMap((x) => (x.bills ?? []).map((b) => ({ ...b, source: x.name })));
  if (!bills.length) return '';
  const latest = new Map<string, (typeof bills)[number]>();
  for (const b of [...bills].sort((x, y) => x.date.localeCompare(y.date) || x.ref.localeCompare(y.ref, 'en', { numeric: true }))) latest.set(b.vendor.toLowerCase(), b);
  const total = [...latest.values()].reduce((n, b) => n + b.usd, 0);
  const rows = [...bills].sort((x, y) => y.date.localeCompare(x.date) || x.vendor.localeCompare(y.vendor, 'en') || x.ref.localeCompare(y.ref, 'en', { numeric: true })).slice(0, opt(s, 'top', 20) * 5).map((b) => [
    { head: 'vendor', html: esc(b.vendor) }, { head: 'bill', v: b.usd, html: usd(b.usd) }, { head: 'date', html: esc(b.date || 'not dated') }, { head: 'file', html: `<code>${esc(b.ref)}</code>` },
  ] as Col[]);
  return `<h4>From your invoices</h4><p class="meta"><b>${usd(total)}</b> is the latest bill of each of ${latest.size} vendor${latest.size === 1 ? '' : 's'}, read from your files. A file does not say a bill is monthly, so check before you read it as a monthly cost.</p>${rawTable(['Vendor', 'Bill', 'Date', 'File'], rows, 'invoice-costs')}`;
}

const factoryCosts: Render = (d, s) => {
  const read = invoiceCosts(d, s);
  if (read && !costsOf(d.settings.costs)?.vendors.length) return `<p class="meta">No bill is typed. These amounts come from the files you accepted.</p>${read}`;
  return `${typedCosts(d, s)}${read}`;
};

const workingNow: Render = (d, s) => {
  if (!d.claims) return empty('This build took no snapshot of the claims. Build with `policyascode plan page --claims` to list what is being worked on now.');
  const c = d.claims;
  const head = `<p class="meta">Snapshot of the claims at ${when(c.at)} (${esc(c.source)}). It is a picture from build time and goes stale; the claims are never committed as files.</p>`;
  if (!c.rows.length) return `${head}${empty('No session held a claim at that time.')}`;
  const rows = c.rows.slice(0, opt(s, 'top', 20)).map((r) => [
    { head: 'task', html: `<b>${esc(r.task)}</b>` }, { head: 'what', html: inline(r.title) }, { head: 'session', html: `<code>${esc(r.session.slice(0, 8))}</code>` },
    { head: 'repo', html: esc(r.repo) }, { head: 'branch', html: esc(r.branch) }, { head: 'heartbeat', v: Date.parse(r.seen), html: when(r.seen) },
  ] as Col[]);
  return `${head}${tbl(s, ['Task', 'What', 'Session', 'Repo', 'Branch', 'Last heartbeat'], rows, 'working-now')}`;
};

const changes: Render = (d, s) => {
  if (!d.changes.length) return empty('No change folder holds a task list. Expected `openspec/changes/<change>/tasks.md`.');
  const openOnly = s.options.openOnly === true;
  const tools = '<div class="tools"><label for="q" class="sr">Filter changes</label><input id="q" type="search" placeholder="Filter by id, title or task text"><label><input id="openOnly" type="checkbox"> Open tasks only</label><button type="button" id="expand">Open all</button><button type="button" id="collapse">Close all</button></div>';
  return tools + d.changes.map((c) => {
    const ts = d.tasks.filter((t) => t.change === c.id);
    const done = ts.filter((t) => t.done).length;
    const state = done === ts.length ? 'done' : done ? 'part' : 'todo';
    const word = state === 'done' ? 'Done' : state === 'part' ? 'In progress' : 'Not started';
    const shown = openOnly ? ts.filter((t) => !t.done) : ts;
    return `<details class="chg" id="${esc(c.id)}" data-state="${state}" data-product="${esc(changeProduct(d, c.id))}"><summary><span class="cid">${esc(c.id)}</span><span class="ctitle">${esc(c.title)}</span><span class="chip${state === 'todo' ? '' : ` ${state}`}">${word}</span><span class="count">${done} of ${ts.length} done</span></summary><div class="cbody"><ul class="tasks">${shown.map((t) => `<li class="${t.done ? 'done' : 'open'}${t.kind === 'owner' ? ' owner' : ''}"><span class="box">${t.done ? '&#10003;' : ''}</span><span><b>${esc(t.num)}</b> ${inline(t.text)}</span></li>`).join('')}</ul></div></details>`;
  }).join('');
};

export const PANELS: Readonly<Record<string, Render>> = {
  ...SECTION_PANELS,
  ...BOARD_PANELS,
  summary, burndown: burndownPanel, timeline, 'start-next': startNext, 'for-a-person': forAPerson,
  sources: sourcesPanel, interview: interviewPanel, strategy: strategyPanel, 'factory-summary': factorySummary, 'factory-hours': factoryHours, 'factory-runs': factoryRuns,
  'factory-measures': factoryMeasures, 'factory-tuning': factoryTuning, 'factory-costs': factoryCosts, changes, 'working-now': workingNow,
};
