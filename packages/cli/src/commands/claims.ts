import { basename } from 'node:path';
import { realGit } from '../hook/claims.js';
import { gitRoot } from '../hook/claude-code.js';
import { commonDirFs, liveClaims, workspaceRepos, workspaceFile, type ClaimRecord } from '../work/claims.js';
import { fileLeases } from '../work/lease-store.js';
import { resolve, join } from 'node:path';
import type { CommandOptions } from './shared.js';

/**
 * policyascode work claims: who is working on what, read from the claims this machine can see (the file claims in the git common
 * directory of this repo and of each other repo of the workspace). It makes no network call and writes nothing.
 */
export async function claimsCommand(opts: CommandOptions & { json?: boolean }): Promise<number> {
  const io = opts.io;
  const root = gitRoot(opts.cwd) ?? opts.cwd;
  const git = (cwd: string, args: string[]) => realGit(cwd, args, 8000);
  const commonOf = (dir: string): string => {
    const fs = commonDirFs(dir);
    if (fs) return fs;
    const r = git(dir, ['rev-parse', '--git-common-dir']);
    const c = r.status === 0 ? r.stdout.trim().split('\n')[0] : '';
    return c ? resolve(dir, c) : join(dir, '.git');
  };
  const now = Date.now();
  const mine = commonOf(root);
  const repos = [{ repo: basename(root), dir: root }, ...workspaceRepos(root, { sameRepo: (d) => commonOf(d) === mine }).map((d) => ({ repo: basename(d), dir: d }))];
  const seen = new Set<string>();
  const result: { repo: string; claims: ClaimRecord[] }[] = [];
  for (const r of repos) {
    const common = commonOf(r.dir);
    if (seen.has(common)) continue;
    seen.add(common);
    result.push({ repo: r.repo, claims: liveClaims(fileLeases(join(common, 'policyascode', 'leases')), now) });
  }
  if (opts.json) {
    io.out(JSON.stringify({ schema: 'policyascode-claims/v1', at: new Date(now).toISOString(), repos: result }, null, 2));
    return 0;
  }
  const total = result.reduce((n, r) => n + r.claims.length, 0);
  if (!total) {
    io.out(`No live claims in ${result.map((r) => r.repo).join(', ')}. A session writes one when the claim hook runs (see docs/cli.md#hook).`);
    io.out(`The workspace is the sibling folders that hold a .git, or the repos named in ${workspaceFile()}.`);
    return 0;
  }
  for (const r of result) {
    if (!r.claims.length) continue;
    io.out(`${r.repo}`);
    for (const c of r.claims) {
      const m = c.meta;
      const what = c.ref.startsWith('session:') ? `session ${(m?.session ?? c.ref).slice(0, 8)}${m?.tasks.length ? ` on ${m.tasks.join(', ')}` : ''}` : `${c.ref} held by ${(m?.session ?? c.holder).slice(0, 8)}`;
      io.out(`  ${what}${m?.branch ? `, branch ${m.branch}` : ''}, last heartbeat ${c.ageMinutes} min ago`);
    }
  }
  return 0;
}
