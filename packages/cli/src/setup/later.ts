import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { workCommand } from '../commands/work.js';
import { planRoot } from '../commands/plan.js';
import { frontMatterOf } from '../shared/reader.js';
import { readPlan } from '../plan/tasks.js';
import { checkModels, CONTEXT_DEFAULTS, MODELS_SCHEMA } from '../route/models.js';
import { BANNED_ACTIONS, HARD_LIMITS } from '../work/limits.js';
import { computeMeasures, MEASURES } from '../work/measures.js';
import { measureWorkers, ORCHESTRATION_SCHEMA, readMachine, readOrchestration } from '../work/orchestration.js';
import { RECORD_PATH } from '../work/record.js';
import { checkFactory, checkWork, FACTORY_SCHEMA, readFactory, WORK_DEFAULTS, WORK_SCHEMA } from '../work/section.js';
import { unsafeReason } from '../work/select.js';
import { FLOOR_PATH, readFloor } from '../work/floor.js';
import { loadValue, MAX_WEIGHT, MIN_WEIGHT, proposeValue, VALUE_SCHEMA, type ValueFile } from '../work/value.js';
import type { Ctx, Outcome } from './ctx.js';
import { notRun, setSections, showChange } from './diff.js';

// The later steps of the guided setup: value, workers, factory record and costs (wp-201 35.4 to 35.6). Each shows what it will write
// before it writes it, asks every question through the prompter, writes only its own part, and changes nothing on a second run.
// None of them makes a network call. The workers step can start the assistant for the one word floor probe, and only
// after a person at a terminal says yes.

const isMap = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

interface PolicyFile {
  path: string;
  text: string;
  fm: Record<string, unknown>;
}

/** POLICY.md and its front matter, or null after saying why the step cannot go on. */
function readPolicy(c: Ctx, step: string): PolicyFile | null {
  const path = join(c.cwd, c.file);
  if (!existsSync(path)) {
    c.io.out(`No ${c.file} yet. Run the rules step first: policyascode setup --step rules`);
    return null;
  }
  const text = readFileSync(path, 'utf8');
  const got = frontMatterOf(text, c.file);
  if (!('fm' in got)) {
    c.io.out(`${c.file} does not load (${got.problem}), so nothing is written. Fix it, then run policyascode setup --step ${step}.`);
    return null;
  }
  return { path, text, fm: got.fm };
}

