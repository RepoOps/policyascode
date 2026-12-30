import { spawnSync } from 'node:child_process';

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
