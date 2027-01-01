import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gitRoot } from '../hook/claude-code.js';
import { install, uninstall, type Platform } from '../service/scheduler.js';
import { readService, sameRepo, writeService } from '../service/settings.js';
import { LIVE_PAGE, markOff, tick, type TickSeams } from '../service/tick.js';
import { isAllowed, setAllowed } from '../work/consent.js';
import { defaultConfirm, type Confirm } from './confirm.js';
import type { CommandOptions } from './shared.js';

export interface ServiceOptions extends CommandOptions {
  sub: 'on' | 'off' | 'status' | 'tick';
  /** on: the service may also start workers in this repo. */
  workers?: boolean;
  intervalMinutes?: number | undefined;
  confirm?: Confirm;
  scheduler?: Platform;
  seams?: TickSeams;
  home?: string | undefined;
}

/** What one tick costs, measured on Windows with one repo; see docs/cli.md. */
export const COST_LINE = 'It runs one short process every few minutes at below normal priority and none in between.';

/**
 * `policyascode service on|off|status`: the background service (PromptReports wp-201 42.8). Off until a person turns it on at a
 * terminal; `off` stops it and takes it out of the operating system's scheduler.
 */
export async function serviceCommand(opts: ServiceOptions): Promise<number> {
  const io = opts.io;
  const home = opts.home;
  const repo = gitRoot(opts.cwd) ?? opts.cwd;
  const s = readService(home);
  if (opts.sub === 'tick') return tick(io, { home, ...opts.seams });
  if (opts.sub === 'status') {
    for (const l of serviceLines(repo, home)) io.out(l);
    return 0;
  }
  const scheduler: Platform = { ...(home ? { home } : {}), ...opts.scheduler };
  if (opts.sub === 'off') {
    if (!s.on) {
      io.out('The service is already off.');
      return 0;
    }
    const problem = uninstall(scheduler);
    writeService({ ...s, on: false, repos: s.repos.map((r) => ({ ...r, workers: false })) }, home);
    markOff(s.repos.map((r) => r.path).filter((p) => existsSync(join(p, '.policyascode'))), io);
    if (problem) {
      io.err(`error: the service is marked off and does nothing, but the scheduler entry was not removed: ${problem}`);
      return 1;
    }
    io.out('The service is off and removed from the scheduler.');
    return 0;
  }
  const minutes = opts.intervalMinutes ?? s.intervalMinutes;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
    io.err('error: --interval is a whole number of minutes from 1 to 60');
    return 1;
  }
  const ask = opts.confirm ?? defaultConfirm;
  const have = s.repos.find((r) => sameRepo(r.path, repo));
  const workers = Boolean(opts.workers) || Boolean(have?.workers);
  if (s.on && have && have.workers === workers && s.intervalMinutes === minutes) {
    io.out('The service is already on for this repository. Nothing changed.');
    return 0;
  }
  const yes = await ask(`Turn on the background service for ${repo}? ${COST_LINE}${workers ? ' It will start workers here, which open pull requests and spend on your model plan or key.' : ' It starts no worker.'}`);
  if (yes !== true) {
    io.err(yes === undefined ? 'error: a person turns the service on, at a terminal. There is no terminal here, so nothing changed. Run this yourself: policyascode service on' : 'Nothing changed.');
    return yes === undefined ? 1 : 0;
  }
  const problem = install(minutes, scheduler);
  if (problem) {
    io.err(`error: the service was not turned on: ${problem}`);
    return 1;
  }
  if (workers) setAllowed(repo, true, home);
  writeService({ ...s, on: true, intervalMinutes: minutes, repos: [...s.repos.filter((r) => !sameRepo(r.path, repo)), { path: repo, workers }] }, home);
  io.out(`The service is on, every ${minutes} minutes. The live page is ${LIVE_PAGE}. Stop and remove it with: policyascode service off`);
  return 0;
}

/** What runs and what is off, for `service status` and `doctor`. */
export function serviceLines(repo: string, home?: string): string[] {
  const s = readService(home);
  const mine = s.repos.find((r) => sameRepo(r.path, repo));
  return [
    s.on && mine ? `background service: on, every ${s.intervalMinutes} minutes; live page ${LIVE_PAGE}` : s.on ? 'background service: on for other repositories, off here' : 'background service: off (turn on with: policyascode service on)',
    `workers started by the service: ${s.on && mine?.workers && isAllowed(repo, home) ? 'yes' : 'no'}`,
    `daily update check: ${s.updates ? 'on' : 'off'}`,
  ];
}
