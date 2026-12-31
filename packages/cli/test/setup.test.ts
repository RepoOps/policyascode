import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setupCommand } from '../src/commands/setup.js';
import { doctorCommand } from '../src/commands/doctor.js';
import { main } from '../src/cli.js';
import { readRoles, type Permission } from '../src/roles/index.js';
import { asRepo, fakeWork, gh, MACHINE, PLACES, pulls, scripted, sink } from './setup-fixture.js';
import { parsePolicy } from '../src/parse/index.js';
import { answersPrompter, flattenAnswers } from '../src/setup/prompter.js';
import { readState, STATE_PATH, writeState } from '../src/setup/state.js';
import { panelReports, stepReports } from '../src/setup/report.js';
import { cleanup, tempDir } from './helpers.js';
import { planFolder } from './plan-fixture.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) cleanup(d);
});
const fresh = (): string => {
  const d = asRepo(tempDir());
  dirs.push(d);
  return d;
};
const planned = (): string => {
  const d = asRepo(planFolder());
  dirs.push(d);
  return d;
};

/** Every file under a folder with its bytes, so a second run can be compared with the first. */
function snapshot(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    if (name === '.git') continue;
    if (statSync(join(dir, r)).isDirectory()) Object.assign(out, snapshot(dir, r));
    else out[r] = readFileSync(join(dir, r), 'utf8');
  }
  return out;
}

const PEOPLE: Record<string, Permission> = { alice: 'admin', jo: 'write', kim: 'triage' };

const seams = { machine: MACHINE, work: fakeWork(), places: PLACES() };

const run = async (dir: string, extra: Partial<Parameters<typeof setupCommand>[0]> = {}) => {
  const s = sink();
  const code = await setupCommand({ cwd: dir, io: s.io, yes: true, repoOnly: true, github: gh('alice', PEOPLE), pulls: pulls(), open: () => undefined, today: '2026-12-30', ...seams, ...extra });
  return { code, out: s.text(), err: s.errText() };
};

describe('setup, the whole path with no terminal', () => {
  it('goes through every step on a fixture repo and writes each part', async () => {
    const dir = planned();
    const r = await run(dir, { answers: undefined });
    expect(r.code).toBe(0);
    for (const n of ['[1/11] Look', '[2/11] Rules', '[3/11] Level', '[4/11] Roles', '[5/11] Plan', '[6/11] Value', '[7/11] Workers', '[8/11] Factory record', '[9/11] Costs', '[10/11] Page', '[11/11] Next']) expect(r.out).toContain(n);
    expect(r.out).not.toContain('not available in this version');
    expect(r.out).toContain('npx promptreports   (nothing was sent)');
    expect(existsSync(join(dir, 'POLICY.md'))).toBe(true);
    expect(existsSync(join(dir, 'openspec/master-plan.html'))).toBe(true);
    expect(readState(dir)).toMatchObject({ look: 'done', rules: 'skipped', roles: 'done', plan: 'done', value: 'skipped', workers: 'skipped', factory: 'skipped', costs: 'skipped', page: 'done', next: 'done' });
    expect(r.out).toMatch(/\[7\/11\] Workers\s+not in your choice \(rules and plan\), skipped/);
    // The diff is printed before the file is written.
    expect(r.out).toContain('+++ POLICY.md (new file');
    // The roles section is there, held by the signed in user.
    expect(readRoles(parsePolicy(readFileSync(join(dir, 'POLICY.md'), 'utf8')).frontMatter)?.team_owners).toEqual(['alice']);
  });

  it('changes nothing on a second run', async () => {
    const dir = planned();
    await run(dir);
    const before = snapshot(dir);
    const again = await run(dir);
    expect(again.code).toBe(0);
    expect(snapshot(dir)).toEqual(before);
    expect(again.out).toContain('[2/11] Rules');
    expect(again.out.match(/ done$/gm)?.length).toBeGreaterThanOrEqual(5);
  });

  it('asks nothing in the no terminal form beyond the answers file and its defaults', async () => {
    const dir = planned();
    const file = join(dir, 'answers.json');
    writeFileSync(file, JSON.stringify({ rules: { build: false }, roles: { assign: { jo: 'approver' }, pull_request: false }, page: { open: false }, costs: { run: false } }));
    const r = await run(dir, { yes: false, answers: 'answers.json' });
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    // jo got the role from the file, and kim, with no answer, was left alone.
    const roles = readRoles(parsePolicy(readFileSync(join(dir, 'POLICY.md'), 'utf8')).frontMatter)!;
    expect(roles.holders.approver).toContain('jo');
    expect(JSON.stringify(roles)).not.toContain('kim');
    // build was declined, so no agent file was written.
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
    expect(readState(dir).rules).toBe('skipped');
  });

  it('prints the same diffs with and without the terminal', async () => {
    const a = planned();
    const b = planned();
    const r1 = await run(a);
    const s = sink();
    await setupCommand({ cwd: b, io: s.io, repoOnly: true, github: gh('alice', PEOPLE), pulls: pulls(), open: () => undefined, prompter: scripted(), tty: true, ...seams });
    const diffLines = (t: string) => t.split('\n').filter((l) => l.startsWith('+') || l.startsWith('--- ')).join('\n');
    expect(diffLines(s.text())).toBe(diffLines(r1.out));
  });

  it('rejects an answers file that is missing or is not JSON, and asks for a terminal otherwise', async () => {
    const dir = planned();
    expect((await run(dir, { yes: false, answers: 'nope.json' })).err).toContain('does not exist');
    writeFileSync(join(dir, 'bad.json'), '{ nope');
    expect((await run(dir, { yes: false, answers: 'bad.json' })).err).toContain('not valid JSON');
    const r = await run(dir, { yes: false, tty: false });
    expect(r.code).toBe(1);
    expect(r.err).toContain('no terminal');
  });
});

