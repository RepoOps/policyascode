import { spawnSync } from 'node:child_process';
import type { CiRun, Deployment, GhApi, GhItem } from './types.js';

// The real GitHub reads: the `gh` command, read only. Each returns null when gh is missing, not signed in, or the repo is not there.

const run = (args: string[]): unknown => {
  const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
};

const arr = (v: unknown): Record<string, unknown>[] | null => (Array.isArray(v) ? (v as Record<string, unknown>[]) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function items(rows: Record<string, unknown>[] | null): GhItem[] | null {
  if (!rows) return null;
  return rows.map((r) => ({
    number: Number(r.number), title: str(r.title), url: str(r.url),
    labels: (Array.isArray(r.labels) ? (r.labels as { name?: unknown }[]) : []).map((l) => str(l.name)).filter(Boolean),
    ...(typeof r.isDraft === 'boolean' ? { draft: r.isDraft } : {}),
  }));
}

export const realGh: GhApi = {
  orgRepos: (org) => arr(run(['repo', 'list', org, '--limit', '100', '--no-archived', '--json', 'nameWithOwner']))?.map((r) => str(r.nameWithOwner)).filter(Boolean) ?? null,
  issues: (repo) => items(arr(run(['issue', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', 'number,title,url,labels']))),
  pulls: (repo) => items(arr(run(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '100', '--json', 'number,title,url,labels,isDraft']))),
  runs: (repo): CiRun[] | null => arr(run(['run', 'list', '--repo', repo, '--limit', '50', '--json', 'name,conclusion,url,headBranch,createdAt']))?.map((r) => ({ name: str(r.name), conclusion: str(r.conclusion), url: str(r.url), branch: str(r.headBranch), createdAt: str(r.createdAt) })) ?? null,
  deployments: (repo): Deployment[] | null => arr(run(['api', `repos/${repo}/deployments?per_page=50`]))?.map((r) => ({ environment: str(r.environment), createdAt: str(r.created_at), state: str(r.state) })) ?? null,
};
