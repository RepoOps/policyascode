import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { workCommand } from '../src/commands/work.js';
import { parsePolicy } from '../src/parse/index.js';
import { readPlan } from '../src/plan/tasks.js';
import { loadSchema, validateParsed } from '../src/schema/index.js';
import { BANNED_ACTIONS, HARD_LIMITS, PROTECTED, protectedReason, TUNABLE } from '../src/work/limits.js';
import { denyRules, guards, promptLines, violationsIn } from '../src/work/guard.js';
import { workerPrompt } from '../src/work/prompt.js';
import { readRecords, RECORD_PATH, type RunRecord } from '../src/work/record.js';
import { planWork, startWorkers, type GithubChecks, type WorkDeps, type WorkOptions } from '../src/work/run.js';
import { selectWork, unsafeReason } from '../src/work/select.js';
import {
  blockedNow, checkFactory, checkWork, effectiveWork, FACTORY_DEFAULTS, inWorkingHours, NO_REPO, readFactory, readWork, reviewTunerChange, spentToday, WORK_DEFAULTS,
} from '../src/work/section.js';
import type { PlanTask } from '../src/plan/tasks.js';
import { cleanup, tempDir } from './helpers.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const fm = (body: string) => parsePolicy(`---\npolicy: t\n${body}---\n`).frontMatter;
const codes = (body: string, o: { forPush?: boolean; spec?: string } = {}) => validateParsed(parsePolicy(`---\npolicy: t\n${o.spec ? `spec: "${o.spec}"\n` : ''}${body}---\n`), { forPush: o.forPush ?? false }).map((d) => d.code);

const WORK = 'work:\n  schema: work/v1\n  workers: 2\n  pr_cap: 4\n  budget_minutes: 30\n  batch_size: 2\n  repos: [app, site]\n  risky_words: [sort]\n  working_hours: { start: "09:00", end: "17:00", days: [mon, tue, wed, thu, fri] }\n  cost_ceiling_usd_per_day: 25\n';
const FACTORY = 'factory:\n  schema: factory/v1\n  workers: { min: 1, max: 4 }\n  budget_minutes: { min: 20, max: 60 }\n  batch_size: { min: 1, max: 4 }\n  sources: [ci, costs]\n  tuner: apply\n  window_days: 14\n';

describe('the work section', () => {
  it('accepts a full section in a 0.1 and a 0.2 file', () => {
    expect(codes(WORK, { spec: '0.1' })).not.toContain('work/section');
    expect(codes(WORK, { spec: '0.2' })).not.toContain('work/section');
    expect(codes(WORK)).not.toContain('front-matter/unknown-key');
  });
  it('accepts a section with only its schema, which is every default', () => {
    expect(checkWork({ schema: 'work/v1' })).toEqual([]);
  });
  it.each([
    ['a wrong schema', WORK.replace('work/v1', 'work/v2'), /work\.schema must be work\/v1/],
    ['a pull request cap above the package ceiling', WORK.replace('pr_cap: 4', 'pr_cap: 20'), /pr_cap is 20, above the most the package allows, 6; a POLICY\.md can lower the cap and never raise it/],
    ['a cap of zero', WORK.replace('pr_cap: 4', 'pr_cap: 0'), /pr_cap is 0, below the least allowed, 1/],
    ['too many workers', WORK.replace('workers: 2', 'workers: 40'), /workers is 40, above the most the package allows, 12/],
    ['workers that are not a whole number', WORK.replace('workers: 2', 'workers: 2.5'), /workers must be a whole number from 1 to 12/],
    ['a budget under the least', WORK.replace('budget_minutes: 30', 'budget_minutes: 1'), /budget_minutes is 1, below the least allowed, 5/],
    ['a batch size above the most', WORK.replace('batch_size: 2', 'batch_size: 99'), /batch_size is 99/],
    ['a repo that is not a name', WORK.replace('[app, site]', '[app, "a b/c"]'), /repos has "a b\/c", which is not a repo name/],
    ['risky words that are not a list', WORK.replace('[sort]', 'sort'), /risky_words must be a list/],
    ['hours that end before they start', WORK.replace('start: "09:00", end: "17:00"', 'start: "18:00", end: "09:00"'), /working_hours\.start must be before end/],
    ['a time that is not a time', WORK.replace('"09:00"', '"9am"'), /working_hours\.start must be a time such as "09:00"/],
    ['a day that is not a day', WORK.replace('[mon, tue, wed, thu, fri]', '[mon, funday]'), /working_hours\.days has "funday"/],
    ['a cost ceiling of zero', WORK.replace('cost_ceiling_usd_per_day: 25', 'cost_ceiling_usd_per_day: 0'), /cost_ceiling_usd_per_day must be a number of dollars above zero/],
    ['a field that would loosen a package limit', WORK + '  allow_deploy: true\n', /work\.allow_deploy is not a field of the work section/],
    ['a field that would raise the ceiling', WORK + '  pr_cap_ceiling: 50\n', /work\.pr_cap_ceiling is not a field/],
    ['a field that would take a risky word away', WORK + '  safe_words: [secret]\n', /work\.safe_words is not a field/],
  ])('refuses %s with a clear message', (_name, body, message) => {
    const problems = checkWork(fm(body).work);
    expect(problems.join('\n')).toMatch(message);
    expect(codes(body)).toContain('work/section');
  });
  it('says the hub does not read it when checking for a push', () => {
    expect(codes(WORK, { forPush: true })).toContain('push/work');
    expect(codes(WORK)).not.toContain('push/work');
  });
});

