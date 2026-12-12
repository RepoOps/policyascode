import { loadOrReport, type CommandOptions } from './shared.js';

export async function validateCommand(opts: CommandOptions): Promise<number> {
  const policy = await loadOrReport(opts);
  if (!policy) return 1;
  const warnings = policy.diagnostics.filter((d) => d.severity === 'warning').length;
  opts.io.out(`${policy.source} is valid: ${policy.rules.length} rule${policy.rules.length === 1 ? '' : 's'}, ${policy.tests.length} test${policy.tests.length === 1 ? '' : 's'}${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}. Digest ${policy.digest}`);
  return 0;
}
