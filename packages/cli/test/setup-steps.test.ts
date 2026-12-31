import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { doctorCommand } from '../src/commands/doctor.js';
import { setupCommand } from '../src/commands/setup.js';
import { parsePolicy } from '../src/parse/index.js';
import type { Permission } from '../src/roles/index.js';
import { readRoles } from '../src/roles/index.js';
import { parseBills } from '../src/setup/later.js';
import { readState } from '../src/setup/state.js';
import { readValue } from '../src/work/value.js';
import { readFloor } from '../src/work/floor.js';
import { checkFactory, checkWork, readFactory, readWork } from '../src/work/section.js';
import { checkModels, readModels } from '../src/route/models.js';
import type { Fetchers } from '../src/plan/build/types.js';
import { cleanup, tempDir } from './helpers.js';
import { fakeWork, gh, MACHINE, PLACES, pulls, recording, sink, asRepo } from './setup-fixture.js';
import { planFolder } from './plan-fixture.js';

// The steps of the guided setup that wp-201 35.4 to 35.7 wire: roles, plan and value, workers and models, the factory record and the
// costs, and the page and the offer at the end. Every question goes through the prompter and no test touches the network.

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) cleanup(d);
});

const OUTCOMES = `# Ship the app
- [ ] 1.1 Agent: app: build the login page (outcome: launch-ready) (done when the test passes)
- [ ] 1.2 Agent: app: write the first docs page (outcome: free-on-ramp) (done when the docs build)
- [ ] 1.3 Operator: sign in at the console (outcome: launch-ready)
`;
const withOutcomes = (): string => {
  const d = planFolder({ 'wp-1-first': OUTCOMES });
  dirs.push(d);
  return d;
};

const PEOPLE: Record<string, Permission> = { alice: 'admin', jo: 'write', kim: 'triage' };

async function setup(dir: string, extra: Partial<Parameters<typeof setupCommand>[0]> = {}) {
  asRepo(dir);
  const s = sink();
  const code = await setupCommand({ cwd: dir, io: s.io, yes: true, repoOnly: true, github: gh('alice', PEOPLE), pulls: pulls(), open: () => undefined, today: '2026-12-30', machine: MACHINE, work: fakeWork(), places: PLACES(), ...(extra.prompter ? { tty: true } : {}), ...extra });
  return { code, out: s.text(), err: s.errText() };
}

const policyOf = (dir: string) => parsePolicy(readFileSync(join(dir, 'POLICY.md'), 'utf8')).frontMatter;
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8');

/** POLICY.md after the rules step, with the roles section cut out, so the roles step starts from a file with none. */
async function withoutRoles(dir: string): Promise<void> {
  await setup(dir, { step: 'rules' });
  const lines = read(dir, 'POLICY.md').split('\n');
  const out: string[] = [];
  let skipping = false;
  for (const l of lines) {
    if (/^roles\s*:/.test(l)) skipping = true;
    else if (skipping && !/^\s/.test(l)) skipping = false;
    if (!skipping) out.push(l);
  }
  writeFileSync(join(dir, 'POLICY.md'), out.join('\n'));
  expect(readRoles(policyOf(dir))).toBeUndefined();
}

