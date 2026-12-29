import { adviceOnly, formatAdviceOnly } from '../enforcement/index.js';
import { evaluate } from '../eval/index.js';
import { formatRuleLint, lintRules } from '../lint/shadow.js';
import { runGtmTests } from '../gtm/index.js';
import type { MergedPolicy, MergedTest } from '../types.js';
import { getTarget } from '../targets/index.js';
import type { Target } from '../targets/index.js';
import { fsContext, loadOrReport, type CommandOptions } from './shared.js';

export interface TestResult {
  test: MergedTest;
  pass: boolean;
  effect: string;
  rule: string;
}

export function runTests(policy: MergedPolicy, env?: string): TestResult[] {
  return policy.tests.map((test) => {
    const d = evaluate(policy, env !== undefined && test.env === undefined ? { ...test, env } : test);
    const pass = d.effect === test.expect;
    return { test, pass, effect: d.effect, rule: d.rule };
  });
}

export async function testCommand(opts: CommandOptions): Promise<number> {
  const policy = await loadOrReport(opts, true);
  if (!policy) return 1;
  const gtmTests = policy.gtm?.tests ?? [];
  // wp-201 16.2: rules an earlier rule makes useless. A warning only: it never changes the exit code.
  const lint = lintRules(policy);
  // wp-201 21.4: a deny or approval rule a named tool holds only as advice. A warning, and an error with --strict.
  const named = (policy.appliesTo ?? []).map((n) => getTarget(n)).filter((t): t is Target => t !== undefined);
  const advice = adviceOnly(policy, named, fsContext(opts.cwd, opts));
  const reportAdvice = () => {
    for (const a of advice) opts.io.out(`${opts.strict ? 'FAIL' : 'warn'}  ${formatAdviceOnly(a)}`);
    if (opts.strict && named.length === 0) opts.io.out('--strict checks the tools applies_to names, and this policy names none.');
  };
  const strictFailures = opts.strict ? advice.length : 0;
  if (policy.tests.length === 0 && gtmTests.length === 0) {
    opts.io.out(`${policy.source} has no tests blocks. Add one to check what the rules decide.`);
    for (const l of lint) opts.io.out(formatRuleLint(l));
    reportAdvice();
    return strictFailures ? 1 : 0;
  }
  const results = runTests(policy, opts.envWord);
  for (const r of results) {
    const where = `${r.test.loc.file}:${r.test.loc.line}:${r.test.loc.column}`;
    const label = r.test.name ? `${r.test.name} (${r.test.action})` : r.test.action;
    if (r.pass) {
      opts.io.out(`pass  ${where} ${label} -> ${r.effect} by ${r.rule}`);
    } else {
      opts.io.out(`FAIL  ${where} ${label}: expected ${r.test.expect}, got ${r.effect} by ${r.rule}`);
    }
  }
  // gtm tests have no line of their own: they sit in front matter, so each is named by its place.
  const gtmResults = policy.gtm ? runGtmTests(policy.gtm) : [];
  gtmResults.forEach((r, i) => {
    const label = `gtm.tests[${i}]${r.test.name ? ` ${r.test.name}` : ''} (${String(r.test.item.kind)})`;
    if (r.pass) opts.io.out(`pass  ${policy.file} ${label} -> ${r.got}`);
    else opts.io.out(`FAIL  ${policy.file} ${label}: expected ${r.test.expect}, got ${r.got}`);
  });
  for (const l of lint) opts.io.out(formatRuleLint(l));
  reportAdvice();
  const failed = results.filter((r) => !r.pass).length + gtmResults.filter((r) => !r.pass).length;
  opts.io.out(`${results.length + gtmResults.length - failed} passed, ${failed} failed${strictFailures ? `, ${strictFailures} advice only` : ''}`);
  return failed || strictFailures ? 1 : 0;
}
