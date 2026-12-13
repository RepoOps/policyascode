import { createHash } from 'node:crypto';
import { canonicalGtm, stableStringify } from '../../merge/index.js';
import { gtmVersionProblems, GTM_SCHEMA } from '../../gtm/index.js';
import { GENERATED_LINE, TargetError, type Target } from '../common.js';
import type { MergedPolicy } from '../../types.js';

export const SALESASCODE_RULES = '.policyascode/salesascode-rules.json';
export const GTM_SCHEMA_URL = 'https://policyascode.com/schema/gtm-v1.json';

/**
 * The gtm section as the rule set the Sales as Code router reads. Each rule carries its id,
 * version and fingerprint, so the router can show the rule that fired on a draft and write it to
 * the run record, and the replay can tell two versions apart.
 */
export function salesascodeRules(policy: MergedPolicy): Record<string, unknown> {
  const g = policy.gtm;
  if (!g) throw new TargetError(`${policy.file} has no gtm section; add one in front matter (spec "0.2") or leave this target out`);
  return {
    $schema: GTM_SCHEMA_URL,
    schema: GTM_SCHEMA,
    policy: policy.policy,
    digest: policy.digest,
    gtm_digest: 'sha256:' + createHash('sha256').update(stableStringify(canonicalGtm(g))).digest('hex'),
    generated_by: GENERATED_LINE,
    note: 'Edit POLICY.md, not this file.',
    evaluation:
      'Rules are checked in order and the first that matches decides the item: its match.item is the item kind or *, and its match.when, if any, is true. ' +
      'An item a rule decides gets the rule\'s action and no model call. An item no rule decides goes on to the model. A missing fact reads as null, and any comparison with null is false.',
    lists: g.lists,
    rules: g.rules.map((r) => ({
      id: r.id,
      version: r.version,
      fingerprint: r.fingerprint,
      match: r.match,
      action: r.action,
      ...(r.note !== undefined ? { note: r.note } : {}),
      source: r.file,
    })),
    tests: g.tests,
  };
}

/** The rules of the file built before this one, if it is there and readable. */
function previousRules(text: string | undefined): Array<{ id: string; version: number; fingerprint?: string }> {
  if (text === undefined) return [];
  try {
    const doc = JSON.parse(text) as { rules?: unknown };
    if (!Array.isArray(doc.rules)) return [];
    return doc.rules.filter((r): r is { id: string; version: number; fingerprint?: string } => !!r && typeof r.id === 'string' && typeof r.version === 'number');
  } catch {
    // A hand-broken file gives nothing to compare; the build rewrites it.
    return [];
  }
}

export const salesascode: Target = {
  name: 'salesascode',
  detect: (ctx) => ctx.exists(SALESASCODE_RULES),
  compile: (policy, ctx) => {
    const doc = salesascodeRules(policy);
    const problems = gtmVersionProblems(previousRules(ctx.read(SALESASCODE_RULES)), policy.gtm!.rules);
    if (problems.length) throw new TargetError(problems.map((p) => p.message).join('; '));
    const n = policy.gtm!.rules.length;
    return [{ path: SALESASCODE_RULES, content: JSON.stringify(doc, null, 2) + '\n', notes: [`${n} gtm rule${n === 1 ? '' : 's'} for the Sales as Code router; it reads none of the agent rules`] }];
  },
  // The file carries the gtm section only. The agent rules reach the agents through the other targets.
  enforces: () => [],
  advises: () => [],
};
