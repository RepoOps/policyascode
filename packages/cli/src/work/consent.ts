import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * Who may let workers start in a repo that was set up with nobody at a terminal (--yes, an answers file or an assistant).
 * An assistant can pass any answer to `setup --assistant`, so its yes is not enough: a person types the yes at a terminal,
 * and it is kept in the user folder, outside every repo. This stops a command, not a program that edits files by hand.
 */

export const UNATTENDED_PATH = '.policyascode/unattended.json';

export const allowPath = (home: string = homedir()): string => join(home, '.policyascode', 'workers-allowed.json');

const keyOf = (repo: string): string => {
  let p = resolve(repo);
  try { p = realpathSync(p); } catch { /* not there yet */ }
  return process.platform === 'linux' ? p : p.toLowerCase();
};

function read(home: string | undefined): string[] {
  try {
    const v = JSON.parse(readFileSync(allowPath(home), 'utf8')) as { repos?: unknown };
    return Array.isArray(v.repos) ? v.repos.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const isAllowed = (repo: string, home?: string): boolean => read(home).includes(keyOf(repo));

export function setAllowed(repo: string, yes: boolean, home?: string): void {
  const key = keyOf(repo);
  const have = read(home);
  if (have.includes(key) === yes) return;
  const repos = yes ? [...have, key].sort() : have.filter((r) => r !== key);
  mkdirSync(dirname(allowPath(home)), { recursive: true });
  writeFileSync(allowPath(home), `${JSON.stringify({ schema: 'policyascode-workers-allowed/v1', repos }, null, 2)}\n`);
}

/** Records in the repo that a setup ran with nobody at a terminal. */
export function markUnattended(cwd: string): void {
  const path = join(cwd, UNATTENDED_PATH);
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ schema: 'policyascode-unattended/v1' })}\n`);
}
