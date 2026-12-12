import { loadPolicy } from '../merge/index.js';
import type { OutputFile, Target, TargetContext } from '../targets/common.js';
import type { MergedPolicy } from '../types.js';

/**
 * The shared test set every compiler target must pass, built in or from a
 * policyascode-target-<name> package. Each check compiles fixed policies in memory; nothing is
 * read from or written to disk.
 */

const ROOT_POLICY = `---
policy: conformance-org
spec: "0.1"
default:
  effect: auto_approve
---

# Conformance org

Org prose: every agent reads this sentence.

## Releases

A maintainer approves each release.

\`\`\`rules
- id: release-needs-a-maintainer
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: require_approval
  approvers: [role:maintainer]
\`\`\`
`;

const POLICY = `---
policy: conformance
spec: "0.1"
default:
  effect: auto_approve
---

# Conformance policy

Repo prose: run the tests before you push.

## Git

Never force push to main.

\`\`\`rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: ask-before-rm-rf
  match:
    action: shell.command.run
    when: "args.command.startsWith('rm -rf')"
  effect: require_approval
  approvers: [role:maintainer]
\`\`\`

## Files

\`\`\`rules
- id: no-env-files
  match:
    action: file.read
    when: "glob(args.path, '**/.env')"
  effect: deny
- id: docs-are-fine
  match:
    action: file.write
    when: "glob(args.path, 'docs/**')"
  effect: auto_approve
- id: no-credentials
  match:
    action: credentials.*
  effect: deny
\`\`\`

\`\`\`text
# not a heading, inside a code fence
\`\`\`
`;

const PROSE_ONLY = `---
policy: prose-only
spec: "0.1"
---

# Prose only

Just guidance, no rules.
`;

const CHILD = `---
policy: conformance-child
spec: "0.1"
extends: ../org/POLICY.md
---

# Child

\`\`\`rules
- id: child-denies-deploys
  match:
    action: code.deploy.*
  effect: deny
\`\`\`
`;

/** Load a policy from in-memory files, keyed by path under a virtual root. */
export function fixturePolicy(files: Record<string, string>, entry: string): MergedPolicy {
  const root = '/conformance';
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
  return loadPolicy(entry, {
    cwd: root,
    readFile: (abs) => {
      const rel = norm(abs).replace(/^\/conformance\//, '');
      return files[rel];
    },
  });
}

export const FIXTURES: Record<string, () => MergedPolicy> = {
  basic: () => fixturePolicy({ 'POLICY.md': POLICY }, 'POLICY.md'),
  'prose-only': () => fixturePolicy({ 'POLICY.md': PROSE_ONLY }, 'POLICY.md'),
  extends: () => fixturePolicy({ 'org/POLICY.md': ROOT_POLICY, 'repo/POLICY.md': CHILD }, 'repo/POLICY.md'),
};

/** A target context over a map of files. It records every path the target reads. */
export function memoryContext(files: Map<string, string> = new Map()): TargetContext & { reads: string[] } {
  const reads: string[] = [];
  return {
    cwd: '/conformance',
    reads,
    read: (p) => {
      reads.push(p);
      return files.get(p.replace(/\\/g, '/'));
    },
    exists: (p) => {
      reads.push(p);
      const k = p.replace(/\\/g, '/').replace(/\/$/, '');
      return files.has(k) || [...files.keys()].some((f) => f.startsWith(k + '/'));
    },
    onPath: () => false,
  };
}

export interface CheckResult {
  name: string;
  pass: boolean;
  message?: string;
}

export interface ConformanceReport {
  target: string;
  checks: CheckResult[];
  pass: boolean;
}

type Check = { name: string; run: (t: Target) => string | undefined };

function compile(t: Target, p: MergedPolicy, files?: Map<string, string>): OutputFile[] {
  return t.compile(p, memoryContext(files));
}

function badPath(path: unknown): string | undefined {
  if (typeof path !== 'string' || path === '') return 'a file has no path';
  if (path.includes('\\')) return `${path}: use forward slashes`;
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.startsWith('~')) return `${path}: paths must be relative to the repository`;
  if (path.split('/').some((s) => s === '..' || s === '.' || s === '')) return `${path}: no "..", "." or empty segments`;
  return undefined;
}

const sameFiles = (a: OutputFile[], b: OutputFile[]) => JSON.stringify(a.map((f) => [f.path, f.content])) === JSON.stringify(b.map((f) => [f.path, f.content]));

