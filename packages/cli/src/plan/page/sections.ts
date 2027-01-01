import { parsePolicy } from '../../parse/index.js';
import { ROLES_SCHEMA } from '../../roles/index.js';
import { readModels } from '../../route/models.js';
import { valueOf, VALUE_SCHEMA, type ValueFile } from '../../work/value.js';
import { freeing, priority } from '../rank.js';
import type { PlanTask } from '../tasks.js';
import { series } from './flow.js';
import { empty, esc, inline, n0, n1, table, tile, usd, when, type Col } from './html.js';
import { products, productKey, productName } from './product.js';
import type { PanelSetting, PlanData } from './types.js';

// The sections of the approved design that are built from the rest of the person's data: setup, launch, products, what was added,
// the work queue and the reference. A section with nothing to show says how to fill it. Nothing here makes a figure up.

type Render = (d: PlanData, s: PanelSetting) => string;

const c = (head: string, html: string, v?: number): Col => (v === undefined ? { head, html } : { head, html, v });
const text = (head: string, s: string): Col => c(head, esc(s));
const num = (head: string, n: number): Col => c(head, n0(n), n);
const pct = (a: number, b: number): number => (b ? Math.round((a / b) * 100) : 0);
const meter = (done: number, total: number): string => `<div class="bar" role="img" aria-label="${pct(done, total)} percent of tasks done"><span style="width:${pct(done, total)}%;background:var(--accent)"></span></div>`;
const chip = (kind: PlanTask['kind']): string => `<span class="chip k-${kind}">${kind === 'agent' ? 'Agent' : kind === 'operator' ? 'Operator' : 'Owner'}</span>`;
const source = (t: PlanTask): string => `<code>${esc(t.file)}#L${t.line}</code>`;
const day = (iso: string): string => iso.slice(0, 10);

function policyOf(d: PlanData): ReturnType<typeof parsePolicy> | null {
  const raw = d.files['POLICY.md'];
  if (raw === undefined) return null;
  try { return parsePolicy(raw, 'POLICY.md'); } catch { return null; }
}

/** The value file as the page holds it. A bad file gives weight 1 to everything. */
function valueFile(d: PlanData): ValueFile {
  const v = d.settings.valueWeights as Partial<ValueFile> | null;
  const map = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, never>) : {});
  return { schema: VALUE_SCHEMA, outcomes: map(v?.outcomes), neededBy: map(v?.neededBy), proposals: map(v?.proposals) };
}

const rolesFile = (d: PlanData): Record<string, unknown> | null => {
  const r = d.settings.roles as { schema?: unknown } | null;
  return r && r.schema === ROLES_SCHEMA ? (r as Record<string, unknown>) : null;
};

// ---- setup --------------------------------------------------------------------------------

interface Step { label: string; found: string | null; how: string }

/** What the guided setup leaves in the repo, step by step. A step is done when its file is there. */
export function setupSteps(d: PlanData): Step[] {
  const has = (p: string) => d.files[p] !== undefined;
  const value = Object.keys(valueFile(d).outcomes).length;
  const policy = d.files['POLICY.md'] ?? '';
  return [
    { label: 'Rules', found: has('POLICY.md') ? 'POLICY.md' : null, how: 'rules' },
    { label: 'Roles', found: rolesFile(d) || /^\s*roles:/m.test(policy) ? 'roles written' : null, how: 'roles' },
    { label: 'Plan', found: d.tasks.length ? `${n0(d.tasks.length)} tasks in ${n0(d.changes.length)} changes` : null, how: 'plan' },
    { label: 'Value', found: value ? `${value} outcome${value === 1 ? '' : 's'} weighed` : null, how: 'value' },
    { label: 'Factory record', found: d.factory.present ? `${n0(d.factory.runs.length)} worker runs` : null, how: 'factory' },
    { label: 'Costs', found: d.settings.costs ? 'openspec/costs.json' : null, how: 'costs' },
  ];
}

const setupStepsPanel: Render = (d) => {
  const rows = setupSteps(d).map((s) => [text('Step', s.label), c('Result', s.found ? esc(s.found) : 'not set up'), c('State', s.found ? '<span class="chip done">done</span>' : '<span class="chip">to do</span>'), c('Run', `<code>policyascode setup --step ${s.how}</code>`)]);
  return `<p class="meta">Read from the files the setup writes. Run <code>npx policyascode</code> to walk through every step.</p>${table(['Step', 'Result', 'State', 'Run'], rows, 'setup-steps-table')}`;
};