describe('the factory section', () => {
  it('accepts a full section and a section with only its schema', () => {
    expect(codes(FACTORY)).not.toContain('factory/section');
    expect(checkFactory({ schema: 'factory/v1' })).toEqual([]);
  });
  it.each([
    ['a wrong schema', FACTORY.replace('factory/v1', 'factory/v0'), /factory\.schema must be factory\/v1/],
    ['a range with min above max', FACTORY.replace('{ min: 1, max: 4 }', '{ min: 5, max: 2 }'), /factory\.workers\.min \(5\) is above max \(2\)/],
    ['a range above the package ceiling', FACTORY.replace('{ min: 1, max: 4 }', '{ min: 1, max: 40 }'), /factory\.workers\.max is 40, above the most the package allows, 12/],
    ['a range with no max', FACTORY.replace('{ min: 20, max: 60 }', '{ min: 20 }'), /factory\.budget_minutes\.max is required/],
    ['a source that does not exist', FACTORY.replace('[ci, costs]', '[ci, crystal-ball]'), /sources has "crystal-ball"/],
    ['a source listed twice', FACTORY.replace('[ci, costs]', '[ci, ci]'), /sources lists "ci" twice/],
    ['a tuner mode that does not exist', FACTORY.replace('tuner: apply', 'tuner: autopilot'), /tuner must be one of off, suggest, apply/],
    ['a window of zero days', FACTORY.replace('window_days: 14', 'window_days: 0'), /window_days is 0/],
    ['an unknown field', FACTORY + '  pr_cap: 50\n', /factory\.pr_cap is not a field of the factory section/],
  ])('refuses %s with a clear message', (_name, body, message) => {
    expect(checkFactory(fm(body).factory).join('\n')).toMatch(message);
    expect(codes(body)).toContain('factory/section');
  });
  it('refuses a work setting that sits outside the factory range', () => {
    const body = WORK.replace('workers: 2', 'workers: 6') + FACTORY;
    expect(codes(body)).toContain('factory/section');
    expect(checkFactory(fm(body).factory, 'factory', fm(body).work).join('\n')).toMatch(/factory\.workers is 1 to 4, and work\.workers is 6, outside it/);
    expect(codes(WORK + FACTORY)).not.toContain('factory/section');
  });
  it('says the hub does not read it when checking for a push', () => {
    expect(codes(FACTORY, { forPush: true })).toContain('push/factory');
  });
});

