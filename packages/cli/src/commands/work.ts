import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { gitRoot } from '../hook/claude-code.js';
import { readPlan } from '../plan/tasks.js';
import { greenOnMain, openPrCount, openPrNames, pullRequestFor } from '../work/github.js';
import { fileLeases, gitRefLeases } from '../work/lease-store.js';
import { computeMeasures, MEASURES } from '../work/measures.js';
import { workerPrompt } from '../work/prompt.js';
import { readRecords, RECORD_PATH } from '../work/record.js';
import { unsafeReason } from '../work/select.js';
import { planWork, startWorkers, type GithubChecks, type WorkDeps, type WorkOptions } from '../work/run.js';
import { parsePolicy } from '../parse/index.js';
import { analyze, noRoleNotice, readRoles } from '../roles/index.js';
import { realGithub, type RolesGithub } from '../roles/github.js';
import { blockedNow, checkFactory, checkWork, effectiveWork, readFactory, readWork, sourcesOn } from '../work/section.js';
import type { CommandOptions } from './shared.js';

export interface WorkCommandOptions extends CommandOptions {
  /** plan: show what a run would start (the default). run: start it with --go. prompt: print one worker's prompt. record: list the factory record. measures: compute the measures from it. */
  sub: 'plan' | 'run' | 'prompt' | 'record' | 'measures';
  /** record and measures: only runs that ended in the last n days. */
  days?: number;
  workers?: number;
  repos?: string[];
  reposDir?: string;
  cap?: number;
  budgetMinutes?: number;
  go?: boolean;
  tasks?: string[];
  /** Skip the GitHub checks (open pull requests, green main). Only for a machine with no gh, and it says so. */
  noGithubChecks?: boolean;
  claude?: string;
  permissionMode?: string;
  /** Where claims live: file (this machine, the default) or git (a ref on a remote, so other machines see them). */
  lease?: 'file' | 'git';
  leaseRemote?: string;
  json?: boolean;
}

const realDeps = (): WorkDeps => ({
  git: (cwd, args) => {
    const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true });
    return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  },
  spawn: (command, args, o) =>
    new Promise((res) => {
      const log = createWriteStream(o.logFile, { flags: 'a' });
      const win = process.platform === 'win32';
      const child = nodeSpawn(command, args, { cwd: o.cwd, shell: win, windowsHide: true, detached: !win, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout?.pipe(log, { end: false });
      child.stderr?.pipe(log, { end: false });
      child.stdin?.end(o.input);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (win && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        else if (child.pid) {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
      }, o.timeoutMs);
      child.on('close', (code) => { clearTimeout(timer); log.end(); res({ code, timedOut }); });
      child.on('error', () => { clearTimeout(timer); log.end(); res({ code: null, timedOut }); });
    }),
  now: () => Date.now(),
  pid: process.pid,
});

const ghChecks: GithubChecks = { openPrCount, openPrNames, greenOnMain, pullRequestFor };

/** The folder leases live in: shared by every worktree of the plan's repo (the git common directory). */
function leaseDirOf(root: string, deps: WorkDeps): string {
  const r = deps.git(root, ['rev-parse', '--git-common-dir']);
  const common = r.status === 0 ? r.stdout.trim().split('\n')[0] : '';
  return common ? join(resolve(root, common), 'policyascode', 'leases') : join(root, '.policyascode', 'leases');
}

/**
 * Plan, start and describe workers: headless Claude sessions that each do one task from the plan in their own git worktree.
 * `work plan` (the default) only says what would start. `work run --go` starts them, each with a time budget, after printing what it
 * will do. Nothing is merged, deployed or published by it; a worker opens a pull request and stops.
 */