describe('roles, plan and value in the setup (35.4)', () => {
  it('makes the founder team owner of a file with no roles and offers each member a role by permission', async () => {
    const dir = withOutcomes();
    await withoutRoles(dir);
    const p = recording({ 'roles.assign.jo': 'approver', 'roles.assign.sam': 'team-owner', 'roles.pull_request': false });
    const r = await setup(dir, { step: 'roles', yes: false, prompter: p, github: gh('alice', { alice: 'admin', jo: 'write', sam: 'admin', kim: 'triage' }), noPr: true });
    expect(r.code).toBe(0);
    const roles = readRoles(policyOf(dir))!;
    expect(roles.team_owners).toEqual(['alice', 'sam']);
    expect(roles.holders.governor).toContain('alice');
    expect(r.out).toContain('would be the team owner and hold all six roles');
    // each member was offered the roles their permission allows
    expect(p.text['roles.assign.jo']).toContain('A write member can hold: approver');
    expect(p.text['roles.assign.jo']).not.toContain('team-owner');
    expect(p.text['roles.assign.sam']).toContain('team-owner');
    expect(p.asked).not.toContain('roles.assign.kim');
    expect(r.out).toContain('@kim has triage access and can hold no role');
    // the member roles were written, and a member with no admin could not be made team owner
    expect(readRoles(policyOf(dir))!.holders.approver).toContain('jo');
    expect(readRoles(policyOf(dir))!.team_owners).toContain('sam');
  });

  it('refuses a team owner who lacks admin, and refuses a role the permission does not allow', async () => {
    const dir = withOutcomes();
    await withoutRoles(dir);
    const before = read(dir, 'POLICY.md');
    const r = await setup(dir, { step: 'roles', github: gh('jo', PEOPLE) });
    expect(r.out).toContain('the team owner needs admin');
    expect(read(dir, 'POLICY.md')).toBe(before);
    expect(readState(dir).roles).toBe('skipped');
    // alice is admin and owner, and asks for a team owner role for jo, a write member: refused by the permission
    const ok = await setup(dir, { step: 'roles', yes: false, prompter: recording({ 'roles.assign.jo': 'team-owner', 'roles.pull_request': false }), noPr: true });
    expect(ok.out).toContain('@jo has write access and team owner needs admin');
    expect(readRoles(policyOf(dir))!.team_owners).toEqual(['alice']);
  });

  it('builds a plan as proposals from the repo files, reads no telemetry unless it is turned on, and sends nothing to GitHub by default', async () => {
    const dir = tempDir();
    dirs.push(dir);
    writeFileSync(join(dir, 'README.md'), '# App\n\n- [ ] Add a dark mode\n- [ ] Write the install guide\n');
    const calls: string[] = [];
    const fetchers: Fetchers = { gh: { orgRepos: () => null, issues: (r) => (calls.push(`issues ${r}`), []), pulls: (r) => (calls.push(`pulls ${r}`), []), runs: () => (calls.push('runs'), []), deployments: () => (calls.push('deployments'), []) } };
    const reviewAnswers = { on: ['README.md'] };
    const r = await setup(dir, { step: 'plan', fetchers, reviewAnswers });
    expect(r.out).toContain('No plan found yet.');
    expect(r.out).toContain('Step 5 of 11: sources');
    expect(r.out).toContain('2 new proposals, each with its source.');
    expect(r.out).toContain('(source: README.md:3)');
    const change = readdirSync(join(dir, 'openspec/changes'))[0]!;
    const rel = `openspec/changes/${change}/tasks.md`;
    expect(read(dir, rel).startsWith('<!-- policyascode:proposed -->')).toBe(true);
    expect(calls).toEqual([]);
    // a proposal is not accepted work: the step waits for a person to accept it
    expect(readState(dir).plan).toBe('skipped');
    expect(r.out).toContain('The plan has no accepted task yet');
    const accepted = await setup(dir, { step: 'plan', yes: false, prompter: recording({ 'plan.accept': true }) });
    expect(accepted.out).toContain('Found the plan: 1 change, 2 tasks, 0 done.');
    expect(read(dir, rel).startsWith('<!--')).toBe(false);
    expect(readState(dir).plan).toBe('done');
  });

  it('turns a telemetry source on only when asked, writes it to the factory section after showing it, and reads GitHub only on a yes', async () => {
    const dir = tempDir();
    dirs.push(dir);
    writeFileSync(join(dir, 'README.md'), '# App\n');
    expect(spawnSync('git', ['init', '-q'], { cwd: dir }).status).toBe(0);
    spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/app.git'], { cwd: dir });
    mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
    await setup(dir, { step: 'rules' });
    const calls: string[] = [];
    const fetchers: Fetchers = {
      gh: {
        orgRepos: () => null,
        issues: (repo) => (calls.push(`issues ${repo}`), [{ number: 7, title: 'Login fails', url: 'https://x/7', labels: [] }]),
        pulls: (repo) => (calls.push(`pulls ${repo}`), []),
        runs: (repo) => (calls.push(`runs ${repo}`), [{ name: 'test', conclusion: 'failure', url: 'https://x/run/1', branch: 'main', createdAt: '2026-12-29T10:00:00Z' }]),
        deployments: () => [],
      },
    };
    const p = recording({ 'sources.review': 'done' });
    const places = PLACES({ [basename(dir)]: 'acme/app' });
    const reviewAnswers = { on: ['github:acme/app', 'connector:ci'] };
    const r = await setup(dir, { step: 'plan', yes: false, prompter: p, fetchers, places, reviewAnswers });
    expect(r.out).toContain('+  sources:');
    expect(readFactory(policyOf(dir)).sources).toEqual(['ci']);
    expect(p.asked).toContain('plan.sources.write');
    expect(calls).toEqual(expect.arrayContaining(['issues acme/app', 'pulls acme/app', 'runs acme/app']));
    const proposed = readdirSync(join(dir, 'openspec/changes')).map((c) => read(dir, `openspec/changes/${c}/tasks.md`)).join();
    expect(proposed).toContain('Answer the request: Login fails (source: gh issue acme/app#7)');
  });

  it('weighs the outcomes the plan names, keeps a launch flag and a needed-by date, and changes nothing on a second run', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    const answers = { level: { choice: '3', scope: 'machine' }, value: { weight: { 'launch-ready': 5, 'free-on-ramp': 4 }, launch: { 'launch-ready': true }, needed_by: 'wp-1 1.1=2027-01-15, wp-1 9.9=2027-01-16' } };
    const r = await setup(dir, { step: 'value', yes: false, answers: undefined, prompter: (await import('../src/setup/prompter.js')).answersPrompter(answers) });
    expect(r.out).toContain('Outcomes the plan names: free-on-ramp, launch-ready');
    expect(r.out).toContain('"wp-1 9.9" is not an open task of the plan');
    const v = readValue(dir).value;
    expect(v.outcomes).toEqual({ 'free-on-ramp': { weight: 4 }, 'launch-ready': { weight: 5, launchCritical: true } });
    expect(v.neededBy).toEqual({ 'wp-1 1.1': '2027-01-15' });
    expect(readState(dir).value).toBe('done');
    const bytes = read(dir, 'openspec/value.json');
    const again = await setup(dir, { step: 'value', yes: false, prompter: (await import('../src/setup/prompter.js')).answersPrompter(answers) });
    expect(again.out).toContain('already says this');
    expect(read(dir, 'openspec/value.json')).toBe(bytes);
  });

  it('leaves an outcome unweighed with a blank answer and refuses a weight outside 1 to 5', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    const r = await setup(dir, { step: 'value' });
    // --yes takes the blank default for every weight: nothing is weighed for the person, and the outcomes stay proposals
    expect(readValue(dir).value.outcomes).toEqual({});
    expect(Object.keys(readValue(dir).value.proposals).sort()).toEqual(['free-on-ramp', 'launch-ready']);
    expect(readState(dir).value).toBe('skipped');
    const bad = await setup(dir, { step: 'value', answers: undefined, yes: false, prompter: recording({ 'value.weight.launch-ready': '9' }) });
    expect(bad.out).toContain('"9" is not a whole number from 1 to 5');
    expect(r.code).toBe(0);
  });
});