const PIECES: readonly (readonly [string, string, string])[] = [
  ['POLICY.md', 'Your rules in plain words', 'policyascode init'],
  ['CLAUDE.md', 'The rules for Claude Code', 'policyascode build'],
  ['AGENTS.md', 'The rules for Codex and other agents', 'policyascode build'],
  ['.claude/settings.json', 'The hook that checks each tool call in Claude Code', 'policyascode build'],
  ['.codex/hooks.json', 'The hook that checks each tool call in Codex', 'policyascode build'],
  ['.factory/hooks.json', 'The hook that checks each tool call in Factory Droid', 'policyascode build --target droid'],
  ['.cursor/rules/policyascode.mdc', 'The rules for Cursor', 'policyascode build'],
  ['.github/copilot-instructions.md', 'The rules for Copilot', 'policyascode build'],
  ['openspec/factory/runs.jsonl', 'One line for each worker run', 'policyascode work'],
];

const plumbing: Render = (d) => {
  const present = new Set(d.setup?.files ?? Object.keys(d.files));
  if (!PIECES.some(([p]) => present.has(p))) return empty('None of the files that carry your rules is in this repo yet. Run `npx policyascode` to write them.');
  const rows = PIECES.map(([p, what, how]) => [c('Piece', `<code>${esc(p)}</code>`), text('What it does', what), c('State', present.has(p) ? '<span class="chip done">in this repo</span>' : `<span class="chip">not here</span> <code>${esc(how)}</code>`)]);
  return table(['Piece', 'What it does', 'State'], rows, 'plumbing-table');
};

const approvals: Render = (d) => {
  const p = policyOf(d);
  const rules = (p?.rules ?? []).map((r) => r.body).filter((r) => r.match?.action);
  if (!rules.length) return empty('No rules yet. Write them in `POLICY.md`, or run `npx policyascode` to start from your repo.');
  const what = { auto_approve: 'runs', require_approval: 'waits for a person', deny: 'blocked' } as const;
  const rows = rules.map((r) => [
    c('When an agent tries to', `<code>${esc(String(r.match?.action))}</code>${r.match?.when ? ` <span class="meta">when ${esc(String(r.match.when))}</span>` : ''}`),
    text('What happens', what[r.effect as keyof typeof what] ?? String(r.effect ?? '')),
    text('Who decides', r.effect === 'require_approval' ? (Array.isArray(r.approvers) ? r.approvers.join(', ') : 'a person') : 'the rule'),
    text('Rule', String(r.id ?? '')),
  ]);
  return table(['When an agent tries to', 'What happens', 'Who decides', 'Rule'], rows, 'approval-rules');
};

/** What the person's assistants asked for, from the session logs they accepted as a source. */
const approvalsDashboard: Render = (d) => {
  const b = d.behavior;
  if (!b?.length) return empty('No session logs are accepted as a source. Run `policyascode sources`, turn on the session logs, then `policyascode sources build` to see how your assistants behave.');
  return b.map((a) => {
    const asked = a.approved + a.rejected;
    const tiles = `<div class="tiles">${tile(n0(a.calls), 'tool calls seen')}${tile(n0(a.own), 'ran without asking')}${tile(n0(a.approved), 'you said yes')}${tile(n0(a.rejected), 'you said no')}${tile(n0(a.blocked), 'stopped by a setting or a hook')}</div>`;
    const learned = a.suggestions.length ? `<h4>Rules learn would suggest</h4><ul>${a.suggestions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><p class="meta">Run <code>policyascode learn</code> to see each rule with its tests.</p>` : '';
    const rows = a.kinds.map((k) => [c('Kind of call', `<code>${esc(k.kind)}</code>`), num('Asked', k.approved + k.rejected), num('Own', k.own), num('Rejected', k.rejected)]);
    const days = a.days.map((x) => [text('Day', x.day), num('Asked a person', x.asked), num('Ran without asking', x.own)]);
    return `<h3>${esc(a.assistant)}</h3><p class="meta">From ${esc(a.source)}. ${asked ? '' : 'These logs hold no approvals. '}Counts and the first words of commands only, no arguments.</p>${tiles}${learned}${rows.length ? table(['Kind of call', 'Asked', 'Own', 'Rejected'], rows, 'behavior-kinds') : ''}${days.length ? `<h4>By day</h4>${table(['Day', 'Asked a person', 'Ran without asking'], days, 'behavior-days')}` : ''}`;
  }).join('');
};

