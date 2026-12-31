import { burnDown, priority, type Ranked } from '../rank.js';
import { summarize } from './factory.js';
import { barsSvg, paceOf, series } from './flow.js';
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

const summary: Render = (d) => {
  const p = priority(d.tasks);
  if (!p.total) return empty('The plan has no tasks yet.');
  const pct = Math.round((p.done / p.total) * 100);
  return `<div class="tiles">${[
    tile(`${n0(p.done)} of ${n0(p.total)}`, `tasks done (${pct}%)`, 'Done tasks over all tasks, from the ticks in openspec/changes/*/tasks.md.'),
    tile(n0(p.open), 'tasks open'),
    tile(n0(p.ready), 'open agent tasks ready', 'Nothing written in the plan holds them back.'),
    tile(n0(p.waiting), 'held back by a written wait'),
    tile(n0(p.people), 'for a person (owner or operator)'),
    tile(n0(p.dependenciesWritten), 'dependencies written', 'Only waits written in the task text are counted, so the ranking undercounts.'),
  ].join('')}</div>${d.commit ? `<p class="meta">Built from commit <code>${esc(d.commit.sha)}</code> (${esc(d.commit.subject)}), ${when(d.commit.at)}.</p>` : '<p class="meta">Not built from a git commit: this folder has no history.</p>'}`;
};

const burndownPanel: Render = (d, s) => {
  const p = priority(d.tasks);
  const pace = d.flow ? paceOf(d.flow) : null;
  if (!pace) return empty('There is no git history here, so the pace is not known and there is nothing to project.');
  const days = opt(s, 'days', 30);
  const b = burnDown(p.open, pace.finishedPerDay, pace.addedPerDay, days);
  return `<p>In the 7 days to ${esc(pace.end)}: ${n0(pace.finished)} finished (${n1(pace.finishedPerDay)} a day) and ${n0(pace.added)} added (${n1(pace.addedPerDay)} a day).</p>
<p>Clearing ${n0(p.open)} open tasks in ${days} days, with that intake, takes about ${n0(b.need)} finished a day${b.factor ? `, ${n1(b.factor)} times the pace now` : ''}. ${b.clearsInDays ? `At the pace now the list clears in about ${n0(b.clearsInDays)} days.` : 'At the pace now it does not clear: more is added than is finished.'}</p>`;
};

const timeline: Render = (d, s) => {
  if (!d.flow || !Object.keys(d.flow.days).length) return empty('There is no git history here, so there is no timeline. A shallow clone, or a folder with no commits, has none.');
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

const NO_FACTORY = 'No factory record yet. Workers write <code>openspec/factory/runs.jsonl</code>, one line per run; until a worker has run, this panel has nothing to show.';

const factorySummary: Render = (d, s) => {
  const f = summarize(d.factory.runs, opt(s, 'window', 7));
  if (!f) return empty(NO_FACTORY);
  return `<div class="tiles">${[
    tile(n0(f.runs), 'worker runs', `Runs from ${f.windowFrom} to ${f.windowTo}, read from openspec/factory/runs.jsonl.`),
    tile(n0(f.finished), 'tasks finished'),
    tile(f.finishedPerWorkerHour === null ? 'none' : n1(f.finishedPerWorkerHour), 'tasks finished per worker hour', 'Finished runs over the hours all runs took.'),
    tile(usd(f.costUsd), 'cost in the window', 'The costUsd of each run, added up.'),
    tile(f.costPerFinished === null ? 'none' : usd(f.costPerFinished), 'cost per task finished'),
    tile(`${n0(f.stopped)} and ${n0(f.failed)}`, 'runs stopped and failed'),
  ].join('')}</div><p class="meta">Window: ${esc(f.windowFrom)} to ${esc(f.windowTo)}, UTC.${d.factory.skipped ? ` ${d.factory.skipped} line(s) of the record could not be read and were left out.` : ''}</p>`;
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

const factoryRuns: Render = (d, s) => {
  if (!d.factory.runs.length) return empty(NO_FACTORY);
  const rows = d.factory.runs.slice(-opt(s, 'top', 15)).reverse().map((r) => [
    { head: 'when', v: Date.parse(r.at), html: when(r.at) }, { head: 'worker', html: esc(r.worker) }, { head: 'repo', html: esc(r.repo) },
    { head: 'task', html: esc(r.task) }, { head: 'outcome', html: `<span class="chip">${r.outcome}</span>` },
    { head: 'minutes', v: r.minutes, html: n0(r.minutes) }, { head: 'cost', v: r.costUsd, html: usd(r.costUsd) },
  ] as Col[]);
  return tbl(s, ['When', 'Worker', 'Repo', 'Task', 'Outcome', 'Minutes', 'Cost'], rows, 'factory-runs');
};

const factoryMeasures: Render = (d, s) => {
  if (!d.factory.measures) return empty('No measures yet. Put named figures in <code>openspec/factory/measures.json</code> and they show here.');
  return tbl(s, ['Measure', 'Value'], Object.entries(d.factory.measures).map(([k, v]) => [{ head: 'm', html: esc(k) }, { head: 'v', html: esc(v) }] as Col[]), 'factory-measures');
};

const factoryTuning: Render = (d, s) => {
  if (!d.factory.tuning.length) return empty('No tuning log yet. Changes a tuner suggests go in <code>openspec/factory/tuning.jsonl</code>.');
  const rows = d.factory.tuning.slice(-opt(s, 'top', 10)).reverse().map((t) => [
    { head: 'when', v: Date.parse(t.at), html: when(t.at) }, { head: 'change', html: inline(t.change) }, { head: 'kept', html: t.step ?? (t.kept ? 'kept' : 'reverted') }, { head: 'note', html: inline(t.note) },
  ] as Col[]);
  return tbl(s, ['When', 'Change', 'Result', 'Note'], rows, 'factory-tuning');
};

const workingNow: Render = (d, s) => {
  if (!d.claims) return empty('This build took no snapshot of the claims. Build with <code>policyascode plan page --claims</code> to list what is being worked on now.');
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
  if (!d.changes.length) return empty('No change folder holds a task list. Expected <code>openspec/changes/&lt;change&gt;/tasks.md</code>.');
  const openOnly = s.options.openOnly === true;
  return d.changes.map((c) => {
    const ts = d.tasks.filter((t) => t.change === c.id);
    const done = ts.filter((t) => t.done).length;
    const shown = openOnly ? ts.filter((t) => !t.done) : ts;
    return `<details id="${esc(c.id)}"><summary>${esc(c.title)} <span class="meta">${done} of ${ts.length} done</span></summary><ul class="tasks">${shown.map((t) => `<li class="${t.done ? 'done' : 'open'}"><span class="box">${t.done ? '&#10003;' : ''}</span><span><b>${esc(t.num)}</b> ${inline(t.text)}</span></li>`).join('')}</ul></details>`;
  }).join('');
};

export const PANELS: Readonly<Record<string, Render>> = {
  summary, burndown: burndownPanel, timeline, 'start-next': startNext, 'for-a-person': forAPerson,
  'factory-summary': factorySummary, 'factory-hours': factoryHours, 'factory-runs': factoryRuns,
  'factory-measures': factoryMeasures, 'factory-tuning': factoryTuning, changes, 'working-now': workingNow,
};
