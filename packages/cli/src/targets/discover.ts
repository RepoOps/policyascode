import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Target } from './common.js';

export const TARGET_PACKAGE = /^policyascode-target-([a-z0-9][a-z0-9-]*)$/;

export interface FoundTarget {
  /** The package name, such as policyascode-target-cedar or @acme/policyascode-target-gate. */
  package: string;
  /** The <name> part of the package name. */
  name: string;
  dir: string;
}

/** Packages named policyascode-target-<name> (scoped or not) in the project's node_modules. */
export function findTargetPackages(cwd: string): FoundTarget[] {
  const base = join(cwd, 'node_modules');
  const out: FoundTarget[] = [];
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    return out;
  }
  for (const n of names.sort()) {
    const m = TARGET_PACKAGE.exec(n);
    if (m) out.push({ package: n, name: m[1]!, dir: join(base, n) });
    else if (n.startsWith('@')) {
      let scoped: string[] = [];
      try {
        scoped = readdirSync(join(base, n));
      } catch {
        continue;
      }
      for (const s of scoped.sort()) {
        const sm = TARGET_PACKAGE.exec(s);
        if (sm) out.push({ package: `${n}/${s}`, name: sm[1]!, dir: join(base, n, s) });
      }
    }
  }
  return out;
}

/** The file a package's import of "." loads. */
function entryOf(dir: string): string {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
  const pick = (v: unknown): string | undefined => {
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return pick(o['.']) ?? pick(o.import) ?? pick(o.node) ?? pick(o.default);
    }
    return undefined;
  };
  return pick(pkg.exports) ?? (typeof pkg.module === 'string' ? pkg.module : undefined) ?? (typeof pkg.main === 'string' ? pkg.main : 'index.js');
}

/** Import a module file and return the target it exports, as default or as "target". */
export async function importTarget(file: string): Promise<Target> {
  const mod = (await import(pathToFileURL(resolve(file)).href)) as { default?: unknown; target?: unknown };
  const t = (mod.target ?? (mod.default as { target?: unknown } | undefined)?.target ?? mod.default) as Target | undefined;
  if (!t || typeof t !== 'object') throw new Error('it exports no target (export one as default or as "target")');
  return t;
}

export interface Discovered {
  targets: Array<{ target: Target; from: string }>;
  problems: string[];
}

/**
 * Load the target packages whose <name> is in names, and no others. Importing a package runs its
 * code, so a package nobody named is never imported, only listed by findTargetPackages. A name
 * with no package is skipped here; the caller reports it. A package that fails to load is
 * reported, not thrown.
 */
export async function discoverTargets(cwd: string, builtIn: string[], names: readonly string[] = []): Promise<Discovered> {
  const out: Discovered = { targets: [], problems: [] };
  const wanted = new Set(names.filter((n) => !builtIn.includes(n)));
  if (!wanted.size) return out;
  for (const p of findTargetPackages(cwd)) {
    if (!wanted.has(p.name)) continue;
    try {
      if (!existsSync(join(p.dir, 'package.json'))) throw new Error('it has no package.json');
      const t = await importTarget(join(p.dir, entryOf(p.dir)));
      if (t.name !== p.name) throw new Error(`its target is named "${String(t.name)}"; a package named ${p.package} must export a target named "${p.name}"`);
      out.targets.push({ target: t, from: p.package });
    } catch (e) {
      out.problems.push(`${p.package}: ${(e as Error).message}`);
    }
  }
  return out;
}
