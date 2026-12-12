// Records what a policyascode build decides for every 0.2.0-era POLICY.md here, over a fixed
// set of actions, as decisions.json. It was run once with the 0.3.0 bundle:
//   node test/fixtures/v020/record.mjs dist/index.js
// compat-020.test.ts runs the same matrix on the current code and compares.
import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const FILES = [
  'hook-policy/POLICY.md',
  ...['solo', 'startup-team', 'regulated', 'support-agent', 'platform-team', 'platform-team/services/payments'].map((d) => `examples/${d}/POLICY.md`),
];
const ENVS = [{}, { stage: 'production' }, { stage: 'staging' }];
const ARGS = [
  {},
  { force: true, branch: 'main' },
  { force: false, branch: 'main' },
  { command: 'rm -rf build' },
  { command: 'npm publish' },
  { command: 'terraform apply' },
  { path: '.env' },
  { path: 'secrets/key.pem' },
  { path: 'README.md' },
  { amount: 5 },
  { amount: 500 },
  { amount: 5000 },
  { workspace: 'payments-prod' },
  { environment: 'production' },
  { pii: true },
  { role: 'admin' },
  { template: 'order_status' },
  { host: 'evil.com', url: 'https://evil.com/a' },
];

/** Digest, diagnostics and every decision for one file. `api` is the package's exports. */
export function record(api, file) {
  const p = api.loadPolicy(file, { cwd: here });
  const actions = [...new Set([...p.rules.map((r) => r.match.action.replaceAll('*', 'x')), ...p.tests.map((t) => t.action), 'git.push', 'code.branch.push', 'shell.exec', 'shell.command.run', 'thing.unknown', 'code.deploy.production', 'mcp.github.create_issue'])].sort();
  const decisions = {};
  for (const action of actions) {
    const seen = {};
    for (const args of ARGS) for (const env of ENVS) {
      const d = api.evaluate(p, { action, args, env });
      const answer = `${d.effect} ${d.rule} ${d.approvers.join(',')}`.trim();
      (seen[answer] ??= []).push(`${JSON.stringify(args)} ${JSON.stringify(env)}`);
    }
    // One answer for every input is written once.
    decisions[action] = Object.keys(seen).length === 1 ? Object.keys(seen)[0] : seen;
  }
  return { digest: p.digest, spec: p.spec, diagnostics: p.diagnostics.map((d) => `${d.severity} ${api.formatDiagnostic(d)}`), decisions };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const api = await import(pathToFileURL(resolve(process.argv[2])).href);
  writeFileSync(join(here, 'decisions.json'), JSON.stringify(Object.fromEntries(FILES.map((f) => [f, record(api, f)])), null, 1) + '\n');
}
