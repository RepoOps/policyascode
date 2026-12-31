/**
 * Factory Droid. Writes the PreToolUse hook to .factory/hooks.json, Droid permission rules to
 * .factory/settings.json and the policy as text to AGENTS.md.
 *
 * - Hooks: https://docs.factory.com/harness/hooks.md
 * - Permission rules: https://docs.factory.com/autonomy-and-safety/permission-rules.md
 * - AGENTS.md: https://docs.factory.com/harness/agents-md.md
 */
import type { MergedPolicy } from '../../types.js';
import { VERSION } from '../../version.js';
import { AGENTS_FILE, CODEX_RECORD_RE, DROID_HOOKS, DROID_ONLY_MARK, agentsBody } from '../agents-md.js';
import { codexHookRules } from '../codex/index.js';
import { GENERATED_LINE, TargetError, upsertBlock, type OutputFile, type Target, type TargetContext } from '../common.js';
import { JsonDoc, NPX_VERSION, handlerLine, isAllMatcher, parseObject, pickInstall, recordedHooks, type HookHandler } from '../hook-files.js';
import { DROID_RULE_PREFIX, droidHookRules, droidPermissions, type DroidPermissionRule } from './rules.js';

export { DROID_HOOKS };
export { droidHookRules, droidPermissions } from './rules.js';

export const DROID_SETTINGS = '.factory/settings.json';
export const DROID_LOCAL_SETTINGS = '.factory/settings.local.json';
const DROID_LEGACY_HOOKS = '.factory/hooks/hooks.json';
export const DROID_STATE = '.policyascode/droid.json';
/** The permission rules alone, in the shape `droid rules check --file` reads. */
export const DROID_RULES_FILE = '.policyascode/droid-rules.json';
/** Seconds Droid waits for the hook. */
export const DROID_HOOK_TIMEOUT = 60;

// Each form runs the same under cmd.exe (Windows) and /bin/sh, because the file is committed and
// shared: no variables, no quotes and no shell operators.
const FORMS: RegExp[] = [new RegExp(`^npx -y --prefer-offline policyascode@${NPX_VERSION} hook droid$`), /^npx --no -- policyascode hook droid$/, /^policyascode hook droid$/];

/** True when a hook command is one build writes for Droid, any version, or a recorded custom one. */
export function isOurDroidHook(line: string, custom: Array<string | undefined> = []): boolean {
  return FORMS.some((re) => re.test(line)) || (/\bhook\s+droid$/.test(line) && custom.includes(line));
}