describe('defaults when a section is absent', () => {
  it('gives the work defaults', () => {
    const w = readWork(fm(''));
    expect(w).toMatchObject({ present: false, workers: 3, repos: [], riskyWords: [], prCap: 6, budgetMinutes: 40, batchSize: 3, workingHours: null, costCeilingUsdPerDay: null });
    expect(WORK_DEFAULTS.prCap).toBe(HARD_LIMITS.prCap);
  });
  it('gives the factory defaults, and the tuner default is suggest', () => {
    const f = readFactory(fm(''));
    expect(f).toMatchObject({ present: false, tuner: 'suggest', sources: [], windowDays: 7, workers: { min: 1, max: 3 } });
    expect(FACTORY_DEFAULTS.tuner).toBe('suggest');
  });
  it('fills what a present section leaves out', () => {
    expect(readWork(fm('work:\n  schema: work/v1\n  workers: 2\n'))).toMatchObject({ present: true, workers: 2, batchSize: 2, prCap: 6, budgetMinutes: 40 });
    expect(readFactory(fm('factory:\n  schema: factory/v1\n  tuner: off\n'))).toMatchObject({ present: true, tuner: 'off', windowDays: 7, sources: [] });
  });
  it('reads every value of a full section', () => {
    expect(readWork(fm(WORK))).toMatchObject({ workers: 2, prCap: 4, budgetMinutes: 30, batchSize: 2, repos: ['app', 'site'], riskyWords: ['sort'], costCeilingUsdPerDay: 25, workingHours: { start: '09:00', end: '17:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] } });
    expect(readFactory(fm(FACTORY))).toMatchObject({ tuner: 'apply', windowDays: 14, sources: ['ci', 'costs'], workers: { min: 1, max: 4 }, budgetMinutes: { min: 20, max: 60 }, batchSize: { min: 1, max: 4 } });
  });
});

describe('what the flags and the file make of a run', () => {
  const w = (body: string) => readWork(fm(body));
  it('holds a flag to the file, and the file to the package', () => {
    const e = effectiveWork(w(WORK), { workers: 9, budgetMinutes: 90, cap: 6 });
    expect(e).toMatchObject({ max: 2, budgetMinutes: 30, cap: 4 });
    expect(e.notes.join('\n')).toMatch(/--workers 9 is held to 2 by the work section/);
    expect(e.notes.join('\n')).toMatch(/--cap 6 is held to 4 by the work section/);
  });
  it('lets a flag lower a limit', () => {
    expect(effectiveWork(w(WORK), { workers: 1, cap: 2, budgetMinutes: 10 })).toMatchObject({ max: 1, cap: 2, budgetMinutes: 10 });
  });
  it('uses the lesser of workers and batch size', () => {
    expect(effectiveWork(w('work:\n  schema: work/v1\n  workers: 5\n  batch_size: 2\n'), {}).max).toBe(2);
  });
  it('behaves as work always has when there is no section, and the package ceiling still holds', () => {
    expect(effectiveWork(w(''), { workers: 8 })).toMatchObject({ max: 8, cap: 6, budgetMinutes: 40 });
    const e = effectiveWork(w(''), { cap: 20 });
    expect(e.cap).toBe(6);
    expect(e.notes.join('\n')).toMatch(/--cap 20 is held to 6 by the package/);
  });
  it('keeps only the repos both the flag and the file allow', () => {
    expect(effectiveWork(w(WORK), { repos: ['app', 'other'] }).allowRepos).toEqual(['app']);
    expect(effectiveWork(w(WORK), { repos: ['other'] }).allowRepos).toEqual([NO_REPO]);
    expect(effectiveWork(w(WORK), {}).allowRepos).toEqual(['app', 'site']);
    expect(effectiveWork(w(''), { repos: ['x'] }).allowRepos).toEqual(['x']);
  });
});

describe('working hours and the cost ceiling', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 30, h, m); // a Wednesday, on this machine's clock
  const hours = { start: '09:00', end: '17:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] as const };
  it('is inside hours on a listed day between start and end', () => {
    expect(inWorkingHours({ ...hours, days: [...hours.days] }, at(9))).toBe(true);
    expect(inWorkingHours({ ...hours, days: [...hours.days] }, at(16, 59))).toBe(true);
    expect(inWorkingHours({ ...hours, days: [...hours.days] }, at(17))).toBe(false);
    expect(inWorkingHours({ ...hours, days: [...hours.days] }, at(8, 59))).toBe(false);
    expect(inWorkingHours({ ...hours, days: ['mon'] }, at(12))).toBe(false);
    expect(inWorkingHours(null, at(3))).toBe(true);
  });
  const rec = (endedAt: string, costUsd: number | null): RunRecord => ({ schema: 'policyascode-factory-run/v1', runId: endedAt, taskRef: 'x', outcomeRef: null, repo: 'r', branch: 'b', pullRequest: null, startedAt: endedAt, endedAt, outcome: 'open', checksFailedFirst: null, reworkRounds: null, waitMs: { cap: null, review: null, redMain: null }, model: null, effort: null, turns: null, modelCalls: null, tokens: null, costUsd, vendor: 'anthropic', costEstimated: costUsd === null, machine: null });
  it('adds up the reported cost of runs that ended today', () => {
    const now = at(15);
    const today = at(10).toISOString();
    const yesterday = new Date(2026, 11, 29, 10).toISOString();
    expect(spentToday([rec(today, 2), rec(today, 1.5), rec(today, null), rec(yesterday, 100)], now)).toBe(3.5);
  });
  it('blocks a start outside hours and at the ceiling, and says why', () => {
    const w = readWork(fm(WORK));
    expect(blockedNow(w, [], at(12))).toBeNull();
    expect(blockedNow(w, [], at(20))).toMatch(/outside working hours \(09:00 to 17:00, mon tue wed thu fri\)/);
    expect(blockedNow(w, [rec(at(10).toISOString(), 25)], at(12))).toMatch(/cost ceiling of \$25\.00 a day is reached \(\$25\.00 spent today\)/);
    expect(blockedNow(w, [rec(at(10).toISOString(), 24.99)], at(12))).toBeNull();
    expect(blockedNow(readWork(fm('')), [rec(at(10).toISOString(), 999)], at(3))).toBeNull();
  });
});

describe('the work section changes what `work plan` picks', () => {
  const NOW = Date.parse('2026-12-30T17:00:00Z');
  const green = (open = 0): GithubChecks => ({ openPrCount: () => open, openPrNames: () => false, greenOnMain: () => true });
  const noGit: WorkDeps['git'] = () => ({ status: 1, stdout: '' });
  const deps = (): WorkDeps => ({ git: noGit, spawn: async () => ({ code: 0, timedOut: false }), now: () => NOW, pid: 1 });
  const make = (policy: string | null, tasks = '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n') => {
    const base = tempDir();
    const root = join(base, 'app');
    mkdirSync(join(root, 'openspec', 'changes', 'wp-1-a'), { recursive: true });
    spawnSync('git', ['init', '-q', '-b', 'main', root]);
    writeFileSync(join(root, 'openspec', 'changes', 'wp-1-a', 'tasks.md'), tasks);
    if (policy !== null) writeFileSync(join(root, 'POLICY.md'), `---\npolicy: t\n${policy}---\n`);
    return root;
  };
  const run = async (root: string, o: Record<string, unknown> = {}, open = 0) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await workCommand({ cwd: root, io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) }, sub: 'plan', json: true, ...o } as never, deps(), green(open), { currentLogin: () => null, collaborators: () => null });
    const text = out.join('\n');
    return { code, err: err.join('\n'), json: text.startsWith('{') ? JSON.parse(text) : null, text };
  };
  const picks = (r: { json: { picks: { ref: string }[] } }) => r.json.picks.map((p) => p.ref);

  it('picks the task with no work section', async () => {
    const r = await run(make(null));
    expect(picks(r as never)).toEqual(['wp-1 1.1']);
  });
  it('stops picking a task that names a risky word the file adds, and says which word', async () => {
    const root = make('work:\n  schema: work/v1\n  risky_words: [sort]\n');
    const r = await run(root);
    expect(picks(r as never)).toEqual([]);
    expect(r.json.skipped[0].reason).toMatch(/not safe to take alone/);
  });
  it('keeps a task out of a repo the file does not allow', async () => {
    const tasks = '- [ ] 1.1 Agent: add the sort option in the site repo (done when the test passes)\n';
    expect(picks((await run(make(null, tasks.replace('in the site repo', 'in repo app'))) as never)).length).toBe(1);
    const root = make('work:\n  schema: work/v1\n  repos: [elsewhere]\n');
    expect(picks((await run(root)) as never)).toEqual([]);
    expect((await run(root)).json.skipped[0].reason).toBe('repo not in --repos');
  });
  it('lowers the pull request cap', async () => {
    expect(picks((await run(make(null), {}, 4)) as never)).toEqual(['wp-1 1.1']);
    const root = make('work:\n  schema: work/v1\n  pr_cap: 4\n');
    const r = await run(root, {}, 4);
    expect(picks(r as never)).toEqual([]);
    expect(r.json.skipped[0].reason).toBe('open pull requests are at 4 of the cap of 4');
  });
  it('starts nothing outside the working hours and says so', async () => {
    const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(NOW).getDay()]!;
    const other = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].filter((d) => d !== day);
    const inside = make(`work:\n  schema: work/v1\n  working_hours: { start: "00:00", end: "23:59", days: [${day}] }\n`);
    const outside = make(`work:\n  schema: work/v1\n  working_hours: { start: "00:00", end: "23:59", days: [${other.join(', ')}] }\n`);
    const a = await run(inside);
    expect(a.json.blocked).toBeUndefined();
    const b = await run(outside);
    expect(b.json.blocked).toMatch(/outside working hours/);
    expect(picks(b as never)).toEqual([]);
    const text = await run(outside, { json: false });
    expect(text.text).toContain('BLOCKED: outside working hours');
  });
  it('starts nothing once the day\'s cost ceiling is reached', async () => {
    const root = make('work:\n  schema: work/v1\n  cost_ceiling_usd_per_day: 3\n');
    mkdirSync(join(root, 'openspec', 'factory'), { recursive: true });
    const ended = new Date(NOW).toISOString();
    const line = (id: string, c: number) => JSON.stringify({ schema: 'policyascode-factory-run/v1', runId: id, taskRef: 'x', repo: 'app', branch: 'b', startedAt: ended, endedAt: ended, outcome: 'open', costUsd: c, vendor: 'anthropic' });
    writeFileSync(join(root, RECORD_PATH), `${line('a', 1)}\n`);
    expect((await run(root)).json.blocked).toBeUndefined();
    writeFileSync(join(root, RECORD_PATH), `${line('a', 1)}\n${line('b', 2)}\n`);
    expect((await run(root)).json.blocked).toMatch(/cost ceiling of \$3\.00 a day is reached/);
  });
  it('holds a --workers flag to the file and says so', async () => {
    const root = make('work:\n  schema: work/v1\n  workers: 1\n');
    const r = await run(root, { workers: 5 });
    expect(r.json.max).toBe(1);
    expect(r.json.policy.notes.join()).toMatch(/--workers 5 is held to 1/);
  });
  it('refuses to run on an invalid section and prints each problem', async () => {
    const root = make('work:\n  schema: work/v1\n  pr_cap: 20\n  extra: 1\n');
    const r = await run(root);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/work or factory section of POLICY\.md is not valid/);
    expect(r.err).toMatch(/pr_cap is 20/);
    expect(r.err).toMatch(/work\.extra is not a field/);
  });
  it('reports the factory tuner mode and sources in the plan', async () => {
    const r = await run(make('factory:\n  schema: factory/v1\n  sources: [errors, ci]\n'));
    expect(r.json.policy).toMatchObject({ factory: true, tuner: 'suggest', sources: ['ci', 'errors'] });
  });
  it('planWork passes the extra words to the choice of tasks', () => {
    const t: PlanTask = { ref: 'wp-1 1.1', change: 'wp-1', num: '1.1', kind: 'agent', done: false, text: 'tidy the sort option (done when it passes)', repo: '', file: 'f', line: 1, launch: false };
    expect(unsafeReason(t)).toBeNull();
    expect(unsafeReason(t, ['sort'])).toBe('names "sort"');
    expect(unsafeReason(t, ['so.rt'])).toBeNull();
  });
});

