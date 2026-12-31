import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { buildCommand } from '../commands/build.js';
import { diffCommand } from '../commands/diff.js';
import { initCommand } from '../commands/init.js';
import { nextCommand } from '../commands/next.js';
import { PAGE_PATH, planCommand, planRoot } from '../commands/plan.js';
import { renderTable, rolesCommand } from '../commands/roles.js';
import { loadOrReport, POLICY_FILE, type CommandOptions, type Io } from '../commands/shared.js';
import { unifiedDiff } from '../migrate/index.js';
import { parsePolicy } from '../parse/index.js';
import { readLayout } from '../plan/page/layout.js';
import { buildData, pageOf } from '../plan/page/model.js';
import { readPlan } from '../plan/tasks.js';
import { analyze, isRoleName, readRoles } from '../roles/index.js';
import { realGithub, type PullRequestOpener, type RolesGithub } from '../roles/github.js';
import { VERSION } from '../version.js';
import { SetupStopped, type Prompter } from './prompter.js';
import { readState, writeState, type SetupState } from './state.js';
import { NOT_AVAILABLE, STEPS, isStepId, type StepId, type StepInfo } from './steps.js';

export interface SetupOptions extends CommandOptions {
  prompter: Prompter;
  /** True when no person is at a terminal (--yes or an answers file): nothing is opened and every prompt takes its answer. */
  nonInteractive?: boolean;
  /** Run only this step, even when it is done. */
  step?: string;
  /** Look only in the repo for AI tools (init's --repo-only). */
  repoOnly?: boolean;
  /** roles: write the changed files here instead of opening a pull request. */
  noPr?: boolean;
  /** Seams so a test touches no network and opens no browser. */
  github?: RolesGithub;
  pulls?: PullRequestOpener;
  open?: (path: string) => void;
  today?: string;
}

type Outcome = 'done' | 'skipped';

interface Ctx {
  opts: SetupOptions;
  cwd: string;
  /** Output for the step: each line is indented under its label. */
  io: Io;
  github: RolesGithub;
  file: string;
}