export async function workCommand(opts: WorkCommandOptions, deps: WorkDeps = realDeps(), gh: GithubChecks = ghChecks, rolesGh: RolesGithub = realGithub): Promise<number> {
  const io = opts.io;
  const out = (...lines: string[]) => lines.forEach((l) => io.out(l));
  const root = gitRoot(opts.cwd) ?? opts.cwd;
  const tasks = readPlan(root);
  if (opts.sub === 'record' || opts.sub === 'measures') return readCommand(opts, root, tasks);
  if (tasks.length === 0) {
    io.err('error: no plan found. Expected openspec/changes/<change>/tasks.md with lines like "- [ ] 1.1 Agent: do the thing (done when it passes)".');
    return 1;
  }
  const askedBudget = opts.budgetMinutes ?? 40;
  if (!Number.isFinite(askedBudget) || askedBudget < 5 || askedBudget > 240) {
    io.err('error: --budget-minutes must be between 5 and 240');
    return 1;
  }
  const askedWorkers = opts.workers ?? 3;
  if (!Number.isInteger(askedWorkers) || askedWorkers < 1 || askedWorkers > 12) {
    io.err('error: --workers must be a whole number from 1 to 12');
    return 1;
  }
  if (opts.lease !== undefined && opts.lease !== 'file' && opts.lease !== 'git') {
    io.err('error: --lease is file (this machine) or git (a ref on a remote, so other machines see it)');
    return 1;
  }
  const policyFile = opts.file ?? 'POLICY.md';
  const loaded = loadSections(root, policyFile);
  if (loaded.problems.length) {
    io.err(`error: the work or factory section of ${policyFile} is not valid:`);
    for (const p of loaded.problems) io.err(`  ${p}`);
    return 1;
  }
  const eff = effectiveWork(loaded.work, { workers: opts.workers, budgetMinutes: opts.budgetMinutes, cap: opts.cap, repos: opts.repos });
  const reposDir = resolve(opts.reposDir ?? dirname(root));
  const leaseDir = leaseDirOf(root, deps);
  const leases = opts.lease === 'git' ? gitRefLeases((args) => deps.git(root, args), opts.leaseRemote ?? 'origin') : fileLeases(leaseDir);
  const o: WorkOptions = {
    root, reposDir, workersDir: join(reposDir, '_policyascode-workers'), leaseDir, leases,
    max: eff.max, allowRepos: eff.allowRepos, only: opts.tasks ?? [], cap: eff.cap, budgetMinutes: eff.budgetMinutes, extraRisky: eff.riskyWords, policyFile,
    claude: opts.claude ?? 'claude', permissionMode: opts.permissionMode ?? 'auto', today: new Date(deps.now()).toISOString().slice(0, 10),
    gh: opts.noGithubChecks ? null : gh,
  };

  if (opts.sub === 'prompt') {
    const ref = opts.tasks?.[0];
    const t = ref ? tasks.find((x) => x.ref === ref) : undefined;
    if (!t) {
      io.err(`error: --task <ref> names a task in the plan, for example "${tasks[0]?.ref ?? 'wp-1 1.1'}"`);
      return 1;
    }
    io.out(workerPrompt(t, { branch: `worker/${t.ref.replace(/[^A-Za-z0-9._-]+/g, '_')}`, budgetMinutes: eff.budgetMinutes, date: o.today, policyFile }));
    return 0;
  }

  const useGh = !opts.noGithubChecks;
  const people = useGh ? rolesNotes(root, opts.file ?? 'POLICY.md', rolesGh) : [];
  const sel0 = planWork(o, tasks, useGh ? gh : null, deps);
  // working hours and the cost ceiling hold every start, so a run outside them picks nothing
  const blocked = loaded.work.present ? blockedNow(loaded.work, readRecords(join(root, RECORD_PATH)).records, new Date(deps.now())) : null;
  const sel = blocked ? { ...sel0, picks: [] } : sel0;
  const max = eff.max;
  const budgetMinutes = eff.budgetMinutes;
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-work/v1', go: Boolean(opts.go && opts.sub === 'run'), max, budgetMinutes, githubChecks: useGh, ...(loaded.work.present || loaded.factory.present ? { policy: { work: loaded.work.present, factory: loaded.factory.present, tuner: loaded.factory.tuner, sources: sourcesOn(loaded.factory), notes: eff.notes } } : {}), ...(blocked ? { blocked } : {}), roles: people, candidates: sel.candidates, picks: sel.picks.map((p) => ({ ref: p.task.ref, repo: p.repo, frees: p.frees, file: p.task.file, line: p.task.line, text: p.task.text.slice(0, 200) })), skipped: sel.skipped }, null, 2));
    if (!(opts.go && opts.sub === 'run')) return 0;
  } else {
    out(`${sel.candidates} ready agent tasks; ${sel.picks.length} would start now (at most ${max}, one per repo and change), each with ${budgetMinutes} minutes:`);
    if (blocked) out(`BLOCKED: ${blocked}. Nothing would start now.`);
    for (const n of eff.notes) out(`NOTE: ${n}`);
    if (!useGh) out('WARNING: --no-github-checks is on, so open pull requests and green tests on main were not checked.');
    for (const p of sel.picks) out(`  ${p.task.ref} [${p.repo}]  ${p.task.text.slice(0, 140)}${p.frees ? `  (frees ${p.frees})` : ''}`);
    if (sel.picks.length === 0) out('  none: see why below');
    if (people.length) {
      out('', 'Roles:');
      for (const p of people) out(`  ${p}`);
    }
    if (sel.skipped.length) {
      out('', 'Skipped:');
      for (const s of sel.skipped.slice(0, 8)) out(`  ${String(s.count).padStart(5)}  ${s.reason}  (for example ${s.examples.join(', ')})`);
    }
  }
  if (!(opts.go && opts.sub === 'run')) {
    if (!opts.json) out('', opts.sub === 'run' ? 'This is a dry run. Add --go to start the workers.' : 'Run "policyascode work run --go" to start them. Nothing started.');
    return 0;
  }
  if (sel.picks.length === 0) return 0;
  if (!opts.json) out('', `Starting ${sel.picks.length} worker${sel.picks.length === 1 ? '' : 's'}: headless ${o.claude} sessions with permission mode ${o.permissionMode}, each in its own worktree under ${o.workersDir}. A worker opens a pull request and stops; it does not merge, deploy or publish. Logs are in that folder.`);
  const results = await startWorkers(o, sel.picks, deps);
  for (const r of results) {
    const where = existsSync(r.path) ? basename(r.path) : r.path;
    if (opts.json) continue;
    out(`  ${r.ref} [${r.repo}]: ${r.outcome}${r.detail ? ` (${r.detail})` : ''}${r.checkpoint ? `; checkpoint ${r.checkpoint.committed ? 'committed' : 'had nothing to save'} on ${r.branch} in ${where}` : ''}`);
  }
  if (opts.json) io.out(JSON.stringify({ results }, null, 2));
  return results.some((r) => r.outcome === 'failed-to-start') ? 1 : 0;
}