const jsonText = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`;

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
};

// ---- value: the outcomes, the weights, the launch flags and the dates (30.19) ----

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The person's call, so a weight is written only when it is named: a blank answer leaves the outcome as a proposal. */
export async function valueStep(c: Ctx): Promise<Outcome> {
  const root = planRoot(c.cwd);
  const tasks = readPlan(root);
  if (tasks.length === 0) {
    c.io.out('No plan yet (step 5). Run policyascode setup --step plan, then this step.');
    return 'skipped';
  }
  const read = loadValue(root, c.file);
  for (const e of read.errors) c.io.out(`warning: ${e}`);
  const open = tasks.filter((t) => !t.done);
  const names = [...new Set(open.map((t) => t.outcome).filter((o): o is string => typeof o === 'string' && o !== ''))].sort();
  const known = Object.keys(read.value.outcomes).filter((n) => !names.includes(n));
  const all = [...names, ...known];
  if (all.length === 0) {
    c.io.out('No open task names an outcome yet. Add "(outcome: some-name)" to the tasks that serve one, then run policyascode setup --step value.');
    return 'skipped';
  }
  c.io.out(`Outcomes the plan names: ${all.join(', ')}. A weight runs ${MIN_WEIGHT} to ${MAX_WEIGHT}; a blank answer leaves the outcome unweighed.`);
  const next: ValueFile = { schema: VALUE_SCHEMA, outcomes: {}, neededBy: { ...read.value.neededBy }, proposals: {} };
  for (const name of all) {
    const have = read.value.outcomes[name];
    const ans = (await c.opts.prompter.ask(`value.weight.${name}`, `Weight for ${name}, ${MIN_WEIGHT} to ${MAX_WEIGHT}`, have ? String(have.weight) : '')).trim();
    if (ans === '') continue;
    const w = Number(ans);
    if (!Number.isInteger(w) || w < MIN_WEIGHT || w > MAX_WEIGHT) {
      c.io.out(`"${ans}" is not a whole number from ${MIN_WEIGHT} to ${MAX_WEIGHT}. ${name} stays unweighed.`);
      continue;
    }
    const critical = await c.opts.prompter.confirm(`value.launch.${name}`, `Is ${name} launch critical? It then ranks ahead of every score.`, have?.launchCritical === true);
    next.outcomes[name] = { weight: w, ...(critical ? { launchCritical: true } : {}) };
  }
  const refs = new Set(open.map((t) => t.ref));
  const haveDates = Object.entries(read.value.neededBy).map(([r, d]) => `${r}=${d}`).join(', ');
  const dates = (await c.opts.prompter.ask('value.needed_by', 'Tasks needed by a date, as task=YYYY-MM-DD, comma separated, or blank for none', haveDates)).trim();
  if (dates !== '') {
    next.neededBy = {};
    for (const part of dates.split(',').map((x) => x.trim()).filter(Boolean)) {
      const m = /^(.+?)\s*=\s*(\d{4}-\d{2}-\d{2})$/.exec(part);
      if (!m || !DATE.test(m[2]!) || Number.isNaN(Date.parse(`${m[2]}T00:00:00Z`))) c.io.out(`"${part}" is not task=YYYY-MM-DD, so it is left out.`);
      else if (!refs.has(m[1]!)) c.io.out(`"${m[1]}" is not an open task of the plan, so its date is left out.`);
      else next.neededBy[m[1]!] = m[2]!;
    }
  } else next.neededBy = {};
  next.proposals = proposeValue(tasks, next);
  const path = join(root, read.path);
  const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  let doc: Record<string, unknown> = {};
  if (before !== undefined) {
    const old = readJson(path);
    if (isMap(old)) doc = old;
  }
  const after = jsonText({ ...doc, schema: VALUE_SCHEMA, outcomes: next.outcomes, neededBy: sortedDates(next.neededBy), proposals: next.proposals });
  if (before === after) {
    c.io.out(`${read.path} already says this.`);
    return Object.keys(next.outcomes).length ? 'done' : 'skipped';
  }
  showChange(c.io, read.path, before, after);
  if (!(await c.opts.prompter.confirm('value.write', `Write ${read.path}?`, true))) return 'skipped';
  put(path, after);
  const n = Object.keys(next.outcomes).length;
  c.io.out(`Wrote ${read.path}: ${n} outcome${n === 1 ? '' : 's'} weighed, ${Object.keys(next.proposals).length} left as proposals. Weights, launch flags and dates are yours; the tuner never changes one.`);
  return n > 0 ? 'done' : 'skipped';
}

const sortedDates = (m: Record<string, string>): Record<string, string> => Object.fromEntries(Object.keys(m).sort().map((k) => [k, m[k]!]));

// ---- workers: this machine, the budget, the models and the context limits (33.2, 29.1, 33.1) ----

const WORD = /^[a-z0-9][a-z0-9 _.-]{0,39}$/;
const PROVIDER = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$/;

/** The trial ceiling the owner set: three workers. A person raises it in POLICY.md, up to the package's own. */
const TRIAL_CEILING = 3;

const intIn = (s: string, lo: number, hi: number): number | null => {
  const n = Number(s);
  return s.trim() !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};

export async function workersStep(c: Ctx): Promise<Outcome> {
  const pol = readPolicy(c, 'workers');
  if (!pol) return 'skipped';
  const { prompter } = c.opts;
  const work0 = isMap(pol.fm.work) ? pol.fm.work : {};
  const models0 = isMap(pol.fm.models) ? pol.fm.models : {};
  const orch = readOrchestration(pol.fm);
  const m = (c.opts.machine ?? readMachine)();
  const gb = (mb: number) => `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB`;
  c.io.out(`This machine: ${m.cores} cores, ${gb(m.memoryTotalMb)} of memory (${gb(m.memoryFreeMb)} free).`);

  // the worker count, under a ceiling the person can lower
  const ceilAns = await prompter.ask('workers.ceiling', `Most workers at once (the ceiling; ${TRIAL_CEILING} is the trial limit, lower it if you like)`, String(orch.maxWorkers ?? TRIAL_CEILING));
  const ceiling = intIn(ceilAns, 1, TRIAL_CEILING);
  if (ceiling === null) {
    c.io.out(`"${ceilAns}" is not a whole number from 1 to ${TRIAL_CEILING}. To go above the trial limit, set work.workers in ${c.file} by hand, up to ${HARD_LIMITS.maxWorkers}. Left ${c.file} as it is.`);
    return 'skipped';
  }
  const fit = measureWorkers(m, ceiling);
  c.io.out(`Workers: ${fit.reason}.`);
  const countAns = await prompter.ask('workers.count', `Workers to run, 1 to ${ceiling}`, String(typeof work0.workers === 'number' ? Math.min(work0.workers, fit.count) : fit.count));
  const workers = intIn(countAns, 1, ceiling);
  if (workers === null) {
    c.io.out(`"${countAns}" is not a whole number from 1 to ${ceiling}. Left ${c.file} as it is.`);
    return 'skipped';
  }

  // the time budget, the pull request cap and the safe task rules
  const budgetAns = await prompter.ask('workers.budget_minutes', `Minutes one worker gets, ${HARD_LIMITS.budgetMinutes.min} to ${HARD_LIMITS.budgetMinutes.max}`, String(typeof work0.budget_minutes === 'number' ? work0.budget_minutes : WORK_DEFAULTS.budgetMinutes));
  const budget = intIn(budgetAns, HARD_LIMITS.budgetMinutes.min, HARD_LIMITS.budgetMinutes.max);
  if (budget === null) {
    c.io.out(`"${budgetAns}" is not a whole number from ${HARD_LIMITS.budgetMinutes.min} to ${HARD_LIMITS.budgetMinutes.max}. Left ${c.file} as it is.`);
    return 'skipped';
  }
  const capAns = await prompter.ask('workers.pr_cap', `Open pull requests a worker may leave, 1 to ${HARD_LIMITS.prCap} (a file can lower the cap, never raise it)`, String(typeof work0.pr_cap === 'number' ? work0.pr_cap : HARD_LIMITS.prCap));
  const cap = intIn(capAns, 1, HARD_LIMITS.prCap);
  if (cap === null) {
    c.io.out(`"${capAns}" is not a whole number from 1 to ${HARD_LIMITS.prCap}. Left ${c.file} as it is.`);
    return 'skipped';
  }
  c.io.out(`Safe task rules: a worker takes only a task that says when it is done, that does not wait on an owner decision and that names no risky word (security, permissions, release, billing and the like). It never does these: ${BANNED_ACTIONS.map((b) => b.text).join('; ')}. You can add risky words, never remove one.`);
  const haveWords = Array.isArray(work0.risky_words) ? work0.risky_words.filter((w): w is string => typeof w === 'string').join(', ') : '';
  const wordsAns = (await prompter.ask('workers.risky_words', 'Extra words that make a task unsafe for a worker, comma separated, or blank', haveWords)).trim();
  const words = [...new Set(wordsAns.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean))];
  const badWord = words.find((w) => !WORD.test(w));
  if (badWord) {
    c.io.out(`"${badWord}" is not a lowercase word or short phrase. Left ${c.file} as it is.`);
    return 'skipped';
  }

  // the providers allowed, the routing table and the context limits
  const haveProviders = Array.isArray(models0.providers) ? models0.providers.filter((p): p is string => typeof p === 'string').join(', ') : 'anthropic';
  const provAns = (await prompter.ask('workers.providers', 'Providers allowed, comma separated (Anthropic only by default)', haveProviders || 'anthropic')).trim();
  const providers = [...new Set(provAns.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean))];
  if (providers.length === 0 || providers.some((p) => !PROVIDER.test(p))) {
    c.io.out(`"${provAns}" is not a list of provider names such as anthropic. Left ${c.file} as it is.`);
    return 'skipped';
  }
  const refOf = (x: unknown): string | undefined => (isMap(x) && typeof x.model === 'string' ? x.model : undefined);
  const haveRoutes = Array.isArray(models0.routes) ? models0.routes : [];
  const lowRoute = haveRoutes.find((r) => isMap(r) && r.risk === 'low');
  const ask = async (key: string, q: string, def: string): Promise<string | null> => {
    const a = (await prompter.ask(key, q, def)).trim();
    if (MODEL.test(a)) return a;
    c.io.out(`"${a}" is not a model name. Left ${c.file} as it is.`);
    return null;
  };
  c.io.out('Routing table: the assistant takes these short names as they are. A high risk task always gets the floor model; the rest follow the table.');
  const defModel = await ask('workers.model.default', 'Model for ordinary tasks', refOf(models0.default) ?? 'sonnet');
  if (!defModel) return 'skipped';
  const floorModel = await ask('workers.model.floor', 'Floor model for high risk tasks', refOf(models0.floor) ?? 'opus');
  if (!floorModel) return 'skipped';
  const lowModel = await ask('workers.model.low', 'Model for low risk tasks (docs, tests, wording)', refOf(lowRoute) ?? 'haiku');
  if (!lowModel) return 'skipped';
  const ctx0 = isMap(models0.context) ? models0.context : {};
  const windowAns = await prompter.ask('workers.context.window_tokens', 'Context window of the model, in tokens', String(typeof ctx0.window_tokens === 'number' ? ctx0.window_tokens : CONTEXT_DEFAULTS.window_tokens));
  const windowTokens = intIn(windowAns, 1000, 10_000_000);
  if (windowTokens === null) {
    c.io.out(`"${windowAns}" is not a whole number of tokens, 1000 or more. Left ${c.file} as it is.`);
    return 'skipped';
  }
  const shareAns = await prompter.ask('workers.context.max_share', 'Share of the window at which a worker hands off to a fresh session, above 0 up to 1', String(typeof ctx0.max_share === 'number' ? ctx0.max_share : CONTEXT_DEFAULTS.max_share));
  const share = Number(shareAns);
  if (!(share > 0 && share <= 1)) {
    c.io.out(`"${shareAns}" is not a share above 0 and up to 1. Left ${c.file} as it is.`);
    return 'skipped';
  }

  // the three parts: work, models (providers and routing table) and the context limits inside models
  const work = {
    ...work0,
    schema: WORK_SCHEMA,
    workers,
    budget_minutes: budget,
    pr_cap: cap,
    batch_size: typeof work0.batch_size === 'number' ? Math.min(work0.batch_size, workers) : Math.min(workers, WORK_DEFAULTS.batchSize),
    ...(words.length ? { risky_words: words } : {}),
  } as Record<string, unknown>;
  if (!words.length) delete work.risky_words;
  const provider = providers[0]!;
  const routes = haveRoutes.length ? haveRoutes : [{ risk: 'low', model: lowModel, provider }];
  const models = {
    ...models0,
    schema: MODELS_SCHEMA,
    providers,
    routes,
    default: { ...(isMap(models0.default) ? models0.default : {}), model: defModel, provider },
    floor: { ...(isMap(models0.floor) ? models0.floor : {}), model: floorModel, provider },
    context: { ...ctx0, window_tokens: windowTokens, max_share: share, cost_per_turn_multiple: typeof ctx0.cost_per_turn_multiple === 'number' ? ctx0.cost_per_turn_multiple : CONTEXT_DEFAULTS.cost_per_turn_multiple, max_restarts: typeof ctx0.max_restarts === 'number' ? ctx0.max_restarts : CONTEXT_DEFAULTS.max_restarts },
  } as Record<string, unknown>;
  const sections: [string, unknown][] = [['work', work], ['models', models]];
  // the ceiling is kept in the orchestration section when the first run choice made one
  if (isMap(pol.fm.orchestration) && ceiling !== orch.maxWorkers && (orch.maxWorkers !== null || ceiling < TRIAL_CEILING)) {
    sections.push(['orchestration', { ...pol.fm.orchestration, schema: ORCHESTRATION_SCHEMA, max_workers: ceiling }]);
  }
  const problems = [...checkWork(work), ...checkModels(models), ...(isMap(pol.fm.factory) ? checkFactory(pol.fm.factory, 'factory', work) : [])];
  if (problems.length) {
    c.io.out(`These settings would not be valid, so nothing is written:`);
    for (const p of problems.slice(0, 6)) c.io.out(`  ${p}`);
    return 'skipped';
  }
  let after: string;
  try {
    after = setSections(pol.text, sections);
  } catch (e) {
    c.io.out(`Could not write the settings: ${(e as Error).message}`);
    return 'skipped';
  }
  if (after === pol.text) c.io.out(`${c.file} already says this.`);
  else {
    showChange(c.io, c.file, pol.text, after);
    if (!(await prompter.confirm('workers.write', `Write the work, models and context settings to ${c.file}?`, true))) return 'skipped';
    writeFileSync(pol.path, after);
    c.io.out(`Wrote the work section (${workers} worker${workers === 1 ? '' : 's'}, ${budget} minutes), the models section (providers ${providers.join(', ')}, a routing table) and its context limits.`);
  }

  // the fixed floor: one word to the assistant on the cheapest model, which costs a few cents, so it asks
  const floor = readFloor(planRoot(c.cwd));
  const have = Object.values(floor.setups).flatMap((e) => e.models).find((x) => x.ok && x.asked === lowModel && x.floorTokens !== null);
  if (have && !c.forced) {
    c.io.out(`The fixed floor is already measured: ${have.floorTokens} tokens on ${lowModel}.`);
    return 'done';
  }
  if (!c.attended) {
    notRun(c, 'an unattended setup starts no assistant, so the fixed floor was not measured.', `work floor --probe --models ${lowModel}`);
    return 'skipped';
  }
  const probe = await prompter.confirm('workers.probe', `Measure the fixed floor now? It sends one word to the assistant on ${lowModel}, a real call that costs a few cents.`, true);
  if (!probe) {
    c.io.out(`Not measured. Later: policyascode work floor --probe --models ${lowModel}`);
    return 'done';
  }
  const lines: string[] = [];
  const code = await workCommand({ cwd: c.cwd, io: { out: (l) => lines.push(l), err: (l) => lines.push(l) }, file: c.file, sub: 'floor', probe: true, models: [lowModel] }, c.opts.work);
  const stored = Object.values(readFloor(planRoot(c.cwd)).setups).flatMap((e) => e.models).find((x) => x.asked === lowModel);
  if (code === 0 && stored?.ok && stored.floorTokens !== null) {
    c.io.out(`Fixed floor measured: ${stored.floorTokens} tokens before any work${stored.costUsd === null ? '' : `, $${stored.costUsd.toFixed(4)}`} on ${lowModel}. Stored in ${FLOOR_PATH.replace(/\\/g, '/')}.`);
  } else {
    for (const l of lines.slice(-3)) c.io.out(l);
    c.io.out(`The floor was not measured. Later: policyascode work floor --probe --models ${lowModel}`);
  }
  return 'done';
}

// ---- factory record: the record, the measures and the tuner in suggest mode (30.1, 30.2, 30.12) ----

const FACTORY_DIR = 'openspec/factory';
export const MEASURES_PATH = `${FACTORY_DIR}/measures.json`;

const fmt = (v: number | null, unit: string): string => {
  if (v === null) return 'no data';
  if (unit.startsWith('share')) return `${(v * 100).toFixed(0)}%`;
  if (unit.startsWith('dollars')) return `$${v.toFixed(2)}`;
  return v.toFixed(2);
};

export async function factoryStep(c: Ctx): Promise<Outcome> {
  const pol = readPolicy(c, 'factory');
  if (!pol) return 'skipped';
  const root = planRoot(c.cwd);
  const factory0 = isMap(pol.fm.factory) ? pol.fm.factory : {};
  const have = readFactory(pol.fm);
  const keepTuner = typeof factory0.tuner === 'string' && factory0.tuner !== 'suggest';
  const factory = { ...factory0, schema: FACTORY_SCHEMA, tuner: keepTuner ? factory0.tuner : 'suggest' };
  const problems = checkFactory(factory, 'factory', pol.fm.work);
  if (problems.length) {
    c.io.out(`The factory section would not be valid, so nothing is written:`);
    for (const p of problems.slice(0, 6)) c.io.out(`  ${p}`);
    return 'skipped';
  }
  let after: string;
  try {
    after = setSections(pol.text, [['factory', factory]]);
  } catch (e) {
    c.io.out(`Could not write the factory section: ${(e as Error).message}`);
    return 'skipped';
  }
  // the measures, computed from the record and the plan; with no runs yet each says so
  const tasks = readPlan(root);
  const open = tasks.filter((t) => !t.done);
  const m = computeMeasures([], { plan: { open: open.length, takeable: open.filter((t) => t.kind === 'agent' && unsafeReason(t) === null).length }, tasks });
  const computed: Record<string, { value: string; note: string }> = {};
  for (const d of MEASURES) {
    const v = m.values.find((x) => x.id === d.id)!;
    computed[d.name] = { value: fmt(v.value, d.unit), note: v.value === null ? 'no runs yet' : `${v.n} ${d.id === 'worker-takeable-share' ? 'open tasks' : 'runs'}` };
  }
  const mpath = join(root, MEASURES_PATH);
  const mbefore = existsSync(mpath) ? readFileSync(mpath, 'utf8') : undefined;
  const old = mbefore === undefined ? undefined : readJson(mpath);
  let measuresText: string | undefined;
  if (mbefore === undefined || c.forced) measuresText = jsonText({ ...(isMap(old) ? old : {}), ...computed });
  const rpath = join(root, RECORD_PATH);
  const needRecord = !existsSync(rpath);
  const needPolicy = after !== pol.text;
  const needMeasures = measuresText !== undefined && measuresText !== mbefore;
  c.io.out(`The run record is openspec/factory/runs.jsonl: one line for each worker run, with the model, the tokens, the cost and what became of the pull request. The measures read it.`);
  if (keepTuner) c.io.out(`The tuner is "${String(factory0.tuner)}" in ${c.file}. That is your choice, so it is left as it is.`);
  else c.io.out('The tuner starts in suggest mode: it proposes a change inside the ranges of the factory section and changes nothing itself.');
  if (!needRecord && !needPolicy && !needMeasures) {
    c.io.out('The factory record, the measures and the factory section are already in place.');
    return 'done';
  }
  if (needPolicy) showChange(c.io, c.file, pol.text, after);
  if (needRecord) c.io.out(`Will create ${RECORD_PATH.replace(/\\/g, '/')} (empty: no worker has run yet).`);
  if (needMeasures) showChange(c.io, MEASURES_PATH, mbefore, measuresText!);
  if (!(await c.opts.prompter.confirm('factory.write', 'Write these?', true))) return 'skipped';
  if (needPolicy) writeFileSync(pol.path, after);
  if (needRecord) put(rpath, '');
  if (needMeasures) put(mpath, measuresText!);
  c.io.out(`Done: the record, ${Object.keys(computed).length} measures (all "no data" until workers run) and the tuner in ${have.tuner === 'suggest' && !keepTuner ? 'suggest' : String(factory.tuner)} mode.`);
  return 'done';
}

// ---- costs: typed monthly bills, marked approximate (35.6) ----

export const COSTS_PATH = 'openspec/costs.json';
export const COSTS_SCHEMA = 'policyascode-costs/v1';

const BILL = /^([A-Za-z0-9][A-Za-z0-9 ._&+-]{0,39}?)\s*[:=]?\s*\$?\s*(\d{1,9}(?:\.\d{1,2})?)(?:\s*(?:\/\s*(?:mo|month)|a month|per month))?$/i;
/** Something a key or a token looks like: a prefix such as sk- or a long word that mixes letters and digits. */
const KEYISH = /\b(?:sk|pk|rk|ghp|gho|xox[bap]|AKIA)[-_][A-Za-z0-9_-]{6,}|\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b|\b(?:api[_ -]?key|secret|token|password)\b/i;

export interface Bill { vendor: string; usd: number }

/** Parses "Claude 400, GitHub 500" into bills. Returns the problems when any part is not a vendor and an amount, or looks like a key. */
export function parseBills(text: string): { bills: Bill[]; problems: string[] } {
  const bills: Bill[] = [];
  const problems: string[] = [];
  if (KEYISH.test(text)) return { bills, problems: ['that looks like a key or a token. This step never takes one; keys go to the hosted dashboard, which keeps them in its secret store'] };
  const seen = new Set<string>();
  for (const part of text.split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = BILL.exec(part);
    const usd = m ? Number(m[2]) : NaN;
    if (!m || !Number.isFinite(usd) || usd <= 0) {
      problems.push(`"${part}" is not a vendor and a monthly amount in dollars, such as Claude 400`);
      continue;
    }
    const vendor = m[1]!.trim();
    if (seen.has(vendor.toLowerCase())) problems.push(`"${vendor}" is listed twice`);
    seen.add(vendor.toLowerCase());
    bills.push({ vendor, usd });
  }
  return { bills, problems };
}

export async function costsStep(c: Ctx): Promise<Outcome> {
  const root = planRoot(c.cwd);
  const path = join(root, COSTS_PATH);
  const before = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  if (before !== undefined && !c.forced) {
    const old = readJson(path);
    const n = isMap(old) && Array.isArray(old.vendors) ? old.vendors.length : 0;
    c.io.out(`${COSTS_PATH} is there (${n} vendor${n === 1 ? '' : 's'}). Left as it is. To change it: policyascode setup --step costs`);
    return 'done';
  }
  const old = before === undefined ? undefined : readJson(path);
  const haveBills = isMap(old) && Array.isArray(old.vendors) ? old.vendors.filter((v): v is Record<string, unknown> => isMap(v) && typeof v.vendor === 'string' && typeof v.usd === 'number').map((v) => `${String(v.vendor)} ${String(v.usd)}`).join(', ') : '';
  c.io.out('Monthly bills as you know them, in dollars. They are kept as typed and marked approximate; nothing checks them against a bill. No key is asked for here.');
  const ans = (await c.opts.prompter.ask('costs.bills', 'Each vendor and its monthly bill, such as "Claude 400, GitHub 500", or blank to leave it for the hosted keys', haveBills)).trim();
  if (ans === '') {
    c.io.out('Left for the hosted keys: npx promptreports reads the costs once a key is added in the browser. The cost panel stays empty until then.');
    return 'skipped';
  }
  const { bills, problems } = parseBills(ans);
  if (problems.length || bills.length === 0) {
    for (const p of problems) c.io.out(`${p}.`);
    c.io.out(`Left ${COSTS_PATH} as it is.`);
    return 'skipped';
  }
  const after = jsonText({
    schema: COSTS_SCHEMA,
    period: 'month',
    currency: 'USD',
    source: 'typed',
    checked: false,
    approximate: true,
    vendors: bills.map((b) => ({ vendor: b.vendor, usd: b.usd, source: 'typed', approximate: true })),
    note: 'Typed by a person from their monthly bills. Not checked against any bill or key, so every figure is approximate.',
  });
  if (after === before) {
    c.io.out(`${COSTS_PATH} already says this.`);
    return 'done';
  }
  showChange(c.io, COSTS_PATH, before, after);
  if (!(await c.opts.prompter.confirm('costs.write', `Write ${COSTS_PATH}?`, true))) return 'skipped';
  put(path, after);
  const total = bills.reduce((s, b) => s + b.usd, 0);
  c.io.out(`Wrote ${COSTS_PATH}: ${bills.length} vendor${bills.length === 1 ? '' : 's'}, $${total.toFixed(2)} a month in all, typed and approximate.`);
  return 'done';
}
