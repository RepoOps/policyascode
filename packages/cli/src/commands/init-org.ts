import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConnectError, ENV, apiUrl, fetchPolicyExport } from '../connect/promptcompute.js';
import { cleanKey, hostProblem, withoutKey } from '../connect/safe.js';
import { loadPolicy } from '../merge/index.js';
import { formatDiagnostic } from '../schema/index.js';
import { VERSION } from '../version.js';
import { POLICY_FILE, type CommandOptions } from './shared.js';

export interface InitFromOrgOptions extends CommandOptions {
  /** The API key given with --key. Read before PROMPTCOMPUTE_API_KEY. */
  key?: string;
  /** Environment to read the key and the API host from. Default: process.env. */
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
}

/**
 * `policyascode init --from-org`: write POLICY.md from the organization's current PromptCompute
 * settings, through GET /v1/policies/export. The one network call is to PromptCompute's API with
 * the key given for this run. The key is never written to disk or printed.
 */
export async function initFromOrgCommand(opts: InitFromOrgOptions): Promise<number> {
  const io = opts.io;
  const env = opts.env ?? process.env;
  const file = opts.file ?? POLICY_FILE;
  const target = resolve(opts.cwd, file);
  if (existsSync(target)) {
    io.err(`${file} already exists, so init --from-org left it alone. Move it aside, or write the org starter to another file with --file.`);
    return 1;
  }
  const given = opts.key ?? env[ENV.apiKey];
  if (!given) {
    io.err(`init --from-org reads your organization's policy from PromptCompute with one of its API keys, and none is set.`);
    io.err(`Set ${ENV.apiKey} in this shell (a key with approvals:read), or pass --key, then run it again.`);
    io.err('policyascode uses the key for this one call and never stores it.');
    io.err('Without a key, "policyascode init" writes a starter from this repository.');
    return 1;
  }
  const clean = cleanKey(given, opts.key !== undefined ? '--key' : ENV.apiKey);
  if ('problem' in clean) {
    io.err(`error: ${clean.problem}`);
    return 1;
  }
  const key = clean.key;
  const base = apiUrl(env);
  const badHost = hostProblem(base, ENV.apiUrl);
  if (badHost) {
    io.err(`error: ${badHost}`);
    return 1;
  }
  io.out(`reading your organization's policy from ${base}/v1/policies/export (the key is used for this call only, never stored)`);
  let exp;
  try {
    exp = await fetchPolicyExport({ key, baseUrl: base, userAgent: `policyascode/${VERSION}`, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  } catch (e) {
    if (e instanceof ConnectError) {
      io.err(`error: ${e.message}`);
      return 1;
    }
    throw e;
  }
  // The answer is printed and written, so a copy of the key in it would be too.
  exp = JSON.parse(withoutKey(JSON.stringify(exp), key)) as typeof exp;
  const text = exp.policy_md.endsWith('\n') ? exp.policy_md : exp.policy_md + '\n';
  writeFileSync(target, text, { encoding: 'utf8', flag: 'wx' });

  const version = exp.policy_version ? `version ${exp.policy_version.number} (${exp.policy_version.id})` : 'no published version, so only the defaults';
  io.out(`wrote ${file} from the ${exp.env} policy, ${version}`);
  if (exp.left_out.length) {
    io.out(`left out ${exp.left_out.length} rule${exp.left_out.length === 1 ? '' : 's'} POLICY.md 0.1 cannot say with the same meaning (PromptCompute still applies them):`);
    for (const r of exp.left_out) io.out(`  ${r.rule}: ${r.reason}`);
  }
  if (exp.changed.length) {
    io.out(`changed ${exp.changed.length} rule${exp.changed.length === 1 ? '' : 's'} to fit POLICY.md 0.1:`);
    for (const r of exp.changed) io.out(`  ${r.rule}: ${r.change}`);
  }
  if (exp.sections.length) io.out(`settings that stay in PromptCompute and are not in ${file}: ${exp.sections.join(', ')}`);

  // Check what was written, the same way validate does, so a problem shows now and not at build.
  const policy = loadPolicy(file, { cwd: opts.cwd });
  const errors = policy.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length) {
    io.err(`${file} has ${errors.length} problem${errors.length === 1 ? '' : 's'} to fix before build:`);
    for (const d of errors) io.err(formatDiagnostic(d));
    return 1;
  }
  io.out('');
  io.out(`next: run "policyascode test" to check today's verdicts, then "policyascode build"`);
  return 0;
}
