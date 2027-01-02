import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanup, cli, tempDir } from './helpers.js';

const put = (root: string, rel: string, text: string): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

// Each word below belongs to one group and must be in a default copy nowhere: not drawn and not in the data block.
const SECRETS = ['zzvendor', '4321', 'zzsourcefile', 'zzdecision', 'zzroleholder', 'zzsecrettask', 'zzsecretchange', 'zznote', 'zzworker', 'zzrunrepo'];

function project(): string {
  const root = tempDir();
  put(root, 'openspec/changes/sh-01-launch/tasks.md', '# Open the shop\n- [x] 1.1 Agent: the order form\n- [ ] 1.2 Agent: zzsecrettask (private)\n');
  put(root, 'openspec/changes/sh-02-deal/tasks.md', '# zzsecretchange (private)\n- [ ] 1.1 Agent: sign it\n');
  put(root, 'openspec/changes/sh-01-launch/design.md', 'zzsourcefile\n');
  put(root, 'openspec/costs.json', JSON.stringify({ vendors: [{ vendor: 'zzvendor', usd: 4321 }] }));
  put(root, 'openspec/roles.json', JSON.stringify({ approver: ['zzroleholder'] }));
  put(root, 'openspec/factory/runs.jsonl', '{"at":"2026-03-05T12:00:00Z","worker":"zzworker","repo":"zzrunrepo","task":"sh-01 1.1","outcome":"finished","minutes":30,"costUsd":4321}\n');
  put(root, 'docs/decisions/0001.md', '# zzdecision\n');
  return root;
}

describe('plan share', () => {
  it('leaves out costs, source files, approval records and private items, and says so', async () => {
    const root = project();
    try {
      // the default layout, then a note of the person's own
      expect((await cli(['plan', 'page', '--cwd', root])).code).toBe(0);
      const layout = JSON.parse(readFileSync(join(root, 'openspec/master-plan.layout.json'), 'utf8')) as { notes: unknown[] };
      layout.notes = [{ id: 'n1', title: 'A note', markdown: 'zznote' }];
      put(root, 'openspec/master-plan.layout.json', JSON.stringify(layout));

      const r = await cli(['plan', 'share', '--cwd', root]);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toContain('left out  costs');
      const html = readFileSync(join(root, 'openspec/master-plan.shared.html'), 'utf8');
      expect(html).toContain('the order form');
      expect(html).toContain('This is a shared copy. Left out of it: vendor costs');
      for (const s of SECRETS) expect(html.includes(s), s).toBe(false);
      expect((await cli(['plan', 'verify', join(root, 'openspec/master-plan.shared.html')])).code).toBe(0);

      const all = await cli(['plan', 'share', '--cwd', root, '--include', 'costs,files,approvals,private']);
      expect(all.code, all.err).toBe(0);
      const full = readFileSync(join(root, 'openspec/master-plan.shared.html'), 'utf8');
      for (const s of ['zzvendor', 'zzsourcefile', 'zzsecrettask', 'zznote']) expect(full.includes(s), s).toBe(true);
      expect(full).toContain('Nothing was left out of it.');

      expect((await cli(['plan', 'share', '--cwd', root, '--include', 'everything'])).code).toBe(1);
    } finally {
      cleanup(root);
    }
  });
});