// ---- launch -------------------------------------------------------------------------------

/** What each website source holds: the offer, the pages, the sentences that promise something and the pages that are missing. */
const websites: Render = (d) => {
  const sites = (d.sources ?? []).flatMap((s) => (s.site ? [{ ...s.site, product: s.product }] : []));
  if (!sites.length) return empty('No website has been read. Run `policyascode sources add <address>`, turn it on, then `policyascode sources build`. Its pages are read, and no other site.');
  return sites.map((w, i) => {
    const offer = w.offer.length ? `<ul>${w.offer.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>` : empty('The home page has no title or sentence to show as the offer.');
    const claims = w.claims.length ? table(['Claim', 'Page'], w.claims.map((x) => [text('Claim', x.text), c('Page', `<code>${esc(x.page)}</code>`)]), `claims-${i}`) : empty('No sentence that promises a price, a time or a guarantee was found.');
    const missing = [...w.missing.map((m) => [text('Missing', `${m} page`), text('Why', 'no page read has it in its address')]), ...w.broken.map((b) => [c('Missing', `<code>${esc(b)}</code>`), text('Why', 'linked from the site and not found')])];
    return `<h3>${esc(w.site)}</h3><p class="meta">${esc(w.product)}. Every sentence below is taken from the site as read; check each one against the product.</p><h4>Offer</h4>${offer}<h4>Pages (${w.pages.length})</h4>${table(['Page', 'Title'], w.pages.map((p) => [c('Page', `<code>${esc(p.path)}</code>`), text('Title', p.title)]), `pages-${i}`)}<h4>Claims (${w.claims.length})</h4>${claims}<h4>Missing pages</h4>${missing.length ? table(['Missing', 'Why'], missing, `missing-${i}`) : '<p class="meta">Pricing, privacy, terms and contact pages were found, and no link was broken.</p>'}`;
  }).join('');
};

const launchTasks = (d: PlanData): PlanTask[] => d.tasks.filter((t) => t.launch);

/** The open launch tasks, split into those that wait behind another launch task and those that do not. */
export function launchPath(d: PlanData): { open: PlanTask[]; free: PlanTask[]; behind: { task: PlanTask; on: string[] }[] } {
  const open = launchTasks(d).filter((t) => !t.done);
  const refs = new Set(open.map((t) => t.ref));
  const on = new Map<string, string[]>();
  for (const [blocker, set] of freeing(d.tasks)) if (refs.has(blocker)) for (const y of set) if (refs.has(y)) on.set(y, [...(on.get(y) ?? []), blocker]);
  return { open, free: open.filter((t) => !on.has(t.ref)), behind: open.filter((t) => on.has(t.ref)).map((task) => ({ task, on: on.get(task.ref) as string[] })) };
}

const NO_LAUNCH = 'No launch list yet. Put launch tasks in a change folder with `launch` in its name, or say what launched means in `policyascode sources interview`.';

const taskLine = (t: PlanTask, waits: readonly string[] = []): string => `<li class="${t.done ? 'done' : 'open'}${t.kind === 'owner' ? ' owner' : ''}"><span class="box">${t.done ? '&#10003;' : ''}</span><span>${chip(t.kind)} <b>${esc(t.ref)}</b> ${inline(t.text)}${waits.length ? ` <span class="meta">waits for ${waits.map(esc).join(', ')}</span>` : ''}</span></li>`;

const PERIODS = [7, 28] as const;

