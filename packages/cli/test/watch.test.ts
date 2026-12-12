import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { watchCommand } from '../src/commands/watch.js';
import { cleanup, read, tempDir } from './helpers.js';

const PARENT = `---
policy: org
default:
  effect: auto_approve
---

# Org

Be careful.
`;

const CHILD = `---
policy: repo
extends: ../org/POLICY.md
---

# Repo

Use pnpm.
`;

async function until(check: () => boolean, ms = 10000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('watch', () => {
  it('builds once, then again when POLICY.md or a file it extends changes, and stops on abort', async () => {
    const root = tempDir();
    try {
      mkdirSync(join(root, 'org'));
      mkdirSync(join(root, 'repo'));
      writeFileSync(join(root, 'org', 'POLICY.md'), PARENT);
      writeFileSync(join(root, 'repo', 'POLICY.md'), CHILD);
      const cwd = join(root, 'repo');
      const out: string[] = [];
      const err: string[] = [];
      const stop = new AbortController();
      const done = watchCommand({ cwd, target: 'claude-code', io: { out: (l) => out.push(l), err: (l) => err.push(l) } }, { signal: stop.signal, debounceMs: 50 });

      await until(() => out.some((l) => l.startsWith('watching ')));
      expect(out.find((l) => l.startsWith('watching '))).toContain('POLICY.md');
      expect(out.find((l) => l.startsWith('watching '))).toContain('../org/POLICY.md');
      expect(read(cwd, 'CLAUDE.md')).toContain('Use pnpm.');

      writeFileSync(join(cwd, 'POLICY.md'), CHILD.replace('Use pnpm.', 'Use pnpm 10.'));
      await until(() => read(cwd, 'CLAUDE.md').includes('Use pnpm 10.'));

      writeFileSync(join(root, 'org', 'POLICY.md'), PARENT.replace('Be careful.', 'Be very careful.'));
      await until(() => read(cwd, 'CLAUDE.md').includes('Be very careful.'));

      // A broken save prints the errors and watching goes on.
      writeFileSync(join(cwd, 'POLICY.md'), '---\npolicy: repo\nextends: ../org/POLICY.md\n---\n\n```rules\n- id: x\n  effect: nope\n```\n');
      await until(() => err.some((l) => l.includes('error')));
      writeFileSync(join(cwd, 'POLICY.md'), CHILD.replace('Use pnpm.', 'Use pnpm 11.'));
      await until(() => read(cwd, 'CLAUDE.md').includes('Use pnpm 11.'));

      stop.abort();
      expect(await done).toBe(0);
    } finally {
      cleanup(root);
    }
  });

  it('watches policy.config.mjs and not the POLICY.md it writes', async () => {
    const dir = tempDir();
    try {
      const config = (text: string) => `export default { policy: 'c', default: { effect: 'auto_approve' }, sections: [{ heading: 'A', prose: '${text}' }] };\n`;
      writeFileSync(join(dir, 'policy.config.mjs'), config('first'));
      const out: string[] = [];
      const stop = new AbortController();
      const done = watchCommand({ cwd: dir, target: 'json', io: { out: (l) => out.push(l), err: () => {} } }, { signal: stop.signal, debounceMs: 50 });
      await until(() => out.some((l) => l.startsWith('watching ')));
      expect(out.find((l) => l.startsWith('watching '))).toBe('watching policy.config.mjs. Press Ctrl+C to stop.');
      expect(read(dir, 'POLICY.md')).toContain('first');

      writeFileSync(join(dir, 'policy.config.mjs'), config('second'));
      await until(() => read(dir, 'POLICY.md').includes('second'));
      const builds = out.filter((l) => l.includes('change seen')).length;
      // Writing POLICY.md must not set off another build.
      await new Promise((r) => setTimeout(r, 400));
      expect(out.filter((l) => l.includes('change seen')).length).toBe(builds);
      stop.abort();
      expect(await done).toBe(0);
    } finally {
      cleanup(dir);
    }
  });
});
