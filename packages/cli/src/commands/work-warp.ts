import { join } from 'node:path';
import { cleanKey } from '../connect/safe.js';
import type { PlanTask } from '../plan/tasks.js';
import type { LeaseStore } from '../work/lease-store.js';
import { workerPrompt } from '../work/prompt.js';
import { appendRecord, RECORD_PATH } from '../work/record.js';
import { planWork, repoDir, type GithubChecks, type WorkDeps, type WorkOptions } from '../work/run.js';
import { factoryRepos, isWarpId, readRun, readSent, recordOf, sendRun, sentPath, WARP_API, WARP_KEY, WarpError, writeSent, type WarpFetch, type WarpSent } from '../work/warp.js';
import type { CommandOptions } from './shared.js';

const NOT_LIVE = 'Built from the documented API on 2027-01-02. It has not been run against a live Warp account.';
/** How long a task stays claimed with no `work warp sync` to renew it. */
const LEASE_MINUTES = 24 * 60;

export interface WarpCommandInput {
  opts: CommandOptions & { tasks?: string[]; go?: boolean; json?: boolean; factory?: string; action?: string };
  root: string;
  o: WorkOptions;
  tasks: readonly PlanTask[];
  leases: LeaseStore;
  /** Why no work may start now (working hours, the cost ceiling), or null. */
  blocked: string | null;
  deps: WorkDeps;
  gh: GithubChecks | null;
  env?: Record<string, string | undefined>;
  fetch?: WarpFetch;
}