const readiness: Render = (d) => {
  const all = launchTasks(d);
  if (!all.length) return empty(NO_LAUNCH);
  const p = launchPath(d);
  const done = all.length - p.open.length;
  const flow = d.flow;
  const pts = flow ? series(flow, 28) : [];
  const trailing = flow ? PERIODS.map((n) => {
    const s = series(flow, n);
    const added = s.reduce((a, x) => a + x.added, 0);
    const finished = s.reduce((a, x) => a + x.finished, 0);
    return [c('Window', `${n} days`, n), num('Added', added), num('Finished', finished), c('Finished for each added', added ? `${pct(finished, added)}%` : 'nothing added', added ? finished / added : -1)];
  }) : [];
  return `<div class="tiles">${tile(`${n0(done)} of ${n0(all.length)}`, 'launch tasks done')}${tile(n0(p.free.length), 'name no earlier launch task')}${tile(n0(p.behind.length), 'wait behind a launch task')}${tile(n0(p.open.filter((t) => t.kind === 'owner').length), 'of the open ones only the owner can take')}${tile(n0(d.tasks.filter((t) => !t.done).length), 'open tasks in the whole plan')}</div>
<h3>The launch path</h3>${p.open.length ? '' : empty('Every launch task is done.')}
${p.free.length ? `<h4>Not waiting on another launch task (${p.free.length})</h4><ul class="tasks">${p.free.map((t) => taskLine(t)).join('')}</ul>` : ''}
${p.behind.length ? `<h4>Waiting behind a launch task (${p.behind.length})</h4><ul class="tasks">${p.behind.map((x) => taskLine(x.task, x.on)).join('')}</ul>` : ''}
<h3>Tasks added and finished</h3>${flow && pts.length ? `<p class="meta">Whole plan, from the git history of the task files, ${esc(pts[0]?.day ?? '')} to ${esc(pts.at(-1)?.day ?? '')}.</p>${table(['Window', 'Added', 'Finished', 'Finished for each added'], trailing, 'trailing')}` : empty(flow ? 'No task was added or finished in the git history of the last 29 days, so there is no pace to show.' : 'There is no git history here, so the pace is not known. Commit the plan and build the page again.')}`;
};

const launchList: Render = (d) => {
  const all = launchTasks(d);
  if (!all.length) return empty(NO_LAUNCH);
  const open = all.filter((t) => !t.done);
  const owner = open.filter((t) => t.kind === 'owner').length;
  const means = d.interview?.find((q) => q.label === 'Launched means')?.answer;
  return `${means ? `<p class="lede">Launched means: ${esc(means)} <span class="meta">From your interview.</span></p>` : ''}<div class="tiles">${tile(`${n0(all.length - open.length)} of ${n0(all.length)}`, 'launch tasks done')}${tile(n0(open.length), 'open tasks that hold launch')}${tile(n0(owner), 'of them only the owner can take')}${tile(n0(open.length - owner), 'of them agents run')}</div><ul class="tasks">${all.map((t) => taskLine(t)).join('')}</ul>`;
};

// ---- products -----------------------------------------------------------------------------

const byProduct: Render = (d) => {
  if (!d.tasks.length) return empty('The plan has no tasks yet.');
  const frees = freeing(d.tasks);
  const blocked = new Set([...frees.values()].flatMap((s) => [...s]));
  const row = (name: string, html: string, ts: readonly PlanTask[]) => {
    const open = ts.filter((t) => !t.done);
    const agent = open.filter((t) => t.kind === 'agent');
    const waiting = agent.filter((t) => blocked.has(t.ref)).length;
    return [c('Product', html), num('Left', open.length), num('Blocked', open.filter((t) => blocked.has(t.ref)).length), num('Operator and owner', open.length - agent.length), num('Agent', agent.length), num('Agent ready', agent.length - waiting), num('Agent waiting', waiting)];
  };
  const list = products(d);
  const rows = [...list.map((p) => row(p.name, esc(p.name), p.tasks)), ...(list.length > 1 ? [row('All', '<b>All products</b>', d.tasks)] : [])];
  return `<p class="meta">Open tasks by product: the repo a task line names, or the product of the source it came from. A task waiting on another written in the plan counts as waiting.</p>${table(['Product', 'Left', 'Blocked', 'Operator and owner', 'Agent', 'Agent ready', 'Agent waiting'], rows, 'by-product-table')}`;
};

