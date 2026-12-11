import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const CLI = join(import.meta.dirname, '..');
const WRAPPER = join(CLI, '..', 'policyascode');
// Outside the repo, so nothing can be found in a node_modules folder above it.
const TMP = mkdtempSync(join(tmpdir(), 'policyascode-wrapper-'));

describe('the published packages', () => {
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  it('have no runtime dependencies, and the thin package ships the same bundle at the same version', () => {
    const cliPkg = JSON.parse(readFileSync(join(CLI, 'package.json'), 'utf8'));
    const wrapPkg = JSON.parse(readFileSync(join(WRAPPER, 'package.json'), 'utf8'));
    expect(cliPkg.name).toBe('@policyascode/cli');
    expect(wrapPkg.name).toBe('policyascode');
    expect(wrapPkg.version).toBe(cliPkg.version);
    expect(cliPkg.dependencies).toBeUndefined();
    expect(wrapPkg.dependencies).toBeUndefined();
    expect(cliPkg.bin.policyascode).toBe('dist/cli.js');
    expect(wrapPkg.bin.policyascode).toBe('dist/cli.js');
    expect(readFileSync(join(WRAPPER, 'dist', 'cli.js'), 'utf8')).toBe(readFileSync(join(CLI, 'dist', 'cli.js'), 'utf8'));
    for (const pkg of [cliPkg, wrapPkg]) expect(pkg.files).toContain('THIRD_PARTY_NOTICES.md');
    expect(readFileSync(join(CLI, 'THIRD_PARTY_NOTICES.md'), 'utf8')).toContain('## yaml ');
    // The SBOM lists the same bundled packages as the notices.
    const sbom = JSON.parse(readFileSync(join(CLI, 'sbom.cdx.json'), 'utf8'));
    expect(sbom.bomFormat).toBe('CycloneDX');
    expect(sbom.metadata.component.version).toBe(cliPkg.version);
    const names = sbom.components.map((c: { name: string }) => c.name);
    expect(names).toContain('yaml');
    for (const n of names) expect(readFileSync(join(CLI, 'THIRD_PARTY_NOTICES.md'), 'utf8')).toContain(`## ${n} `);
  });

  it('the thin package runs on its own, with no node_modules', () => {
    for (const f of ['package.json', 'policy.schema.json', 'dist']) cpSync(join(WRAPPER, f), join(TMP, f), { recursive: true });
    const r = spawnSync(process.execPath, [join(TMP, 'dist', 'cli.js'), '--version'], { encoding: 'utf8', timeout: 60000 });
    expect(r.stderr).toBe('');
    expect(r.stdout.trim()).toBe(JSON.parse(readFileSync(join(CLI, 'package.json'), 'utf8')).version);
  });
});
