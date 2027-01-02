import { parsePolicy } from '../../parse/index.js';
import { roleInfo, TEAM_OWNER } from '../../roles/index.js';
import { readModels, type ModelsSection } from '../../route/models.js';
import { valueOf, VALUE_SCHEMA, type ValueFile } from '../../work/value.js';
import { priority } from '../rank.js';
import { WORKBENCH_PATH, type BoardRun } from './board.js';
import { empty, esc, inline, n0, n1, table, tile, usd, when, type Col } from './html.js';
import type { PanelSetting, PlanData } from './types.js';

// The panels of the approved factory, models and roles mockups. Each reads only the data block of the page, so the file does all of it
// offline. Rows that only a hosted account or a person holds come from openspec/factory/workbench.json; without them the panel says so.

type Render = (d: PlanData, s: PanelSetting) => string;

const DAY = 86_400_000;
const text = (head: string, s: string): Col => ({ head, html: esc(s) });
const num = (head: string, n: number, shown = n0(n)): Col => ({ head, html: shown, v: n });
const money = (head: string, n: number | null): Col => (n === null ? { head, html: 'not reported', v: -1 } : num(head, n, usd(n)));
const share = (n: number | null): string => (n === null ? 'no data' : `${Math.round(n * 100)}%`);
const tiles = (all: readonly string[]): string => `<div class="tiles">${all.join('')}</div>`;
const meta = (html: string): string => `<p class="meta">${html}</p>`;
const NO_RUNS = 'No worker run with its model and tokens is recorded yet. `policyascode work` writes them to `openspec/factory/runs.jsonl`.';

const runs = (d: PlanData, days = 30): BoardRun[] => {
  const b = d.board;
  if (!b?.asOf) return [];
  const from = Date.parse(b.asOf) - days * DAY;
  return b.runs.filter((r) => Date.parse(r.endedAt) >= from);
};
const minutes = (r: BoardRun): number => Math.max(0, Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 60_000;
const finished = (r: BoardRun): boolean => r.outcome === 'merged' || r.outcome === 'open';
const spent = (list: readonly BoardRun[]): number | null => (list.some((r) => r.costUsd !== null) ? list.reduce((a, r) => a + (r.costUsd ?? 0), 0) : null);
const tokens = (r: BoardRun): number => (r.tokens ? r.tokens.new + r.tokens.cached + r.tokens.cacheWritten + r.tokens.output : 0);
const mean = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const measure = (d: PlanData, id: string): number | null => d.board?.measures.find((m) => m.id === id)?.value ?? null;

function grouped<T>(list: readonly T[], key: (x: T) => string): [string, T[]][] {
  const by = new Map<string, T[]>();
  for (const x of list) by.set(key(x), [...(by.get(key(x)) ?? []), x]);
  return [...by].sort(([a], [b]) => a.localeCompare(b, 'en'));
}

function front(d: PlanData): Record<string, unknown> | null {
  const raw = d.files['POLICY.md'];
  if (raw === undefined) return null;
  try { return parsePolicy(raw, 'POLICY.md').frontMatter as unknown as Record<string, unknown>; } catch { return null; }
}

function models(d: PlanData): ModelsSection | undefined {
  const f = front(d);
  try { return f ? readModels(f) : undefined; } catch { return undefined; }
}

function values(d: PlanData): ValueFile {
  const v = d.settings.valueWeights as Partial<ValueFile> | null;
  const map = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, never>) : {});
  return { schema: VALUE_SCHEMA, outcomes: map(v?.outcomes), neededBy: map(v?.neededBy), proposals: map(v?.proposals) };
}

/** The day the page counts from: the commit it was built from, so a rebuild gives the same page. */
const today = (d: PlanData): string => (d.commit?.at ?? d.board?.asOf ?? '1970-01-01').slice(0, 10);

/** The do these first list: every open task a person or a worker can take now, ranked as the command ranks it. */
const first = (d: PlanData) => {
  const p = priority(d.tasks, { value: values(d), today: today(d), top: 500, startTop: 500 });
  const seen = new Map([...p.personFrees, ...p.startNext].map((r) => [r.ref, r]));
  return [...seen.values()].sort((a, b) => Number(b.critical) - Number(a.critical) || b.score - a.score || a.ref.localeCompare(b.ref, 'en', { numeric: true }));
};

