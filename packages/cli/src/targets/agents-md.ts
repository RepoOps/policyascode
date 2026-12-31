/** The managed block of AGENTS.md, which the codex and droid targets share. */
import type { MergedPolicy, MergedRule } from '../types.js';
import { BEGIN, END, renderBody, stripBlock, type TargetContext } from './common.js';

export const AGENTS_FILE = 'AGENTS.md';
export const DROID_HOOKS = '.factory/hooks.json';

/** Where the block records the hook entry the codex target wrote. */
export const CODEX_RECORD_RE = /<!-- policyascode:codex-hooks (\{.*?\}) -->/;

/** Marks a block the droid target wrote without Codex in the build. */
export const DROID_ONLY_MARK = '<!-- policyascode:droid-only -->';

/** True when .factory/hooks.json already runs a `hook droid` command. */
export function hasDroidHook(ctx: TargetContext): boolean {
  return /\bhook\s+droid\b/.test(ctx.read(DROID_HOOKS) ?? '');
}

/** True when the file is nothing but a block the droid target wrote on its own. */
export function isDroidOnlyFile(text: string | undefined): boolean {
  if (!text) return false;
  return text.includes(BEGIN) && text.includes(END) && text.includes(DROID_ONLY_MARK) && stripBlock(text).trim() === '';
}

export interface AgentsHooks {
  /** Ids of the rules the Codex hook decides; empty when there is none. */
  codex: Set<string>;
  /** Ids of the rules the Droid hook decides; empty when Droid is not one of the tools. */
  droid: Set<string>;
}

const DROID_NOTE = [
  'Factory Droid: the policyascode hook in .factory/hooks.json checks a tool call before Droid runs it, and denies what a deny or approval rule holds. Droid does not prompt for a hook, so a call that needs approval is refused and names the approvers.',
  'A rule with no "Enforced by" note is advice in Droid. A person can turn project hooks off in a settings file, and then the hook enforces nothing. A note in another file about .claude/settings.json does not apply to Droid. This setup has not been run in a live Droid session yet.',
].join(' ');

export function agentsBody(policy: MergedPolicy, hooks: AgentsHooks): string {
  const enforcedBy = (r: MergedRule) => {
    const codex = hooks.codex.has(r.id);
    const droid = hooks.droid.has(r.id);
    const asks = r.effect === 'require_approval';
    if (codex && droid) return `the policyascode PreToolUse hook in .codex/hooks.json (Codex) and ${DROID_HOOKS} (Factory Droid)${asks ? ' (neither can ask, so each denies the call and names the approvers)' : ''}`;
    if (codex) return `the policyascode PreToolUse hook in .codex/hooks.json${asks ? ' (Codex hooks cannot ask, so it denies the call and names the approvers)' : ''}`;
    if (droid) return `the policyascode PreToolUse hook in ${DROID_HOOKS}${asks ? ' (it cannot ask, so it denies the call and names the approvers)' : ''}`;
    return undefined;
  };
  const body = renderBody(policy, { skipImportedFrom: (f) => f === AGENTS_FILE, enforcedBy });
  if (hooks.droid.size === 0) return body;
  // After the header line, before the rules.
  const at = body.indexOf('\n\n');
  return `${body.slice(0, at)}\n\n${DROID_NOTE}${body.slice(at)}`;
}
