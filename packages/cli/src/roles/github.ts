import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Collaborator, Permission } from './index.js';

/**
 * What the roles commands ask GitHub, behind one interface so a test hands in a fake and never touches the network.
 * The real client uses the `gh` command, read only. Each method returns null when `gh` is missing, not signed in, or the
 * signed-in user may not read the answer (listing collaborators needs push access).
 */
export interface RolesGithub {
  /** The login of the signed-in user. */
  currentLogin(cwd: string): string | null;
  /** Every collaborator of the repo at `cwd` and the permission each has. */
  collaborators(cwd: string): Collaborator[] | null;
}

/** What opens a pull request that changes some files. A test hands in a fake that records the change. */
export interface PullRequestChange {
  branch: string;
  title: string;
  body: string;
  /** Path from the repo root to the new text of the file. */
  files: Record<string, string>;
}
export interface PullRequestOpener {
  open(cwd: string, change: PullRequestChange): { url?: string; error?: string };
}

const run = (cwd: string, cmd: string, args: string[]): { ok: boolean; out: string } => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60_000, windowsHide: true });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

const PERMISSIONS: Permission[] = ['none', 'read', 'triage', 'write', 'maintain', 'admin'];

/** The GitHub role name, as the collaborators API gives it, as one of the five permissions. A custom role counts as read. */
export function permissionOf(roleName: string): Permission {
  const w = roleName.trim().toLowerCase();
  return (PERMISSIONS as string[]).includes(w) ? (w as Permission) : 'read';
}

export const realGithub: RolesGithub = {
  currentLogin(cwd) {
    // POLICYASCODE_GITHUB_USER lets CI, a script or a test name the user without calling GitHub.
    const env = process.env.POLICYASCODE_GITHUB_USER;
    if (env !== undefined && env.trim() !== '') return env.trim();
    const r = run(cwd, 'gh', ['api', 'user', '--jq', '.login']);
    const login = r.out.trim();
    return r.ok && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(login) ? login : null;
  },
  collaborators(cwd) {
    const r = run(cwd, 'gh', ['api', 'repos/:owner/:repo/collaborators?per_page=100', '--paginate', '--jq', '.[] | "\\(.login) \\(.role_name)"']);
    if (!r.ok) return null;
    return r.out
      .split('\n')
      .map((l) => l.trim().split(/\s+/))
      .filter((p) => p.length === 2)
      .map(([login, role]) => ({ login: login!, permission: permissionOf(role!) }));
  },
};

/** Opens the change as a pull request with git and gh: a branch from HEAD in a temporary worktree, one commit, a push. Never touches the working tree. */
export const realPullRequests: PullRequestOpener = {
  open(cwd, change) {
    const top = run(cwd, 'git', ['rev-parse', '--show-toplevel']);
    if (!top.ok) return { error: 'this folder is not a git repo' };
    const root = top.out.trim();
    const tmp = run(root, 'git', ['rev-parse', '--git-path', `policyascode-roles-${process.pid}`]);
    const dir = tmp.ok ? resolve(root, tmp.out.trim()) : '';
    if (!dir) return { error: 'could not make a temporary worktree' };
    const add = run(root, 'git', ['worktree', 'add', '--detach', dir, 'HEAD']);
    if (!add.ok) return { error: `git worktree add failed: ${add.out.trim()}` };
    try {
      return finish(dir, change);
    } finally {
      run(root, 'git', ['worktree', 'remove', '--force', dir]);
    }
  },
};

function finish(dir: string, change: PullRequestChange): { url?: string; error?: string } {
  for (const [path, text] of Object.entries(change.files)) {
    const abs = join(dir, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text, 'utf8');
  }
  for (const step of [
    ['switch', '-c', change.branch],
    ['add', '--', ...Object.keys(change.files)],
    ['commit', '-m', change.title],
    ['push', '-u', 'origin', change.branch],
  ]) {
    const r = run(dir, 'git', step);
    if (!r.ok) return { error: `git ${step[0]} failed: ${r.out.trim()}` };
  }
  const pr = run(dir, 'gh', ['pr', 'create', '--title', change.title, '--body', change.body]);
  return pr.ok ? { url: pr.out.trim().split('\n').pop()! } : { error: `gh pr create failed: ${pr.out.trim()}` };
}

