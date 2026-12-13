import { loadOrReport, type CommandOptions } from './shared.js';

/** Check a policy. With forPush, what the hub refuses at push is an error too. */
export async function validateCommand(opts: CommandOptions): Promise<number> {
  const policy = await loadOrReport({ ...opts, showDefault: true });
  if (!policy) return 1;
  const warnings = policy.diagnostics.filter((d) => d.severity === 'warning').length;
  opts.io.out(`${policy.source} is valid${opts.forPush ? ' for the hub' : ''}: ${policy.rules.length} rule${policy.rules.length === 1 ? '' : 's'}, ${policy.tests.length} test${policy.tests.length === 1 ? '' : 's'}${policy.gtm ? `, ${policy.gtm.rules.length} gtm rule${policy.gtm.rules.length === 1 ? '' : 's'} and ${policy.gtm.tests.length} gtm test${policy.gtm.tests.length === 1 ? '' : 's'}` : ''}${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}. Digest ${policy.digest}`);
  return 0;
}