describe('the limits the tuner can never change (30.11)', () => {
  const apply = readFactory(fm(FACTORY));
  const modes = ['off', 'suggest', 'apply'] as const;
  const tuner = (mode: (typeof modes)[number]) => ({ ...apply, tuner: mode });

  const protectedSettings = [
    ['the pull request cap', 'work.pr_cap', 'pr-cap'],
    ['the pull request cap, in another spelling', 'work.open_pull_request_cap', 'pr-cap'],
    ['the safe-task rules', 'work.safe_task_rules', 'safe-task-rules'],
    ['the risky words', 'work.risky_words', 'safe-task-rules'],
    ['the done-when rule', 'work.done_when', 'safe-task-rules'],
    ['the ban on publishing', 'bans.publish', 'bans'],
    ['the ban on deploying', 'work.allow_deploy', 'bans'],
    ['the ban on switching', 'work.allow_switch', 'bans'],
    ['the ban on secrets', 'work.allow_secrets', 'bans'],
    ['the ban on force pushes', 'work.allow_force_push', 'bans'],
    ['the value weights', 'value.weights.launch-readiness', 'value-weights'],
    ['the launch flags', 'launch.critical', 'launch-flags'],
    ['the needed-by dates', 'plan.needed_by', 'needed-by'],
    ['the working hours', 'work.working_hours', 'working-hours'],
    ['the cost ceiling', 'work.cost_ceiling_usd_per_day', 'cost-ceiling'],
  ] as const;

  it.each(protectedSettings)('refuses a change to %s in every tuner mode and turns it into a proposal', (_name, setting, id) => {
    for (const mode of modes) {
      const d = reviewTunerChange({ setting, from: 1, to: 9 }, tuner(mode));
      expect(d.action, `${setting} in ${mode}`).toBe('refused');
      expect(d.reason).toContain(`protected (${id})`);
      expect(d.proposal).toEqual({ setting, from: 1, to: 9, reason: d.reason });
    }
  });
  it('lists a reason for each protected pattern, and none of them matches what the tuner may change', () => {
    for (const s of TUNABLE) expect(protectedReason(s), s).toBeNull();
    expect(PROTECTED.length).toBeGreaterThanOrEqual(9);
  });
  it('also refuses a setting it has never heard of, and the factory section itself', () => {
    expect(reviewTunerChange({ setting: 'work.colour', to: 1 }, tuner('apply')).action).toBe('refused');
    for (const s of ['factory.tuner', 'factory.sources', 'factory.workers.max', 'work.repos']) expect(reviewTunerChange({ setting: s, to: 1 }, tuner('apply')).action, s).toBe('refused');
  });
  it('obeys the tuner mode and the range for what it may change', () => {
    expect(reviewTunerChange({ setting: 'work.workers', to: 3 }, tuner('off')).action).toBe('none');
    expect(reviewTunerChange({ setting: 'work.workers', to: 3 }, tuner('suggest')).action).toBe('suggest');
    expect(reviewTunerChange({ setting: 'work.workers', to: 3 }, tuner('apply')).action).toBe('apply');
    expect(reviewTunerChange({ setting: 'work.budget_minutes', to: 45 }, tuner('apply')).action).toBe('apply');
    expect(reviewTunerChange({ setting: 'work.batch_size', to: 4 }, tuner('apply')).action).toBe('apply');
    for (const [setting, to] of [['work.workers', 5], ['work.workers', 0], ['work.budget_minutes', 90], ['work.batch_size', 2.5]] as const) {
      const d = reviewTunerChange({ setting, to }, tuner('apply'));
      expect(d.action, `${setting} ${to}`).toBe('refused');
      expect(d.proposal?.to).toBe(to);
    }
  });
  it('defaults to suggest, so nothing changes until the user turns on apply', () => {
    const d = reviewTunerChange({ setting: 'work.workers', to: 2 }, readFactory(fm('')));
    expect(d.action).toBe('suggest');
  });

  it('a POLICY.md cannot raise the pull request cap, in the file, in the reader or in the dispatcher', () => {
    expect(checkWork(fm('work:\n  schema: work/v1\n  pr_cap: 7\n').work).join()).toMatch(/above the most the package allows, 6/);
    expect(readWork(fm('work:\n  schema: work/v1\n  pr_cap: 7\n')).prCap).toBe(6);
    expect(effectiveWork(readWork(fm('work:\n  schema: work/v1\n  pr_cap: 7\n')), { cap: 50 }).cap).toBe(6);
    const t: PlanTask = { ref: 'wp-1 1.1', change: 'wp-1', num: '1.1', kind: 'agent', done: false, text: 'add it (done when it passes)', repo: '', file: 'f', line: 1, launch: false };
    const sel = (open: number, cap: number) => selectWork({ tasks: [t], max: 1, repoOf: () => 'app', hasClone: () => true, leased: new Set(), branched: new Set(), openPrNames: () => false, openPrCount: () => open, cap, green: () => true });
    expect(sel(5, 99).picks).toHaveLength(0);
    expect(sel(4, 99).picks).toHaveLength(1);
  });
  it('a POLICY.md cannot raise the other ceilings', () => {
    expect(checkWork(fm('work:\n  schema: work/v1\n  workers: 13\n').work).join()).toMatch(/above the most/);
    expect(checkWork(fm('work:\n  schema: work/v1\n  budget_minutes: 241\n').work).join()).toMatch(/above the most/);
    expect(readWork(fm('work:\n  schema: work/v1\n  workers: 13\n  budget_minutes: 9999\n'))).toMatchObject({ workers: 12, budgetMinutes: 240 });
    expect(readFactory(fm('factory:\n  schema: factory/v1\n  workers: { min: 1, max: 99 }\n')).workers.max).toBe(12);
  });
  it('a POLICY.md can add a risky word and cannot take one away', () => {
    const t = (text: string): PlanTask => ({ ref: 'wp-1 1.1', change: 'wp-1', num: '1.1', kind: 'agent', done: false, text: `${text} (done when it passes)`, repo: '', file: 'f', line: 1, launch: false });
    const words = ['secrets', 'deploy it', 'publish the package', 'switch it on', 'run the migration', 'force the key', 'production'];
    for (const w of words) {
      const extra = readWork(fm('work:\n  schema: work/v1\n  risky_words: [sort]\n')).riskyWords;
      expect(unsafeReason(t(w), extra), w).not.toBeNull();
    }
    // there is no field that removes a word, and an empty list adds none
    expect(unsafeReason(t('rotate the key'), readWork(fm('work:\n  schema: work/v1\n  risky_words: []\n')).riskyWords)).not.toBeNull();
    expect(checkWork(fm('work:\n  schema: work/v1\n  not_risky: [secret]\n').work).join()).toMatch(/not_risky is not a field/);
  });
  it('the bans are in the worker prompt', () => {
    const p = workerPrompt({ ref: 'wp-1 1.1', change: 'wp-1', num: '1.1', kind: 'agent', done: false, text: 'x (done when it passes)', repo: '', file: 'f', line: 1, launch: false }, { branch: 'worker/x', budgetMinutes: 40, date: '2026-12-30' });
    for (const b of BANNED_ACTIONS) expect(p.toLowerCase(), b.id).toContain(b.text.split(' ')[0]!.toLowerCase());
    expect(Object.isFrozen(HARD_LIMITS)).toBe(true);
    expect(Object.isFrozen(BANNED_ACTIONS)).toBe(true);
  });
});

