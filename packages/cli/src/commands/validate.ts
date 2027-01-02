import { formatRuleLint, lintRules } from '../lint/shadow.js';
import { validated } from '../ui/screens.js';
import { loadOrReport, type CommandOptions } from './shared.js';

/** Check a policy. With forPush, what the hub refuses at push is an error too. */
export async function validateCommand(opts: CommandOptions): Promise<number> {
  const policy = await loadOrReport({ ...opts, showDefault: true });
  if (!policy) return 1;
  // wp-201 16.2: rules an earlier rule makes useless. validate still exits 0.
  // A note is information, so it goes to the normal output; a warning or a contradiction goes where warnings go.
  for (const l of lintRules(policy)) (l.level === 'note' ? opts.io.out : opts.io.err)(formatRuleLint(l));
  const warnings = policy.diagnostics.filter((d) => d.severity === 'warning').length;
  if (opts.io.screen) {
    opts.io.screen.print(validated(policy.source, policy.rules.length, policy.tests.length, warnings, policy.digest, Boolean(opts.forPush)));
    return 0;
  }
  opts.io.out(`${policy.source} is valid${opts.forPush ? ' for the hub' : ''}: ${policy.rules.length} rule${policy.rules.length === 1 ? '' : 's'}, ${policy.tests.length} test${policy.tests.length === 1 ? '' : 's'}${policy.gtm ? `, ${policy.gtm.rules.length} gtm rule${policy.gtm.rules.length === 1 ? '' : 's'} and ${policy.gtm.tests.length} gtm test${policy.gtm.tests.length === 1 ? '' : 's'}` : ''}${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}. Digest ${policy.digest}`);
  return 0;
}