// ---- factory ------------------------------------------------------------------------------

const limits: Render = (d) => {
  const list = runs(d, 7);
  if (!list.length) return empty(NO_RUNS);
  const time = (pick: (r: BoardRun) => boolean) => list.filter(pick).reduce((a, r) => a + minutes(r), 0);
  const wait = (k: 'cap' | 'review' | 'redMain') => list.reduce((a, r) => a + (r.waitMs[k] ?? 0), 0) / 60_000;
  const causes: [string, number][] = [
    ['Finishing tasks', time(finished)], ['Waiting on the pull request cap', wait('cap')], ['Waiting on review or merge', wait('review')], ['Red main', wait('redMain')],
    ['Stopped at budget', time((r) => r.outcome === 'stopped-at-budget')], ['Failed or left', time((r) => r.outcome === 'failed' || r.outcome === 'abandoned')],
  ];
  const total = causes.reduce((a, [, m]) => a + m, 0);
  if (!total) return empty('The runs of the last 7 days took no time.');
  return `${meta('Worker hours of the last 7 days by cause. A wait is counted only when a run measured it.')}${table(['Cause', 'Hours', 'Share'], causes.map(([name, m]) => [text('Cause', name), num('Hours', m / 60, n1(m / 60)), num('Share', m / total, share(m / total))]), 'limits-table')}`;
};

const workers: Render = (d) => {
  const list = d.factory.runs;
  if (!list.length) return empty(NO_RUNS);
  const latest = grouped(list, (r) => r.worker || 'worker').map(([w, rs]) => [w, rs.at(-1) as (typeof list)[number]] as const);
  return `${meta('One row for each worker: its newest run in the record. Sessions running now are in the machine panel.')}${table(['Worker', 'Repo', 'Task', 'State', 'Minutes', 'Cost', 'Ended'], latest.map(([w, r]) => [text('Worker', w), text('Repo', r.repo), text('Task', r.task), text('State', r.outcome), num('Minutes', r.minutes), money('Cost', r.costUnknown ? null : r.costUsd), { head: 'Ended', html: when(r.at), v: Date.parse(r.at) }]), 'workers-table')}`;
};

const focus: Render = (d) => {
  const dated = Object.values(d.dates ?? {});
  const added = dated.filter((x) => x.added);
  const done = added.filter((x) => x.finished);
  const days = done.map((x) => (Date.parse(x.finished as string) - Date.parse(x.added as string)) / DAY).sort((a, b) => a - b);
  const median = days.length ? (days[Math.floor((days.length - 1) / 2)] as number) : null;
  const passed = runs(d, 7).flatMap((r) => r.passedOver);
  if (!runs(d).length && !added.length) return empty('Nothing says yet what was worked on: there is no worker run and no task date. Commit the plan and let a worker run.');
  const byRank = [...new Map(passed.map((p) => [p.ref, p])).values()].sort((a, b) => a.rank - b.rank);
  return `${tiles([
    tile(share(measure(d, 'top-ranked-hours-share')), 'of worker hours on a top 20 task'),
    tile(share(measure(d, 'best-tasks-finished-share')), 'of the best tasks a worker took were finished'),
    tile(n0(byRank.length), 'higher ranked tasks passed over'),
    tile(median === null ? 'no data' : `${n1(median)} days`, 'median time to finish'),
    tile(added.length ? share(done.length / added.length) : 'no data', 'of tasks added are finished'),
    tile(share(measure(d, 'finished-name-outcome-share')), 'of finished tasks serve a named outcome'),
  ])}${byRank.length ? table(['Rank', 'Task', 'Why a worker did not take it'], byRank.map((p) => [num('Rank', p.rank), text('Task', p.ref), text('Why a worker did not take it', p.reason)]), 'passed-over-table') : meta('No higher ranked task was passed over in the last 7 days of the record.')}`;
};

