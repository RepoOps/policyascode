/**
 * The Claude Code PreToolUse hook. Claude Code sends one tool call as JSON on stdin; the shared
 * check in core.ts maps it to POLICY.md actions and decides, and this prints a hook decision.
 *
 * - A matching `deny` rule prints permissionDecision "deny".
 * - A matching `require_approval` rule prints permissionDecision "ask".
 * - A write to a file of the policy chain or to the settings that run agent hooks prints "ask"
 *   (built in).
 * - `auto_approve`, the policy's `default`, and tool calls no action maps to print nothing, so
 *   Claude Code's own permission settings decide. The hook never prints "allow".
 * - When POLICY.md is missing or has errors, or the input cannot be read, it prints "ask" with
 *   the reason, so a broken policy never lets a call through unseen and never locks the person
 *   out of fixing it.
 *
 * Cursor also runs the hooks in .claude/settings.json. When the input comes from Cursor (it
 * carries `cursor_version`, the camelCase event name or a Cursor tool name), the Cursor adapter
 * answers in Cursor's format instead.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { noticesFor } from '../migrate/index.js';
import { check, failed, gitRoot, parseInput, type HookInput, type HookOptions, type HookVerdict } from './core.js';
import { adviceOutput } from './advice.js';
import { answerJson, claimsHook } from './claims.js';
import { noteFor } from './lessons.js';
import { runCursorHook } from './cursor.js';
import { fromDroid, runDroidHook } from './droid.js';
import type { Refusal } from './report.js';

export * from './core.js';

export interface HookOutput {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse';
    /** Absent when the hook only adds a note from a lesson. */
    permissionDecision?: 'deny' | 'ask';
    permissionDecisionReason?: string;
    /** Notes from the repository's brain: lessons a person turned on that match this call. */
    additionalContext?: string;
  };
}

function toOutput(v: HookVerdict): HookOutput {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: v.effect, permissionDecisionReason: v.reason } };
}

/** Decide one tool call. Returns undefined when the hook has no decision and Claude Code's own settings apply. */
export function decide(input: HookInput, opts: HookOptions = {}): HookOutput | undefined {
  if (input.hook_event_name !== undefined && input.hook_event_name !== 'PreToolUse') return undefined;
  const v = check(input, opts);
  return v ? toOutput(v) : undefined;
}

/**
 * In bypassPermissions mode Claude Code runs a call the hook answers "ask" without asking
 * anyone (seen with Claude Code 2.1.321). No person can approve it there, so the hook denies it.
 */
export function forMode(out: HookOutput | undefined, mode: unknown): HookOutput | undefined {
  if (!out || mode !== 'bypassPermissions' || out.hookSpecificOutput.permissionDecision !== 'ask') return out;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `This needs a person's approval, and this session skips permission prompts (bypassPermissions), so policyascode denies it. ${out.hookSpecificOutput.permissionDecisionReason}`,
    },
  };
}

/** Input from Cursor, which runs the hooks in .claude/settings.json for its preToolUse event. */
function fromCursor(input: HookInput): boolean {
  const tool = String(input.tool_name ?? '');
  return typeof input.cursor_version === 'string' || input.hook_event_name === 'preToolUse' || tool === 'Shell' || tool.startsWith('MCP:');
}

/** What the hook prints, and the refusal to report when it denied a call by a POLICY.md rule. */
export interface HookRun {
  out: string;
  /** The exit code and stderr text, when the call came from Factory Droid and is denied. */
  code?: number;
  err?: string;
  refusal?: Refusal;
  /** A POLICY.md require_approval rule held the call ("ask"). The org bridge (approval.ts) files it in PromptCompute. */
  held?: Held;
}

/** One call a require_approval rule holds, with what the bridge needs to file it. */
export interface Held {
  rule: string;
  action: string;
  approvers: string[];
  toolName: string;
}

/** One note when a versioned section of the repo's POLICY.md is behind or ahead of what this package reads. Never throws. */
function sectionNote(root: string): string | undefined {
  try {
    const file = join(root, 'POLICY.md');
    if (!existsSync(file)) return undefined;
    const notices = noticesFor(readFileSync(file, 'utf8'));
    return notices.length ? `policyascode: ${notices.join(' ')}` : undefined;
  } catch {
    return undefined;
  }
}

