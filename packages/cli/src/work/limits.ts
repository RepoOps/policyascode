/**
 * The limits written into the package. A POLICY.md can lower or add to them and never raise or remove one, and the tuner (the
 * factory section's loop that adjusts settings from the factory record) can change none of them. They are code, not policy, so a
 * pull request on POLICY.md cannot loosen them; changing one is a change to this file and a release.
 *
 * PromptReports wp-201 30.11.
 */

/** The ceilings. A setting above one is an error in POLICY.md and is clamped when it is read. */
export const HARD_LIMITS = Object.freeze({
  /** Open pull requests per author in a repo. A worker is not started within one of it. */
  prCap: 6,
  /** Workers at once. */
  maxWorkers: 12,
  /** Minutes one worker gets. */
  budgetMinutes: Object.freeze({ min: 5, max: 240 }),
  /** Tasks started by one run. */
  maxBatch: 12,
  /** Workers one `work up` starts in all, counting each that takes the place of one that ended. */
  maxPoolStarts: 100,
  /** Fresh sessions a task may get after its first, whatever models.context says. */
  maxRestarts: 5,
  /** The range each load mark of `work.load` may take. The high marks have a ceiling, so a file cannot turn the hold off. */
  load: Object.freeze({
    cpuHigh: Object.freeze({ min: 30, max: 95 }),
    cpuLow: Object.freeze({ min: 10, max: 90 }),
    minFreeMb: Object.freeze({ min: 512, max: 65_536 }),
    startMsHigh: Object.freeze({ min: 200, max: 10_000 }),
    startMsLow: Object.freeze({ min: 100, max: 9_000 }),
    pauseAfterSeconds: Object.freeze({ min: 30, max: 900 }),
    resumeAfterSeconds: Object.freeze({ min: 30, max: 900 }),
  }),
});

/** What a worker never does, whatever POLICY.md says. The worker prompt and the tuner gate both read this list. */
export const BANNED_ACTIONS = Object.freeze([
  Object.freeze({ id: 'publish', text: 'publish a package', words: /\bpublish\w*\b/i }),
  Object.freeze({ id: 'deploy', text: 'deploy', words: /\bdeploy\w*\b/i }),
  Object.freeze({ id: 'switch', text: 'change a switch or setting in production', words: /\bswitch(?:es)?\b/i }),
  Object.freeze({ id: 'secrets', text: 'touch a secret, key, token or credential', words: /\b(?:secrets?|credentials?|tokens?|keys?)\b/i }),
  Object.freeze({ id: 'force-push', text: 'force push', words: /\bforce[ _-]?push\b/i }),
]);

/**
 * Settings the tuner may change, and only inside the ranges of the factory section. Everything not listed here is refused, and the
 * settings in PROTECTED below are refused with their own reason.
 */
export const TUNABLE = Object.freeze(['work.workers', 'work.budget_minutes', 'work.batch_size'] as const);
export type TunableSetting = (typeof TUNABLE)[number];

/** A setting the tuner can never change, with why. Matched against the dotted path of the setting. */
export const PROTECTED: readonly { id: string; pattern: RegExp; why: string }[] = Object.freeze([
  { id: 'pr-cap', pattern: /pr_?cap|pull_?requests?_?(?:cap|limit)|\bcap\b/i, why: 'the open pull request cap is a limit of the package' },
  { id: 'safe-task-rules', pattern: /(^|\.)(safe|risky)[_a-z]*\b|\bdone_when\b|\bsafe_task/i, why: 'the safe-task rules and the risky words are limits of the package' },
  { id: 'bans', pattern: /(^|\.)bans?\b|\ballow_(?:publish|deploy|switch|secret|force)|\b(?:publish|deploy|switch|secret|credential|token|force[_ -]?push)/i, why: 'publishing, deploying, switching, secrets and force pushes are banned for a worker' },
  { id: 'value-weights', pattern: /(^|\.)value\b|\bweights?\b/i, why: 'value weights are a person\'s call' },
  { id: 'launch-flags', pattern: /\blaunch/i, why: 'launch flags are a person\'s call' },
  { id: 'needed-by', pattern: /\bneeded[_ -]?by\b/i, why: 'needed-by dates are a person\'s call' },
  { id: 'working-hours', pattern: /\bworking[_ -]?hours\b/i, why: 'working hours are a person\'s call' },
  { id: 'cost-ceiling', pattern: /\bcost[_ -]?ceiling/i, why: 'the cost ceiling is a person\'s call' },
  { id: 'load-marks', pattern: /^work\.load\b/i, why: 'how loaded the machine may get is a person\'s call' },
  { id: 'allowed-repos', pattern: /^work\.repos\b/i, why: 'which repos a worker may touch is a person\'s call' },
  { id: 'factory-section', pattern: /^factory\b/i, why: 'the tuner does not change its own bounds, sources or mode' },
  { id: 'floor-model', pattern: /^models\.floor\b/i, why: 'the floor model for high risk classes is a person\'s call' },
  { id: 'model-ceilings', pattern: /^models\.ceilings\b/i, why: 'the cost ceilings per task and per day are a person\'s call' },
  { id: 'providers', pattern: /^models\.providers\b/i, why: 'which providers the organization allows is a person\'s call' },
  { id: 'context-limits', pattern: /^models\.(?:context|phases|learner|lean|adapters|prices)\b/i, why: 'the context limits, the phases, the learner\'s own bounds, the adapters and the prices are a person\'s call' },
]);

/** Why a setting is protected, or null when it is not. */
export function protectedReason(setting: string): { id: string; why: string } | null {
  for (const p of PROTECTED) if (p.pattern.test(setting)) return { id: p.id, why: p.why };
  return null;
}