describe('workers and models in the setup (35.5)', () => {
  it('sizes the workers to the machine, writes work, models and the context limits, and records the fixed floor', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    const calls: string[] = [];
    const small = () => ({ cores: 3, memoryTotalMb: 8192, memoryFreeMb: 6000 });
    const r = await setup(dir, { step: 'workers', machine: small, work: fakeWork(calls), yes: false, prompter: recording({ 'workers.probe': true, 'workers.risky_words': 'invoice, refund' }) });
    expect(r.out).toContain('This machine: 3 cores, 8.0 GB of memory');
    const fm = policyOf(dir);
    expect(checkWork(fm.work)).toEqual([]);
    expect(checkModels(fm.models)).toEqual([]);
    const work = readWork(fm);
    // 3 cores less one reserved leaves two workers, under the trial ceiling of three
    expect(work.workers).toBe(2);
    expect(work.budgetMinutes).toBe(40);
    expect(work.prCap).toBe(6);
    expect(work.riskyWords).toEqual(['invoice', 'refund']);
    const models = readModels(fm)!;
    expect(models.providers).toEqual(['anthropic']);
    expect(models.default).toMatchObject({ model: 'sonnet', provider: 'anthropic' });
    expect(models.floor).toMatchObject({ model: 'opus' });
    expect(models.routes).toEqual([{ risk: 'low', model: 'haiku', provider: 'anthropic' }]);
    expect(models.context).toEqual({ window_tokens: 200000, max_share: 0.6, cost_per_turn_multiple: 3, max_restarts: 2 });
    // the floor was measured with the fake assistant: 3 + 20000 + 60000 tokens, on the model of the low risk route
    expect(r.out).toContain('Fixed floor measured: 80003 tokens before any work, $0.0120 on haiku');
    const floor = Object.values(readFloor(dir).setups)[0]!;
    expect(floor.models[0]).toMatchObject({ asked: 'haiku', ok: true, floorTokens: 80003 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('--model haiku');
    expect(readState(dir).workers).toBe('done');
  });

  it('lets the person lower the ceiling, refuses one above the trial limit, and keeps the choices of a second run', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    const high = await setup(dir, { step: 'workers', yes: false, prompter: recording({ 'workers.ceiling': '8' }) });
    expect(high.out).toContain('is not a whole number from 1 to 3');
    expect(policyOf(dir).work).toBeUndefined();
    const lowered = await setup(dir, { step: 'workers', yes: false, prompter: recording({ 'workers.ceiling': '1', 'workers.probe': false }) });
    expect(readWork(policyOf(dir)).workers).toBe(1);
    expect(lowered.out).toContain('Not measured. Later: policyascode work floor --probe --models haiku');
    const bytes = read(dir, 'POLICY.md');
    const again = await setup(dir, { step: 'workers', yes: false, prompter: recording({ 'workers.ceiling': '1', 'workers.probe': false }) });
    expect(again.out).toContain('already says this');
    expect(read(dir, 'POLICY.md')).toBe(bytes);
  });

  it('measures nothing and starts no assistant with no terminal, and says how to measure later', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    const calls: string[] = [];
    const r = await setup(dir, { step: 'workers', work: fakeWork(calls) });
    expect(calls).toEqual([]);
    expect(r.out).toContain('the fixed floor was not measured.');
    expect(r.out).toContain('npx policyascode work floor --probe --models haiku');
    expect(existsSync(join(dir, 'openspec/factory/floor.json'))).toBe(false);
    expect(readState(dir).workers).toBe('skipped');
  });

  it('refuses a model name or a provider list it cannot read and writes nothing', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    const before = read(dir, 'POLICY.md');
    const r = await setup(dir, { step: 'workers', yes: false, prompter: recording({ 'workers.model.default': 'not a model!' }) });
    expect(r.out).toContain('is not a model name');
    expect(read(dir, 'POLICY.md')).toBe(before);
    expect(readState(dir).workers).toBe('skipped');
  });
});