const eachProduct: Render = (d, s) => {
  if (!d.tasks.length) return empty('The plan has no tasks yet.');
  const top = typeof s.options.top === 'number' ? s.options.top : 10;
  return products(d).map((p) => {
    const open = p.tasks.filter((t) => !t.done);
    const rows = open.slice(0, top).map((t) => [c('Task', `<b>${esc(t.ref)}</b>`), c('Kind', chip(t.kind)), c('What', inline(t.text)), c('Source', source(t))]);
    return `<h3>${esc(p.name)}</h3>${meter(p.tasks.length - open.length, p.tasks.length)}<p class="meta">${n0(p.tasks.length - open.length)} of ${n0(p.tasks.length)} tasks done.${open.length > top ? ` The first ${top} of ${n0(open.length)} open tasks.` : ''}</p>${rows.length ? table(['Task', 'Kind', 'What', 'Source'], rows, `product-${p.key || 'none'}`) : empty('Every task of this product is done.')}`;
  }).join('');
};

// ---- what was added -----------------------------------------------------------------------

const taskTimeline: Render = (d, s) => {
  const dates = d.dates ?? {};
  const top = typeof s.options.top === 'number' ? s.options.top : 100;
  const rows = d.tasks.filter((t) => dates[t.ref]).map((t) => ({ t, ...(dates[t.ref] as { added?: string; finished?: string; sha?: string }) }))
    .sort((a, b) => (b.added ?? b.finished ?? '').localeCompare(a.added ?? a.finished ?? '') || a.t.ref.localeCompare(b.t.ref, 'en', { numeric: true }))
    .slice(0, top)
    .map(({ t, added, finished, sha }) => [c('Added', added ? day(added) : 'before the history read'), c('Finished', finished ? `${day(finished)}${sha ? ` <code>${esc(sha.slice(0, 7))}</code>` : ''}` : 'open'), c('Task', `<b>${esc(t.ref)}</b>`), c('Product', esc(productName(d, productKey(t)))), c('What', inline(t.text))]);
  if (!rows.length) return empty('No task has a date yet. The dates come from the git history of the task files over the last 29 days, so commit the plan and build the page again.');
  return `<p class="meta">When each task was added and finished, from the git history of the last 29 days.</p>${table(['Added', 'Finished', 'Task', 'Product', 'What'], rows, 'task-timeline-table')}`;
};

const mockups: Render = (d) => {
  const designs = d.designs ?? [];
  if (!designs.length) return empty('No design or mockup folder is accepted as a source. Run `policyascode sources`, turn one on or add it, then `policyascode sources build`. Only file names and dates are read.');
  const rows = [...designs].sort((a, b) => b.changed.localeCompare(a.changed) || a.name.localeCompare(b.name, 'en')).map((m) => [c('Changed', esc(m.changed), Date.parse(m.changed)), text('Design', m.name), text('Source', m.source), text('Product', m.product)]);
  const by = new Map<string, number>();
  for (const m of designs) by.set(m.changed.slice(0, 7), (by.get(m.changed.slice(0, 7)) ?? 0) + 1);
  const months = [...by].sort(([a], [b]) => b.localeCompare(a));
  const max = Math.max(...months.map(([, n]) => n));
  return `<p class="meta">Names and dates only. No screen is opened.</p><h3>Timeline</h3>${months.map(([m, n]) => `<div><span class="meta">${esc(m)}: ${n0(n)} changed</span><div class="bar" role="img" aria-label="${esc(m)}: ${n} designs changed"><span style="width:${((n / max) * 100).toFixed(1)}%;background:var(--accent)"></span></div></div>`).join('')}<h3>Designs</h3>${table(['Changed', 'Design', 'Source', 'Product'], rows, 'mockups-table')}`;
};

// ---- work queue ---------------------------------------------------------------------------

const personTasks = (d: PlanData): PlanTask[] => d.tasks.filter((t) => !t.done && t.kind !== 'agent');

const operatorItems: Render = (d) => {
  const list = personTasks(d);
  if (!list.length) return empty(d.tasks.length ? 'No open task needs a person.' : 'The plan has no tasks yet.');
  const frees = freeing(d.tasks);
  const rows = list.map((t) => [c('Item', `<b>${esc(t.ref)}</b>`), c('Kind', chip(t.kind)), c('Product', esc(productName(d, productKey(t)))), num('Frees', frees.get(t.ref)?.size ?? 0), c('What', inline(t.text)), c('Written down in', source(t))]);
  return `<p class="meta">Every open operator step and owner decision, each once. Tap a row for the details; click a column to sort.</p>${table(['Item', 'Kind', 'Product', 'Frees', 'What', 'Written down in'], rows, 'operator-table')}`;
};

