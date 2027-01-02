import { existsSync, readFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { realGit } from '../hook/claims.js';
import { gitRoot } from '../hook/claude-code.js';
import { parsePolicy } from '../parse/index.js';
import { commonDirFs, liveClaims, workspaceRepos, type ClaimRecord } from '../work/claims.js';
import { hookLines, hookReports, listHooks, readTimings, secondsPerCall, type HookPlaces } from '../work/hooks.js';
import { fileLeases } from '../work/lease-store.js';
import { HARD_LIMITS } from '../work/limits.js';
import { judge, LOAD_PATH, probeLoad, readLoadLog, readLoadState, readMarks, type LoadMarks, type LoadProbe } from '../work/load.js';
import { inventory } from '../work/machine.js';
import { readSessionFiles, sampleMachine, sampleProcesses, type ProcessList, type SessionFile } from '../work/procs.js';
import { readWork } from '../work/section.js';
import { listWorkers } from '../work/workers.js';
import type { CommandOptions } from './shared.js';
import { workingNow } from '../ui/screens.js';

/** What a test hands in, so no real process or reading is used. */
export interface SessionsSeams {
  processes?: ProcessList;
  load?: LoadProbe;
  sessionFiles?: () => SessionFile[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  cores?: number;
  hooks?: HookPlaces;
}

export const MACHINE_SCHEMA = 'policyascode-machine/v1';

/**
 * `policyascode work sessions`: the assistant sessions, subagents and workers running on this machine against what the machine has
 * (PromptReports wp-201 42.1). `--json` carries everything the machine panel of the plan page shows: the load now and over the day, the
 * sessions, the hooks and their cost, the pauses and why, and the limits. It reads only; no network.
 */
export async function sessionsCommand(opts: CommandOptions & { json?: boolean }, seams: SessionsSeams = {}): Promise<number> {
  const io = opts.io;
  const root = gitRoot(opts.cwd) ?? opts.cwd;
  const now = seams.now ?? Date.now;
  const cores = seams.cores ?? cpus().length;

  const commonOf = (dir: string): string => {
    const fs = commonDirFs(dir);
    if (fs) return fs;
    const r = realGit(dir, ['rev-parse', '--git-common-dir'], 8000);
    const c = r.status === 0 ? r.stdout.trim().split('\n')[0] : '';
    return c ? resolve(dir, c) : join(dir, '.git');
  };
  const mine = commonOf(root);
  const claims: { repo: string; claim: ClaimRecord }[] = [];
  const seen = new Set<string>();
  for (const dir of [root, ...workspaceRepos(root, { sameRepo: (d) => commonOf(d) === mine })]) {
    const common = commonOf(dir);
    if (seen.has(common)) continue;
    seen.add(common);
    for (const claim of liveClaims(fileLeases(join(common, 'policyascode', 'leases')), now())) claims.push({ repo: basename(dir), claim });
  }

  let front: Record<string, unknown> = {};
  const policy = join(root, opts.file ?? 'POLICY.md');
  try {
    if (existsSync(policy)) front = parsePolicy(readFileSync(policy, 'utf8'), opts.file ?? 'POLICY.md').frontMatter;
  } catch {
    front = {};
  }
  const marks = readMarks(front);
  const work = readWork(front);

  const procs = seams.processes
    ? await sampleProcesses(seams.processes, { cores, now, sleep: seams.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))) })
    : await sampleMachine({ cores });
  const reading = await (seams.load ?? probeLoad)().catch(() => null);
  const state = judge(readLoadState(join(mine, 'policyascode', 'load.json'), now()), reading, marks, now());
  const registry = join(mine, 'policyascode', 'workers');
  const inv = inventory({ procs: procs ?? [], claims, workers: listWorkers(registry), sessionFiles: (seams.sessionFiles ?? readSessionFiles)(), now: now() });

  const day = new Date(now());
  const midnight = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const log = readLoadLog(join(root, LOAD_PATH)).filter((e) => Date.parse(e.at) >= midnight);
  const hooks = hookReports(listHooks(root, seams.hooks), readTimings(seams.hooks));
  const limits = limitRows(marks, work.present, work.workers);
  const totalMb = reading?.memoryTotalMb ?? Math.round(totalmem() / 1048576);

  const banner = !procs
    ? 'The process list could not be read, so the sessions are not listed.'
    : state.holding
      ? `${state.why}. New starts are stopped.${inv.totals.paused ? ` ${inv.totals.paused} worker${inv.totals.paused === 1 ? ' is' : 's are'} paused with the work saved.` : ''}`
      : 'The machine is under both marks. New work can start.';

  if (opts.json) {
    io.out(JSON.stringify({
      schema: MACHINE_SCHEMA,
      at: day.toISOString(),
      banner,
      load: { reading, holding: state.holding, why: state.why, marks, memoryTotalMb: totalMb, cores },
      totals: { ...inv.totals, hookSecondsPerToolCall: secondsPerCall(hooks) },
      processesRead: Boolean(procs),
      sessions: inv.sessions,
      unmatchedClaims: inv.unmatchedClaims,
      today: log.filter((e) => e.event === 'sample').map((e) => ({ at: e.at, cpuPercent: e.cpuPercent })),
      pauses: log.filter((e) => e.event !== 'sample').map((e) => ({ at: e.at, event: e.event, worker: e.worker ?? null, why: e.why, workKept: e.workKept ?? null })),
      hooks,
      limits,
    }, null, 2));
    return 0;
  }

  if (io.screen) {
    io.screen.print(workingNow(inv.sessions, procs && !state.holding ? undefined : banner));
    return 0;
  }
  io.out(banner);
  if (reading) io.out(`Machine: CPU ${Math.round(reading.cpuPercent)}% (high mark ${marks.cpuHigh}%, low ${marks.cpuLow}%), ${reading.memoryFreeMb} MB free of ${totalMb} MB${reading.startMs === null ? '' : `, a small command starts in ${reading.startMs} ms`}`);
  else io.out('Machine: the load could not be read, so nothing new starts until it can.');
  const t = inv.totals;
  io.out(`${t.sessions} session${t.sessions === 1 ? '' : 's'} (${t.running} running, ${t.paused} paused, ${t.waiting} waiting): ${t.cpuPercent === null ? 'CPU not measured' : `${t.cpuPercent}% of the CPU`} and ${t.memoryMb} MB of ${totalMb} MB`);
  if (inv.sessions.length) {
    const rows = [['Session', 'Kind', 'CPU', 'Memory', 'Age', 'Pause order', 'State', 'Task'], ...inv.sessions.map((s) => [s.id, s.kind, s.cpuPercent === null ? '?' : `${s.cpuPercent}%`, `${s.memoryMb} MB`, ago(s.ageSeconds), String(s.pauseOrder), s.state, s.task || `(${s.tool}${s.pid ? `, pid ${s.pid}` : ''})`])];
    const width = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
    for (const r of rows) io.out(`  ${r.map((v, c) => (c === r.length - 1 ? v : v.padEnd(width[c]!))).join('  ')}`);
  } else if (procs) io.out('No session or worker is running on this machine. Start a pool with "policyascode work up".');
  if (inv.unmatchedClaims.length) io.out(`${inv.unmatchedClaims.length} live claim${inv.unmatchedClaims.length === 1 ? '' : 's'} not matched to a process here (see "policyascode work claims").`);
  const lines = hookLines(hooks);
  if (lines.length) {
    const cost = secondsPerCall(hooks);
    io.out(`Hooks on tool calls${cost === null ? ' (not timed; run "policyascode doctor --time-hooks")' : `: ${cost} s added per tool call`}`);
    for (const l of lines) io.out(`  ${l.state === 'warn' ? 'warn ' : ''}${l.text}`);
  }
  return 0;
}