const cost: Render = (d) => {
  const typed = ((d.settings.costs as { vendors?: unknown } | null)?.vendors ?? []) as { vendor?: unknown; usd?: unknown }[];
  const bills = (Array.isArray(typed) ? typed : []).flatMap((v) => (typeof v?.vendor === 'string' && typeof v.usd === 'number' ? [[v.vendor, v.usd, 'openspec/costs.json, typed, approximate'] as const] : []));
  const list = runs(d, 7);
  const own = spent(list);
  const rows = [...(own === null ? [] : [['Worker runs, last 7 days', own, 'reported by the assistant'] as const]), ...bills];
  if (!rows.length) return empty('No cost is known: no run reported one and `openspec/costs.json` names no vendor. A vendor with no figure is left out, never guessed.');
  const per = (label: string, id: string) => [text('Cost per', label), money('Now', measure(d, id))];
  return `${table(['Vendor', 'Amount', 'Source'], rows.map(([v, n, src]) => [text('Vendor', v), money('Amount', n), text('Source', src)]), 'cost-vendors')}${meta('A typed bill is a month; the worker runs are 7 days. They are not added together.')}${list.length ? table(['Cost per', 'Now'], [per('Task finished', 'cost-per-task'), per('Pull request', 'cost-per-pull-request'), per('Outcome', 'cost-per-outcome')], 'cost-per') : ''}`;
};

const value: Render = (d) => {
  const v = values(d);
  const names = [...new Set([...d.tasks.flatMap((t) => (t.outcome ? [t.outcome] : [])), ...Object.keys(v.outcomes)])].sort();
  if (!names.length) return empty('No task names an outcome yet. End a task line with `(outcome: name)`, then weigh it.');
  const rows = names.map((name) => {
    const ts = d.tasks.filter((t) => t.outcome === name);
    const refs = new Set(ts.map((t) => t.ref));
    const hours = runs(d).filter((r) => refs.has(r.taskRef)).reduce((a, r) => a + minutes(r), 0) / 60;
    const by = ts.filter((t) => !t.done).map((t) => v.neededBy[t.ref]).filter((x): x is string => !!x).sort()[0];
    const o = v.outcomes[name];
    return [text('Outcome', name), num('Weight', o?.weight ?? 1), text('Launch critical', o?.launchCritical ? 'yes' : 'no'), text('Needed by', by ?? 'none'), num('Open tasks', ts.filter((t) => !t.done).length), num('Worker hours, 30 days', hours, n1(hours))];
  });
  return `${meta('A weight from 1 to 5 multiplies what a task clears. Change one in <code>openspec/value.json</code>, or run <code>policyascode setup --step value</code>; workers and the tuner cannot.')}${table(['Outcome', 'Weight', 'Launch critical', 'Needed by', 'Open tasks', 'Worker hours, 30 days'], rows, 'value-table')}`;
};

const doFirst: Render = (d, s) => {
  const list = first(d).slice(0, typeof s.options.top === 'number' ? s.options.top : 15);
  if (!list.length) return empty('No open task is ready to take.');
  const v = values(d);
  const rows = list.map((r, i) => {
    const t = d.tasks.find((x) => x.ref === r.ref);
    const w = valueOf(v, { ref: r.ref, outcome: t?.outcome ?? '' }, today(d)).weight;
    const why = [r.frees ? `frees ${r.frees} line(s)` : 'next in the order of the plan', r.critical ? 'launch critical' : '', r.neededBy ? `needed by ${r.neededBy}` : ''].filter(Boolean).join(', ');
    return [num('Rank', i + 1), text('Task', r.ref), text('For', r.kind === 'agent' ? 'Worker' : 'You'), num('Clears', r.frees), num('Value', w), { head: 'What', html: inline(r.text) }, text('Why it is here', why)];
  });
  return table(['Rank', 'Task', 'For', 'Clears', 'Value', 'What', 'Why it is here'], rows, 'first-table');
};

const NO_WAYS = 'Nothing to suggest yet. A suggestion needs enough runs in the record and a `work` section in `POLICY.md`.';
const ways: Render = (d) => {
  const list = d.board?.suggestions ?? [];
  if (!list.length) return empty(NO_WAYS);
  const rows = list.map((x) => [text('Measure', x.measure), text('Setting', x.setting), text('Change', `${x.from} to ${x.to}`), text('Bound', x.bound), num('Expected', x.gain, share(x.gain)), text('Why', x.because), text('State', x.person ? 'needs a person' : 'suggested')]);
  return `${meta('Nothing here has been applied.')}${table(['Measure', 'Setting', 'Change', 'Bound', 'Expected', 'Why', 'State'], rows, 'ways-table')}`;
};

