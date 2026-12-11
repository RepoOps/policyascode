import { loadOrReport, type CommandOptions } from './shared.js';

export function validateCommand(opts: CommandOptions): number {
  const policy = loadOrReport(opts);
  if (!policy) return 1;
  const warnings = policy.diagnostics.filter((d) => d.severity === 'warning').length;
  opts.io.out(`${policy.file} is valid: ${policy.rules.length} rule${policy.rules.length === 1 ? '' : 's'}, ${policy.tests.length} test${policy.tests.length === 1 ? '' : 's'}${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}. Digest ${policy.digest}`);
  return 0;
}
