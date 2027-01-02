/**
 * An Open Factory Spec tree from POLICY.md (PromptReports wp-201 44.110): factory.yaml with a small blueprint, and a worker file for
 * each worker it names. The format is https://github.com/warpdotdev/open-factory-spec, version 0.2.0 (MIT). POLICY.md and the plan stay
 * the source: this is a copy to start a factory from, written to a folder of its own so it never replaces a factory.yaml of yours.
 *
 * Warp's own service takes the same files with another schemaVersion and capital letters in two enums (its public schemas at
 * https://app.warp.dev/api/v1/factory-files/schemas/v1alpha1/, read 2027-01-02), so a second copy is written in that form.
 */
import { stringify } from 'yaml';
import type { MergedPolicy } from '../../types.js';
import { GENERATED_LINE, TargetError, effectText, renderBody, type OutputFile, type Target, type TargetContext } from '../common.js';
import { NOT_RUN, WARP_DIR, hookSource, warpHookRules, warpHooksFile } from '../warp/index.js';

export const OFS_VERSION = '0.2.0';
export const OFS_DIR = '.policyascode/ofs';
export const OFS_FACTORY = `${OFS_DIR}/factory.yaml`;
export const OFS_WARP_DIR = '.policyascode/ofs-warp';
/** The schema version Warp's own service takes. */
export const WARP_SCHEMA = 'v1alpha1';

/** The factory.yaml value, before it is written as YAML. */
export function ofsFactory(policy: MergedPolicy, repo: { owner: string; name: string; codeForge?: string }): Record<string, unknown> {
  const approvals = policy.rules.filter((r) => r.effect === 'require_approval');
  const gate = approvals.length
    ? {
        gates: {
          policy_approval: {
            when: 'The work needs an action that one of these rules holds, or the rule check refused a call for want of approval.',
            prompt: `Show the person the exact action and why the task needs it. The rules that hold actions here:\n${approvals.map((r) => `- ${r.id}: ${r.match.action}${r.match.when ? ` when ${r.match.when}` : ''}; ${effectText(r)}`).join('\n')}\nAn answer here does not open the rule check, so the person takes the step themselves.`,
            outputs: "'done' when the person has taken the step, or 'declined' to leave it out.",
          },
        },
      }
    : {};
  return {
    schemaVersion: OFS_VERSION,
    name: policy.policy,
    description: `Takes one plan task at a time and opens a pull request for it, under the rules of POLICY.md (${policy.digest}).`,
    ...(repo.codeForge ? { codeForges: [repo.codeForge] } : {}),
    repositories: [{ owner: repo.owner, name: repo.name }],
    hooks: [hookSource(repo)],
    workerDefaults: { model: 'auto' },
    blueprint: {
      worker: 'foreman',
      start: { to: 'scope' },
      stages: {
        scope: {
          worker: 'foreman',
          outputs: 'The one task to do, its done-when, and the repository it belongs to; or why it cannot be taken.',
          prompt: 'Read the request and find its line in openspec/changes/*/tasks.md, if the repository has a plan. Take exactly one task. A line that starts with Owner or Operator is for a person: do not take it.',
          to: [
            { stage: 'implement', when: 'The task is an agent task and its done-when is clear.' },
            { stage: 'report', when: 'The task is for a person, is already done, or cannot be understood.' },
          ],
        },
        implement: {
          worker: 'builder',
          inputs: 'The task, its done-when and the repository.',
          outputs: 'The pull request URL, the checks that ran and their results.',
          prompt: 'Do the task on a new branch. Run the tests, the lint and the typecheck the repository defines. Open a pull request whose title starts with the task id. Do not merge, deploy or publish.',
          ...gate,
          to: 'report',
        },
        report: {
          worker: 'foreman',
          inputs: 'The pull request, or the reason there is none.',
          prompt: 'Say what was done, link the pull request, and list what is left for a person.',
          to: 'end',
        },
      },
    },
  };
}

const worker = (front: Record<string, unknown>, body: string) => `---\n${stringify(front)}---\n\n${body}\n`;

function compile(policy: MergedPolicy, ctx: TargetContext): OutputFile[] {
  const repo = ctx.origin?.();
  if (!repo) throw new TargetError('a factory names its repositories, and this folder has no git remote called origin with an owner and a name. Add one, then build again');
  const hooked = new Set(warpHookRules(policy));
  const rules = renderBody(policy, { enforcedBy: (r) => (hooked.has(r.id) ? 'the hook source in factory.yaml' : undefined) });
  const tree = (dir: string, warp: boolean, notes: string[]): OutputFile[] => {
    const spell = (v: string) => (warp ? v.toUpperCase() : v);
    const value = ofsFactory(policy, repo);
    if (warp) Object.assign(value, { schemaVersion: WARP_SCHEMA, ...(repo.codeForge ? { codeForges: [spell(repo.codeForge)] } : {}) });
    const head = `# ${GENERATED_LINE}\n# Edit POLICY.md, not this file. ${warp ? `The form Warp's own service takes (${WARP_SCHEMA})` : `Open Factory Spec ${OFS_VERSION}`}.\n# ${NOT_RUN}\n`;
    return [
      { path: `${dir}/factory.yaml`, content: head + stringify(value, { lineWidth: 0 }), notes },
      { path: `${dir}/workers/foreman/worker.md`, content: worker({ description: 'Takes one task, hands it on and reports.', workerRole: spell('foreman') }, `You run this factory. You choose one task, hand it to the builder and report the result. You do not write code yourself.\n\n${rules}`) },
      { path: `${dir}/workers/builder/worker.md`, content: worker({ description: 'Does one task and opens a pull request.', workerRole: spell('implement') }, `You do one task and stop. Follow the repository's AGENTS.md.\n\n${rules}`) },
    ];
  };
  return [
    ...tree(OFS_DIR, false, [
      'The models, roles and work sections of POLICY.md have no place in the spec and are left out. The model is "auto".',
      ...(repo.codeForge ? [] : ['The code host of origin is not one the spec names, so codeForges is left out.']),
    ]),
    ...tree(OFS_WARP_DIR, true, [`For a Warp factory, copy ${OFS_WARP_DIR} to the root of your factory definition: Warp takes ${WARP_SCHEMA}, not ${OFS_VERSION}. ${NOT_RUN}`]),
    { ...warpHooksFile(ctx), notes: [`Both factory.yaml files name ${WARP_DIR} as a strict hook source. Commit it in this repository.`] },
  ];
}

export const ofs: Target = {
  name: 'ofs',
  detect: (ctx) => ctx.exists(OFS_FACTORY),
  compile,
  enforces: () => [],
  advises: (policy) => policy.rules.map((r) => r.id),
};
