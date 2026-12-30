import { parsePolicy } from '../parse/index.js';
import { realGithub, type RolesGithub } from './github.js';
import { POLICY_CHANGERS, readRoles, requireRole, type Decision, type RoleName } from './index.js';

/**
 * The check a command that edits the policy runs before it writes: the signed-in GitHub user must hold a deciding role in
 * the roles section of the file about to change. A file with no roles section is not checked. A courtesy on this machine:
 * the CODEOWNERS entry and the branch ruleset are what stop a change on GitHub.
 */
export function guardPolicyWrite(cwd: string, policyText: string, what: string, github: RolesGithub = realGithub, allowed: readonly RoleName[] = POLICY_CHANGERS): Decision {
  const roles = readRoles(parsePolicy(policyText).frontMatter);
  if (!roles) return { ok: true, reason: 'no roles section, so no check' };
  return requireRole(github.currentLogin(cwd), allowed, roles, what);
}