/** Read the hook input, decide, and return what to print (an empty string for no decision). */
export function runHook(stdin: string, opts: HookOptions = {}): string {
  return runHookFull(stdin, opts).out;
}

/**
 * runHook, plus the refusal when the answer is "deny" and a POLICY.md rule decided it: a deny rule,
 * or a require_approval rule in a bypassPermissions session. Built-in protections and a broken
 * policy name no rule, so they give no refusal.
 */
export function runHookFull(stdin: string, opts: HookOptions = {}): HookRun {
  const input = parseInput(stdin);
  if (typeof input === 'string') return { out: JSON.stringify(toOutput({ effect: 'ask', reason: input })) };
  // Factory Droid names its tools differently, so a Claude Code hook entry that runs under Droid
  // (a plugin, or a copied entry) is answered by the Droid adapter, or the call would pass.
  if ((input.hook_event_name === undefined || input.hook_event_name === 'PreToolUse') && fromDroid(input)) return runDroidHook(stdin, opts);
  if (fromCursor(input)) return { out: runCursorHook(stdin, opts) };
  try {
    // wp-201 33.11: a person's own session. The advice is a message to the person; it never decides anything.
    // wp-201 group 25: the same event also carries the session claim and the briefing about other sessions. A claim blocks a prompt
    // only when a session.claim deny rule in POLICY.md says so; with none, the answer is advice and context only.
    if (input.hook_event_name === 'UserPromptSubmit' || input.hook_event_name === 'SessionStart') {
      const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
      const dir = opts.cwd ?? opts.projectDir ?? (cwd ? gitRoot(cwd) ?? cwd : undefined) ?? process.cwd();
      const advice = input.hook_event_name === 'UserPromptSubmit' ? adviceOutput(input, dir, opts.file) : '';
      const claim = claimsHook(input, dir, opts.file);
      if (!claim) return { out: advice };
      const c = JSON.parse(answerJson(claim)) as Record<string, unknown>;
      if (advice) Object.assign(c, JSON.parse(advice) as Record<string, unknown>);
      return { out: JSON.stringify(c) };
    }
    if (input.hook_event_name !== undefined && input.hook_event_name !== 'PreToolUse') return { out: '' };
    const v = check(input, opts);
    const decided = forMode(v ? toOutput(v) : undefined, input.permission_mode);
    // wp-201 21.13: lessons a person turned on that match this call go to the agent as a note. They
    // never change the answer.
    const inputCwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
    const root = opts.cwd ?? opts.projectDir ?? (inputCwd ? gitRoot(inputCwd) ?? inputCwd : undefined) ?? process.cwd();
    // wp-201 36.3: a section of POLICY.md that is behind what this package reads goes to the agent as a note too.
    const note = [noteFor(input, root, opts.caseInsensitive !== undefined ? { caseInsensitive: opts.caseInsensitive } : {}), sectionNote(root)].filter(Boolean).join('\n\n') || undefined;
    const out: HookOutput | undefined = note ? { hookSpecificOutput: { hookEventName: 'PreToolUse', ...(decided?.hookSpecificOutput ?? {}), additionalContext: note } } : decided;
    if (!out) return { out: '' };
    const denied = out.hookSpecificOutput.permissionDecision === 'deny';
    const refusal: Refusal | undefined =
      denied && v?.rule && v.action && v.digest
        ? {
            action: v.action,
            rule: v.rule,
            digest: v.digest,
            ...(typeof input.tool_use_id === 'string' ? { callId: input.tool_use_id } : {}),
            ...(typeof input.session_id === 'string' ? { sessionId: input.session_id } : {}),
          }
        : undefined;
    const held: Held | undefined =
      v?.effect === 'ask' && v.rule && v.action && out.hookSpecificOutput.permissionDecision === 'ask' && typeof input.tool_name === 'string'
        ? { rule: v.rule, action: v.action, approvers: v.approvers ?? [], toolName: input.tool_name }
        : undefined;
    return { out: JSON.stringify(out), ...(refusal ? { refusal } : {}), ...(held ? { held } : {}) };
  } catch (e) {
    return { out: JSON.stringify(forMode(toOutput(failed(e)), input.permission_mode)) };
  }
}
