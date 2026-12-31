import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseClaudeOutput } from '../work/record.js';
import type { Adapter, AdapterFailure, PreflightInput } from './adapter.js';

/**
 * Factory Droid as a worker (PromptReports wp-201 44.54): `droid exec` with the prompt on standard input and one JSON result.
 *
 * - `--auto medium` is the lowest level at which Factory documents git commit, git push and `gh pr create`
 *   (https://docs.factory.com/autonomy-and-safety/auto-run.md). Never `--skip-permissions-unsafe`.
 * - `droid exec` runs the project's hooks without asking for folder trust (https://docs.factory.com/droid-exec/overview.md), so the
 *   hook `build --target droid` writes holds the worker. The preflight refuses a start that would run without it.
 * - The result has tokens and Factory credits, by model, and what its subagents used. It has no dollar figure.
 */

export const DROID_ID = 'droid';
export const DROID_VENDOR = 'factory';

/** The provider of a model by its Droid id, or null when the id does not say (a custom: model, an open weights model). */
export function droidProviderOf(model: string): string | null {
  if (/^(claude-|anthropic-latest-)/i.test(model)) return 'anthropic';
  if (/^(gpt-|openai-latest-)/i.test(model)) return 'openai';
  if (/^gemini-/i.test(model)) return 'google';
  return null;
}

/** What the run said about its own failure: every line that is not the JSON result, and the result's text when it is an error. */
function failureText(output: string): { text: string; isError: boolean } {
  let isError = false;
  const parts: string[] = [];
  for (const line of output.split('\n')) {
    try {
      const v = JSON.parse(line.trim()) as { type?: unknown; is_error?: unknown; result?: unknown };
      if (v && typeof v === 'object' && v.type === 'result') {
        if (v.is_error === true) {
          isError = true;
          if (typeof v.result === 'string') parts.push(v.result);
        }
        continue;
      }
    } catch {
      /* not JSON */
    }
    parts.push(line);
  }
  return { text: parts.join('\n'), isError };
}

/**
 * Why a Droid run failed, in plain words, or null when it did not fail or the reason is not one we know. `blocksAll` means the next
 * worker would fail the same way, so no further one starts. The text for an account with no plan is not documented by Factory; it is
 * matched on the HTTP status 402 it sends and the words around it.
 */
export function droidFailure(output: string, code: number | null): AdapterFailure | null {
  const { text, isError } = failureText(output);
  if (code === 0 && !isError) return null;
  if (/authentication failed|please log in|FACTORY_API_KEY/i.test(text)) {
    return { blocksAll: true, message: 'Droid cannot run: it is not signed in. Set FACTORY_API_KEY, or run "droid" once and sign in.' };
  }
  if (/payment required|(?:^|error|status|code)\W{0,4}402\b|\b402\W{0,4}(?:payment|error|status)|no (?:active )?(?:plan|subscription)|(?:requires?|need) an? (?:paid |active )?(?:plan|subscription)|insufficient (?:credits|balance)|out of (?:factory )?credits/im.test(text)) {
    return { blocksAll: true, message: 'Droid cannot run: this account has no plan or model key for the request. Droid\'s Free plan runs on your own model key (customModels in ~/.factory/settings.json), and a paid plan includes models. Set one up, then try again.' };
  }
  if (/rate limit|usage limit|too many requests/i.test(text)) {
    return { blocksAll: true, message: 'Droid cannot run: a rate or usage limit of the account was reached. Try again when it resets.' };
  }
  if (/autonomy level|--auto (?:low|medium|high)|--skip-permissions-unsafe|insufficient permission/i.test(text)) {
    return { blocksAll: false, message: 'Droid stopped at an action above its autonomy level (--auto medium). What it changed before that is in the worktree.' };
  }
  return null;
}

const readIf = (file: string): string => {
  try {
    return existsSync(file) ? readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
};

/** Why a Droid worker must not start in `dir`, or null: it would run without the project's hooks, or without the policy's hook. */
export function droidPreflight(i: PreflightInput): string | null {
  const env = i.env ?? process.env;
  const home = i.home ?? homedir();
  const project = ['hooks.json', 'settings.json', 'settings.local.json'].map((f) => join(i.dir, '.factory', f));
  const user = ['hooks.json', 'settings.json'].map((f) => join(home, '.factory', f));
  const off = [...project, ...user].find((f) => /"hooksDisabled"\s*:\s*true/.test(readIf(f)));
  if (off) return `${off} sets hooksDisabled: true, so Droid would run no hooks. Remove it.`;
  const hooked = [...project, ...user].some((f) => /\bhook\s+droid\b/.test(readIf(f)));
  if (existsSync(join(i.dir, i.policyFile)) && !hooked) {
    return `${i.policyFile} is in the repo and no Droid hook is, so nothing would hold the worker to it. Run "policyascode build --target droid", commit what it writes and push it.`;
  }
  if (/^(1|true)$/i.test(env.FACTORY_REQUIRE_FOLDER_TRUST ?? '') && project.some((f) => readIf(f).includes('"hooks"') || readIf(f).includes('PreToolUse'))) {
    return 'FACTORY_REQUIRE_FOLDER_TRUST is set, so Droid would skip the hooks of a new worktree. Unset it for the workers.';
  }
  return null;
}

/**
 * Block rules for one run, in a settings file outside the worktree (`--settings`, https://docs.factory.com/autonomy-and-safety/permission-rules.md).
 * A block has no approval path, and Droid applies it to each command of a chained line.
 */
export function droidBanArgs(dir: string, commands: readonly (readonly string[])[]): string[] {
  const rules = commands.map((c) => ({
    id: `policyascode-worker/${c.join('-')}`,
    decision: 'block',
    reason: 'A worker never creates a repository or changes where the work is pushed.',
    match: { prefix: [...c] },
    tests: { match: [`${c.join(' ')} x`], noMatch: ['git status'] },
  }));
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'droid-worker.settings.json');
  writeFileSync(file, `${JSON.stringify({ permissionRules: { version: 1, rules } }, null, 2)}\n`);
  return ['--settings', file];
}

export function droidAdapter(command = 'droid'): Adapter {
  return {
    id: DROID_ID,
    vendor: DROID_VENDOR,
    command,
    args: ['exec', '--output-format', 'json', '--auto', 'medium'],
    modelFlag: '--model',
    effortFlag: '--reasoning-effort',
    budgetFlag: null,
    builtin: true,
    streamArgs: null,
    needsProbe: true,
    reportsModel: false,
    reportsDollars: false,
    providerFor: droidProviderOf,
    failure: droidFailure,
    preflight: droidPreflight,
    banArgs: droidBanArgs,
    parse: parseClaudeOutput,
  };
}
