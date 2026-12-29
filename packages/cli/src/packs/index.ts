import { createHash } from 'node:crypto';
import type { Effect } from '../types.js';

/**
 * Rule packs (RFC 0003, section 1). A pack is a named, versioned list of rules and tests that
 * ships inside the CLI. A POLICY.md loads one only when its front matter lists it under
 * `packs:`, as `name@major`. The CLI expands the pack after the file's own rules, so a rule of
 * the file's own that comes first wins. Nothing here reads the network or the machine.
 */
export interface PackRule {
  id: string;
  action: string;
  when: string;
  effect: Effect;
  /** Who may approve, for a rule whose effect is require_approval. */
  approvers?: string[];
  risk: 'low' | 'medium' | 'high' | 'critical';
  note: string;
}

export interface PackTest {
  name: string;
  action: string;
  args: Record<string, unknown>;
  expect: Effect;
}

export interface Pack {
  name: string;
  /** The major version a file pins. A minor change may only add a rule that denies or asks. */
  major: number;
  title: string;
  /** Prose for the generated agent files, above the pack's rules. */
  prose: string;
  rules: PackRule[];
  tests: PackTest[];
}

const starts = (prefixes: string[]): string => prefixes.map((p) => `args.command.startsWith('${p}')`).join(' || ');
const withFlag = (prefixes: string[], flags: string[]): string => `(${starts(prefixes)}) && (${flags.map((f) => `args.command.contains('${f}')`).join(' || ')})`;

const run = 'shell.command.run';

export const DEPLOYS_ONLY_THROUGH_THE_DEPLOY_WORKFLOW = 'deploys-only-through-the-deploy-workflow';

const deployRules: PackRule[] = [
  {
    id: 'deploy-pack-vercel-production',
    action: run,
    when: withFlag(['vercel', 'npx vercel', 'npx -y vercel', 'pnpm dlx vercel', 'pnpm vercel', 'bunx vercel'], [' --prod', ' --production']),
    effect: 'deny',
    risk: 'critical',
    note: 'A production deploy straight from the Vercel CLI skips the deploy workflow. Use the repo\'s own deploy command.',
  },
  {
    id: 'deploy-pack-netlify-production',
    action: run,
    when: withFlag(['netlify deploy', 'npx netlify deploy'], [' --prod', ' -p']),
    effect: 'deny',
    risk: 'critical',
    note: 'A production deploy straight from the Netlify CLI skips the deploy workflow. Use the repo\'s own deploy command.',
  },
  {
    id: 'deploy-pack-railway-up',
    action: run,
    when: starts(['railway up', 'railway deploy', 'railway redeploy']),
    effect: 'deny',
    risk: 'critical',
    note: 'railway up ships to the linked environment, and the command does not say which one that is, so it is refused. Use the repo\'s own deploy command.',
  },
  {
    id: 'deploy-pack-kubectl-apply',
    action: run,
    when: starts(['kubectl apply', 'kubectl replace', 'kubectl rollout restart', 'kubectl set image']),
    effect: 'deny',
    risk: 'critical',
    note: 'kubectl changes whatever cluster the current context names, and the command does not say which one that is, so it is refused. Use the repo\'s own deploy command.',
  },
  {
    id: 'deploy-pack-helm-release',
    action: run,
    when: starts(['helm upgrade', 'helm install', 'helm rollback']),
    effect: 'deny',
    risk: 'critical',
    note: 'helm changes whatever cluster the current context names, so it is refused. Use the repo\'s own deploy command.',
  },
  {
    id: 'deploy-pack-fly-deploy',
    action: run,
    when: starts(['fly deploy', 'flyctl deploy']),
    effect: 'deny',
    risk: 'critical',
    note: 'A deploy straight from the Fly.io CLI skips the deploy workflow. Use the repo\'s own deploy command.',
  },
  {
    id: 'deploy-pack-firebase-deploy',
    action: run,
    when: starts(['firebase deploy', 'npx firebase deploy', 'npx firebase-tools deploy']),
    effect: 'deny',
    risk: 'critical',
    note: 'A deploy straight from the Firebase CLI skips the deploy workflow. Use the repo\'s own deploy command.',
  },
  {
    id: 'deploy-pack-wrangler-deploy',
    action: run,
    when: starts(['wrangler deploy', 'wrangler publish', 'npx wrangler deploy', 'npx wrangler publish']),
    effect: 'deny',
    risk: 'critical',
    note: 'A deploy straight from the Cloudflare CLI skips the deploy workflow. Use the repo\'s own deploy command.',
  },
];

const refused = (command: string): PackTest => ({ name: `${command} is refused`, action: run, args: { command }, expect: 'deny' });

