/**
 * What `update` does to this machine: find how policyascode is installed, snapshot the files an update must never
 * change, run npm through a runner the caller passes, and put everything back when a step fails. The default runner
 * starts the real npm; a test passes its own and never installs anything.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { packageRoot } from '../version.js';
import { PACKAGE_NAME } from './index.js';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}
/** Run a program in a folder. The command is `npm` or `npx` and every argument is built by this package. */
export type Runner = (command: string, args: string[], cwd: string) => Promise<RunResult>;

export const defaultRunner: Runner = (command, args, cwd) =>
  new Promise((resolveRun) => {
    // npm and npx are .cmd files on Windows, which only a shell starts. The arguments are fixed words and a version
    // that parseVersion has accepted, so there is nothing for a shell to misread.
    const child = spawn(command, args, { cwd, shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += String(d)));
    child.stderr.on('data', (d) => (stderr += String(d)));
    child.on('error', (e) => resolveRun({ code: 1, stdout, stderr: stderr + e.message }));
    child.on('close', (code) => resolveRun({ code: code ?? 1, stdout, stderr }));
  });

export type InstallKind = 'local' | 'npx' | 'global';

export interface InstallInfo {
  kind: InstallKind;
  /** For local: the version range written in package.json. */
  spec?: string;
  /** For local: the installed version, read from node_modules. */
  version?: string;
}

const PACKAGES = [PACKAGE_NAME, '@policyascode/cli'];

/** How the copy that runs is installed: a dependency of the repo in `cwd`, a one off npx run, or a global install. */
export function detectInstall(cwd: string, root: string = packageRoot()): InstallInfo {
  const pkgFile = join(cwd, 'package.json');
  if (existsSync(pkgFile)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      for (const name of PACKAGES) {
        const spec = pkg.devDependencies?.[name] ?? pkg.dependencies?.[name];
        if (spec !== undefined) {
          let version: string | undefined;
          try {
            version = (JSON.parse(readFileSync(join(cwd, 'node_modules', name, 'package.json'), 'utf8')) as { version?: string }).version;
          } catch {
            version = undefined;
          }
          return { kind: 'local', spec, ...(version ? { version } : {}) };
        }
      }
    } catch {
      // A package.json that does not parse says nothing about how policyascode is installed.
    }
  }
  return { kind: root.split(sep).concat(root.split('/')).includes('_npx') ? 'npx' : 'global' };
}

/** The files an update must leave as they are: the policy (roles, limits and the tuner mode live in it) and every hook file. */
export const PROTECTED_FILES = ['POLICY.md', '.claude/settings.json', '.claude/settings.local.json', '.codex/hooks.json', '.cursor/hooks.json'];
/** The files an update is allowed to change, and puts back when it rolls back. */
export const PACKAGE_FILES = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json'];

export type Snapshot = Map<string, Buffer | null>;

export function takeSnapshot(cwd: string, files: readonly string[]): Snapshot {
  const snap: Snapshot = new Map();
  for (const f of files) {
    const abs = resolve(cwd, f);
    snap.set(f, existsSync(abs) ? readFileSync(abs) : null);
  }
  return snap;
}

/** The files whose bytes now differ from the snapshot. */
export function changedSince(cwd: string, snap: Snapshot): string[] {
  const out: string[] = [];
  for (const [f, was] of snap) {
    const abs = resolve(cwd, f);
    const now = existsSync(abs) ? readFileSync(abs) : null;
    if ((was === null) !== (now === null) || (was !== null && now !== null && !was.equals(now))) out.push(f);
  }
  return out;
}

/** Put the named files back to what the snapshot holds. A file that did not exist is removed. */
export function restoreSnapshot(cwd: string, snap: Snapshot, only?: readonly string[]): void {
  for (const [f, was] of snap) {
    if (only && !only.includes(f)) continue;
    const abs = resolve(cwd, f);
    if (was === null) rmSync(abs, { force: true });
    else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, was);
    }
  }
}
