import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as pkg from '../src/index.js';
import { cleanup, cli } from './helpers.js';
import { git, planFolder, RUNS, withFactory } from './plan-fixture.js';

// wp-201 31.1: one renderer. The readiness section and the factory panels are drawn by one module, packages/cli/src/plan/page, which
// policyascode already used for `plan page` (the plan page batch, #101 and #106). What was missing is a way for PromptReports to import
// it: the package entry now exports the renderer, the data builder and the layout reader. These tests show the file and a program that
// imports the package get the same bytes.

describe('one renderer', () => {
  it('is exported from the package entry, with the data builder, the layout reader and the panel list', () => {
    for (const name of ['renderPage', 'pageOf', 'buildData', 'readLayout', 'parseLayout', 'defaultLayout', 'layoutText', 'PAGE_PANELS', 'RENDERER_VERSION', 'pageManifest', 'migrateLayout', 'mergePlanText']) {
      expect(pkg, name).toHaveProperty(name);
    }
  });

  it('draws byte for byte the file that `plan page` writes, readiness section and factory panels included', async () => {
    const dir = planFolder();
    try {
      withFactory(dir, { 'runs.jsonl': RUNS });
      git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'add the plan');
      expect((await cli(['plan', 'page', '--cwd', dir])).code).toBe(0);
      const file = readFileSync(join(dir, 'openspec/master-plan.html'), 'utf8');
      // a program that imports the package: read the layout, build the data, draw
      const layout = pkg.readLayout(dir).layout;
      const data = pkg.buildData(dir, layout);
      expect(pkg.pageOf(data)).toBe(file);
      expect(file).toContain('id="panel-summary"');
      expect(file).toContain('id="panel-factory-summary"');
      // the page is a pure function of its data: the same data, the same bytes
      expect(pkg.renderPage(data)).toBe(pkg.renderPage(structuredClone(data)));
    } finally { cleanup(dir); }
  });
});
