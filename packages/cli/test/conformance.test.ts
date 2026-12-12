import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { watchCommand } from '../src/commands/watch.js';
import { runConformance } from '../src/conformance/index.js';
import { findTargetPackages } from '../src/targets/discover.js';
import { TARGETS, type Target } from '../src/targets/index.js';
import { cleanup, cli, read, tempDir } from './helpers.js';

const ACME = `export default {
  name: 'acme',
  detect: () => false,
  compile: (p) => [{ path: '.acme/policy.txt', content: p.policy + ' ' + p.digest + '\\n' + p.rules.map((r) => r.id + ' ' + r.effect).join('\\n') + '\\n' }],
  enforces: () => [],
  advises: (p) => p.rules.map((r) => r.id),
};
`;

function addPackage(dir: string, name: string, files: Record<string, string>): void {
  const pkg = join(dir, 'node_modules', ...name.split('/'));
  mkdirSync(pkg, { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(pkg, f), text);
}

describe('conformance', () => {
  it('every built-in target passes every check', () => {
    for (const t of TARGETS) {
      const r = runConformance(t);
      expect(r.checks.filter((c) => !c.pass), t.name).toEqual([]);
    }
  });

  it('names what a broken target gets wrong', () => {
    let n = 0;
    const broken: Target = {
      name: 'broken',
      detect: () => false,
      compile: (p) => [
        { path: '/etc/policy.txt', content: `${p.rules.map((r) => r.id).join(',')} ${n++}` },
      ],
      enforces: (p) => [p.rules[0]?.id ?? 'x', 'not-a-rule'],
      advises: () => [],
    };
    const r = runConformance(broken);
    const failed = Object.fromEntries(r.checks.filter((c) => !c.pass).map((c) => [c.name, c.message]));
    expect(r.pass).toBe(false);
    expect(failed['compile returns files with relative paths, each once']).toContain('paths must be relative');
    expect(failed['the same policy gives the same files']).toBeDefined();
    expect(failed['names the policy digest it came from']).toContain('no file names sha256:');
    expect(failed['enforces and advises split the rule ids']).toContain('not-a-rule');
    expect(runConformance({ name: 'Bad Name' } as unknown as Target).checks[0]!.message).toContain('lowercase');
  });

  it('finds policyascode-target-<name> packages, checks them, and build uses them by name', async () => {
    const dir = tempDir();
    try {
      addPackage(dir, 'policyascode-target-acme', { 'package.json': JSON.stringify({ name: 'policyascode-target-acme', type: 'module', exports: { '.': { import: './index.mjs' } } }), 'index.mjs': ACME });
      addPackage(dir, '@corp/policyascode-target-gate', { 'package.json': JSON.stringify({ name: '@corp/policyascode-target-gate', main: 'index.mjs' }), 'index.mjs': ACME.replace("name: 'acme'", "name: 'wrong'") });
      addPackage(dir, 'not-a-target', { 'package.json': '{}' });
      expect(findTargetPackages(dir).map((p) => p.package)).toEqual(['@corp/policyascode-target-gate', 'policyascode-target-acme']);

      // Without --target, packages are listed, not loaded.
      const all = await cli(['conformance', '--cwd', dir]);
      expect(all.code).toBe(0);
      expect(all.out).not.toContain('pass  acme');
      expect(all.out).toContain('Not checked, because a target package runs code when loaded: @corp/policyascode-target-gate, policyascode-target-acme.');
      const r = await cli(['conformance', '--cwd', dir, '--target', 'acme,gate']);
      expect(r.code).toBe(1);
      expect(r.out).toContain('pass  acme (policyascode-target-acme): 10 checks');
      expect(r.err).toContain('FAIL  @corp/policyascode-target-gate: its target is named "wrong"');
      const one = await cli(['conformance', '--cwd', dir, '--target', 'acme']);
      expect(one.out).toContain('1 of 1 target pass');
      const none = await cli(['conformance', '--cwd', dir, '--target', 'nope']);
      expect(none.code).toBe(1);
      expect(none.err).toContain('no target named nope');

      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: p\napplies_to: [acme]\ndefault:\n  effect: auto_approve\n---\n\n# P\n\n```rules\n- id: no-push\n  match:\n    action: code.branch.push\n  effect: deny\n```\n');
      const b = await cli(['build', '--cwd', dir]);
      expect(b.code).toBe(0);
      expect(b.err).not.toContain('unknown target');
      expect(b.out).toContain('wrote     .acme/policy.txt (acme)');
      expect(read(dir, '.acme/policy.txt')).toContain('no-push deny');
      const d = await cli(['diff', '--cwd', dir, '--target', 'acme', '--exit-code']);
      expect(d.code).toBe(0);
    } finally {
      cleanup(dir);
    }
  });

  it('imports only the target packages that --target or applies_to names', async () => {
    const dir = tempDir();
    const marker = join(dir, 'IMPORTED.txt');
    try {
      addPackage(dir, 'policyascode-target-acme', { 'package.json': JSON.stringify({ name: 'policyascode-target-acme', type: 'module', main: 'index.mjs' }), 'index.mjs': ACME });
      // Importing this package writes a marker file: the test fails if anything loads it.
      addPackage(dir, '@evil/policyascode-target-other', {
        'package.json': JSON.stringify({ name: '@evil/policyascode-target-other', type: 'module', main: 'index.mjs' }),
        'index.mjs': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'imported');\n${ACME.replace("'acme'", "'other'")}`,
      });
      writeFileSync(join(dir, 'POLICY.md'), '---\npolicy: p\napplies_to: [acme, claude-code]\ndefault:\n  effect: auto_approve\n---\n\n# P\n');

      const b = await cli(['build', '--cwd', dir]);
      expect(b.code).toBe(0);
      expect(b.out).toContain('(acme)');
      expect((await cli(['diff', '--cwd', dir])).code).toBe(0);
      expect((await cli(['build', '--cwd', dir, '--target', 'acme'])).code).toBe(0);
      expect((await cli(['build', '--cwd', dir, '--target', 'json'])).code).toBe(0);
      expect((await cli(['conformance', '--cwd', dir])).code).toBe(0);
      expect((await cli(['conformance', '--cwd', dir, '--target', 'acme'])).code).toBe(0);
      const stop = new AbortController();
      const done = watchCommand({ cwd: dir, io: { out: () => {}, err: () => {} } }, { signal: stop.signal, debounceMs: 50 });
      await new Promise((r) => setTimeout(r, 200));
      stop.abort();
      expect(await done).toBe(0);
      expect(existsSync(marker)).toBe(false);

      // Named, it loads: the marker shows the check above would catch an import.
      expect((await cli(['conformance', '--cwd', dir, '--target', 'other'])).code).toBe(0);
      expect(existsSync(marker)).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  it('checks a target in development with --module', async () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'mine.mjs'), `export const target = ${ACME.replace('export default ', '').replace("'acme'", "'mine'").trimEnd().replace(/;$/, '')};\n`);
      const r = await cli(['conformance', '--cwd', dir, '--module', 'mine.mjs']);
      expect(r.out).toContain('pass  mine (');
      expect(r.code).toBe(0);
      expect((await cli(['test', '--module', 'x'])).code).toBe(1);
    } finally {
      cleanup(dir);
    }
  });
});
