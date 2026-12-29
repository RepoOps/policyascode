import { refusalBody } from '../src/hook/report.js';

/** The digest a refusal report carries for a policy digest, as PromptCompute reads it. */
export function reportBodyDigest(digest: string): string {
  const body = refusalBody({ action: 'shell.command.run', rule: 'r', digest }, 'claude_code') as { refusals: Array<{ policy_version: { digest: string } }> };
  return body.refusals[0]!.policy_version.digest;
}