export const BRAIN = 'brain';

const brainRules: PackRule[] = [
  {
    id: 'brain-pack-hooks-need-approval',
    action: 'file.write',
    when: "glob(args.path, '.claude/hooks/**')",
    effect: 'require_approval',
    approvers: ['role:maintainer'],
    risk: 'high',
    note: 'The hooks in .claude/hooks run code at the start and end of every session, so a change to one needs a maintainer.',
  },
];

export const PACKS: Pack[] = [
  {
    name: DEPLOYS_ONLY_THROUGH_THE_DEPLOY_WORKFLOW,
    major: 1,
    title: 'Deploys go only through the deploy workflow',
    prose:
      'A deploy runs through this repository\'s own deploy command, which asks a person where it needs to. An agent never runs a vendor CLI to put code in production by hand. ' +
      'The rules below come from the policyascode rule pack `deploys-only-through-the-deploy-workflow@1`. The repository\'s own deploy command matches none of them.',
    rules: deployRules,
    tests: [
      refused('vercel --prod'),
      refused('vercel deploy --prod'),
      refused('vercel deploy --prod --yes'),
      refused('npx vercel --prod'),
      refused('npx vercel deploy --prod'),
      refused('netlify deploy --prod'),
      refused('netlify deploy -p --dir dist'),
      refused('railway up'),
      refused('kubectl apply -f deploy.yaml'),
      refused('helm upgrade web ./chart'),
      refused('fly deploy'),
      refused('firebase deploy --only hosting'),
      refused('wrangler deploy'),
    ],
  },
  {
    name: BRAIN,
    major: 1,
    title: 'The brain',
    prose:
      '`.claude/brain/` is this repository\'s memory: decisions, errors, anti-patterns and lessons that the session briefing hands to every agent. Read `.claude/brain/INDEX.md` first. When the brain and the code disagree, the code and its tests win, and the brain page is stale: say so. ' +
      'When you fix a bug, a failed check or a repeated mistake, add an entry to `.claude/brain/errors.md` with what broke, the fix and the check that keeps it fixed. ' +
      'A lesson you write goes in `.claude/brain/lessons/lessons.jsonl` with `"active": false`; only a person sets it to true, because an active lesson is copied into CLAUDE.md and AGENTS.md. ' +
      'Never write a credential, a token or a person\'s account id into the brain or into POLICY.md. ' +
      'The rules below come from the policyascode rule pack `brain@1`.',
    rules: brainRules,
    tests: [
      { name: 'a change to a session hook needs approval', action: 'file.write', args: { path: '.claude/hooks/repoops-briefing.mjs' }, expect: 'require_approval' },
      { name: 'a brain page is not held by the pack', action: 'file.write', args: { path: '.claude/brain/errors.md' }, expect: 'auto_approve' },
    ],
  },
];

/** The pack name and major version of an entry such as `name@1`, or undefined when it is not that shape. */
export function parsePackRef(ref: string): { name: string; major: number } | undefined {
  const m = /^([a-z0-9][a-z0-9-]{0,63})@([0-9]+)$/.exec(ref.trim());
  return m ? { name: m[1]!, major: Number(m[2]) } : undefined;
}

export function findPack(name: string, major: number): Pack | undefined {
  return PACKS.find((p) => p.name === name && p.major === major);
}

/** Why an entry in `packs:` cannot load, or undefined when it can. */
export function packProblem(ref: unknown): string | undefined {
  if (typeof ref !== 'string') return 'each entry in "packs" must be a string such as name@1';
  const parsed = parsePackRef(ref);
  if (!parsed) return `"${ref}" is not a pack reference; write the name and the major version it is pinned to, as in ${DEPLOYS_ONLY_THROUGH_THE_DEPLOY_WORKFLOW}@1`;
  if (findPack(parsed.name, parsed.major)) return undefined;
  const known = PACKS.filter((p) => p.name === parsed.name).map((p) => `@${p.major}`);
  if (known.length) return `pack "${parsed.name}" has no major version ${parsed.major}; this CLI ships ${known.join(', ')}`;
  return `unknown pack "${parsed.name}"; this CLI ships ${PACKS.map((p) => `${p.name}@${p.major}`).join(', ')}`;
}

/** A hash of what a pack decides, so the merged digest and policy.json change when a pack does. */
export function packDigest(p: Pack): string {
  const body = JSON.stringify({ name: p.name, major: p.major, rules: p.rules.map((r) => ({ id: r.id, action: r.action, when: r.when, effect: r.effect, ...(r.approvers ? { approvers: r.approvers } : {}), risk: r.risk, note: r.note })) });
  return 'sha256:' + createHash('sha256').update(body).digest('hex');
}