describe('setup, unattended: the build and worker commands are printed, not run', () => {
  const orchestrated = { rules: { write: true, build: true, droid: true }, level: { choice: '3', scope: 'machine', write: true }, workers: { probe: true, write: true } };
  const built = (dir: string) => ['CLAUDE.md', 'AGENTS.md', '.claude/settings.json', '.factory/hooks.json', '.factory/settings.json'].filter((f) => existsSync(join(dir, f)));
  const droidRepo = () => {
    const dir = planned();
    mkdirSync(join(dir, '.factory'));
    return dir;
  };

  it.each([
    ['--yes', {}],
    ['an answers file', { yes: false, answers: 'answers.json' }],
    ['a prompter and no terminal', { yes: false, tty: false, prompter: answersPrompter(orchestrated) }],
    ['--yes at a terminal', { tty: true, prompter: answersPrompter(orchestrated) }],
  ])('with %s', async (_name, extra) => {
    const dir = droidRepo();
    writeFileSync(join(dir, 'answers.json'), JSON.stringify(orchestrated));
    const calls: string[] = [];
    const r = await run(dir, { work: fakeWork(calls), ...extra });
    expect(r.code, r.err).toBe(0);
    expect(built(dir)).toEqual([]);
    expect(calls).toEqual([]);
    const lines = r.out.split('\n').map((l) => l.trim());
    expect(r.out).toContain('Not run: an unattended setup writes no agent files.');
    expect(lines).toContain(`npx policyascode build --cwd ${dir}`);
    expect(lines.some((l) => /^npx policyascode build --target \S*\bdroid\b/.test(l))).toBe(true);
    expect(readState(dir).rules).toBe('skipped');
  });

  it('prints the floor probe and the worker command and records the workers step as not done', async () => {
    const dir = planned();
    writeFileSync(join(dir, 'answers.json'), JSON.stringify(orchestrated));
    const calls: string[] = [];
    const r = await run(dir, { yes: false, answers: 'answers.json', work: fakeWork(calls) });
    expect(calls).toEqual([]);
    const lines = r.out.split('\n').map((l) => l.trim());
    expect(lines).toContain(`npx policyascode work floor --probe --models haiku --cwd ${dir}`);
    expect(r.out).toContain('Not run: setup started no worker.');
    expect(lines).toContain(`npx policyascode work up --cwd ${dir}`);
    expect(readState(dir).workers).toBe('skipped');
  });

  it('builds at a terminal when the person says yes', async () => {
    const dir = droidRepo();
    const s = sink();
    await setupCommand({ cwd: dir, io: s.io, step: 'rules', repoOnly: true, github: gh('alice', PEOPLE), pulls: pulls(), open: () => undefined, prompter: scripted(), tty: true, ...seams });
    expect(built(dir)).toEqual(expect.arrayContaining(['AGENTS.md', '.factory/hooks.json']));
    expect(s.text()).not.toContain('Not run:');
  });
});

