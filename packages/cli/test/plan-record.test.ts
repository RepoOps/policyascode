import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildData, pageOf } from '../src/plan/page/model.js';
import { BLOCK_ID, canonical, embed, extract, hashOf, seal } from '../src/plan/page/record.js';
import { readIndex, readSettings, readSources, textOf } from '../src/plan/page/source.js';
import { renderPage } from '../src/plan/page/render.js';
import { cleanup, cli } from './helpers.js';
import { git, planFolder, RUNS, withFactory } from './plan-fixture.js';

const put = (dir: string, rel: string, text: string) => {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

describe('the plan as a data block in the page', () => {
  it('carries every task, source file, index, setting, the commit, the snapshot id and the hash', () => {
    const dir = planFolder();
    try {
      put(dir, 'docs/decisions/0001-pick.md', '# Pick the name\n\nbody\n');
      put(dir, 'docs/strategy/plan.md', '# The strategy\n');
      put(dir, 'openspec/roles.json', '{"owner":["a"]}');
      put(dir, 'openspec/value.json', '{"speed":2}');
      put(dir, 'openspec/costs.json', '{"claude":10}');
      put(dir, 'openspec/routing.json', '{"plan":"big"}');
      withFactory(dir, { 'runs.jsonl': RUNS, 'measures.json': '{"a":1}', 'tuning.jsonl': '' });
      git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'the plan');
      const html = pageOf(buildData(dir));
      const d = extract(html)!;
      expect(d.tasks).toHaveLength(7);
      expect(d.files['openspec/changes/wp-1-first/tasks.md']).toContain('1.5 Agent: api');
      expect(d.files['openspec/factory/runs.jsonl']).toBe(RUNS);
      expect(d.index.decisions).toEqual([{ path: 'docs/decisions/0001-pick.md', title: 'Pick the name' }]);
      expect(d.index.strategy[0]?.title).toBe('The strategy');
      expect(d.settings).toEqual({ roles: { owner: ['a'] }, valueWeights: { speed: 2 }, costs: { claude: 10 }, routing: { plan: 'big' } });
      expect(d.factory.runs).toHaveLength(2);
      expect(d.factory.measures).toEqual({ a: '1' });
      expect(d.commit?.subject).toBe('the plan');
      expect(d.layout.panels.length).toBeGreaterThan(5);
      expect(d.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(d.snapshot).toBe(`mp-${d.hash!.slice(0, 12)}`);
      expect(hashOf(d)).toBe(d.hash);
      expect(html).toContain(d.snapshot!);
    } finally { cleanup(dir); }
  });

  it('reproduces the page from the data block alone', () => {
    const dir = planFolder();
    try {
      withFactory(dir, { 'runs.jsonl': RUNS });
      const html = pageOf(buildData(dir));
      const d = extract(html)!;
      expect(renderPage(d, embed(d))).toBe(html);
    } finally { cleanup(dir); }
  });

  it('is byte identical across builds of the same inputs, and changes when an input changes', async () => {
    const dir = planFolder();
    try {
      const a = pageOf(buildData(dir));
      expect(pageOf(buildData(dir))).toBe(a);
      await cli(['plan', 'page', '--cwd', dir]);
      expect((await cli(['plan', 'page', '--cwd', dir])).out).toContain('already current');
      put(dir, 'openspec/changes/wp-2-second/tasks.md', '- [x] 2.1 Owner: pick the name\n- [ ] 2.2 Owner only: sign the terms\n');
      expect(pageOf(buildData(dir))).not.toBe(a);
    } finally { cleanup(dir); }
  });

  it('writes the data block so it cannot end the script and keeps CRLF and odd text exactly', () => {
    const dir = planFolder({ 'wp-1-a': '- [ ] 1.1 Agent: </script><b>x</b> & more\r\n- [ ] 1.2 Agent: \u2028 line\r\n' });
    try {
      const html = pageOf(buildData(dir));
      const block = html.slice(html.indexOf(`id="${BLOCK_ID}">`));
      expect(block.slice(0, block.indexOf('</script>')).includes('<b>')).toBe(false);
      expect(html.split('</script>').length).toBe(3);
      const d = extract(html)!;
      expect(d.files['openspec/changes/wp-1-a/tasks.md']).toBe('- [ ] 1.1 Agent: </script><b>x</b> & more\r\n- [ ] 1.2 Agent: \u2028 line\r\n');
    } finally { cleanup(dir); }
  });

  it('leaves out the files it writes, binary files and big files, and says so', () => {
    const dir = planFolder();
    try {
      writeFileSync(join(dir, 'openspec/blob.bin'), Buffer.from([0, 1, 2]));
      writeFileSync(join(dir, 'openspec/big.txt'), 'x'.repeat(2 * 1024 * 1024 + 1));
      writeFileSync(join(dir, 'openspec/NEXT.md'), 'generated');
      writeFileSync(join(dir, 'openspec/other.html'), '<meta name="generator" content="policyascode plan page">');
      const { files, omitted } = readSources(dir);
      expect(Object.keys(files).sort()).toEqual(['openspec/changes/wp-1-first/tasks.md', 'openspec/changes/wp-2-second/tasks.md']);
      expect(omitted).toEqual([{ path: 'openspec/big.txt', reason: 'larger than 2 MB' }, { path: 'openspec/blob.bin', reason: 'not plain UTF-8 text' }]);
      expect(textOf(Buffer.from([0xff, 0xfe]))).toBeNull();
      expect(readIndex(dir)).toEqual({ decisions: [], strategy: [] });
      expect(readSettings(dir)).toEqual({ roles: null, valueWeights: null, costs: null, routing: null });
    } finally { cleanup(dir); }
  });

  it('sorts keys so object order never changes the hash', () => {
    expect(canonical({ b: 1, a: [{ d: 1, c: undefined }] })).toBe('{"a":[{"d":1}],"b":1}');
    const dir = planFolder();
    try {
      const d = buildData(dir);
      expect(seal(d).hash).toBe(seal({ ...d, tasks: d.tasks.map((t) => ({ ...t })) }).hash);
      expect(extract('<p>none</p>')).toBeNull();
      expect(extract(`<script type="application/json" id="${BLOCK_ID}">{bad</script>`)).toBeNull();
    } finally { cleanup(dir); }
  });

  it('reads POLICY.md with the plan', () => {
    const dir = planFolder();
    try {
      put(dir, 'POLICY.md', '# policy\r\n');
      expect(readFileSync(join(dir, 'POLICY.md'), 'utf8')).toBe('# policy\r\n');
      expect(readSources(dir).files['POLICY.md']).toBe('# policy\r\n');
    } finally { cleanup(dir); }
  });
});