const sittings: Render = (d) => {
  const p = priority(d.tasks, { top: 50 });
  if (!p.sittings.length) return empty('No open task needs a person.');
  const rows = p.sittings.map((x) => [text('Where', x.where), text('Kind', x.kind), num('Open tasks', x.count), num('Frees', x.frees), c('Start with', x.refs.map((r) => `<code>${esc(r)}</code>`).join(' '))]);
  return `<p class="meta">Do one group in one sitting. The biggest first.</p>${table(['Where', 'Kind', 'Open tasks', 'Frees', 'Start with'], rows, 'sittings-table')}`;
};

const ownerWaiting: Render = (d) => {
  const list = d.tasks.filter((t) => !t.done && t.kind === 'owner');
  if (!list.length) return empty(d.tasks.length ? 'No open task waits on the owner.' : 'The plan has no tasks yet.');
  return `<p class="meta">Every open task only the owner can take.</p><ul class="tasks">${list.map((t) => taskLine(t)).join('')}</ul>`;
};

// ---- factory ------------------------------------------------------------------------------

const efficiency: Render = (d) => {
  const runs = d.factory.runs;
  if (!runs.length) return empty('No factory record yet. Workers write `openspec/factory/runs.jsonl`; the line appears after the first run.');
  const by = new Map<string, { minutes: number; finished: number; cost: number; costed: number }>();
  for (const r of runs) {
    const k = day(r.at);
    const x = by.get(k) ?? { minutes: 0, finished: 0, cost: 0, costed: 0 };
    x.minutes += r.minutes;
    x.cost += r.costUsd;
    if (!r.costUnknown) x.costed++;
    if (r.outcome === 'finished') x.finished++;
    by.set(k, x);
  }
  const days = [...by].sort(([a], [b]) => a.localeCompare(b)).slice(-14);
  const rate = days.map(([, x]) => (x.minutes ? x.finished / (x.minutes / 60) : 0));
  const top = Math.max(1, ...rate);
  const x = (i: number) => (days.length === 1 ? 275 : 46 + (i * 442) / (days.length - 1)).toFixed(1);
  const y = (v: number) => (150 - (v / top) * 130).toFixed(1);
  const svg = `<svg viewBox="0 0 520 180" class="chart" role="img" aria-label="Tasks finished per worker hour, by day"><line x1="40" y1="150" x2="510" y2="150" class="gridline"/><line x1="40" y1="20" x2="40" y2="150" class="gridline"/><text x="6" y="24" class="axis">${n1(top)}</text><text x="6" y="154" class="axis">0</text><polyline class="avg-finished" points="${rate.map((v, i) => `${x(i)},${y(v)}`).join(' ')}"/>${rate.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="3" fill="var(--info)"><title>${days[i]?.[0]}: ${n1(v)} per worker hour</title></circle>`).join('')}<text x="40" y="172" class="axis">${days[0]?.[0]}</text><text x="488" y="172" text-anchor="end" class="axis">${days.at(-1)?.[0]}</text></svg>`;
  const rows = days.map(([k, v], i) => [text('Day', k), num('Finished', v.finished), c('Worker hours', n1(v.minutes / 60), v.minutes), c('Per worker hour', n1(rate[i] as number), rate[i]), c('Cost', v.costed ? usd(v.cost) : 'none', v.cost)]).reverse();
  return `${svg}<p class="meta">Tasks finished per worker hour, the last ${days.length} days with a run.</p>${table(['Day', 'Finished', 'Worker hours', 'Per worker hour', 'Cost'], rows, 'efficiency-table')}`;
};

const outcomes: Render = (d) => {
  const value = valueFile(d);
  const names = [...new Set([...d.tasks.flatMap((t) => (t.outcome ? [t.outcome] : [])), ...Object.keys(value.outcomes)])].sort();
  if (!names.length) return empty('No task names an outcome yet. End a task line with `(outcome: name)`, then weigh it with `policyascode setup --step value`.');
  const rows = names.map((name) => {
    const ts = d.tasks.filter((t) => t.outcome === name);
    const refs = new Set(ts.map((t) => t.ref));
    const runs = d.factory.runs.filter((r) => refs.has(r.task));
    const dates = ts.filter((t) => !t.done).map((t) => valueOf(value, t, day(d.commit?.at ?? '1970-01-01')).neededBy).filter((x): x is string => !!x).sort();
    const v = value.outcomes[name];
    const cost = runs.reduce((a, r) => a + r.costUsd, 0);
    return [c('Outcome', `<code>${esc(name)}</code>`), v ? num('Weight', v.weight) : c('Weight', 'not weighed', 0), c('Launch critical', v?.launchCritical ? 'yes' : 'no'), c('Needed by', dates[0] ? esc(dates[0]) : 'none'), num('Open tasks', ts.filter((t) => !t.done).length), num('Done', ts.filter((t) => t.done).length), num('Runs', runs.length), c('Cost', runs.some((r) => !r.costUnknown) ? usd(cost) : 'none', cost)];
  });
  return `<p class="meta">What each outcome is worth, from <code>openspec/value.json</code>, and what the worker runs of its tasks cost. A weight, a launch flag or a date is yours to set.</p>${table(['Outcome', 'Weight', 'Launch critical', 'Needed by', 'Open tasks', 'Done', 'Runs', 'Cost'], rows, 'outcomes-table')}`;
};

// ---- models and machine -------------------------------------------------------------------

const models: Render = (d) => {
  const p = policyOf(d);
  let section: ReturnType<typeof readModels>;
  try { section = p ? readModels(p.frontMatter as unknown as Record<string, unknown>) : undefined; } catch { section = undefined; }
  if (!section) return empty('POLICY.md has no `models` section, so no model is chosen for a kind of task. Run `policyascode setup --step workers` to write one.');
  const named = [...(section.default ? [['default', section.default] as const] : []), ...(section.floor ? [['floor, for high risk tasks', section.floor] as const] : [])];
  const rows = [
    ...named.map(([k, v]) => [text('Task class', k), text('Model', v.model), text('Effort', v.effort ?? '')]),
    ...section.routes.map((r) => [text('Task class', Object.entries(r).filter(([k]) => !['model', 'effort', 'provider'].includes(k)).map(([k, v]) => `${k} ${String(v)}`).join(', ') || 'any'), text('Model', r.model), text('Effort', (r as { effort?: string }).effort ?? '')]),
  ];
  const ceil = [section.ceilings.task_usd !== null ? `${usd(section.ceilings.task_usd)} a task` : '', section.ceilings.day_usd !== null ? `${usd(section.ceilings.day_usd)} a day` : ''].filter(Boolean).join(', ');
  return `<p class="meta">The assistant is ${esc(section.assistant)}.${ceil ? ` Cost ceiling: ${esc(ceil)}.` : ' No cost ceiling is set.'} From the models section of <code>POLICY.md</code>.</p>${rows.length ? table(['Task class', 'Model', 'Effort'], rows, 'models-table') : empty('The models section names no model.')}`;
};

/** The live part of the machine panel: only on the page the background service writes. */
const liveMachine = (d: Parameters<Render>[0]): string => {
  const l = d.live;
  if (!l) return '';
  const head = l.serviceOn
    ? `Updated ${when(l.at)} by the background service, every ${l.intervalMinutes} minutes. If that time is more than two of those old, the service is not running. Workers started by the service: ${l.workers ? 'yes' : 'no'}.`
    : `The background service is off. These figures are from ${when(l.at)} and do not change. Turn it on with <code>policyascode service on</code>.`;
  const m = l.machine;
  const update = l.update ? `<p class="meta">${esc(l.update)}</p>` : '';
  if (!m) return `<p class="meta">${head}</p>${update}${empty('The load could not be read at that time.')}`;
  const r = m.load.reading;
  const day = l.today.length ? ` Highest CPU in the last day: ${Math.max(...l.today.map((s) => s.cpuPercent))}% over ${n0(l.today.length)} reading(s).` : '';
  const now = r ? `CPU ${Math.round(r.cpuPercent)}%, ${n0(r.memoryFreeMb)} MB free of ${n0(m.load.memoryTotalMb)} MB.` : 'The load could not be read.';
  const rows = m.sessions.map((s) => [text('Session', s.id), text('Kind', s.kind), c('CPU', s.cpuPercent === null ? 'not measured' : `${s.cpuPercent}%`, s.cpuPercent ?? 0), num('Memory MB', s.memoryMb), text('State', s.state), text('Task', s.task || s.tool)]);
  return `<p class="meta">${head}</p>${update}<p class="meta">${esc(m.banner)} ${now}${day}</p>${rows.length ? table(['Session', 'Kind', 'CPU', 'Memory MB', 'State', 'Task'], rows, 'live-sessions-table') : empty('No session or worker was running.')}`;
};

const machine: Render = (d) => {
  const live = liveMachine(d);
  const limits = d.files['POLICY.md'] ? policyOf(d)?.frontMatter as Record<string, unknown> | undefined : undefined;
  const work = limits?.work as Record<string, unknown> | undefined;
  const facts = work ? Object.entries(work).filter(([, v]) => typeof v === 'number' || typeof v === 'string').map(([k, v]) => [text('Setting', k), text('Value', String(v))]) : [];
  const claims = d.claims?.rows.length ? `<p class="meta">${n0(d.claims.rows.length)} claim(s) held at ${when(d.claims.at)}.</p>` : '';
  if (!facts.length && !claims && !live) return empty('Nothing about this machine is in the plan. Run `policyascode setup --step workers` to size the workers, and build with `policyascode plan page --claims` to see the sessions at work. Live load is shown by `policyascode watch`, not by this file.');
  return `${live}${claims}${facts.length ? `<p class="meta">The limits of the <code>work</code> section of <code>POLICY.md</code>. Live load is shown by <code>policyascode watch</code>.</p>${table(['Setting', 'Value'], facts, 'machine-table')}` : ''}`;
};

// ---- reference ----------------------------------------------------------------------------

const horizons: Render = (d) => {
  const rows = (d.strategy ?? []).flatMap((p) => p.horizons.map((h, i) => [num('Horizon', i + 1), text('From', p.title), text('What', h)]));
  return rows.length ? table(['Horizon', 'From', 'What'], rows, 'horizons-table') : empty('No horizons yet. Turn on a strategy source, run `policyascode sources draft` and keep a strategy part with its horizons.');
};

const progress: Render = (d) => {
  if (!d.changes.length) return empty('No change folder holds a task list yet.');
  const rows = d.changes.map((ch) => {
    const ts = d.tasks.filter((t) => t.change === ch.id);
    const done = ts.filter((t) => t.done).length;
    return [c('Change', `<a href="#${esc(ch.id)}">${esc(ch.title)}</a>`), c('Tasks done', `${n0(done)} of ${n0(ts.length)}`, done), c('Progress', meter(done, ts.length), pct(done, ts.length)), num('Waiting on the owner', ts.filter((t) => !t.done && t.kind === 'owner').length)];
  });
  return table(['Change', 'Tasks done', 'Progress', 'Waiting on the owner'], rows, 'progress-table');
};

export const SECTION_PANELS: Readonly<Record<string, Render>> = {
  'setup-steps': setupStepsPanel, plumbing, approvals, 'approvals-dashboard': approvalsDashboard, readiness, 'launch-list': launchList,
  'by-product': byProduct, 'each-product': eachProduct, 'task-timeline': taskTimeline, mockups, 'operator-items': operatorItems,
  websites, sittings, 'owner-waiting': ownerWaiting, 'factory-efficiency': efficiency, 'factory-outcomes': outcomes, models, machine, horizons, progress,
};

/** The short line a folded card shows beside its title, so a person knows what is inside before opening it. */
export function cardNote(id: string, d: PlanData): string {
  const open = d.tasks.filter((t) => !t.done);
  if (id === 'readiness' || id === 'launch-list') {
    const all = launchTasks(d);
    return all.length ? `${all.filter((t) => t.done).length} of ${all.length} launch tasks done` : 'no launch list yet';
  }
  if (id === 'setup-steps') { const s = setupSteps(d); return `${s.filter((x) => x.found).length} of ${s.length} steps done`; }
  if (id === 'operator-items') return `${open.filter((t) => t.kind !== 'agent').length} open`;
  if (id === 'owner-waiting') return `${open.filter((t) => t.kind === 'owner').length} open`;
  if (id === 'sources') return d.sources?.length ? `${d.sources.length} on` : 'none on';
  if (id === 'mockups') return d.designs?.length ? `${d.designs.length} designs` : '';
  return '';
}
