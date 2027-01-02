import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * Who may let workers start in a repo that was set up with nobody at a terminal (--yes, an answers file or an assistant).
 * An assistant can pass any answer to `setup --assistant`, so its yes is not enough: a person types the yes at a terminal,
 * and it is kept in the user folder, outside every repo. This stops a command, not a program that edits files by hand.
 */

export const UNATTENDED_PATH = '.policyascode/unattended.json';

/** What a person said yes to: the file the yes is kept in, and its format. Workers on the repo's own plan, and tasks a workflow hands off, are two yeses. */
export interface Consent { file: string; schema: string }
export const WORKERS_ALLOWED: Consent = { file: 'workers-allowed.json', schema: 'policyascode-workers-allowed/v1' };
export const HANDOFFS_ALLOWED: Consent = { file: 'handoffs-allowed.json', schema: 'policyascode-handoffs-allowed/v1' };

export const allowPath = (home: string = homedir(), what: Consent = WORKERS_ALLOWED): string => join(home, '.policyascode', what.file);

const keyOf = (repo: string): string => {
  let p = resolve(repo);
  try { p = realpathSync(p); } catch { /* not there yet */ }
  return process.platform === 'linux' ? p : p.toLowerCase();
};

function read(home: string | undefined, what: Consent): string[] {
  try {
    const v = JSON.parse(readFileSync(allowPath(home, what), 'utf8')) as { repos?: unknown };
    return Array.isArray(v.repos) ? v.repos.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const isAllowed = (repo: string, home?: string, what: Consent = WORKERS_ALLOWED): boolean => read(home, what).includes(keyOf(repo));

export function setAllowed(repo: string, yes: boolean, home?: string, what: Consent = WORKERS_ALLOWED): void {
  const key = keyOf(repo);
  const have = read(home, what);
  if (have.includes(key) === yes) return;
  const repos = yes ? [...have, key].sort() : have.filter((r) => r !== key);
  mkdirSync(dirname(allowPath(home, what)), { recursive: true });
  writeFileSync(allowPath(home, what), `${JSON.stringify({ schema: what.schema, repos }, null, 2)}\n`);
}

/** Records in the repo that a setup ran with nobody at a terminal. */
export function markUnattended(cwd: string): void {
  const path = join(cwd, UNATTENDED_PATH);
  if (existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ schema: 'policyascode-unattended/v1' })}\n`);
}