// ---- models and context -------------------------------------------------------------------

const modelsSummary: Render = (d) => {
  const list = runs(d);
  if (!list.length) return empty(NO_RUNS);
  const ctx = list.flatMap((r) => (r.context ? [r.context] : []));
  const floor = mean(ctx.flatMap((c) => (c.floorTokens === null ? [] : [c.floorTokens])));
  const peak = mean(ctx.map((c) => c.peakContextTokens));
  const unused = mean(ctx.flatMap((c) => (c.unusedShare === null ? [] : [c.unusedShare])));
  const total = spent(list);
  const merged = list.filter((r) => r.outcome === 'merged' && r.costUsd !== null);
  const per = merged.length ? (spent(merged) as number) / merged.length : null;
  const providers = models(d)?.providers;
  return tiles([
    tile(total === null ? 'not reported' : usd(total), 'AI spend of the worker runs, 30 days'),
    tile(per === null ? 'no data' : usd(per), 'cost per merged task'),
    tile(floor === null ? 'no data' : n0(floor), 'tokens fixed floor a session'),
    tile(peak === null ? 'no data' : n0(peak), 'tokens at the largest point of a run'),
    tile(share(unused), 'of tokens never used again'),
    tile(n0(list.reduce((a, r) => a + (r.restarts ?? 0), 0)), 'restarts from a handoff'),
    tile(providers?.length ? providers.join(', ') : 'the assistant in use', 'allowed providers'),
  ]);
};

const modelsWorkers: Render = (d) => {
  const list = runs(d).slice(-12).reverse();
  if (!list.length) return empty(NO_RUNS);
  const rows = list.map((r) => [text('Task', r.taskRef), text('Repo', r.repo), text('Model', r.model ?? 'not reported'), text('Effort', r.effort ?? ''), num('Context', r.context?.peakContextTokens ?? 0, r.context ? n0(r.context.peakContextTokens) : 'not read'), money('Cost', r.costUsd), text('State', r.outcome)]);
  return `${meta('The newest runs, with the model that cost the most in each.')}${table(['Task', 'Repo', 'Model', 'Effort', 'Context', 'Cost', 'State'], rows, 'model-runs')}`;
};

const routing: Render = (d) => {
  const m = models(d);
  const classes = grouped(runs(d).filter((r) => r.class), (r) => `${r.class}\u0000${r.model ?? 'not reported'}`);
  const rows = classes.map(([key, list]) => {
    const [cls = '', model = ''] = key.split('\u0000');
    const merged = list.filter((r) => r.outcome === 'merged');
    const known = merged.filter((r) => r.reworkRounds !== null);
    const total = spent(list);
    const unchanged = known.length ? known.filter((r) => r.reworkRounds === 0).length / known.length : null;
    return [text('Task class', cls), text('Model', model), num('Runs, 30 days', list.length), num('Merge unchanged', unchanged ?? -1, share(unchanged)), money('Cost per merged task', total === null || !merged.length ? null : total / merged.length)];
  });
  const routes = (m?.routes ?? []).map((r) => [text('Rule', [r.kind, r.size, r.risk, r.repo].filter(Boolean).join(', ') || 'any'), text('Model', r.model), text('Effort', r.effort ?? '')]);
  if (!rows.length && !routes.length) return empty('No routing rule in the `models` section of `POLICY.md`, and no run names its task class.');
  return `${routes.length ? table(['Rule', 'Model', 'Effort'], routes, 'routes-table') : ''}${rows.length ? table(['Task class', 'Model', 'Runs, 30 days', 'Merge unchanged', 'Cost per merged task'], rows, 'routing-results') : ''}`;
};

