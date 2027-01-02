import { createHash } from 'node:crypto';
// Bundle the CLI and the library into dist/ with esbuild, so the published packages have no
// runtime dependencies. Writes THIRD_PARTY_NOTICES.md with the license of every bundled
// package, and copies the bundle into the thin "policyascode" package next door.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const thin = join(root, '..', 'policyascode');

// tsc writes only .d.ts files into dist; drop any old .js output first.
for (const f of readdirSync(dist, { recursive: true })) {
  if (String(f).endsWith('.js')) rmSync(join(dist, String(f)));
}

const result = await build({
  absWorkingDir: root,
  // terminal is on its own so the promptreports package can load it from policyascode/dist/terminal.js without the rest
  entryPoints: { cli: 'src/cli.ts', index: 'src/index.ts', terminal: 'src/ui/terminal.ts' },
  outdir: 'dist',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  // jsonc-parser's main entry is UMD with a runtime require(); its module entry bundles cleanly.
  mainFields: ['module', 'main'],
  target: 'node20',
  minify: true,
  legalComments: 'none',
  chunkNames: 'chunks/[name]-[hash]',
  metafile: true,
  logLevel: 'warning',
  // Some bundled packages are CommonJS and call require() for Node built-ins.
  banner: { js: "import { createRequire as __pac_createRequire } from 'node:module'; const require = __pac_createRequire(import.meta.url);" },
});

// Which source files went into which output file, for the test that checks only the network
// steps can reach the network. Kept out of dist so it is not published.
writeFileSync(join(root, 'bundle.meta.json'), JSON.stringify(result.metafile));

// The critical key list, for a program that reads it as a file.
cpSync(join(root, 'src/schema/critical-classes.v1.json'), join(dist, 'critical-classes.v1.json'));

// Licenses of every package that ended up in the bundle.
const packages = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  const m = /^(.*node_modules\/)((?:@[^/]+\/)?[^/]+)\//.exec(input.replace(/\\/g, '/'));
  if (!m) continue;
  const dir = join(root, m[1] + m[2]);
  if (packages.has(dir)) continue;
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const licenseFile = readdirSync(dir).find((f) => /^(licen[sc]e|copying)(\.|$)/i.test(f));
  packages.set(dir, {
    name: pkg.name,
    version: pkg.version,
    license: typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? 'see the package',
    homepage: pkg.homepage ?? (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url) ?? '',
    text: licenseFile ? readFileSync(join(dir, licenseFile), 'utf8').trim() : '',
  });
}
const list = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name));
const notices = [
  '# Third-party notices',
  '',
  'The policyascode CLI is bundled into one set of files. The bundle includes code from the',
  'packages below. Each keeps its own license, reproduced here.',
  '',
  ...list.flatMap((p) => [`## ${p.name} ${p.version}`, '', `License: ${p.license}${p.homepage ? `. Source: ${p.homepage}` : ''}`, '', p.text ? '```text\n' + p.text + '\n```' : '(The package ships no license file; its package.json names the license above.)', '']),
].join('\n');
writeFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), notices);

// A CycloneDX SBOM of exactly what the bundle contains. npm sbom cannot see it: the bundled
// packages are devDependencies, and the published packages have no dependencies.
const self = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const purl = (name, version) => `pkg:npm/${name.startsWith('@') ? '%40' + name.slice(1) : name}@${version}`;
// A stable serial number per release: the same name and version always give the same one.
const h = createHash('sha256').update(`${self.name}@${self.version}`).digest('hex');
const serialNumber = `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
const sbom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  serialNumber,
  version: 1,
  metadata: {
    component: { type: 'application', 'bom-ref': purl(self.name, self.version), name: self.name, version: self.version, purl: purl(self.name, self.version), licenses: [{ license: { id: self.license } }] },
    properties: [{ name: 'policyascode:note', value: 'The same bundle ships in the npm packages @policyascode/cli and policyascode.' }],
  },
  components: list.map((p) => ({
    type: 'library',
    'bom-ref': purl(p.name, p.version),
    name: p.name,
    version: p.version,
    purl: purl(p.name, p.version),
    licenses: [{ license: /^[A-Za-z0-9.+-]+$/.test(p.license) ? { id: p.license } : { name: p.license } }],
  })),
  dependencies: [{ ref: purl(self.name, self.version), dependsOn: list.map((p) => purl(p.name, p.version)) }],
};
writeFileSync(join(root, 'sbom.cdx.json'), JSON.stringify(sbom, null, 2) + '\n');

// Both packages ship the changelog, so `policyascode update --check` can read the entries between two versions from
// the latest published package. The repo keeps one copy, at its root.
for (const dir of [root, thin]) if (existsSync(join(dir, 'package.json'))) cpSync(join(root, '..', '..', 'CHANGELOG.md'), join(dir, 'CHANGELOG.md'));

// What the page gains in this release, for "policyascode update --check" to print from the latest published package before anything is
// installed. Written from the bundle just built, so it cannot drift from the panel registry.
const { pageManifest } = await import(pathToFileURL(join(dist, 'index.js')).href);
for (const dir of [root, thin]) if (existsSync(join(dir, 'package.json'))) writeFileSync(join(dir, 'page-changes.json'), JSON.stringify(pageManifest(), null, 2) + '\n');

// The thin package ships the same bundle.
if (existsSync(join(thin, 'package.json'))) {
  rmSync(join(thin, 'dist'), { recursive: true, force: true });
  mkdirSync(join(thin, 'dist'), { recursive: true });
  for (const f of readdirSync(dist, { recursive: true })) {
    const name = String(f);
    if (!name.endsWith('.js')) continue;
    mkdirSync(dirname(join(thin, 'dist', name)), { recursive: true });
    cpSync(join(dist, name), join(thin, 'dist', name));
  }
  // The example of a complete setup, for `policyascode example` (one copy in the repo, under packages/cli/example).
  cpSync(join(root, 'example'), join(thin, 'example'), { recursive: true });
  for (const f of ['THIRD_PARTY_NOTICES.md', 'policy.schema.json', 'policy.schema.v0.1.json']) cpSync(join(root, f), join(thin, f));
}

const bytes = Object.values(result.metafile.outputs).reduce((n, o) => n + o.bytes, 0);
console.log(`bundled ${Object.keys(result.metafile.outputs).length} files, ${(bytes / 1024).toFixed(0)} KB, from ${list.length} packages: ${list.map((p) => p.name).join(', ')}`);
console.log(`dist: ${relative(process.cwd(), dist) || '.'}`);
