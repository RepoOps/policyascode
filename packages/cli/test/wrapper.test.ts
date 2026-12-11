import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const CLI = join(import.meta.dirname, '..');
const WRAPPER = join(CLI, '..', 'policyascode');
// Inside packages/cli so the copied package finds its dependencies in packages/cli/node_modules.
const TMP = join(CLI, '.tmp-wrapper');

describe('the thin policyascode package', () => {
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  it('depends on @policyascode/cli at the same version and runs it', () => {
    const cliPkg = JSON.parse(readFileSync(join(CLI, 'package.json'), 'utf8'));
    const wrapPkg = JSON.parse(readFileSync(join(WRAPPER, 'package.json'), 'utf8'));
    expect(cliPkg.name).toBe('@policyascode/cli');
    expect(wrapPkg.name).toBe('policyascode');
    expect(wrapPkg.version).toBe(cliPkg.version);
    expect(wrapPkg.dependencies['@policyascode/cli']).toBe(cliPkg.version);
    expect(cliPkg.bin.policyascode).toBe('dist/cli.js');
    expect(wrapPkg.bin.policyascode).toBe('bin.js');

    rmSync(TMP, { recursive: true, force: true });
    const installed = join(TMP, 'node_modules', '@policyascode', 'cli');
    mkdirSync(installed, { recursive: true });
    for (const f of ['package.json', 'policy.schema.json', 'dist']) cpSync(join(CLI, f), join(installed, f), { recursive: true });
    cpSync(join(WRAPPER, 'bin.js'), join(TMP, 'bin.js'));
    cpSync(join(WRAPPER, 'package.json'), join(TMP, 'package.json'));
    const r = spawnSync(process.execPath, [join(TMP, 'bin.js'), '--version'], { encoding: 'utf8', timeout: 60000 });
    expect(r.stderr).toBe('');
    expect(r.stdout.trim()).toBe(cliPkg.version);
  });
});
