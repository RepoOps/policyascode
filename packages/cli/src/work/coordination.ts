import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileLeases, gitRefLeases, hostedLeases, type Git, type HostedClient, type LeaseStore } from './lease-store.js';

/**
 * Orchestration across an organization (PromptReports wp-201 29.7) and the one function every claim goes through (31.10).
 *
 * Claims across machines are git refs, `refs/policyascode/leases/<task>`, in a coordination repo the user names. A machine keeps a
 * small bare cache of that repo and fetches and pushes only the lease refs, so a claim needs no server beyond GitHub, no checkout of
 * the coordination repo and no file in it. Credentials are whatever git and `gh` already hold for the person; this package reads and
 * writes none. `openLeases` is the single place a worker, `work up` or a claim hook asks for a store, so all of them take claims the
 * same way: from the hosted lease when signed in, else the coordination repo, else a ref on the plan's own remote, else a file.
 */

/** The URL git is given for an owner/name. A full URL is used as it is. */
export function coordinationUrl(repo: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(repo) ? `https://github.com/${repo}.git` : repo;
}

/** The folder holding a machine's cache of one coordination repo. */
export function coordinationCacheDir(repo: string, home: string = homedir()): string {
  return join(home, '.policyascode', 'coordination', `${repo.replace(/[^A-Za-z0-9._-]+/g, '_')}.git`);
}

export type RunGit = (cwd: string, args: string[]) => { status: number; stdout: string };

export interface Coordination {
  /** owner/name on GitHub, or a git URL. */
  repo: string;
  /** Where this machine keeps its cache. Left out, a folder under the home folder. */
  cacheDir?: string;
  run: RunGit;
}

/** Makes the cache and points its `coordination` remote at the repo. Returns the Git function for it, or says why it could not. */
export function openCoordinationGit(c: Coordination): { git: Git; remote: string } | { error: string } {
  const dir = c.cacheDir ?? coordinationCacheDir(c.repo);
  const remote = 'coordination';
  try {
    mkdirSync(dir, { recursive: true });
  } catch (e) {
    return { error: `cannot make ${dir}: ${(e as Error).message}` };
  }
  if (!existsSync(join(dir, 'HEAD'))) {
    const init = c.run(dir, ['init', '--bare', '--quiet']);
    if (init.status !== 0) return { error: `git init in ${dir} failed: ${init.stdout.trim().slice(0, 160)}` };
  }
  const url = coordinationUrl(c.repo);
  const have = c.run(dir, ['remote', 'get-url', remote]);
  const set = have.status === 0 ? (have.stdout.trim() === url ? { status: 0, stdout: '' } : c.run(dir, ['remote', 'set-url', remote, url])) : c.run(dir, ['remote', 'add', remote, url]);
  if (set.status !== 0) return { error: `could not point ${dir} at ${c.repo}: ${set.stdout.trim().slice(0, 160)}` };
  return { git: (args) => c.run(dir, args), remote };
}

/** Claims as git refs in the coordination repo. */
export function coordinationLeases(c: Coordination): LeaseStore | { error: string } {
  const g = openCoordinationGit(c);
  return 'error' in g ? g : gitRefLeases(g.git, g.remote);
}

/** Whether the coordination repo can be read, by `gh repo view`. null when `gh` cannot say (missing or not signed in), or the repo is a URL. */
export function coordinationReachable(repo: string, gh: (args: string[]) => { status: number; stdout: string }): boolean | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) return null;
  const r = gh(['repo', 'view', repo, '--json', 'name']);
  return r.status === 0 ? true : /not find|404|Could not resolve/i.test(r.stdout) ? false : null;
}

export type LeaseRouteName = 'hosted' | 'coordination' | 'remote' | 'file';

export interface OpenLeases {
  /** The plan's lease folder, for the file route. */
  leaseDir: string;
  /** git in the plan's repo: the remote route runs it. */
  git: Git;
  /** The remote of the plan's own repo for a lease ref (`--lease git`). */
  remote?: string | null;
  /** The coordination repo, when POLICY.md or a flag names one. */
  coordination?: Coordination | null;
  /** The hosted lease, handed in by whoever holds the RepoOps connection: present only when signed in. */
  hosted?: HostedClient | null;
  /** Force one route. A forced route that is not available is an error, never a quiet fall back to another. */
  force?: LeaseRouteName | null;
}

export interface LeaseRoute {
  store: LeaseStore;
  route: LeaseRouteName;
  why: string;
}

/**
 * The one function a claim goes through. Order: the hosted lease when signed in, the coordination repo, a ref on the plan's remote,
 * a file in the git common directory. Two workers on two machines or two clones never take one task by any of the four routes, and
 * the route is chosen here and nowhere else.
 */
export function openLeases(o: OpenLeases): LeaseRoute | { error: string } {
  const want = o.force ?? null;
  if ((want === null || want === 'hosted') && o.hosted) return { store: hostedLeases(o.hosted), route: 'hosted', why: 'signed in: the hosted lease' };
  if (want === 'hosted') return { error: 'the hosted lease needs a signed in RepoOps connection, and there is none' };
  if ((want === null || want === 'coordination') && o.coordination) {
    const s = coordinationLeases(o.coordination);
    if ('error' in s) return { error: s.error };
    return { store: s, route: 'coordination', why: `claims are git refs in ${o.coordination.repo}` };
  }
  if (want === 'coordination') return { error: 'no coordination repo is named: set orchestration.coordination_repo in POLICY.md or pass --coordination' };
  if ((want === null && o.remote) || want === 'remote') return { store: gitRefLeases(o.git, o.remote || 'origin'), route: 'remote', why: `claims are git refs on ${o.remote || 'origin'}` };
  return { store: fileLeases(o.leaseDir), route: 'file', why: 'claims are files in the git common directory, for workers on this machine' };
}