/** `work warp send` gives one plan task to a Warp factory. `work warp sync` writes what its run did to the factory record. */
export async function warpCommand(i: WarpCommandInput): Promise<number> {
  const { io } = i.opts;
  const say = (...l: string[]) => { if (!i.opts.json) l.forEach((x) => io.out(x)); };
  const fail = (m: string) => { io.err(`error: ${m}`); return 1; };
  const action = i.opts.action ?? 'sync';
  const f = i.fetch ?? ((url, init) => fetch(url, init));
  const readKey = (): string | null => {
    const raw = (i.env ?? process.env)[WARP_KEY];
    if (!raw) { io.err(`error: set ${WARP_KEY} to your own Warp API key in this terminal. It is sent only to ${new URL(WARP_API).host} and is never stored.`); return null; }
    const k = cleanKey(raw, WARP_KEY);
    if ('problem' in k) { io.err(`error: ${k.problem}`); return null; }
    return k.key;
  };
  const file = sentPath(i.o.leaseDir);
  let sent: WarpSent[];
  try { sent = readSent(file); } catch { return fail(`${file} cannot be read. It lists the tasks Warp has: fix it, or move it away once you have checked those runs in Warp.`); }
  const holder = (ref: string) => ({ holder: `warp-factory:${ref}`, pid: i.deps.pid, ttlMinutes: LEASE_MINUTES, now: i.deps.now });

  if (action === 'send') {
    const ref = i.opts.tasks?.length === 1 ? i.opts.tasks[0] : undefined;
    if (!ref) return fail('name one task: work warp send --task <ref> --factory <uid>');
    if (!isWarpId(i.opts.factory)) return fail('--factory takes the UID of your Warp factory');
    const factory = i.opts.factory;
    const task = i.tasks.find((t) => t.ref === ref);
    if (!task) return fail(`no task "${ref}" in the plan`);
    if (/\(private\)/i.test(task.text)) return fail(`${ref} is marked (private), so its text does not leave this machine`);
    const had = sent.find((s) => s.ref === ref);
    if (had) return fail(`Warp already has ${ref}, as run ${had.runId}. Run "policyascode work warp sync" for its result.`);
    if (i.blocked) return fail(`nothing may start now: ${i.blocked}`);
    const sel = planWork({ ...i.o, max: 1, only: [ref] }, i.tasks, i.gh, i.deps);
    const pick = sel.picks[0];
    if (!pick) return fail(`${ref} cannot be given to a worker: ${sel.skipped.map((s) => s.reason).join('; ') || 'it is done, or it waits for another task'}`);
    const branch = `worker/${ref.replace(/[^A-Za-z0-9._-]+/g, '_')}`;
    const dir = repoDir(i.o, pick.repo === i.root.split(/[\\/]/).pop() ? '' : pick.repo) ?? i.root;
    const url = i.deps.git(dir, ['remote', 'get-url', 'origin']);
    const full = url.status === 0 ? /[:/]([^/:\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(url.stdout)?.[1] : undefined;
    if (!full) return fail(`the clone of ${pick.repo} has no origin, so Warp cannot be told which repository the task is in`);
    const prompt = workerPrompt(task, { branch, budgetMinutes: i.o.budgetMinutes, date: i.o.today, policyFile: i.o.policyFile, remoteRepo: full });
    const body = { prompt, title: `${ref}: ${task.text.replace(/\s+/g, ' ')}`.slice(0, 120), ticketRef: `policyascode:${ref.replace(/[^A-Za-z0-9._-]+/g, '-')}` };
    if (!i.opts.go) {
      if (i.opts.json) io.out(JSON.stringify({ schema: 'policyascode-warp-send/v1', go: false, factory, repo: full, branch, ...body }, null, 2));
      say(`Would send ${ref} to Warp factory ${factory}, for ${full}. ${NOT_LIVE}`, '', 'This text leaves your machine for Warp:', '', prompt, '', `The run is charged to your Warp account. The ${i.o.budgetMinutes} minutes are an instruction in the text: set a spending limit in Warp for a real one.`, 'This is a dry run. Add --go to send it.');
      return 0;
    }
    const key = readKey();
    if (!key) return 1;
    let repos: string[];
    try { repos = await factoryRepos(f, key, factory); } catch (e) { return fail(`${(e as Error).message}. Nothing was sent.`); }
    if (!repos.some((r) => r.toLowerCase() === full.toLowerCase())) return fail(`the factory does not hold ${full}. Add the repository in Warp first. Nothing was sent.`);
    const claim = i.leases.acquire(ref, holder(ref));
    if (!claim.ok) return fail(`${ref} is taken by another worker. Nothing was sent.`);
    try {
      const run = await sendRun(f, key, factory, body);
      const entry: WarpSent = { ref, repo: pick.repo, branch, factory, runId: run.runId, url: run.url, sentAt: new Date(i.deps.now()).toISOString() };
      try { writeSent(file, [...sent, entry]); } catch { return fail(`Warp started run ${run.runId} for ${ref}, and ${file} could not be written. Note the run id: sync will not find it.`); }
      if (i.opts.json) io.out(JSON.stringify({ schema: 'policyascode-warp-send/v1', go: true, factory, repo: full, branch, runId: run.runId, url: run.url }, null, 2));
      say(`Sent ${ref} to Warp as run ${run.runId}.${run.url ? ` ${run.url}` : ''}`, 'Run "policyascode work warp sync" for its result and cost.');
      return 0;
    } catch (e) {
      if (e instanceof WarpError && e.refused) {
        i.leases.release(ref, { holder: holder(ref).holder });
        return fail(`${e.message}. No run was started.`);
      }
      return fail(`${(e as Error).message}, so it is not known if a run started. Look in Warp before you send ${ref} again. The task stays claimed for a day.`);
    }
  }

  if (action !== 'sync') return fail('work warp takes send or sync');
  if (!sent.length) {
    if (i.opts.json) io.out(JSON.stringify({ schema: 'policyascode-warp-sync/v1', runs: [] }, null, 2));
    say('Warp has no task from this plan.');
    return 0;
  }
  const key = readKey();
  if (!key) return 1;
  const shown: unknown[] = [];
  let bad = 0;
  for (const s of [...sent]) {
    try {
      const r = await readRun(f, key, s.runId);
      if (!r.done) {
        i.leases.renew?.(s.ref, holder(s.ref));
        shown.push({ ref: s.ref, runId: s.runId, state: r.state });
        say(`${s.ref}: ${r.state === 'BLOCKED' ? 'waits for a person in Warp' : `still going (${/^[A-Z_]{1,30}$/.test(r.state) ? r.state : 'unknown state'})`}`);
        continue;
      }
      const dir = repoDir(i.o, s.repo === i.root.split(/[\\/]/).pop() ? '' : s.repo);
      const branch = r.pulls[0]?.branch || s.branch;
      const pr = dir && i.gh?.pullRequestFor ? i.gh.pullRequestFor(dir, branch) : null;
      const rec = recordOf(s, r, pr, { outcomeRef: i.tasks.find((t) => t.ref === s.ref)?.outcome ?? null });
      const line = JSON.stringify(rec);
      if (line !== s.recorded) appendRecord(join(i.root, RECORD_PATH), rec);
      i.leases.release(s.ref, { holder: holder(s.ref).holder });
      // An open pull request is read again next time, so the record learns that it merged.
      sent = rec.outcome === 'open' ? sent.map((x) => (x.runId === s.runId ? { ...x, recorded: line } : x)) : sent.filter((x) => x.runId !== s.runId);
      writeSent(file, sent);
      shown.push(rec);
      say(`${s.ref}: ${rec.outcome}, ${rec.costUsd === null ? 'no cost reported' : `$${rec.costUsd.toFixed(2)}${rec.costEstimated ? ' or more (a run in the tree reported none)' : ''}`}${rec.pullRequest ? `, ${rec.pullRequest.url}` : ''}`);
    } catch (e) {
      bad++;
      io.err(`warning: ${s.ref} (run ${s.runId}): ${(e as Error).message}`);
    }
  }
  if (i.opts.json) io.out(JSON.stringify({ schema: 'policyascode-warp-sync/v1', runs: shown }, null, 2));
  say(`The record is ${RECORD_PATH}. ${NOT_LIVE}`);
  return bad ? 1 : 0;
}

