/**
 * The rule check for a Warp factory (PromptReports wp-201 44.110). Writes a hook directory of its own, `.policyascode/warp`, in the
 * Cursor hooks.json format a factory reads, and a text file with the rules and the lines to put in factory.yaml.
 *
 * It is not .cursor/hooks.json, because Cursor would read that file too: this hook answers "allow" when no rule stops a call, which
 * Warp treats as no opinion and Cursor would take as its approval.
 *
 * - Hooks in a factory: https://docs.warp.dev/factories/agent-hooks/
 * - The `hooks` list: https://github.com/warpdotdev/open-factory-spec (MIT), "Hook sources and enforcement"
 */
import { HOOK_ACTIONS, hookChecks } from '../../hook/actions.js';
import { WARP_EVENTS } from '../../hook/warp.js';
import type { MergedPolicy } from '../../types.js';
import { VERSION } from '../../version.js';
import { renderBody, type OutputFile, type Target, type TargetContext } from '../common.js';

export const WARP_DIR = '.policyascode/warp';
export const WARP_HOOKS = `${WARP_DIR}/hooks.json`;
export const WARP_RULES = `${WARP_DIR}/rules.md`;
/** Seconds Warp waits for the hook. Its default before a call is 30, which a first npx download can pass. */
export const WARP_HOOK_TIMEOUT = 120;

export const NOT_RUN = 'Written from the documented formats on 2027-01-02. It has not been run inside a Warp factory yet.';

/** The actions the hook sees: Warp runs its web tools on its servers, where no hook fires. */
export const WARP_ACTIONS: Record<string, readonly string[]> = Object.fromEntries(Object.entries(HOOK_ACTIONS).filter(([k]) => !k.startsWith('web.') && k !== 'session.claim'));

export const warpHookRules = (policy: MergedPolicy): string[] => policy.rules.filter((r) => hookChecks(r, WARP_ACTIONS)).map((r) => r.id);

/** hooks.json. `failClosed` and the factory's `strict: true` both deny a call when the hook cannot run. */
export function warpHooksFile(ctx: Pick<TargetContext, 'hookCommands'>): OutputFile {
  const command = ctx.hookCommands?.warp?.trim() || `npx -y --prefer-offline policyascode@${VERSION} hook warp`;
  const hooks = Object.fromEntries(WARP_EVENTS.map((e) => [e, [{ command, timeout: WARP_HOOK_TIMEOUT, failClosed: true }]]));
  return { path: WARP_HOOKS, content: `${JSON.stringify({ version: 1, hooks }, null, 2)}\n` };
}

export interface RepoName { owner: string; name: string; codeForge?: string }

/** One entry of a factory.yaml `hooks` list. */
export const hookSource = (repo: RepoName) => ({ format: 'cursor', repository: { owner: repo.owner, name: repo.name }, path: WARP_DIR, strict: true, onAsk: 'deny' });

function compile(policy: MergedPolicy, ctx: TargetContext): OutputFile[] {
  const repo = ctx.origin?.();
  const hooked = new Set(warpHookRules(policy));
  const yaml = ['hooks:', '  - format: cursor', '    repository:', `      owner: ${JSON.stringify(repo?.owner ?? 'YOUR_ORGANIZATION')}`, `      name: ${JSON.stringify(repo?.name ?? 'YOUR_REPOSITORY')}`, `    path: ${WARP_DIR}`, '    strict: true', '    onAsk: deny'].join('\n');
  const text = `# The POLICY.md rule check in a Warp factory

Commit \`${WARP_DIR}\`, then add this at the top level of the factory's \`factory.yaml\`:

\`\`\`yaml
${yaml}
\`\`\`

Keep \`strict: true\`: with it, a hook that cannot load stops the run, and one that crashes or times out denies the call.
Every worker needs the Warp Agent harness, and Node 20 or later with access to the npm registry.
What the hook checks and cannot see: https://policyascode.com/docs/guides/warp

${renderBody(policy, { enforcedBy: (r) => (hooked.has(r.id) ? `the policyascode hook in ${WARP_HOOKS}${r.effect === 'require_approval' ? ' (nobody can answer inside a factory run, so it denies the call and names the approvers)' : ''}` : undefined) })}
`;
  return [
    { ...warpHooksFile(ctx), notes: [`Warp loads it only when factory.yaml names it, with strict: true. The lines to add are in ${WARP_RULES}. ${NOT_RUN}`] },
    { path: WARP_RULES, content: text },
  ];
}

export const warp: Target = {
  name: 'warp',
  detect: (ctx) => ctx.exists(WARP_RULES),
  compile,
  enforces: (policy) => warpHookRules(policy),
  advises: (policy) => {
    const hooked = new Set(warpHookRules(policy));
    return policy.rules.filter((r) => !hooked.has(r.id)).map((r) => r.id);
  },
};
