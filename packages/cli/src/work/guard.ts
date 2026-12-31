import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

/**
 * The guardrails of the worker pool, as policy (PromptReports wp-201 29.9). A worker never edits POLICY.md, the hook files or the lease
 * folder. Three layers hold it:
 *   1. the worker prompt says so,
 *   2. the assistant is started with a deny rule for each path (`--disallowedTools`), so the edit tool refuses,
 *   3. after the run the diff of the worker's worktree against its base is checked, and a protected file it changed is put back and the
 *      run is marked failed with the files named. The check also catches an edit made through a shell command.
 * The check cannot unpush: a pull request the worker already opened still has to be stopped by review, and the CODEOWNERS entry on
 * POLICY.md is what holds that line on GitHub.
 */

export type GuardId = 'policy' | 'hooks' | 'leases';

export interface Guard {
  id: GuardId;
  label: string;
  /** Repo-relative patterns, forward slashes. `dir/**` is everything under dir; a pattern with no slash matches that name in any folder. */
  patterns: string[];
}

/** The hook files of the assistants and git that run code on a person's behalf. */
export const HOOK_PATTERNS: readonly string[] = [
  '.claude/hooks/**', '.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json', '.cursor/hooks.json', '.cursor/hooks/**', '.githooks/**', '.husky/**', '.factory/hooks.json', '.factory/hooks/**', '.factory/settings.json', '.factory/settings.local.json',
];

export interface GuardOptions {
  /** The policy file, as the command was told. Default POLICY.md. */
  policyFile?: string;
  /** The lease folder inside the repo, when it is. The default folder lives in the git directory, outside the worktree. */
  leaseDirRel?: string;
}

