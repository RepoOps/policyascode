import { evaluate } from './eval/index.js';
import type { MergedPolicy } from './types.js';

export interface ExplainResult {
  verdict: 'auto_approve' | 'require_approval' | 'deny';
  rule_id: string;
  approvers: string[];
  reason: string;
  policy: string;
  digest: string;
}

export interface ExplainInput {
  action: string;
  args?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

/** Evaluate one action against a merged policy and explain the result in the policy's own words. */
export function explain(policy: MergedPolicy, input: ExplainInput): ExplainResult {
  const d = evaluate(policy, input);
  let reason: string;
  if (d.matched) {
    const s = d.matched.section;
    const heading = s.heading !== null ? `${'#'.repeat(Math.max(1, s.level))} ${s.heading}` : '';
    reason = [heading, s.prose].filter(Boolean).join('\n\n') || `Rule ${d.matched.id} in ${d.matched.file}.`;
  } else if (d.rule === '(default)') {
    reason = `No rule matches ${input.action}, so the default of policy "${policy.default?.policy ?? policy.policy}" applies.`;
  } else {
    reason = `No rule matches ${input.action} and the policy sets no default, so the action needs approval.`;
  }
  return { verdict: d.effect, rule_id: d.rule, approvers: d.approvers, reason, policy: policy.policy, digest: policy.digest };
}