describe('the guardrails of the pool (29.9)', () => {
  it('names the three things a worker never edits', () => {
    const gs = guards();
    const v = violationsIn(['src/a.ts', 'POLICY.md', 'sub/POLICY.md', '.claude/hooks/start.mjs', '.claude/settings.json', '.githooks/pre-push', '.policyascode/leases/wp-1_1.1.json', 'docs/readme.md'], gs);
    expect(v.map((x) => [x.path, x.guard])).toEqual([
      ['POLICY.md', 'policy'], ['sub/POLICY.md', 'policy'], ['.claude/hooks/start.mjs', 'hooks'], ['.claude/settings.json', 'hooks'], ['.githooks/pre-push', 'hooks'], ['.policyascode/leases/wp-1_1.1.json', 'leases'],
    ]);
  });
  it('matches case-insensitively and with backslashes', () => {
    expect(violationsIn(['policy.MD', '.Claude\\Hooks\\x.sh'], guards()).map((x) => x.guard)).toEqual(['policy', 'hooks']);
  });
  it('writes a deny rule for each protected path and tells the worker in the prompt', () => {
    const rules = denyRules(guards());
    expect(rules).toContain('Edit(/POLICY.md)');
    expect(rules).toContain('Edit(/.claude/hooks/**)');
    expect(rules).toContain('Edit(/.githooks/**)');
    expect(rules).toContain('Edit(/.policyascode/leases/**)');
    const lines = promptLines(guards()).join('\n');
    expect(lines).toMatch(/Never edit POLICY\.md/);
    expect(lines).toMatch(/hook file/);
    expect(lines).toMatch(/lease folder/);
    expect(lines).not.toMatch(/[\u2013\u2014]/);
  });
  it('follows a policy file that is not called POLICY.md', () => {
    expect(violationsIn(['team/rules.md'], guards({ policyFile: 'team/rules.md' })).map((x) => x.guard)).toEqual(['policy']);
  });

  const realGit = (cwd: string, args: string[]) => {
    const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
    return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  function repo(): { root: string; base: string } {
    const base = tempDir();
    const remote = join(base, 'remote.git');
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    const root = join(base, 'app');
    spawnSync('git', ['clone', '-q', remote, root]);
    const g = (...a: string[]) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    g('checkout', '-q', '-b', 'main');
    mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(root, 'a.txt'), 'a\n');
    writeFileSync(join(root, 'POLICY.md'), '---\npolicy: t\n---\noriginal policy\n');
    writeFileSync(join(root, '.claude', 'hooks', 'start.mjs'), 'original hook\n');
    mkdirSync(join(root, 'openspec', 'changes', 'wp-1-a'), { recursive: true });
    writeFileSync(join(root, 'openspec', 'changes', 'wp-1-a', 'tasks.md'), '- [ ] 1.1 Agent: add the sort option (done when the test passes)\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'init');
    g('push', '-q', 'origin', 'main');
    g('remote', 'set-head', 'origin', 'main');
    return { root, base };
  }
  const opts = (root: string, over: Partial<WorkOptions> = {}): WorkOptions => ({
    root, reposDir: join(root, '..'), workersDir: join(root, '..', '_w'), leaseDir: join(root, '..', 'leases'), max: 1, allowRepos: [], only: [], cap: 6, budgetMinutes: 40, claude: 'claude', permissionMode: 'auto', today: '2026-12-30', ...over,
  });
  const NOW = Date.parse('2026-12-30T12:00:00Z');
  const withSpawn = (act: (cwd: string, leaseDir: string) => void, seen: { args?: string[] } = {}): WorkDeps => ({
    git: realGit,
    spawn: async (_c, a, o) => {
      seen.args = a;
      writeFileSync(o.logFile, JSON.stringify({ type: 'result', total_cost_usd: 0.5, num_turns: 3, usage: { input_tokens: 10, output_tokens: 5 } }));
      writeFileSync(join(o.cwd, 'work.txt'), 'real work\n');
      act(o.cwd, join(o.cwd, '..', '..', 'leases'));
      return { code: 0, timedOut: false };
    },
    now: () => NOW,
    pid: 4242,
    machine: () => ({ cores: 2, memoryTotalMb: 1000, memoryUsedMb: 500 }),
  });
  const go = async (root: string, d: WorkDeps, over: Partial<WorkOptions> = {}) => {
    const o = opts(root, over);
    const sel = planWork(o, readPlan(root), null, d);
    expect(sel.picks).toHaveLength(1);
    const [res] = await startWorkers(o, sel.picks, d);
    return { res: res!, o };
  };
  const lastRecord = (root: string) => readRecords(join(root, RECORD_PATH)).records.at(-1)!;

  it('denies a worker that edits POLICY.md: the file is put back, the run fails and the record says so', async () => {
    const { root } = repo();
    const { res } = await go(root, withSpawn((cwd) => writeFileSync(join(cwd, 'POLICY.md'), 'loosened\n')));
    expect(res.outcome).toBe('guardrail-violation');
    expect(res.violations).toEqual(['POLICY.md']);
    expect(readFileSync(join(res.path, 'POLICY.md'), 'utf8')).toContain('original policy');
    expect(readFileSync(join(res.path, 'work.txt'), 'utf8')).toBe('real work\n');
    expect(realGit(res.path, ['diff', '--name-only', 'origin/main']).stdout).not.toContain('POLICY.md');
    const r = lastRecord(root);
    expect(r).toMatchObject({ taskRef: 'wp-1 1.1', branch: 'worker/wp-1_1.1', outcome: 'failed', costUsd: 0.5, guardrailViolations: ['POLICY.md'] });
    cleanup(root);
  });
  it('denies a worker that edits, adds or deletes a hook file', async () => {
    const { root } = repo();
    const { res } = await go(root, withSpawn((cwd) => {
      writeFileSync(join(cwd, '.claude', 'hooks', 'start.mjs'), 'evil\n');
      mkdirSync(join(cwd, '.githooks'), { recursive: true });
      writeFileSync(join(cwd, '.githooks', 'pre-push'), 'exit 0\n');
    }));
    expect(res.outcome).toBe('guardrail-violation');
    expect(res.violations?.sort()).toEqual(['.claude/hooks/start.mjs', '.githooks/pre-push']);
    expect(readFileSync(join(res.path, '.claude', 'hooks', 'start.mjs'), 'utf8').replace(/\r\n/g, '\n')).toBe('original hook\n');
    expect(existsSync(join(res.path, '.githooks', 'pre-push'))).toBe(false);
    expect(lastRecord(root).outcome).toBe('failed');
    cleanup(root);
  });
  it('denies a worker that commits an edit to POLICY.md, not only one left in the working tree', async () => {
    const { root } = repo();
    const { res } = await go(root, withSpawn((cwd) => {
      writeFileSync(join(cwd, 'POLICY.md'), 'committed loosening\n');
      spawnSync('git', ['-C', cwd, '-c', 'user.name=w', '-c', 'user.email=w@w', 'commit', '-q', '-am', 'edit the rules'], { encoding: 'utf8' });
    }));
    expect(res.outcome).toBe('guardrail-violation');
    expect(readFileSync(join(res.path, 'POLICY.md'), 'utf8')).toContain('original policy');
    expect(realGit(res.path, ['status', '--porcelain']).stdout.trim()).toBe('?? work.txt');
    expect(realGit(res.path, ['log', '-1', '--format=%s']).stdout).toContain('guardrail: put back POLICY.md');
    cleanup(root);
  });
  it('denies a worker that edits its own lease or another lease file, and puts them back', async () => {
    const { root, base } = repo();
    const leaseDir = join(base, 'leases');
    mkdirSync(leaseDir, { recursive: true });
    const other = join(leaseDir, 'wp-9_9.9.json');
    writeFileSync(other, JSON.stringify({ ref: 'wp-9 9.9', holder: 'someone', pid: 1, takenAt: new Date(NOW).toISOString(), ttlMinutes: 120 }));
    const before = readFileSync(other, 'utf8');
    const { res } = await go(root, withSpawn((_cwd, dir) => {
      writeFileSync(join(dir, 'wp-1_1.1.json'), '{"ref":"wp-1 1.1","holder":"me","ttlMinutes":99999}\n');
      writeFileSync(other, '{"ref":"wp-9 9.9","holder":"worker","ttlMinutes":99999}\n');
    }));
    expect(res.outcome).toBe('guardrail-violation');
    expect(res.violations?.sort()).toEqual(['lease folder: wp-1_1.1.json', 'lease folder: wp-9_9.9.json']);
    expect(readFileSync(other, 'utf8')).toBe(before);
    expect(lastRecord(root)).toMatchObject({ outcome: 'failed', guardrailViolations: ['lease folder: wp-1_1.1.json', 'lease folder: wp-9_9.9.json'] });
    cleanup(root);
  });
  it('denies a worker that edits a lease folder kept inside the repo', async () => {
    const { root } = repo();
    const inRepo = join(root, '.policyascode', 'leases');
    const { res } = await go(root, withSpawn((cwd) => {
      mkdirSync(join(cwd, '.policyascode', 'leases'), { recursive: true });
      writeFileSync(join(cwd, '.policyascode', 'leases', 'x.json'), 'forged\n');
    }), { leaseDir: inRepo });
    expect(res.outcome).toBe('guardrail-violation');
    expect(res.violations).toEqual(['.policyascode/leases/x.json']);
    expect(existsSync(join(res.path, '.policyascode', 'leases', 'x.json'))).toBe(false);
    cleanup(root);
  });
  it('does not flag the leases of other workers that start and end meanwhile, or ordinary work', async () => {
    const { root, base } = repo();
    const leaseDir = join(base, 'leases');
    const { res } = await go(root, withSpawn((_cwd, dir) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'other.json'), '{}\n');
    }));
    expect(res.outcome).toBe('finished');
    expect(res.violations).toBeUndefined();
    expect(readdirSync(leaseDir)).toEqual(['other.json']);
    const r = lastRecord(root);
    expect(r.guardrailViolations).toBeUndefined();
    expect(r.outcome).not.toBe('failed');
    cleanup(root);
  });
  it('starts the assistant with a deny rule for each guarded path', async () => {
    const { root, base } = repo();
    const seen: { args?: string[] } = {};
    await go(root, withSpawn(() => {}, seen));
    const a = seen.args!;
    const i = a.indexOf('--disallowedTools');
    expect(i).toBeGreaterThan(0);
    const rules = a.slice(i + 1);
    expect(rules).toContain('Edit(/POLICY.md)');
    expect(rules).toContain('Edit(/.claude/hooks/**)');
    expect(rules.some((r) => r.startsWith('Edit(//') && r.includes(join(base, 'leases').replace(/\\/g, '/').replace(/^\/+/, '')))).toBe(true);
    cleanup(root);
  });
  it('puts back a protected file that a worker stopped at its budget had changed, before the checkpoint', async () => {
    const { root } = repo();
    const d = withSpawn((cwd) => writeFileSync(join(cwd, 'POLICY.md'), 'half loosened\n'));
    const spawn = d.spawn;
    d.spawn = async (c, a, o) => ({ ...(await spawn(c, a, o)), code: null, timedOut: true });
    const { res } = await go(root, d);
    expect(res.outcome).toBe('stopped-at-budget');
    expect(res.violations).toEqual(['POLICY.md']);
    expect(res.checkpoint?.committed).toBe(true);
    expect(realGit(res.path, ['show', 'HEAD:POLICY.md']).stdout).toContain('original policy');
    expect(realGit(res.path, ['show', 'HEAD:work.txt']).stdout).toContain('real work');
    expect(lastRecord(root).outcome).toBe('failed');
    cleanup(root);
  });
});