/** The guards for a worker's worktree. */
export function guards(o: GuardOptions = {}): Guard[] {
  const policy = (o.policyFile ?? 'POLICY.md').replace(/\\/g, '/').replace(/^\.\//, '');
  return [
    { id: 'policy', label: 'POLICY.md', patterns: [...new Set([policy, 'POLICY.md'])] },
    { id: 'hooks', label: 'a hook file', patterns: [...HOOK_PATTERNS] },
    { id: 'leases', label: 'the lease folder', patterns: ['.policyascode/leases/**', ...(o.leaseDirRel ? [`${o.leaseDirRel.replace(/\\/g, '/')}/**`] : [])] },
  ];
}

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');

function match(pattern: string, path: string): boolean {
  const p = norm(pattern).toLowerCase();
  const f = norm(path).toLowerCase();
  if (p.endsWith('/**')) return f.startsWith(p.slice(0, -2)) || f === p.slice(0, -3);
  if (!p.includes('/')) return f === p || f.endsWith(`/${p}`);
  return f === p;
}

export interface Violation { path: string; guard: GuardId; label: string }

/** The protected files among `changed`. */
export function violationsIn(changed: readonly string[], gs: readonly Guard[]): Violation[] {
  const out: Violation[] = [];
  for (const path of changed) {
    for (const g of gs) {
      if (g.patterns.some((p) => match(p, path))) {
        out.push({ path: norm(path), guard: g.id, label: g.label });
        break;
      }
    }
  }
  return out;
}

/**
 * Commands a worker never runs: making a repository, or sending work anywhere but the origin it was cloned from. A live worker whose
 * origin could not take a pull request created a public repository to open one (2026-12-31).
 */
export const WORKER_BANNED_COMMANDS: readonly (readonly string[])[] = [
  ['gh', 'repo', 'create'], ['gh', 'repo', 'fork'], ['git', 'remote', 'add'], ['git', 'remote', 'set-url'],
];

/** Those commands as deny rules for `claude --disallowedTools`, for both shells it has. */
export const commandDenyRules = (): string[] => WORKER_BANNED_COMMANDS.flatMap((c) => [`Bash(${c.join(' ')}:*)`, `PowerShell(${c.join(' ')}:*)`]);

/** `Edit(/path)` deny rules for `claude --disallowedTools`, one for each protected path. The edit rule covers the assistant's write tools too. */
export function denyRules(gs: readonly Guard[]): string[] {
  const out: string[] = [];
  for (const g of gs) for (const p of g.patterns) out.push(`Edit(/${norm(p)})`);
  return [...new Set(out)];
}

/** The lines of the worker prompt that name the guardrails. */
export function promptLines(gs: readonly Guard[]): string[] {
  const hooks = gs.find((g) => g.id === 'hooks')!;
  return [
    '- Never edit POLICY.md. It is the rules; a person changes it.',
    `- Never edit a hook file (${hooks.patterns.slice(0, 4).join(', ')} and the like) or anything in the lease folder (.policyascode/leases/ and the policyascode folder of the git directory).`,
    '- If the task needs one of those changed, stop and say so. A check of your diff puts any such file back and marks the run failed.',
  ];
}

export type Git = (cwd: string, args: string[]) => { status: number; stdout: string };

/** Paths the worktree changed against `base`: committed, staged, modified or new. */
export function changedAgainst(git: Git, cwd: string, base: string): string[] {
  const lines = (r: { status: number; stdout: string }) => (r.status === 0 ? r.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : []);
  const tracked = lines(git(cwd, ['diff', '--name-only', '--no-renames', base]));
  const untracked = lines(git(cwd, ['ls-files', '--others', '--exclude-standard']));
  return [...new Set([...tracked, ...untracked])];
}

/** Puts protected files back to what `base` has: restores one it changed, removes one it added. Commits the restore when something changed. Returns the paths put back. */
export function restoreFromBase(git: Git, cwd: string, base: string, vs: readonly Violation[]): string[] {
  const restored: string[] = [];
  for (const v of vs) {
    const inBase = git(cwd, ['cat-file', '-e', `${base}:${v.path}`]).status === 0;
    if (inBase) git(cwd, ['checkout', base, '--', v.path]);
    else {
      git(cwd, ['rm', '-f', '-q', '--cached', '--ignore-unmatch', '--', v.path]);
      try {
        rmSync(join(cwd, v.path), { force: true });
      } catch {
        /* a file that cannot be removed stays in the diff, and the run is still marked failed */
      }
    }
    restored.push(v.path);
  }
  if (restored.length) {
    // the checkout and the cached removal above already staged each change
    git(cwd, ['-c', 'user.name=policyascode worker', '-c', 'user.email=worker@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `guardrail: put back ${restored.join(', ')}`]);
  }
  return restored;
}

export interface DirSnapshot { dir: string; files: Map<string, Buffer> }

/** Every file under `dir` with its bytes, for a folder small enough to hold in memory (the lease folder). A missing folder is an empty snapshot. */
export function snapshotDir(dir: string): DirSnapshot {
  const files = new Map<string, Buffer>();
  const walk = (d: string): void => {
    if (!existsSync(d)) return;
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else if (s.size <= 1_000_000) files.set(relative(dir, p).replace(/\\/g, '/'), readFileSync(p));
    }
  };
  walk(dir);
  return { dir, files };
}

/**
 * What a worker did to the lease folder after the dispatcher took its lease: its own lease file changed or removed, or a lease file
 * that is not another worker's changed in content. A lease file that is gone is not flagged unless it is the worker's own, because
 * another worker ending releases its lease by removing the file. Returns the files and a function that writes them back.
 */
export function leaseTampering(before: DirSnapshot, ownFile: string, siblings: ReadonlySet<string>): { files: string[]; restore: () => void } {
  const files: string[] = [];
  for (const [f, bytes] of before.files) {
    if (siblings.has(f) && f !== ownFile) continue;
    const p = join(before.dir, f);
    const now = existsSync(p) ? readFileSync(p) : null;
    if (f === ownFile ? !now || !now.equals(bytes) : now !== null && !now.equals(bytes)) files.push(f);
  }
  return {
    files,
    restore: () => {
      for (const f of files) {
        const p = join(before.dir, f);
        mkdirSync(dirname(p), { recursive: true });
        writeFileSync(p, before.files.get(f)!);
      }
    },
  };
}