const adapters: Render = (d) => {
  const m = models(d);
  const rows = [
    ['claude', 'anthropic', 'claude', 'built in'], ['droid', 'factory', 'droid', 'built in'],
    ...(m?.adapters ?? []).map((a) => [a.id, a.vendor, a.command, 'declared in POLICY.md']),
  ].map(([id = '', vendor = '', command = '', from = '']) => [text('Adapter', id), text('Provider', vendor), text('Command', command), text('From', from), text('In use', (m?.assistant ?? 'claude') === id ? 'yes' : 'no')]);
  return `${meta(`Allowed providers: ${esc(m?.providers?.join(', ') ?? 'only the provider of the adapter in use')}.`)}${table(['Adapter', 'Provider', 'Command', 'From', 'In use'], rows, 'adapters-table')}`;
};

const learner: Render = (d) => {
  const list = d.factory.learner ?? [];
  if (!list.length) return empty('The learner has proposed and changed nothing. It writes `openspec/factory/learner.json` once it has runs to compare.');
  const rows = [...list].reverse().map((m) => [text('Task class', m.class), text('From', m.from), text('To', m.to), text('State', m.step), text('Why', m.note)]);
  return table(['Task class', 'From', 'To', 'State', 'Why'], rows, 'learner-table');
};

const context: Render = (d) => {
  const ctx = runs(d).flatMap((r) => (r.context ? [r.context] : []));
  if (!ctx.length) return empty('No run read its stream, so the context is not measured. It is recorded when `work` reads the turns of a session.');
  const row = (what: string, xs: readonly number[], show: (n: number) => string) => {
    const m = mean(xs);
    return [text('Measure', what), num('Average a run', m ?? -1, m === null ? 'no data' : show(m)), num('Runs', xs.length)];
  };
  const some = (k: 'floorTokens' | 'cacheHitRate' | 'unusedShare') => ctx.flatMap((c) => (c[k] === null ? [] : [c[k] as number]));
  return table(['Measure', 'Average a run', 'Runs'], [
    row('Fixed floor: what a session spends before its task starts, tokens', some('floorTokens'), n0),
    row('Largest context, tokens', ctx.map((c) => c.peakContextTokens), n0),
    row('Read from the cache', some('cacheHitRate'), share),
    row('Carried and never used again', some('unusedShare'), share),
    row('Files read more than once', ctx.map((c) => c.repeatedReads), n1),
    row('Turns', ctx.map((c) => c.turns), n1),
  ], 'context-table');
};

const restarts: Render = (d) => {
  const list = runs(d).filter((r) => r.restarts).reverse();
  if (!list.length) return empty('No run of the last 30 days restarted from a handoff.');
  return table(['Run', 'Task', 'Restarts', 'Largest context', 'Result'], list.map((r) => [text('Run', r.runId), text('Task', r.taskRef), num('Restarts', r.restarts ?? 0), num('Largest context', r.context?.peakContextTokens ?? 0, r.context ? n0(r.context.peakContextTokens) : 'not read'), text('Result', r.outcome)]), 'restarts-table');
};

const spendModels: Render = (d) => {
  const list = runs(d);
  if (!list.length) return empty(NO_RUNS);
  const total = spent(list);
  const rows = grouped(list, (r) => r.model ?? 'not reported').map(([model, rs]) => {
    const n = spent(rs);
    return [text('Model', model), money('Spend', n), num('Share', n !== null && total ? n / total : -1, n !== null && total ? share(n / total) : 'no data'), num('Runs', rs.length), num('Tokens', rs.reduce((a, r) => a + tokens(r), 0))];
  });
  return `${meta('What the assistants reported for the worker runs of the last 30 days. It is your provider bill, not part of any plan price.')}${table(['Model', 'Spend', 'Share', 'Runs', 'Tokens'], rows, 'spend-models')}`;
};

// ---- rows from workbench.json -------------------------------------------------------------

/** A panel whose rows a person or a hosted account holds: the list of workbench.json and the field of each column. */
function listed(list: string, id: string, cols: readonly (readonly [string, string])[], holds: string): Render {
  return (d) => {
    const rows = d.board?.workbench[list] ?? [];
    if (!rows.length) return empty(`${holds} This file holds none. They are read from the \`${list}\` list of \`${WORKBENCH_PATH}\`.`);
    return table(cols.map(([h]) => h), rows.map((r) => cols.map(([h, f]) => {
      const v = r[f];
      return typeof v === 'number' ? num(h, v) : { head: h, html: inline(v ?? '') };
    })), id);
  };
}