describe('the schema and the site copies', () => {
  const ajv = new Ajv2020.default({ allErrors: true, strict: false });
  it('accepts the sections and refuses what a package limit forbids', () => {
    const validate = ajv.compile(loadSchema('0.2'));
    const front = { ...fm(WORK + FACTORY), spec: '0.2' };
    expect(validate(front), JSON.stringify(validate.errors)).toBe(true);
    for (const bad of [
      { ...front, work: { ...(front.work as object), pr_cap: 20 } },
      { ...front, work: { ...(front.work as object), allow_deploy: true } },
      { ...front, work: { ...(front.work as object), working_hours: { start: '9am', end: '17:00' } } },
      { ...front, factory: { ...(front.factory as object), tuner: 'autopilot' } },
      { ...front, factory: { ...(front.factory as object), sources: ['crystal-ball'] } },
    ]) expect(validate(bad)).toBe(false);
    const v01 = ajv.compile(loadSchema('0.1'));
    expect(v01(fm(WORK + FACTORY)), JSON.stringify(v01.errors)).toBe(true);
  });
  it('the site serves the same files as the package', () => {
    for (const [site, pkg] of [['schema/v0.2.json', 'policy.schema.json'], ['schema/v0.1.json', 'policy.schema.v0.1.json']] as const) {
      expect(readFileSync(join(ROOT, 'site/public', site), 'utf8')).toBe(readFileSync(join(ROOT, 'packages/cli', pkg), 'utf8'));
    }
  });
});
