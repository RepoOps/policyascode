import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.js';
import { loadPolicy } from '../src/merge/index.js';
import type { MergedPolicy } from '../src/types.js';

export const FIXTURES = join(import.meta.dirname, 'fixtures');

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'policyascode-test-'));
}

export function copyFixture(name: string): string {
  const dir = tempDir();
  cpSync(join(FIXTURES, name), dir, { recursive: true });
  return dir;
}

export function cleanup(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export function read(dir: string, rel: string): string {
  return readFileSync(join(dir, rel), 'utf8');
}

/** Run the CLI in-process and capture its output. */
export async function cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** Load a policy from in-memory files, keyed by path relative to a virtual root. */
export function policyFrom(files: Record<string, string>, entry = 'POLICY.md'): MergedPolicy {
  const root = join(tmpdir(), 'policyascode-virtual');
  return loadPolicy(entry, {
    cwd: root,
    readFile: (abs) => {
      const rel = abs.slice(root.length + 1).replace(/\\/g, '/');
      return files[rel];
    },
  });
}

export function errors(p: MergedPolicy): string[] {
  return p.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.file}:${d.line}:${d.column} ${d.code}`);
}