describe('the factory record and the costs in the setup (35.6)', () => {
  it('creates an empty record, the measures file and the tuner in suggest mode, and keeps the sources already chosen', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    writeFileSync(join(dir, 'POLICY.md'), read(dir, 'POLICY.md').replace(/\n---\n/, '\nfactory:\n  schema: factory/v1\n  sources: [ci]\n---\n'));
    const r = await setup(dir, { step: 'factory' });
    expect(r.out).toContain('Will create openspec/factory/runs.jsonl (empty');
    expect(read(dir, 'openspec/factory/runs.jsonl')).toBe('');
    const fm = policyOf(dir);
    expect(checkFactory(fm.factory)).toEqual([]);
    expect(readFactory(fm)).toMatchObject({ tuner: 'suggest', sources: ['ci'] });
    const measures = JSON.parse(read(dir, 'openspec/factory/measures.json')) as Record<string, { value: string; note: string }>;
    expect(Object.keys(measures).length).toBeGreaterThanOrEqual(10);
    expect(measures['Cost per task']).toEqual({ value: 'no data', note: 'no runs yet' });
    expect(measures['Share of the open list a worker can take alone']?.value).toBe('67%');
    expect(readState(dir).factory).toBe('done');
    // the page reads the measures file
    const bytes = read(dir, 'openspec/factory/measures.json');
    const again = await setup(dir, { step: 'factory' });
    expect(again.out).toContain('already in place');
    expect(read(dir, 'openspec/factory/measures.json')).toBe(bytes);
  });

  it('leaves a tuner the person set to apply as it is', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    writeFileSync(join(dir, 'POLICY.md'), read(dir, 'POLICY.md').replace(/\n---\n/, '\nfactory:\n  schema: factory/v1\n  tuner: apply\n---\n'));
    const r = await setup(dir, { step: 'factory' });
    expect(r.out).toContain('The tuner is "apply"');
    expect(readFactory(policyOf(dir)).tuner).toBe('apply');
  });

  it('stores the bills as typed and approximate, never as checked, and takes no key', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    const r = await setup(dir, { step: 'costs', yes: false, prompter: recording({ 'costs.bills': 'Claude 400, GitHub $500, Railway: 1500.50' }) });
    const c = JSON.parse(read(dir, 'openspec/costs.json')) as Record<string, unknown>;
    expect(c).toMatchObject({ schema: 'policyascode-costs/v1', source: 'typed', checked: false, approximate: true, period: 'month' });
    expect(c.vendors).toEqual([
      { vendor: 'Claude', usd: 400, source: 'typed', approximate: true },
      { vendor: 'GitHub', usd: 500, source: 'typed', approximate: true },
      { vendor: 'Railway', usd: 1500.5, source: 'typed', approximate: true },
    ]);
    expect(r.out).toContain('typed and approximate');
    expect(readState(dir).costs).toBe('done');
    // the page reads the file: it is in the data block of master-plan.html
    await setup(dir, { step: 'page' });
    expect(read(dir, 'openspec/master-plan.html')).toContain('policyascode-costs/v1');
    // the same bills again change nothing
    const bytes = read(dir, 'openspec/costs.json');
    expect((await setup(dir, { step: 'costs', yes: false, prompter: recording({ 'costs.bills': 'Claude 400, GitHub 500, Railway 1500.50' }) })).out).toContain('already says this');
    expect(read(dir, 'openspec/costs.json')).toBe(bytes);
  });

  it('leaves the costs for the hosted keys on a blank answer and refuses text that looks like a key', async () => {
    const dir = withOutcomes();
    await setup(dir, { step: 'rules' });
    const blank = await setup(dir, { step: 'costs' });
    expect(blank.out).toContain('Left for the hosted keys');
    expect(existsSync(join(dir, 'openspec/costs.json'))).toBe(false);
    expect(readState(dir).costs).toBe('skipped');
    const key = await setup(dir, { step: 'costs', yes: false, prompter: recording({ 'costs.bills': 'Claude sk-ant-api03-abcdefghijklmnop 400' }) });
    expect(key.out).toContain('looks like a key');
    expect(existsSync(join(dir, 'openspec/costs.json'))).toBe(false);
    expect(parseBills('Claude 400, nonsense').problems[0]).toContain('"nonsense" is not a vendor and a monthly amount');
    expect(parseBills('A 1, a 2').problems).toEqual(['"a" is listed twice']);
  });
});

