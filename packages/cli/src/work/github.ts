import { spawnSync } from 'node:child_process';
import type { PullRequestFacts } from './record.js';

// The three things the dispatcher asks GitHub, through the `gh` command, read only. Each returns null when `gh` is missing, not signed in,
// or the repo has no GitHub remote, and the dispatcher then does not start a worker in that repo.

const gh = (cwd: string, args: string[]): string | null => {
  const r = spawnSync('gh', args, { cwd, encoding: 'utf8', timeout: 60_000, windowsHide: true });
  return r.status === 0 ? r.stdout : null;
};

const json = <T>(text: string | null): T | null => {
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

/** How many pull requests the signed in author has open in the repo at `dir`. */
export function openPrCount(dir: string): number | null {
  const rows = json<unknown[]>(gh(dir, ['pr', 'list', '--author', '@me', '--state', 'open', '--limit', '200', '--json', 'number']));
  return rows ? rows.length : null;
}

export interface MergedPull {
  number: number;
  createdAt: string;
  mergedAt: string;
}

/** The most merged pull requests one read asks for. A period with this many may be short of some. */
export const MERGED_LIMIT = 1000;

/** The pull requests of the repo at `dir` merged on or after `since` (YYYY-MM-DD). */
export function mergedPulls(dir: string, since: string): MergedPull[] | null {
  return json<MergedPull[]>(gh(dir, ['pr', 'list', '--state', 'merged', '--search', `merged:>=${since}`, '--limit', String(MERGED_LIMIT), '--json', 'number,createdAt,mergedAt']));
}

/** Whether an open pull request's title starts with the task, for example "wp-1 2.3:". */
export function openPrNames(dir: string, ref: string): boolean | null {
  const rows = json<{ title: string }[]>(gh(dir, ['pr', 'list', '--state', 'open', '--search', `${ref} in:title`, '--limit', '30', '--json', 'title']));
  return rows ? rows.some((r) => r.title.toLowerCase().startsWith(ref.toLowerCase())) : null;
}

/** Whether every completed check run on the repo's main branch passed (success, skipped or neutral), and there is at least one. */
export function greenOnMain(dir: string): boolean | null {
  const out = json<string[]>(gh(dir, ['api', 'repos/:owner/:repo/commits/main/check-runs?per_page=100', '--jq', '[.check_runs[] | select(.status=="completed") | .conclusion]']));
  if (!out) return null;
  return out.length > 0 && out.every((c) => c === 'success' || c === 'skipped' || c === 'neutral');
}

interface GhPull {
  number: number;
  url: string;
  state: string;
  createdAt?: string;
  mergedAt?: string | null;
  reviews?: { state?: string }[];
  statusCheckRollup?: { name?: string; context?: string; conclusion?: string; state?: string }[];
}

/** Reads the `gh pr list --json` row for a branch into the facts the factory record keeps. Pure, so a test can feed it a recorded row. */
export function pullRequestFromGh(rows: readonly GhPull[] | null): PullRequestFacts | null {
  const r = rows?.[0];
  if (!r) return null;
  const state = r.state === 'MERGED' ? 'merged' : r.state === 'OPEN' ? 'open' : 'closed';
  const checks = r.statusCheckRollup ?? [];
  const failed = checks.filter((c) => ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ERROR'].includes((c.conclusion ?? c.state ?? '').toUpperCase())).map((c) => c.name ?? c.context ?? 'check');
  return {
    number: r.number, url: r.url, state, ...(r.createdAt ? { createdAt: r.createdAt } : {}), mergedAt: r.mergedAt ?? null,
    // no checks reported yet means the first result is not known, which is not the same as none failed
    failedChecksFirst: checks.length ? failed : null,
    reworkRounds: (r.reviews ?? []).filter((v) => v.state === 'CHANGES_REQUESTED').length,
  };
}

/** The pull request a worker branch opened, as it stands now. It is a snapshot when the run ends, so checks still running are not known yet. */
export function pullRequestFor(dir: string, branch: string): PullRequestFacts | null {
  return pullRequestFromGh(json<GhPull[]>(gh(dir, ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', 'number,url,state,createdAt,mergedAt,reviews,statusCheckRollup'])));
}