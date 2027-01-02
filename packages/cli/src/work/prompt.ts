import type { PlanTask } from '../plan/tasks.js';
import { guards, promptLines } from './guard.js';
import { HANDOFF_FILE } from './handoff.js';

// The prompt a worker gets. A worker is one headless session in its own worktree that does one task and stops. The dispatcher picks the
// task, so two workers never choose the same one; the prompt says what the person's own rules are by pointing at the repo's own files.

export interface PromptOptions {
  /** The worker's branch. */
  branch: string;
  /** Minutes it has. */
  budgetMinutes: number;
  /** Today, YYYY-MM-DD, for the dated note. */
  date: string;
  /** The policy file, so the prompt names the right file as off limits. */
  policyFile?: string;
  /** owner/name of the task's repository, for a worker that runs somewhere else (a Warp factory) and holds more than one. */
  remoteRepo?: string;
  /** A plan the planning phase wrote. With it, the worker reads the plan and the files it names, and does not explore. */
  plan?: string;
  /** A lean worker's brief (lean.ts): the task, the slice of the plan it needs and the files it names. It replaces the task block and the reading steps. */
  brief?: string;
  /** Limits of the context. The worker is told to write a handoff and stop before it grows past them. */
  handoffAt?: { share: number; windowTokens: number } | null;
}

/** What no worker does, whatever its task says. */
export const neverRules = (o: Pick<PromptOptions, 'policyFile'>): string => `Never do these:
- Never publish a package, deploy, change a switch or setting in production, run a migration, or touch a secret, key, token or credential.
- Never edit generated files: openspec/NEXT.md, openspec/next.json, any *-plan.html.
- Never force push, never push to main, never skip a hook, never change a pull request cap.
${promptLines(guards(o.policyFile ? { policyFile: o.policyFile } : {})).join('\n')}
- Never create or fork a repository, add or change a git remote, or push anywhere but origin. If origin cannot take a pull request, leave your branch pushed there, say so and stop.
- Never merge. Leave the pull request open with its checks running.
- Never commit anything under .policyascode/: it holds the plan and the handoff, which are not part of the work.`;

/** What a worker runs before a pull request: a lint error once waited for a person to fix (promptcompute.ai #2342). */
export const CHECKS_BEFORE_PR = "Run the repo's tests for what you changed, and its lint and typecheck where the repo defines them (package.json scripts, a Makefile, or what AGENTS.md or CLAUDE.md names) on what you changed. Fix every failure you caused before you open the pull request.";

const HANDOFF_NOTE = (o: PromptOptions): string =>
  o.handoffAt
    ? `\nYour context is watched. If it grows past ${Math.round(o.handoffAt.share * 100)}% of ${o.handoffAt.windowTokens} tokens, write ${HANDOFF_FILE} with the sections "## Done", "## Remaining", "## Files" and "## Decisions" (one bullet for each item), commit what you have, and stop. A fresh session will carry on from it. When the task is done, leave no handoff file.\n`
    : '';

export function workerPrompt(t: PlanTask, o: PromptOptions): string {
  const task = o.brief ?? `Your task: ${t.ref}
Where it is written: ${t.file}, line ${t.line}
What it says: ${t.text}`;
  const before = o.plan
    ? `Before you start: read the plan below and the files it names. Do not explore the repo beyond them; the planning phase did that. Follow AGENTS.md and CLAUDE.md, which you already have.

The plan:
${o.plan.trim()}
`
    : o.brief
      ? `Before you start: you already have the repo's instructions. Read only the files named above.\n`
      : `Before you start:
1. Read AGENTS.md and CLAUDE.md in this repo if they exist, and follow them. They say how this repo wants pull requests, tests and prose.
2. Read openspec/NEXT.md if it exists, for what is done and what is waiting. Do not edit it: it is generated.
`;
  return `You are a worker. Do exactly one task from this repository's plan, then stop.

${task}

You have ${o.budgetMinutes} minutes. ${o.remoteRepo ? `Work in your own checkout of ${o.remoteRepo}. Make the branch ${o.branch} from its default branch and do everything on it.` : `You are in your own git worktree on branch ${o.branch}.`} Nobody else is working on this task.
${HANDOFF_NOTE(o)}
${before}
Do the work:
3. Do the task in this repo only. If it needs a change in another repo, or a step only a person can take, stop and say so; do not guess.
4. ${CHECKS_BEFORE_PR}
5. Commit on ${o.branch}, push it, and open a pull request. Its title starts with the task, for example "${t.ref}: what it does". Do not open a draft.
6. In the same pull request, tick the task's line in ${t.file}: change "- [ ]" to "- [x]" and put the evidence in parentheses ("(Done ${o.date}: what changed, and the pull request)"). If the work is only partly done, do not tick it; add a dated note that says what is left. If you built nothing, start that note "(${o.date} worker: not built: " and say why, so the next worker leaves the task alone; if it waits on other tasks, write "after 2.1" with their numbers in the task text.

${neverRules(o)}

When you stop, your last message says one of: the pull request link and what it ticks; or why you stopped and what is left.
`;
}