export const CHECKS: Check[] = [
  {
    name: 'has a name and the four functions',
    run: (t) => {
      if (typeof t?.name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(t.name)) return 'name must be lowercase letters, digits and "-"';
      for (const k of ['detect', 'compile', 'enforces', 'advises'] as const) if (typeof t[k] !== 'function') return `${k} must be a function`;
      return undefined;
    },
  },
  {
    name: 'detect answers true or false on an empty repository',
    run: (t) => {
      const v = t.detect(memoryContext());
      return typeof v === 'boolean' ? undefined : `detect returned ${typeof v}`;
    },
  },
  {
    name: 'compile returns files with relative paths, each once',
    run: (t) => {
      for (const [name, make] of Object.entries(FIXTURES)) {
        const out = compile(t, make());
        if (!Array.isArray(out) || out.length === 0) return `${name}: compile returned no files`;
        const seen = new Set<string>();
        for (const f of out) {
          const bad = badPath(f?.path);
          if (bad) return `${name}: ${bad}`;
          if (typeof f.content !== 'string') return `${name}: ${f.path} has no text content`;
          if (seen.has(f.path)) return `${name}: ${f.path} is written twice`;
          seen.add(f.path);
        }
      }
      return undefined;
    },
  },
  {
    name: 'reads only paths inside the repository',
    run: (t) => {
      const ctx = memoryContext();
      t.detect(ctx);
      t.compile(FIXTURES.basic!(), ctx);
      const bad = ctx.reads.map(badPath).find(Boolean);
      return bad ? `read ${bad}` : undefined;
    },
  },
  {
    name: 'the same policy gives the same files',
    run: (t) => (sameFiles(compile(t, FIXTURES.basic!()), compile(t, FIXTURES.basic!())) ? undefined : 'two builds of one policy differ'),
  },
  {
    name: 'a second build over its own output changes nothing',
    run: (t) => {
      for (const [name, make] of Object.entries(FIXTURES)) {
        const first = compile(t, make());
        const files = new Map(first.map((f) => [f.path, f.content]));
        const second = compile(t, make(), files);
        if (!sameFiles(first, second)) return `${name}: rebuilding over the first build's files changed them`;
      }
      return undefined;
    },
  },
  {
    name: 'names the policy digest it came from',
    run: (t) => {
      for (const [name, make] of Object.entries(FIXTURES)) {
        const p = make();
        const out = compile(t, p).filter((f) => !f.internal);
        if (!out.some((f) => f.content.includes(p.digest))) return `${name}: no file names ${p.digest}`;
      }
      return undefined;
    },
  },
  {
    name: 'every rule reaches the output',
    run: (t) => {
      for (const [name, make] of Object.entries(FIXTURES)) {
        const p = make();
        const text = compile(t, p).map((f) => f.content).join('\n');
        const missing = p.rules.filter((r) => !text.includes(r.id)).map((r) => r.id);
        if (missing.length) return `${name}: no file mentions ${missing.join(', ')}`;
      }
      return undefined;
    },
  },
  {
    name: 'a changed rule changes the output',
    run: (t) => {
      const before = compile(t, FIXTURES.basic!());
      const changed = fixturePolicy({ 'POLICY.md': POLICY.replace("args.branch == 'main'", "args.branch == 'release'") }, 'POLICY.md');
      return sameFiles(before, compile(t, changed)) ? 'changing a rule left every file the same' : undefined;
    },
  },
  {
    name: 'enforces and advises split the rule ids',
    run: (t) => {
      for (const [name, make] of Object.entries(FIXTURES)) {
        const p = make();
        const e = t.enforces(p);
        const a = t.advises(p);
        if (!Array.isArray(e) || !Array.isArray(a)) return `${name}: enforces and advises must return lists of rule ids`;
        const ids = p.rules.map((r) => r.id);
        const unknown = [...e, ...a].filter((id) => !ids.includes(id));
        if (unknown.length) return `${name}: unknown rule ids ${unknown.join(', ')}`;
        const both = e.filter((id) => a.includes(id));
        if (both.length) return `${name}: both enforced and advised: ${both.join(', ')}`;
        const neither = ids.filter((id) => !e.includes(id) && !a.includes(id));
        if (neither.length) return `${name}: neither enforced nor advised: ${neither.join(', ')}`;
      }
      return undefined;
    },
  },
];

/** Run every check against one target. A check that throws fails with the error. */
export function runConformance(target: Target): ConformanceReport {
  const checks: CheckResult[] = [];
  let shapeOk = true;
  for (const c of CHECKS) {
    if (!shapeOk) {
      checks.push({ name: c.name, pass: false, message: 'skipped: the target does not have the right shape' });
      continue;
    }
    let message: string | undefined;
    try {
      message = c.run(target);
    } catch (e) {
      message = `threw ${(e as Error)?.message ?? String(e)}`;
    }
    checks.push({ name: c.name, pass: message === undefined, ...(message ? { message } : {}) });
    if (c === CHECKS[0] && message) shapeOk = false;
  }
  return { target: typeof target?.name === 'string' ? target.name : '(unnamed)', checks, pass: checks.every((c) => c.pass) };
}