/** Opens a file with the program the system chooses for it. Never throws. */
export function openFile(path: string): void {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', path]] : process.platform === 'darwin' ? ['open', [path]] : ['xdg-open', [path]];
  try {
    const child = spawn(cmd!, args as string[], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // no program to open it: the path was printed
  }
}

/** The change a step will make, shown before it is written. */
export function showChange(io: Io, rel: string, before: string | undefined, after: string): void {
  if (before === undefined) {
    const lines = after.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    io.out(`--- /dev/null`);
    io.out(`+++ ${rel} (new file, ${lines.length} lines)`);
    for (const l of lines.slice(0, 12)) io.out(`+${l}`);
    if (lines.length > 12) io.out(`... and ${lines.length - 12} more lines`);
    return;
  }
  const d = unifiedDiff(before, after, rel);
  if (d) io.out(d);
}

const indent = (io: Io, pad: string): Io => ({ out: (l) => io.out(l === '' ? '' : pad + l), err: (l) => io.err(pad + l) });

async function look(c: Ctx): Promise<Outcome> {
  const login = c.github.currentLogin(c.cwd);
  const perm = login ? c.github.collaborators(c.cwd)?.find((p) => p.login.toLowerCase() === login.toLowerCase())?.permission : undefined;
  c.io.out(`repo ${basename(c.cwd)}  you: ${login ? `@${login}${perm ? ` (${perm})` : ''}` : 'no GitHub sign in found (run "gh auth login")'}`);
  c.io.out(`${c.file}: ${existsSync(join(c.cwd, c.file)) ? 'found' : 'none yet'}   openspec/: ${existsSync(join(c.cwd, 'openspec')) ? 'found' : 'none'}`);
  return 'done';
}

async function rules(c: Ctx): Promise<Outcome> {
  const path = join(c.cwd, c.file);
  const { prompter } = c.opts;
  if (existsSync(path)) {
    const loaded = await loadOrReport({ ...c.opts, io: { out: c.io.out, err: c.io.err } }, true);
    if (!loaded) {
      c.io.out(`${c.file} is there but does not load. Fix it, then run policyascode setup again.`);
      return 'skipped';
    }
    c.io.out(`${c.file} is there: ${loaded.rules.length} rule${loaded.rules.length === 1 ? '' : 's'}, ${loaded.tests.length} test${loaded.tests.length === 1 ? '' : 's'}. Left as it is.`);
  } else {
    const base = { cwd: c.cwd, file: c.file, io: c.io, repoOnly: c.opts.repoOnly ?? false, github: c.github };
    let text: string | undefined;
    initCommand({ ...base, io: { out: () => undefined, err: c.io.err }, dryRun: (t) => (text = t) });
    if (text === undefined) return 'skipped';
    showChange(c.io, c.file, undefined, text);
    if (!(await prompter.confirm('rules.write', `Write ${c.file}?`, true))) return 'skipped';
    if (initCommand(base) !== 0) return 'skipped';
  }
  // The agent files: show what would change, then write them. A second run finds nothing to write.
  const quiet = { ...c.opts, io: c.io, exitCode: false };
  const probe: string[] = [];
  const diffOpts = { ...quiet, io: { out: (l: string) => probe.push(l), err: c.io.err } };
  if ((await diffCommand(diffOpts)) === 0 && !probe.some((l) => l.startsWith('No changes'))) {
    for (const l of probe) c.io.out(l);
    if (await prompter.confirm('rules.build', 'Write these agent files (policyascode build)?', true)) {
      if ((await buildCommand(quiet)) !== 0) return 'skipped';
    } else return 'skipped';
  } else c.io.out('The agent files already match POLICY.md.');
  return 'done';
}

async function roles(c: Ctx): Promise<Outcome> {
  const path = join(c.cwd, c.file);
  const section = existsSync(path) ? readRoles(parsePolicy(readFileSync(path, 'utf8'), c.file).frontMatter) : undefined;
  if (!section) {
    c.io.out(`${c.file} has no roles section. Run policyascode setup for a repo with no ${c.file}, or add one: policyascode roles.`);
    return 'skipped';
  }
  const people = c.github.collaborators(c.cwd);
  const report = analyze(section, people);
  for (const l of renderTable(report)) c.io.out(l);
  if (!report.checked) c.io.out('GitHub could not be read (gh is missing or not signed in), so no permission was checked.');
  if (section.team_owners.length === 0) c.io.out('No team owner. Run: policyascode roles assign <github-login> team-owner');
  let failed = false;
  for (const m of report.noRole) {
    const answer = (await c.opts.prompter.ask(`roles.assign.${m.login}`, `Give @${m.login} (${m.permission}) a role now? Name a role, or skip`, 'skip')).trim().toLowerCase();
    if (answer === 'skip' || answer === '') continue;
    if (!isRoleName(answer)) {
      c.io.out(`"${answer}" is not a role. Left @${m.login} without one.`);
      continue;
    }
    const noPr = c.opts.noPr ?? !(await c.opts.prompter.confirm('roles.pull_request', 'Open a pull request for the change? (no writes it here)', true));
    const code = await rolesCommand({
      cwd: c.cwd, file: c.file, io: c.io, sub: 'assign', args: [m.login, answer], noPr, github: c.github,
      ...(c.opts.pulls ? { pulls: c.opts.pulls } : {}), ...(c.opts.today ? { today: c.opts.today } : {}),
    });
    if (code !== 0) failed = true;
  }
  return failed ? 'skipped' : 'done';
}

async function plan(c: Ctx): Promise<Outcome> {
  const tasks = readPlan(planRoot(c.cwd));
  if (tasks.length === 0) {
    c.io.out('No plan found. Expected openspec/changes/<change>/tasks.md with lines like "- [ ] 1.1 Agent: do the thing".');
    c.io.out('Building a plan from your repos and issues is not available in this version. Write the file, then run: policyascode setup --step plan');
    return 'skipped';
  }
  const changes = new Set(tasks.map((t) => t.change)).size;
  c.io.out(`Found the plan: ${changes} change${changes === 1 ? '' : 's'}, ${tasks.length} task${tasks.length === 1 ? '' : 's'}, ${tasks.filter((t) => t.done).length} done.`);
  return 'done';
}

async function page(c: Ctx): Promise<Outcome> {
  const root = planRoot(c.cwd);
  if (readPlan(root).length === 0) {
    c.io.out('No plan to draw yet (step 4). Run policyascode setup --step plan, then this step.');
    return 'skipped';
  }
  const lay = readLayout(root);
  if (lay.errors.length) {
    for (const e of lay.errors) c.io.err(`error: openspec/master-plan.layout.json: ${e}`);
    return 'skipped';
  }
  const text = pageOf(buildData(root, lay.layout));
  const path = join(root, PAGE_PATH);
  const have = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  if (have === text) c.io.out(`${PAGE_PATH} is already current.`);
  else {
    c.io.out(have === undefined ? `Will write ${PAGE_PATH} (${text.length} bytes, new file)` : `Will rewrite ${PAGE_PATH} (${have.length} bytes now, ${text.length} after)`);
    if (!(await c.opts.prompter.confirm('page.write', `Write ${PAGE_PATH}?`, true))) return 'skipped';
    const code = await planCommand({ cwd: c.cwd, io: c.io, sub: 'page' });
    if (code !== 0) return 'skipped';
  }
  if (await c.opts.prompter.confirm('page.open', 'Open it in your browser?', !c.opts.nonInteractive)) (c.opts.open ?? openFile)(resolve(root, PAGE_PATH));
  return 'done';
}

async function next(c: Ctx): Promise<Outcome> {
  if (readPlan(planRoot(c.cwd)).length > 0) {
    const lines: string[] = [];
    await nextCommand({ cwd: c.cwd, io: { out: (l) => lines.push(l), err: c.io.err }, top: 3, view: 'agent' });
    for (const l of lines.slice(0, 6)) c.io.out(l);
  }
  c.io.out('Start workers:  policyascode work plan');
  c.io.out('Want the hosted dashboard, roles managed for you, and costs that arrive on their own?  npx promptreports   (nothing was sent)');
  return 'done';
}

const RUN: Record<StepId, ((c: Ctx) => Promise<Outcome>) | undefined> = {
  look, rules, roles, plan, value: undefined, workers: undefined, factory: undefined, costs: undefined, page, next,
};

/** Steps with no question of their own: they read or print, so there is nothing to skip. */
const ALWAYS: StepId[] = ['look', 'next'];

/** Whether the repo already shows the step done, for a repo set up by hand. Doctor reads it when the setup never ran. */
export function detectDone(cwd: string, id: StepId, file = POLICY_FILE): boolean {
  switch (id) {
    case 'rules':
      return existsSync(join(cwd, file));
    case 'roles': {
      const p = join(cwd, file);
      return existsSync(p) && (readRoles(parsePolicy(readFileSync(p, 'utf8'), file).frontMatter)?.team_owners.length ?? 0) > 0;
    }
    case 'plan':
      return readPlan(planRoot(cwd)).length > 0;
    case 'page':
      return existsSync(join(planRoot(cwd), PAGE_PATH));
    default:
      return false;
  }
}

/** The guided setup. Each step is skippable and can run again, shows what it will write before it writes, and writes its own part only. */
export async function runSetup(opts: SetupOptions): Promise<number> {
  const cwd = resolve(opts.cwd);
  const file = opts.file ?? POLICY_FILE;
  const github = opts.github ?? realGithub;
  if (opts.step !== undefined && !isStepId(opts.step)) {
    opts.io.err(`error: "${opts.step}" is not a step. Steps: ${STEPS.map((s) => s.id).join(', ')}`);
    return 1;
  }
  const state: SetupState = readState(cwd);
  const total = STEPS.length;
  opts.io.out(`policyascode ${VERSION}  guided setup. Each step shows what it will write first. Quit with q; run it again to pick up where it stopped.`);
  const mark = (s: StepInfo, outcome: Outcome) => {
    state[s.id] = outcome;
    writeState(cwd, state);
  };
  try {
    for (const s of STEPS) {
      if (opts.step !== undefined && opts.step !== s.id) continue;
      const label = `[${s.n}/${total}] ${s.label.padEnd(14)}`;
      const line = (text: string) => opts.io.out(`${label} ${text}`);
      const io = indent(opts.io, ' '.repeat(label.length + 1));
      const forced = opts.step === s.id;
      if (!forced && state[s.id] === 'done') {
        line('done');
        continue;
      }
      if (!s.available) {
        line(`${NOT_AVAILABLE}, skipped`);
        mark(s, 'skipped');
        continue;
      }
      line(s.does);
      if (!ALWAYS.includes(s.id) && !(await opts.prompter.confirm(`${s.id}.run`, 'Run this step?', true))) {
        io.out('Skipped. Run policyascode setup --step ' + s.id + ' to do it later.');
        mark(s, 'skipped');
        continue;
      }
      const outcome = await RUN[s.id]!({ opts, cwd, io, github, file });
      mark(s, outcome);
    }
  } catch (e) {
    if (e instanceof SetupStopped) {
      writeState(cwd, state);
      opts.io.out('Stopped. Run policyascode setup to pick up where it stopped.');
      return 0;
    }
    throw e;
  } finally {
    opts.prompter.close?.();
  }
  if (opts.step === undefined) opts.io.out('Setup finished. Run policyascode doctor to see what each panel of the master plan still needs.');
  return 0;
}