describe('the page, the offer and doctor (35.7)', () => {
  it('goes through every step, ends with the page written and the offer printed, and makes no network call', async () => {
    const dir = withOutcomes();
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network call')));
    vi.stubGlobal('fetch', fetchSpy);
    const connect = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(() => {
      throw new Error('network call');
    });
    const answers = { level: { choice: '3', scope: 'machine' }, value: { weight: { 'launch-ready': 5, 'free-on-ramp': 5 }, launch: { 'launch-ready': true } }, costs: { bills: 'Claude 400, GitHub 500' }, workers: { probe: true }, roles: { assign: { jo: 'approver' }, pull_request: false }, page: { open: false } };
    writeFileSync(join(dir, 'a.json'), JSON.stringify(answers));
    const ok = await setup(dir, { yes: false, answers: 'a.json', noPr: true });
    expect(ok.code).toBe(0);
    expect(ok.err).not.toMatch(/error|network call/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'openspec/master-plan.html'))).toBe(true);
    expect(ok.out).toContain('Want the hosted dashboard, roles managed for you, and costs that arrive on their own?  npx promptreports   (nothing was sent)');
    // an answers file is unattended: the agent files and the floor probe are left to the person, so those two steps are not done
    expect(readState(dir)).toMatchObject({ look: 'done', rules: 'skipped', level: 'done', roles: 'done', plan: 'done', value: 'done', workers: 'skipped', factory: 'done', costs: 'done', page: 'done', next: 'done' });
    // the page carries the measures, and the costs file as typed
    const page = read(dir, 'openspec/master-plan.html');
    expect(page).toContain('Share of the open list a worker can take alone');
    // a second run changes nothing
    const bytes = read(dir, 'POLICY.md') + read(dir, 'openspec/value.json') + read(dir, 'openspec/costs.json') + page;
    await setup(dir, { yes: false, answers: 'a.json', noPr: true });
    expect(read(dir, 'POLICY.md') + read(dir, 'openspec/value.json') + read(dir, 'openspec/costs.json') + read(dir, 'openspec/master-plan.html')).toBe(bytes);
  });

  it('has doctor report every step done or skipped after the setup, and none as not available', async () => {
    const dir = withOutcomes();
    writeFileSync(join(dir, 'a.json'), JSON.stringify({ level: { choice: '3' }, value: { weight: { 'launch-ready': 3 } }, costs: { bills: 'Claude 400' }, page: { open: false } }));
    await setup(dir, { yes: false, answers: 'a.json', noPr: true });
    const s = sink();
    expect(await doctorCommand({ cwd: dir, io: s.io })).toBe(0);
    const text = s.text();
    expect(text).not.toContain('not available');
    expect(text).toMatch(/done\s+1 look, 3 level, 4 roles, 5 plan, 6 value, 8 factory record, 9 costs, 10 page, 11 next/);
    expect(text).toMatch(/skipped\s+2 rules \(not done\), 7 workers \(not done\)/);
    expect(text).toMatch(/full   Value: set the value/);
    expect(text).toMatch(/full   Efficiency/);
    expect(text).toMatch(/full   Costs: by vendor/);
  });

  it('shows the step as skipped, with the step to run, when the person skipped it', async () => {
    const dir = withOutcomes();
    writeFileSync(join(dir, 'a.json'), JSON.stringify({ level: { choice: '3' }, value: { run: false }, costs: { run: false }, page: { open: false } }));
    await setup(dir, { yes: false, answers: 'a.json', noPr: true });
    const s = sink();
    await doctorCommand({ cwd: dir, io: s.io });
    expect(s.text()).toMatch(/skipped\s+2 rules \(not done\), 6 value \(not done\), 7 workers \(not done\), 9 costs \(not done\)/);
    expect(s.text()).toMatch(/empty  Costs: by vendor, per task and per outcome: step 9, costs\. Run: policyascode setup --step costs/);
  });
});