interface Group {
  matcher?: unknown;
  commandRegex?: unknown;
  hooks?: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function readObject(ctx: TargetContext, file: string): Record<string, unknown> | undefined {
  const text = ctx.read(file);
  return text === undefined || text.trim() === '' ? undefined : parseObject(text, file);
}

/** The handler build writes, and what to tell the person about it. */
export function droidHandler(ctx: TargetContext, existing: string | undefined): { handler: HookHandler; notes: string[] } {
  const override = ctx.hookCommands?.droid?.trim();
  const install = override ? { kind: 'override' as const, notes: [] } : pickInstall(ctx, 'Droid', existing === undefined ? undefined : existing === 'policyascode hook droid');
  const command = override
    ? override
    : install.kind === 'local'
      ? 'npx --no -- policyascode hook droid'
      : install.kind === 'global'
        ? 'policyascode hook droid'
        : `npx -y --prefer-offline policyascode@${VERSION} hook droid`;
  const notes = [...install.notes];
  const failOpen = ctx.hookFailOpen === true;
  if (failOpen) notes.push('The hook entry has no "onFailure": "block" (--hook-fail-open): if it cannot run, Droid runs the tool call unchecked.');
  return { handler: { type: 'command', command, timeout: DROID_HOOK_TIMEOUT, ...(failOpen ? {} : { onFailure: 'block' }) }, notes };
}

/** The events that carry the briefing (hook/droid-brief.ts). Their entries never block a session when they fail. */
export const DROID_BRIEF_EVENTS = ['SessionStart', 'UserPromptSubmit'];

/** .factory/hooks.json with our handler in a group that matches every tool. */
function hooksFile(ctx: TargetContext, wanted: boolean, custom: Array<string | undefined>): { text?: string; line?: string; notes: string[] } {
  const text = ctx.read(DROID_HOOKS);
  if (text === undefined && !wanted) return { notes: [] };
  const current = readObject(ctx, DROID_HOOKS);
  if (current?.PreToolUse !== undefined && !Array.isArray(current.PreToolUse)) {
    throw new TargetError(`${DROID_HOOKS} has a "PreToolUse" value that is not a list; fix it and run build again`);
  }
  const groups = (current?.PreToolUse ?? []) as Group[];
  const ours = (h: unknown): h is HookHandler => isObject(h) && isOurDroidHook(handlerLine(h) ?? '', custom);
  const existing = groups.flatMap((g) => (Array.isArray(g?.hooks) ? (g.hooks as unknown[]) : [])).find(ours);
  const notes: string[] = [];

  if (wanted && current?.PreToolUse === undefined) {
    // hooks.json replaces the same event of settings.json, and its presence hides the legacy file.
    const settings = readObject(ctx, DROID_SETTINGS);
    const inSettings = isObject(settings?.hooks) ? settings.hooks.PreToolUse : undefined;
    if (Array.isArray(inSettings) && inSettings.length) {
      throw new TargetError(`${DROID_SETTINGS} has PreToolUse hooks, and Droid ignores them once ${DROID_HOOKS} has a PreToolUse list. Move them to ${DROID_HOOKS}, then run build again`);
    }
    if (text === undefined && ctx.read(DROID_LEGACY_HOOKS) !== undefined) {
      throw new TargetError(`Droid reads ${DROID_LEGACY_HOOKS} only while ${DROID_HOOKS} is absent. Move its hooks to ${DROID_HOOKS}, then run build again`);
    }
  }

  const want = wanted ? droidHandler(ctx, existing ? handlerLine(existing) : undefined) : undefined;
  if (want) notes.push(...want.notes);
  // Keep the first group that matches every tool and already holds our handler; take it out elsewhere.
  let kept = false;
  const next: unknown[] = [];
  for (const g of groups) {
    const list = Array.isArray(g?.hooks) ? (g.hooks as unknown[]) : undefined;
    if (!list || !list.some(ours)) {
      next.push(g);
      continue;
    }
    const all = isAllMatcher(g.matcher) && !g.commandRegex;
    const hooks = list.flatMap((h) => {
      if (!ours(h)) return [h];
      if (kept || !all || !want) return [];
      kept = true;
      const rest: Record<string, unknown> = { ...h };
      delete rest.onFailure;
      return [{ ...rest, command: want.handler.command, timeout: rest.timeout ?? DROID_HOOK_TIMEOUT, ...(want.handler.onFailure ? { onFailure: 'block' } : {}) }];
    });
    if (hooks.length) next.push({ ...g, hooks });
  }
  if (want && !kept) next.push({ matcher: '*', hooks: [want.handler] });

  const line = want ? handlerLine(want.handler) : undefined;
  const out = (t: string) => ({ text: t, ...(line ? { line } : {}), notes });
  const brief = briefGroups(ctx, current, want && ctx.exists('openspec/changes') ? { type: 'command', command: want.handler.command, timeout: DROID_HOOK_TIMEOUT } : undefined, ours, notes);
  if (!current) return next.length ? out(JSON.stringify({ PreToolUse: next, ...brief }, null, 2) + '\n') : { notes };
  const changed = Object.entries(brief).filter(([event, value]) => JSON.stringify(current[event]) !== JSON.stringify(value));
  if (JSON.stringify(groups) === JSON.stringify(next) && !changed.length) return out(text!);
  const doc = new JsonDoc(text!, DROID_HOOKS);
  if (JSON.stringify(groups) !== JSON.stringify(next)) doc.set(['PreToolUse'], next.length ? next : undefined);
  for (const [event, value] of changed) doc.set([event], value);
  return out(doc.text);
}

/**
 * The briefing entries by event: ours replaced by `handler`, or taken out when there is none. An event that settings.json
 * or the legacy file already holds is left alone, because hooks.json would take its place.
 */
function briefGroups(ctx: TargetContext, current: Record<string, unknown> | undefined, handler: HookHandler | undefined, ours: (h: unknown) => boolean, notes: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const settings = readObject(ctx, DROID_SETTINGS);
  const legacy = ctx.exists(DROID_HOOKS) ? undefined : readObject(ctx, DROID_LEGACY_HOOKS);
  for (const event of DROID_BRIEF_EVENTS) {
    const have = current?.[event];
    if (have !== undefined && !Array.isArray(have)) continue;
    const elsewhere = have === undefined && (Boolean(isObject(settings?.hooks) && settings.hooks[event]) || legacy?.[event] !== undefined);
    const kept = ((have ?? []) as Group[]).flatMap((g) => {
      const list = Array.isArray(g?.hooks) ? (g.hooks as unknown[]) : undefined;
      if (!list || !list.some(ours)) return [g];
      const hooks = list.filter((h) => !ours(h));
      return hooks.length ? [{ ...g, hooks }] : [];
    });
    if (handler && elsewhere) notes.push(`${DROID_SETTINGS} or ${DROID_LEGACY_HOOKS} has ${event} hooks, so the briefing is not added for that event.`);
    else if (handler) kept.push({ hooks: [handler] });
    if (kept.length) out[event] = kept;
    else if (have !== undefined) out[event] = undefined;
  }
  return out;
}

/** .factory/settings.json with our permission rules in place of the ones it had from us. */
function settingsFile(ctx: TargetContext, ours: DroidPermissionRule[]): { text?: string; notes: string[] } {
  const text = ctx.read(DROID_SETTINGS);
  const current = readObject(ctx, DROID_SETTINGS);
  const block = current?.permissionRules;
  if (block !== undefined && (!isObject(block) || block.version !== 1 || !Array.isArray(block.rules))) {
    throw new TargetError(`${DROID_SETTINGS} has a "permissionRules" value that is not { "version": 1, "rules": [...] }; fix it and run build again`);
  }
  const have = (block?.rules ?? []) as unknown[];
  const theirs = have.filter((r) => !(isObject(r) && typeof r.id === 'string' && r.id.startsWith(DROID_RULE_PREFIX)));
  const next = [...theirs, ...ours];
  const notes: string[] = [];
  if (ours.length && (current?.commandBlocklist !== undefined || current?.commandDenylist !== undefined)) {
    notes.push(`${DROID_SETTINGS} also has commandBlocklist or commandDenylist. Droid lets a permission rule replace a matching entry of the same file, so check them with "droid rules check".`);
  }
  if (JSON.stringify(have) === JSON.stringify(next)) return { ...(text === undefined ? {} : { text }), notes };
  if (!current) return { text: JSON.stringify({ permissionRules: { version: 1, rules: next } }, null, 2) + '\n', notes };
  const doc = new JsonDoc(text!, DROID_SETTINGS);
  if (!next.length) doc.set(['permissionRules'], undefined);
  else if (block) doc.set(['permissionRules', 'rules'], next);
  else doc.set(['permissionRules'], { version: 1, rules: next });
  return { text: doc.text, notes };
}

function compile(policy: MergedPolicy, ctx: TargetContext): OutputFile[] {
  const hooked = new Set(droidHookRules(policy));
  const custom = [ctx.hookCommands?.droid?.trim(), ...recordedHooks(undefined, ctx.read(DROID_STATE))];
  const hooks = hooksFile(ctx, hooked.size > 0, custom);
  const permissions = droidPermissions(policy);
  const settings = settingsFile(ctx, permissions.rules);

  const notes = [...hooks.notes, ...settings.notes];
  if (hooked.size) {
    notes.push('Droid: a hook cannot prompt, so require_approval rules deny and name the approvers. Droid runs project hooks only in a trusted folder, except "droid exec", which does not ask. Tested in a live Droid on Windows on 2026-12-31. With droid exec (1.44.1) the permission rule and the hook both refused a force push, a Task subagent was refused too, a require_approval rm -rf was denied, and an allowed file write worked. In an interactive session the permission rule blocked a force push, the hook denied rm -rf with no approval prompt first, and an allowed file write worked. MCP tools and other platforms are still untested.');
  }
  for (const f of [DROID_HOOKS, DROID_SETTINGS, DROID_LOCAL_SETTINGS]) {
    if (/"hooksDisabled"\s*:\s*true/.test(ctx.read(f) ?? '')) notes.push(`${f} sets hooksDisabled: true, so Droid does not run the hook. Remove it.`);
  }
  if (permissions.skipped.length) notes.push(`Not written as Droid permission rules (the hook still decides those it can): ${permissions.skipped.map((s) => `${s.id} (${s.why})`).join('; ')}.`);
  if (permissions.untested.length) notes.push(`No POLICY.md test names a command for ${permissions.untested.join(', ')}, so their permission rule tests are the prefix itself.`);

  const files: OutputFile[] = [];
  // Built together with codex, that target writes AGENTS.md and says what holds in both.
  if (!ctx.targets?.includes('codex')) {
    const agentsMd = ctx.read(AGENTS_FILE);
    const record = agentsMd ? CODEX_RECORD_RE.exec(agentsMd)?.[0] : undefined;
    const codex = /\bhook\s+codex\b/.test(ctx.read('.codex/hooks.json') ?? '') ? new Set(codexHookRules(policy)) : new Set<string>();
    files.push({ path: AGENTS_FILE, content: upsertBlock(agentsMd, `${agentsBody(policy, { codex, droid: hooked })}\n\n${record ?? DROID_ONLY_MARK}`) });
  }
  if (hooks.text !== undefined) files.push({ path: DROID_HOOKS, content: hooks.text, ...(notes.length ? { notes } : {}) });
  if (settings.text !== undefined) files.push({ path: DROID_SETTINGS, content: settings.text });
  if (permissions.rules.length) files.push({ path: DROID_RULES_FILE, content: JSON.stringify({ version: 1, rules: permissions.rules }, null, 2) + '\n' });
  if (hooks.line !== undefined) {
    files.push({ path: DROID_STATE, content: JSON.stringify({ note: `${GENERATED_LINE} The hook entry policyascode added to ${DROID_HOOKS}, so the next build can replace it. Do not edit.`, hook: hooks.line }, null, 2) + '\n', internal: true });
  }
  return files;
}

/** What Droid does with this policy, in plain lines for init, setup and scan. */
export function droidEnforces(policy: MergedPolicy): string[] {
  const hooked = droidHookRules(policy);
  const permissions = droidPermissions(policy).rules;
  const advice = policy.rules.filter((r) => !hooked.includes(r.id)).map((r) => r.id);
  return [
    `Factory Droid: the hook decides ${hooked.length} rule${hooked.length === 1 ? '' : 's'}${hooked.length ? ` (${hooked.join(', ')})` : ''}. It denies a require_approval call, since a Droid hook cannot ask.`,
    `  ${permissions.length} Droid permission rule${permissions.length === 1 ? '' : 's'} for shell command prefixes.`,
    `  Advice only, through AGENTS.md: ${advice.length ? advice.join(', ') : 'no rule'}. The prose of POLICY.md is advice too.`,
  ];
}

export const droid: Target = {
  name: 'droid',
  detect: (ctx) => ctx.exists('.factory'),
  compile,
  enforces: (policy) => droidHookRules(policy),
  advises: (policy) => {
    const hooked = new Set(droidHookRules(policy));
    return policy.rules.filter((r) => !hooked.has(r.id)).map((r) => r.id);
  },
};