describe('setup, resumable and skippable', () => {
  it('stops where the person quits and resumes at that step without asking the finished ones again', async () => {
    const dir = planned();
    const first = scripted({}, 'plan.run');
    const s1 = sink();
    const code = await setupCommand({ cwd: dir, io: s1.io, repoOnly: true, github: gh('alice', PEOPLE), pulls: pulls(), open: () => undefined, prompter: first, tty: true, ...seams });
    expect(code).toBe(0);
    expect(s1.text()).toContain('Stopped.');
    expect(readState(dir)).toMatchObject({ look: 'done', rules: 'done', roles: 'done' });
    expect(readState(dir).plan).toBeUndefined();
    const second = scripted();
    const s2 = sink();
    await setupCommand({ cwd: dir, io: s2.io, repoOnly: true, github: gh('alice', PEOPLE), pulls: pulls(), open: () => undefined, prompter: second, tty: true, ...seams });
    expect(second.asked).not.toContain('rules.write');
    expect(second.asked).not.toContain('roles.run');
    expect(second.asked).toContain('plan.run');
    expect(existsSync(join(dir, 'openspec/master-plan.html'))).toBe(true);
    expect(s2.text()).toMatch(/\[2\/11\] Rules\s+done/);
  });

  it('records a skipped step, asks for it again on the next run, and runs one step by name', async () => {
    const dir = planned();
    const r = await run(dir, { prompter: answersPrompter({ 'roles.run': false }) });
    expect(r.out).toContain('Skipped. Run policyascode setup --step roles');
    expect(readState(dir).roles).toBe('skipped');
    const p = scripted();
    await setupCommand({ cwd: dir, io: sink().io, repoOnly: true, github: gh('alice', PEOPLE), pulls: pulls(), open: () => undefined, prompter: p, ...seams });
    expect(p.asked).toContain('roles.run');
    expect(readState(dir).roles).toBe('done');
    const one = await run(dir, { step: 'plan' });
    expect(one.out).toContain('[5/11] Plan');
    expect(one.out).not.toContain('[2/11]');
    expect((await run(dir, { step: 'nope' })).err).toContain('is not a step');
  });

  it('leaves an existing POLICY.md alone and still offers the roles', async () => {
    const dir = planned();
    await run(dir);
    const policy = readFileSync(join(dir, 'POLICY.md'), 'utf8');
    writeState(dir, {});
    const r = await run(dir);
    expect(r.out).toContain('Left as it is.');
    expect(readFileSync(join(dir, 'POLICY.md'), 'utf8')).toBe(policy);
  });

  it('says so and skips the plan and the page when the repo has no plan', async () => {
    const dir = fresh();
    const r = await run(dir);
    expect(r.out).toContain('No plan found yet.');
    expect(r.out).toContain('Nothing was turned on, so nothing was read');
    expect(readState(dir)).toMatchObject({ plan: 'skipped', page: 'skipped', rules: 'skipped' });
    expect(existsSync(join(dir, 'openspec/master-plan.html'))).toBe(false);
  });
});

describe('setup through the cli', () => {
  it('a bare run in an unconfigured repo is the setup when someone is at a terminal, and init otherwise', async () => {
    const dir = planned();
    const out: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(l) };
    expect(await main(['--cwd', dir, '--repo-only'], io, { github: gh('alice', PEOPLE) })).toBe(0);
    expect(out.join('\n')).toContain('wrote POLICY.md');
    expect(existsSync(join(dir, STATE_PATH))).toBe(false);

    const other = planned();
    const o2: string[] = [];
    const code = await main(['--cwd', other, '--repo-only'], { out: (l) => o2.push(l), err: (l) => o2.push(l) }, { github: gh('alice', PEOPLE), pulls: pulls(), setup: { tty: true, prompter: scripted(), open: () => undefined, ...seams } });
    expect(code).toBe(0);
    expect(o2.join('\n')).toContain('guided setup');
    expect(existsSync(join(other, STATE_PATH))).toBe(true);
  });

  it('setup --yes runs with no terminal, and --answers and --step belong to setup only', async () => {
    const dir = planned();
    const o: string[] = [];
    const io = { out: (l: string) => o.push(l), err: (l: string) => o.push(l) };
    expect(await main(['setup', '--yes', '--no-pr', '--cwd', dir, '--repo-only'], io, { github: gh('alice', PEOPLE), setup: { open: () => undefined, ...seams } })).toBe(0);
    expect(o.join('\n')).toContain('Setup finished');
    expect(await main(['build', '--step', 'x'], io)).toBe(1);
    expect(o.join('\n')).toContain('--step with setup');
  });
});

