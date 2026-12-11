import type { MergedPolicy, MergedRule } from '../../types.js';
import { claudePermissions } from '../permissions.js';
import { GENERATED_LINE, TargetError, renderBody, upsertBlock, type OutputFile, type Target, type TargetContext } from '../common.js';

export const CLAUDE_MD = 'CLAUDE.md';
export const SETTINGS = '.claude/settings.json';
export const STATE = '.policyascode/claude-code.json';

interface State {
  note?: string;
  deny: string[];
  ask: string[];
}

export function permissionsFor(policy: MergedPolicy): { deny: string[]; ask: string[]; byRule: Map<string, string[]> } {
  const deny: string[] = [];
  const ask: string[] = [];
  const byRule = new Map<string, string[]>();
  for (const r of policy.rules) {
    const m = claudePermissions(r);
    if (!m) continue;
    byRule.set(r.id, m.entries);
    const list = m.list === 'deny' ? deny : ask;
    for (const e of m.entries) if (!list.includes(e)) list.push(e);
  }
  // An entry in deny wins over the same entry in ask.
  return { deny, ask: ask.filter((e) => !deny.includes(e)), byRule };
}

function compile(policy: MergedPolicy, ctx: TargetContext): OutputFile[] {
  const { deny, ask, byRule } = permissionsFor(policy);
  const enforcedBy = (r: MergedRule) => (byRule.has(r.id) ? `${SETTINGS} (${byRule.get(r.id)!.join(', ')})` : undefined);
  const body = renderBody(policy, { skipImportedFrom: (f) => f === CLAUDE_MD, enforcedBy });
  const files: OutputFile[] = [{ path: CLAUDE_MD, content: upsertBlock(ctx.read(CLAUDE_MD), body) }];

  const stateText = ctx.read(STATE);
  let previous: State = { deny: [], ask: [] };
  if (stateText) {
    try {
      const s = JSON.parse(stateText) as Partial<State>;
      previous = { deny: Array.isArray(s.deny) ? s.deny : [], ask: Array.isArray(s.ask) ? s.ask : [] };
    } catch {
      // A broken state file only means old entries are not cleaned up.
    }
  }

  const settingsText = ctx.read(SETTINGS);
  if (settingsText === undefined && deny.length === 0 && ask.length === 0) return files;

  let settings: Record<string, unknown> = {};
  let indent = 2;
  if (settingsText !== undefined && settingsText.trim() !== '') {
    try {
      settings = JSON.parse(settingsText) as Record<string, unknown>;
    } catch (e) {
      throw new TargetError(`${SETTINGS} is not valid JSON (${(e as Error).message}); fix it and run build again`);
    }
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new TargetError(`${SETTINGS} must hold a JSON object`);
    }
    const m = /\n([ \t]+)"/.exec(settingsText);
    if (m) indent = m[1]!.includes('\t') ? 1 : m[1]!.length;
  }

  const perms = (settings.permissions && typeof settings.permissions === 'object' ? { ...(settings.permissions as Record<string, unknown>) } : {}) as Record<string, unknown>;
  const update = (key: 'deny' | 'ask', wanted: string[], prior: string[]) => {
    const current = Array.isArray(perms[key]) ? (perms[key] as unknown[]) : undefined;
    const kept = (current ?? []).filter((e) => typeof e !== 'string' || !prior.includes(e));
    const next = [...kept];
    for (const e of wanted) if (!next.includes(e)) next.push(e);
    if (next.length === 0 && current !== undefined && current.every((e) => typeof e === 'string' && prior.includes(e))) {
      delete perms[key];
    } else if (next.length > 0 || current !== undefined) {
      perms[key] = next;
    }
  };
  update('deny', deny, previous.deny);
  update('ask', ask, previous.ask);

  const next = { ...settings };
  if (Object.keys(perms).length > 0) next.permissions = perms;
  else delete next.permissions;
  const eol = settingsText?.includes('\r\n') ? '\r\n' : '\n';
  const content = (JSON.stringify(next, null, indent === 1 ? '\t' : indent) + '\n').replace(/\n/g, eol);
  files.push({ path: SETTINGS, content: settingsText !== undefined && sameJson(settingsText, next) ? settingsText : content });

  const state: State = { note: `${GENERATED_LINE} Permission entries policyascode added to .claude/settings.json, so the next build can replace them. Do not edit.`, deny, ask };
  files.push({ path: STATE, content: JSON.stringify(state, null, 2) + '\n', internal: true });
  return files;
}

function sameJson(text: string, value: unknown): boolean {
  try {
    return JSON.stringify(JSON.parse(text)) === JSON.stringify(value);
  } catch {
    return false;
  }
}

export const claudeCode: Target = {
  name: 'claude-code',
  detect: (ctx) => ctx.exists(CLAUDE_MD) || ctx.exists('.claude'),
  compile,
  enforces: (policy) => policy.rules.filter((r) => claudePermissions(r) !== undefined).map((r) => r.id),
  advises: (policy) => policy.rules.filter((r) => claudePermissions(r) === undefined).map((r) => r.id),
};