/** What `work plan` says about roles: members with no role, and a role whose holder lost access, so its items wait with the sponsor. Nothing when POLICY.md has no roles section. */
function rolesNotes(root: string, file: string, gh: RolesGithub): string[] {
  const path = join(root, file);
  if (!existsSync(path)) return [];
  const roles = readRoles(parsePolicy(readFileSync(path, 'utf8'), file).frontMatter);
  if (!roles) return [];
  const report = analyze(roles, gh.collaborators(root));
  const out: string[] = [];
  const none = noRoleNotice(report);
  if (none) out.push(none);
  for (const g of report.gaps) if (g.kind === 'lost-access' || g.kind === 'no-holder') out.push(`${g.message}. ${g.fix ?? ''}`.trim());
  return out;
}

const fmt = (v: number | null, unit: string): string => {
  if (v === null) return 'no data';
  if (unit.startsWith('share')) return `${(v * 100).toFixed(0)}%`;
  if (unit.startsWith('dollars')) return `$${v.toFixed(2)}`;
  return v.toFixed(2);
};

/** `work record` lists the factory record; `work measures` computes the measures from it. Both only read. */
function readCommand(opts: WorkCommandOptions, root: string, tasks: ReturnType<typeof readPlan>): number {
  const io = opts.io;
  if (opts.days !== undefined && (!Number.isFinite(opts.days) || opts.days < 1)) {
    io.err('error: --days must be a whole number of 1 or more');
    return 1;
  }
  const file = join(root, RECORD_PATH);
  const { records, skipped } = readRecords(file);
  const now = Date.now();
  if (opts.sub === 'record') {
    const shown = opts.days === undefined ? records : records.filter((r) => Date.parse(r.endedAt) >= now - opts.days! * 86_400_000);
    if (opts.json) {
      io.out(JSON.stringify({ schema: 'policyascode-factory-record/v1', file: RECORD_PATH, skippedLines: skipped, records: shown }, null, 2));
      return 0;
    }
    if (shown.length === 0) {
      io.out(`No runs in ${RECORD_PATH} yet. "work run --go" writes one line for each worker run.`);
    } else {
      io.out(`${shown.length} run${shown.length === 1 ? '' : 's'} in ${RECORD_PATH}${skipped ? ` (${skipped} unreadable line${skipped === 1 ? '' : 's'} skipped)` : ''}:`);
      for (const r of shown.slice(-20)) {
        const cost = r.costUsd === null ? 'cost not reported' : `$${r.costUsd.toFixed(2)} ${r.vendor}`;
        io.out(`  ${r.endedAt.slice(0, 16).replace('T', ' ')}  ${r.taskRef} [${r.repo}]  ${r.outcome}${r.pullRequest ? `  #${r.pullRequest.number}` : ''}  ${r.model ?? 'model unknown'}  ${cost}`);
      }
      if (shown.length > 20) io.out(`  ... and ${shown.length - 20} earlier; --json prints them all`);
    }
    return 0;
  }
  const open = tasks.filter((t) => !t.done);
  const plan = { open: open.length, takeable: open.filter((t) => t.kind === 'agent' && unsafeReason(t) === null).length };
  const m = computeMeasures(records, { now, ...(opts.days !== undefined ? { windowDays: opts.days } : {}), plan });
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-measures/v1', file: RECORD_PATH, skippedLines: skipped, definitions: MEASURES, ...m }, null, 2));
    return 0;
  }
  io.out(`Measures from ${m.runs} run${m.runs === 1 ? '' : 's'} in ${RECORD_PATH}${m.windowDays ? `, last ${m.windowDays} days` : ''}${skipped ? ` (${skipped} unreadable line${skipped === 1 ? '' : 's'} skipped)` : ''}:`);
  for (const d of MEASURES) {
    const v = m.values.find((x) => x.id === d.id)!;
    io.out(`  ${d.name}: ${fmt(v.value, d.unit)}  (${v.n} ${d.id === 'worker-takeable-share' ? 'open tasks' : 'runs'}; ${d.unit})`);
  }
  if (m.costEstimatedRuns) io.out(`${m.costEstimatedRuns} run${m.costEstimatedRuns === 1 ? '' : 's'} reported no cost and ${m.costEstimatedRuns === 1 ? 'is' : 'are'} left out of the cost measures.`);
  return 0;
}

/** Reads the work and factory sections of the policy file. A file that is missing or cannot be parsed has neither section, and `validate` is the place that says why. */
function loadSections(root: string, file: string): { work: ReturnType<typeof readWork>; factory: ReturnType<typeof readFactory>; problems: string[] } {
  const path = join(root, file);
  let fm: Record<string, unknown> = {};
  try {
    if (existsSync(path)) fm = parsePolicy(readFileSync(path, 'utf8'), file).frontMatter;
  } catch {
    fm = {};
  }
  const problems = [...(fm.work !== undefined ? checkWork(fm.work) : []), ...(fm.factory !== undefined ? checkFactory(fm.factory, 'factory', fm.work) : [])];
  return { work: readWork(fm), factory: readFactory(fm), problems };
}