describe('doctor lists the setup', () => {
  const say = async (dir: string) => {
    const s = sink();
    const code = await doctorCommand({ cwd: dir, io: s.io });
    return { code, text: s.text() };
  };

  it('lists each step as done, skipped or not started, and each panel as full or empty with the command', async () => {
    const dir = planned();
    await run(dir);
    writeState(dir, { look: 'done', rules: 'done', level: 'done', roles: 'done', plan: 'done', value: 'skipped', workers: 'done', factory: 'skipped', costs: 'done', page: 'done', next: 'done' });
    const { text, code } = await say(dir);
    expect(code).toBe(0);
    expect(text).toMatch(/done\s+1 look, 2 rules, 3 level, 4 roles, 5 plan, 7 workers, 9 costs, 10 page, 11 next/);
    expect(text).toMatch(/skipped\s+6 value.*8 factory record/);
    expect(text).toMatch(/empty  Value: set the value of each outcome and do these first: step 6, value\. Run: policyascode setup --step value/);
    expect(text).toMatch(/empty  Efficiency: .*: step 8, factory record.*Run: policyascode setup --step factory/);
    expect(text).toMatch(/full   Roles and hand off/);
    expect(text).toMatch(/full   Costs: by vendor/);
    expect(text).toMatch(/empty  Approver queue: needs promptreports step 6\. Run: npx promptreports/);
  });

  it('keeps the checks it had and does not fail for an empty panel', async () => {
    const dir = planned();
    await run(dir);
    const { text, code } = await say(dir);
    expect(code).toBe(0);
    expect(text).toContain('policyascode ');
    expect(text).toContain('guided setup (policyascode setup)');
    expect(text).toContain('panels of the master plan page');
  });

  it('counts a step done from the repo when the setup never ran, and reports nothing started in an empty folder', () => {
    const dir = planned();
    writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: x\nspec: "0.1"\n---\n');
    const s = stepReports(dir);
    expect(s.find((x) => x.step.id === 'rules')!.status).toBe('done');
    expect(s.find((x) => x.step.id === 'plan')!.status).toBe('done');
    expect(s.find((x) => x.step.id === 'value')!.status).toBe('not started');
    const empty = stepReports(fresh());
    expect(empty.filter((x) => x.status === 'done')).toEqual([]);
    expect(panelReports(empty).every((p) => !p.full)).toBe(true);
  });
});

describe('answers', () => {
  it('flattens nested answers to dotted keys and reads booleans from words', async () => {
    expect(flattenAnswers({ roles: { assign: { jo: 'approver' } }, 'rules.write': false })).toEqual({ 'roles.assign.jo': 'approver', 'rules.write': false });
    const p = answersPrompter({ a: 'no', b: 'yes', c: 7 });
    expect(await p.confirm('a', '', true)).toBe(false);
    expect(await p.confirm('b', '', false)).toBe(true);
    expect(await p.confirm('c', '', true)).toBe(true);
    expect(await p.ask('c', '', 'x')).toBe('7');
    expect(await p.ask('missing', '', 'x')).toBe('x');
  });

  it('keeps the state file free of dates and names so a second write is the same bytes', () => {
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    expect(writeState(dir, { rules: 'done' })).toBe(true);
    expect(writeState(dir, { rules: 'done' })).toBe(false);
    expect(readFileSync(join(dir, STATE_PATH), 'utf8')).toBe('{\n  "schema": "policyascode-setup/v1",\n  "steps": {\n    "rules": "done"\n  }\n}\n');
  });
});

describe('setup says what costs money, where it writes, and asks before a doubtful folder', () => {
  it('stops by default outside a repository, and writes nothing', async () => {
    const dir = tempDir();
    dirs.push(dir);
    const r = await run(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('Free: policyascode');
    expect(r.out).toContain('Needs a PromptReports plan');
    expect(r.out).toContain('your own model key');
    expect(r.out).toContain('not in a git repository');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('stops by default in the home folder', async () => {
    const dir = planned();
    const r = await run(dir, { places: { ...seams.places, home: dir } });
    expect(r.code).toBe(1);
    expect(r.out).toContain('This is your home folder');
    expect(existsSync(join(dir, 'POLICY.md'))).toBe(false);
  });

  it('goes on after a yes, and names the scope of a write', async () => {
    const dir = planFolder();
    dirs.push(dir);
    writeFileSync(join(dir, 'answers.json'), JSON.stringify({ setup: { here: true } }));
    const r = await run(dir, { answers: 'answers.json', step: 'rules' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('# POLICY.md: scope is this folder only');
  });
});