const ago = (s: number | null): string => (s === null ? '?' : s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} m` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} m`);

function limitRows(m: LoadMarks & { fromFile: (keyof LoadMarks)[] }, hasWork: boolean, workers: number) {
  const from = (k: keyof LoadMarks) => (m.fromFile.includes(k) ? 'POLICY.md work section' : 'package default');
  return [
    { setting: 'High mark, CPU', value: `${m.cpuHigh}%`, from: from('cpuHigh') },
    { setting: 'Low mark, CPU', value: `${m.cpuLow}%`, from: from('cpuLow') },
    { setting: 'Lowest free memory', value: `${m.minFreeMb} MB`, from: from('minFreeMb') },
    { setting: 'High mark, start of a command', value: `${m.startMsHigh} ms`, from: from('startMsHigh') },
    { setting: 'Low mark, start of a command', value: `${m.startMsLow} ms`, from: from('startMsLow') },
    { setting: 'Pause after the high mark holds', value: `${m.pauseAfterSeconds} s`, from: from('pauseAfterSeconds') },
    { setting: 'Resume after calm', value: `${m.resumeAfterSeconds} s`, from: from('resumeAfterSeconds') },
    { setting: 'Workers at most', value: String(workers), from: hasWork ? 'POLICY.md work section' : 'package default' },
    { setting: 'Package limit', value: String(HARD_LIMITS.maxWorkers), from: 'built into the package' },
  ];
}