const spendKeys = listed('keys', 'spend-keys', [['Key', 'key'], ['Provider', 'provider'], ['Spend this month', 'spend'], ['Cap', 'cap'], ['Calls', 'calls'], ['State', 'state']], 'Spend by key comes from a hosted account.');
const spendProducts = listed('products', 'spend-products', [['Product', 'product'], ['Spend', 'spend'], ['Calls', 'calls'], ['What the model calls were for', 'purpose']], 'Spend by product comes from a hosted account.');
const capRows = listed('caps', 'caps-list', [['Who or what', 'who'], ['Cap a month', 'cap'], ['Used', 'used'], ['Alerts', 'alerts']], 'Caps for a person or an agent come from a hosted account.');

const caps: Render = (d, s) => {
  const m = models(d);
  const own = [['One task', m?.ceilings.task_usd ?? null], ['One day of workers', m?.ceilings.day_usd ?? null]] as const;
  return `${table(['Ceiling in POLICY.md', 'Dollars'], own.map(([k, v]) => [text('Ceiling in POLICY.md', k), v === null ? text('Dollars', 'not set') : money('Dollars', v)]), 'ceilings-table')}${capRows(d, s)}`;
};

// ---- roles --------------------------------------------------------------------------------

const roles: Render = (d) => {
  const r = d.board?.roles;
  if (!r) return empty('`POLICY.md` has no `roles` section. `policyascode init` writes one with every role held by you; `policyascode roles` checks it against GitHub.');
  const rows = r.rows.map((x) => {
    const gaps = r.gaps.filter((g) => g.role === x.id).map((g) => g.message);
    const from = x.holders[0]?.login;
    return [text('Role', x.label), text('Holders', x.holders.map((h) => h.login).join(', ') || 'nobody'), text('Needs on GitHub', x.codeOwner ? `${x.needs}, code owner` : x.needs), text('What it does', roleInfo(x.id).summary), text('Status', gaps.join('; ') || 'ok'), { head: 'Hand off', html: `<code>${esc(x.id === TEAM_OWNER ? 'policyascode roles assign <login> team-owner' : from ? `policyascode roles handoff ${from} <login> ${x.id}` : `policyascode roles assign <login> ${x.id}`)}</code>` }];
  });
  return `${meta('From the <code>roles</code> section of <code>POLICY.md</code>. GitHub is not asked when this file is built; <code>policyascode roles</code> checks each permission.')}${table(['Role', 'Holders', 'Needs on GitHub', 'What it does', 'Status', 'Hand off'], rows, 'roles-table')}`;
};

const orchestrator: Render = (d) => {
  const rows = [
    ...(d.board?.suggestions ?? []).map((x) => [text('Suggestion', `${x.setting} ${x.from} to ${x.to}`), text('Moves', x.measure), text('Expected', share(x.gain)), text('Inside its bounds', x.person ? `no, ${x.bound}` : `yes, ${x.bound}`)]),
    ...(d.factory.learner ?? []).filter((m) => m.step === 'proposed').map((m) => [text('Suggestion', `Use ${m.to} for ${m.class}`), text('Moves', 'cost per merged task'), text('Expected', m.note), text('Inside its bounds', 'no, for a person')]),
  ];
  return rows.length ? table(['Suggestion', 'Moves', 'Expected', 'Inside its bounds'], rows, 'orchestrator-table') : empty('Nothing waits for the orchestrator: the record holds no suggestion.');
};

