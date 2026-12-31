import type { PlanTask } from '../plan/tasks.js';
import { guards, promptLines } from './guard.js';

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
}

export function workerPrompt(t: PlanTask, o: PromptOptions): string {
  return `You are a worker. Do exactly one task from this repository's plan, then stop.

Your task: ${t.ref}
Where it is written: ${t.file}, line ${t.line}
What it says: ${t.text}

You have ${o.budgetMinutes} minutes. You are in your own git worktree on branch ${o.branch}. Nobody else is working on this task.

Before you start:
1. Read AGENTS.md and CLAUDE.md in this repo if they exist, and follow them. They say how this repo wants pull requests, tests and prose.
2. Read openspec/NEXT.md if it exists, for what is done and what is waiting. Do not edit it: it is generated.

Do the work:
3. Do the task in this repo only. If it needs a change in another repo, or a step only a person can take, stop and say so; do not guess.
4. Run the repo's tests for what you changed, and fix what you broke.
5. Commit on ${o.branch}, push it, and open a pull request. Its title starts with the task, for example "${t.ref}: what it does". Do not open a draft.
6. In the same pull request, tick the task's line in ${t.file}: change "- [ ]" to "- [x]" and put the evidence in parentheses ("(Done ${o.date}: what changed, and the pull request)"). If the work is only partly done, do not tick it; add a dated note that says what is left.

Never do these:
- Never publish a package, deploy, change a switch or setting in production, run a migration, or touch a secret, key, token or credential.
- Never edit generated files: openspec/NEXT.md, openspec/next.json, any *-plan.html.
- Never force push, never push to main, never skip a hook, never change a pull request cap.
${promptLines(guards(o.policyFile ? { policyFile: o.policyFile } : {})).join('\n')}
- Never merge. Leave the pull request open with its checks running.

When you stop, your last message says one of: the pull request link and what it ticks; or why you stopped and what is left.
`;
}