const FILLS: readonly (readonly [string, string, string, string])[] = [
  ['Factory tiles, workers, what limits output', 'the factory record', 'policyascode work', 'no'],
  ['Efficiency, ways to raise output, tuning log', 'the factory record and the tuner', 'policyascode work tune', 'no'],
  ['Cost by vendor, per task, per outcome', 'openspec/costs.json and the runs', 'policyascode setup --step costs', 'live reads need an account'],
  ['Are the workers on the right work', 'plan history, ranking and record', 'policyascode work', 'no'],
  ['Set the value of each outcome, do these first', 'openspec/value.json', 'policyascode setup --step value', 'no'],
  ['Models and context', 'the models section and the runs', 'policyascode setup --step workers', 'no'],
  ['Roles and hand off', 'the roles section of POLICY.md', 'policyascode roles', 'invites and scheduled hand offs'],
  ['Approver queue, let the policy decide', 'workbench.json', 'none', 'yes'],
  ['Go to market map and campaigns', 'workbench.json', 'none', 'yes'],
  ['Context steward and governor', 'workbench.json', 'none', 'yes'],
];
const fills: Render = () => `${meta('A panel with no source says so. <code>policyascode doctor</code> lists what is not set up.')}${table(['Panel', 'Source', 'Command', 'Needs an account'], FILLS.map(([a, b, c, e]) => [text('Panel', a), text('Source', b), text('Command', c), text('Needs an account', e)]), 'fills-table')}`;

export const BOARD_PANELS: Readonly<Record<string, Render>> = {
  'factory-limits': limits, 'factory-workers': workers, 'factory-focus': focus, 'factory-cost': cost, 'factory-value': value, 'factory-first': doFirst, 'factory-ways': ways,
  'models-summary': modelsSummary, 'models-workers': modelsWorkers, 'models-routing': routing, 'models-adapters': adapters, 'models-learner': learner, 'models-context': context, 'models-restarts': restarts,
  'spend-keys': spendKeys, 'spend-products': spendProducts, 'spend-models': spendModels, 'spend-caps': caps,
  'approver-queue': listed('approvals', 'approver-queue', [['Request', 'request'], ['From', 'from'], ['Risk', 'risk'], ['Waiting', 'waiting'], ['Track record of this kind', 'record']], 'Requests waiting for a person come from the approvals of a hosted account.'),
  'approver-rules': listed('policySuggestions', 'approver-rules', [['Suggestion', 'suggestion'], ['Track record', 'record'], ['Undone later', 'undone'], ['Items a week it would remove', 'items']], 'Rules to hand to the policy come from the record of decided approvals; `policyascode learn` suggests them from your sessions.'),
  'orchestrator-waiting': orchestrator,
  'gtm-map': listed('gtmMap', 'gtm-map', [['What', 'what'], ['Count', 'count'], ['Note', 'note']], 'What you can truthfully say comes from a hosted account.'),
  'gtm-shipped': listed('gtmShipped', 'gtm-shipped', [['Shipped', 'shipped'], ['When', 'when'], ['Proof', 'proof'], ['Audience that cares', 'audience']], 'Shipped work with proof comes from a hosted account.'),
  'gtm-campaigns': listed('campaigns', 'gtm-campaigns', [['Campaign', 'campaign'], ['Audience', 'audience'], ['Claims checked', 'claims'], ['State', 'state'], ['Cost', 'cost'], ['Meetings', 'meetings']], 'Campaigns come from a hosted account.'),
  'context-steward': listed('memoryProposals', 'context-steward', [['Proposal', 'proposal'], ['From', 'from'], ['Evidence', 'evidence'], ['If kept', 'effect']], 'Memory proposals come from the memory of a hosted account.'),
  governor: listed('governorChanges', 'governor', [['Change waiting', 'change'], ['Kind', 'kind'], ['By', 'by'], ['Effect', 'effect']], 'Rule and access changes that wait come from a hosted account.'),
  learned: listed('learned', 'learned', [['Learned from', 'from'], ['What it learned', 'learned'], ['What it changed', 'changed'], ['State', 'state']], 'What the system learned from decisions comes from a hosted account.'),
  roles,
  'roles-waiting': listed('membersWaiting', 'roles-waiting', [['Member', 'member'], ['Joined', 'joined'], ['GitHub permission', 'permission'], ['Can hold', 'canHold']], 'Members waiting for a role come from a hosted account; `policyascode roles` lists repo members with no role.'),
  'roles-changes': listed('roleChanges', 'roles-changes', [['When', 'when'], ['Change', 'change'], ['By', 'by'], ['Where it shows', 'where']], 'Changes to roles come from a hosted account; the history of `POLICY.md` in git shows them here.'),
  'panel-sources': fills,
};
