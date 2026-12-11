import { applyEdits, findNodeAtLocation, modify, parseTree, type Edit, type Node } from 'jsonc-parser';
import { hookChecks } from '../../hook/actions.js';
import type { MergedPolicy, MergedRule } from '../../types.js';
import { VERSION } from '../../version.js';
import { claudePermissions } from '../permissions.js';
import { GENERATED_LINE, TargetError, renderBody, upsertBlock, type OutputFile, type Target, type TargetContext } from '../common.js';

export const CLAUDE_MD = 'CLAUDE.md';
export const SETTINGS = '.claude/settings.json';
export const STATE = '.policyascode/claude-code.json';

interface State {
  note?: string;
  deny: string[];
  ask: string[];
  /** The command and args of the PreToolUse hook entry this target added, as one line. */
  hook?: string;
  /** True when this target created the "hooks" key, so it may remove it when empty. */
  createdHooks?: boolean;
}

/** Matches every hook command this target writes, any version; used to find its own entry again. */
export const HOOK_MARK = /(policyascode|cli\.js)\S*"?\s+hook\s+claude-code\b/;
/** Seconds Claude Code waits for the hook before it gives up and runs the tool call anyway. */
export const HOOK_TIMEOUT = 60;

/** Rule ids the PreToolUse hook decides. */
export function hookRules(policy: MergedPolicy): string[] {
  return policy.rules.filter((r) => hookChecks(r)).map((r) => r.id);
}

/** A command hook: shell form when `args` is absent, exec form (no shell) when present. */
export interface HookSpec {
  command: string;
  args?: string[];
}

/**
 * What the hook entry runs. `--hook-command` wins. A repo that lists policyascode or
 * @policyascode/cli in package.json runs its own copy with node directly, in exec form so the
 * project folder needs no shell to expand it. Any other repo runs the published package with
 * npx, pinned to this major.minor.
 */
export function hookSpec(ctx: TargetContext): HookSpec {
  if (ctx.hookCommand !== undefined && ctx.hookCommand.trim() !== '') return { command: ctx.hookCommand.trim() };
  const pkgText = ctx.read('package.json');
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText) as Record<string, Record<string, string> | undefined>;
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const name = deps['policyascode'] ? 'policyascode' : deps['@policyascode/cli'] ? '@policyascode/cli' : undefined;
      if (name) return { command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/node_modules/${name}/dist/cli.js`, 'hook', 'claude-code'] };
    } catch {
      // fall through to the published package
    }
  }
  const [major, minor] = VERSION.split('.');
  return { command: `npx -y --prefer-offline policyascode@${major}.${minor} hook claude-code` };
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

/** Where policyascode records, inside its CLAUDE.md block, the settings.json entries it owns. */
const OWNED_RE = /<!-- policyascode:settings (\{.*?\}) -->/;

function compile(policy: MergedPolicy, ctx: TargetContext): OutputFile[] {
  const { deny, ask, byRule } = permissionsFor(policy);
  const hooked = new Set(hookRules(policy));
  const spec = hooked.size > 0 ? hookSpec(ctx) : undefined;
  const enforcedBy = (r: MergedRule) => {
    const entries = byRule.get(r.id);
    if (hooked.has(r.id)) return `the policyascode PreToolUse hook in ${SETTINGS}${entries ? `, and the permission ${entries.length === 1 ? 'entry' : 'entries'} ${entries.join(', ')}` : ''}`;
    return entries ? `${SETTINGS} (${entries.join(', ')})` : undefined;
  };
  const body = renderBody(policy, { skipImportedFrom: (f) => f === CLAUDE_MD, enforcedBy });
  const claudeMd = ctx.read(CLAUDE_MD);
  const previous = ownedBefore(claudeMd, ctx.read(STATE), policy);

  const settingsText = ctx.read(SETTINGS);
  let settingsOut: string | undefined;
  let createdHooks = false;
  if (settingsText !== undefined || deny.length > 0 || ask.length > 0 || spec) {
    const r = updateSettings(settingsText, { deny, ask, spec }, previous);
    settingsOut = r.text;
    createdHooks = r.createdHooks;
  }

  const owned: State = { deny, ask, ...(spec ? { hook: specLine(spec) } : {}), ...(createdHooks ? { createdHooks: true } : {}) };
  // The record of owned entries goes in the CLAUDE.md block, which a repo commits, so a build in
  // a fresh clone can still find and replace them. .policyascode/ is often not committed.
  const record = settingsOut !== undefined ? `\n\n<!-- policyascode:settings ${JSON.stringify(owned)} -->` : '';
  const files: OutputFile[] = [{ path: CLAUDE_MD, content: upsertBlock(claudeMd, body + record) }];
  if (settingsOut !== undefined) {
    files.push({ path: SETTINGS, content: settingsOut });
    const state: State = { note: `${GENERATED_LINE} Permission entries and the hook entry policyascode added to .claude/settings.json, so the next build can replace them. Do not edit.`, ...owned };
    files.push({ path: STATE, content: JSON.stringify(state, null, 2) + '\n', internal: true });
  }
  return files;
}

/**
 * What earlier builds added to settings.json: the record in CLAUDE.md and the state file,
 * together. When neither exists (a fresh clone of a repo built with 0.1, which kept only the
 * uncommitted state file), the entries 0.1 would write for the current rules count as ours.
 */
function ownedBefore(claudeMd: string | undefined, stateText: string | undefined, policy: MergedPolicy): State {
  const out: State = { deny: [], ask: [] };
  const add = (s: Partial<State>) => {
    for (const k of ['deny', 'ask'] as const) if (Array.isArray(s[k])) for (const e of s[k]!) if (typeof e === 'string' && !out[k].includes(e)) out[k].push(e);
    if (typeof s.hook === 'string') out.hook = s.hook;
    if (s.createdHooks === true) out.createdHooks = true;
  };
  const record = claudeMd ? OWNED_RE.exec(claudeMd)?.[1] : undefined;
  for (const text of [stateText, record]) {
    if (!text) continue;
    try {
      add(JSON.parse(text) as Partial<State>);
    } catch {
      // A broken record only means old entries are not cleaned up.
    }
  }
  if (!record) {
    for (const r of policy.rules) {
      const m = claudePermissions(r, true);
      if (m) add(m.list === 'deny' ? { deny: m.entries } : { ask: m.entries });
    }
  }
  return out;
}

interface Wanted {
  deny: string[];
  ask: string[];
  spec: HookSpec | undefined;
}

/**
 * Apply this target's changes to settings.json as small text edits, so every other key, entry,
 * order, blank line and indent stays exactly as it was. A new file is written whole.
 */
function updateSettings(text: string | undefined, want: Wanted, previous: State): { text: string; createdHooks: boolean } {
  if (text === undefined || text.trim() === '') {
    const value: Record<string, unknown> = {};
    const perms: Record<string, string[]> = {};
    if (want.deny.length) perms.deny = want.deny;
    if (want.ask.length) perms.ask = want.ask;
    if (Object.keys(perms).length) value.permissions = perms;
    if (want.spec) value.hooks = { PreToolUse: [hookGroup(want.spec)] };
    return { text: JSON.stringify(value, null, 2) + '\n', createdHooks: want.spec !== undefined };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new TargetError(`${SETTINGS} is not valid JSON (${(e as Error).message}); fix it and run build again`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TargetError(`${SETTINGS} must hold a JSON object`);

  const doc = new JsonDoc(text);
  for (const key of ['deny', 'ask'] as const) {
    const wanted = want[key];
    const prior = previous[key];
    const perms = doc.value.permissions as Record<string, unknown> | undefined;
    if (perms !== undefined && (perms === null || typeof perms !== 'object' || Array.isArray(perms))) {
      throw new TargetError(`${SETTINGS} has a "permissions" value that is not an object; fix it and run build again`);
    }
    const current = perms?.[key];
    if (current !== undefined && !Array.isArray(current)) throw new TargetError(`${SETTINGS} has a "permissions.${key}" value that is not a list`);
    if (!current) {
      if (wanted.length) doc.set(['permissions', key], wanted);
      continue;
    }
    const allOurs = current.length > 0 && current.every((e) => typeof e === 'string' && prior.includes(e));
    for (let i = current.length - 1; i >= 0; i--) {
      const e = current[i];
      if (typeof e === 'string' && prior.includes(e) && !wanted.includes(e)) doc.set(['permissions', key, i], undefined);
    }
    for (const e of wanted) {
      const now = (doc.value.permissions as Record<string, unknown[]>)[key]!;
      if (!now.includes(e)) doc.push(['permissions', key], e);
    }
    const after = (doc.value.permissions as Record<string, unknown[]>)[key]!;
    if (after.length === 0 && allOurs) {
      doc.set(['permissions', key], undefined);
      const rest = doc.value.permissions as Record<string, unknown>;
      if (Object.keys(rest).length === 0) doc.set(['permissions'], undefined);
    }
  }
  const createdHooks = updateHook(doc, want.spec, previous);
  return { text: doc.text, createdHooks };
}

/**
 * Add, update or remove this target's PreToolUse hook entry. Every other hook stays as it is,
 * and an existing entry keeps any field a person added, such as onFailure. Returns true when
 * the "hooks" key exists because this target created it.
 */
function updateHook(doc: JsonDoc, spec: HookSpec | undefined, previous: State): boolean {
  const isOurs = (h: unknown) => {
    if (!h || typeof h !== 'object') return false;
    const line = handlerLine(h as HookHandler);
    return line !== undefined && (line === previous.hook || HOOK_MARK.test(line));
  };
  const hooksValue = doc.value.hooks;
  if (hooksValue !== undefined && (hooksValue === null || typeof hooksValue !== 'object' || Array.isArray(hooksValue))) {
    throw new TargetError(`${SETTINGS} has a "hooks" value that is not an object; fix it and run build again`);
  }
  if (hooksValue === undefined) {
    if (!spec) return false;
    doc.set(['hooks'], { PreToolUse: [hookGroup(spec)] });
    return true;
  }
  let created = previous.createdHooks === true;
  const groups = (hooksValue as Record<string, unknown>).PreToolUse;
  const found: Array<[number, number]> = [];
  if (Array.isArray(groups)) {
    groups.forEach((g, gi) => {
      const list = g && typeof g === 'object' ? (g as Record<string, unknown>).hooks : undefined;
      if (Array.isArray(list)) list.forEach((h, hi) => isOurs(h) && found.push([gi, hi]));
    });
  }
  let keep: [number, number] | undefined;
  if (spec && found.length) {
    keep = found[0]!;
    const path = ['hooks', 'PreToolUse', keep[0], 'hooks', keep[1]];
    const h = (groups as Array<{ hooks: HookHandler[] }>)[keep[0]]!.hooks[keep[1]]!;
    if (h.command !== spec.command) doc.set([...path, 'command'], spec.command);
    if (JSON.stringify(h.args) !== JSON.stringify(spec.args)) doc.set([...path, 'args'], spec.args);
  }
  // Remove the rest, last first, so earlier indexes stay valid.
  const drop = found.filter((f) => f !== keep).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  for (const [gi, hi] of drop) {
    doc.set(['hooks', 'PreToolUse', gi, 'hooks', hi], undefined);
    const g = (doc.value.hooks as { PreToolUse: Array<{ hooks: unknown[] }> }).PreToolUse[gi]!;
    if (g.hooks.length === 0) doc.set(['hooks', 'PreToolUse', gi], undefined);
  }
  if (spec && !keep) {
    const now = (doc.value.hooks as Record<string, unknown>).PreToolUse;
    if (Array.isArray(now)) doc.push(['hooks', 'PreToolUse'], hookGroup(spec));
    else doc.set(['hooks', 'PreToolUse'], [hookGroup(spec)]);
  }
  const after = doc.value.hooks as Record<string, unknown>;
  if (drop.length && Array.isArray(after.PreToolUse) && after.PreToolUse.length === 0) doc.set(['hooks', 'PreToolUse'], undefined);
  if (created && Object.keys(doc.value.hooks as object).length === 0) {
    doc.set(['hooks'], undefined);
    created = false;
  }
  return created;
}

type HookHandler = Record<string, unknown> & { command?: unknown; args?: unknown };

/** The handler's command and args as one line, or undefined when it is not a command hook. */
function handlerLine(h: HookHandler): string | undefined {
  if (typeof h.command !== 'string') return undefined;
  return [h.command, ...(Array.isArray(h.args) ? h.args.map(String) : [])].join(' ');
}

function specLine(spec: HookSpec): string {
  return [spec.command, ...(spec.args ?? [])].join(' ');
}

function hookGroup(spec: HookSpec): Record<string, unknown> {
  return { matcher: '*', hooks: [{ type: 'command', command: spec.command, ...(spec.args ? { args: spec.args } : {}), timeout: HOOK_TIMEOUT }] };
}

/**
 * settings.json text with edits that touch only the bytes they must. A new property or list
 * entry copies the indent of its neighbors, a list written on one line stays on one line, and
 * every other byte (order, blank lines, spacing) stays as it was. `value` is the parsed text
 * after each edit.
 */
class JsonDoc {
  value: Record<string, any>;
  private unit: string;
  private eol: string;
  constructor(public text: string) {
    this.value = JSON.parse(text);
    this.unit = /\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
    this.eol = text.includes('\r\n') ? '\r\n' : '\n';
  }

  /** Set the value at `path`, or remove it when `value` is undefined. Missing parents are created. */
  set(path: Array<string | number>, value: unknown): void {
    const root = parseTree(this.text)!;
    const node = findNodeAtLocation(root, path);
    if (node) {
      if (value === undefined) this.apply(modify(this.text, path, undefined, {}));
      else this.splice(node.offset, node.length, this.render(value, this.indentAt(node.parent?.type === 'property' ? node.parent.offset : node.offset), this.isInline(node.parent?.parent)));
      return;
    }
    if (value === undefined) return;
    const key = path[path.length - 1]!;
    const parentPath = path.slice(0, -1);
    const parent = parentPath.length ? findNodeAtLocation(root, parentPath) : root;
    if (!parent) {
      this.set(parentPath, { [key]: value });
      return;
    }
    if (parent.type !== 'object' || typeof key !== 'string') throw new TargetError(`${SETTINGS}: cannot set ${path.join('.')}`);
    this.addChild(parent, `${JSON.stringify(key)}: `, value);
  }

  /** Append `value` to the list at `path`. */
  push(path: Array<string | number>, value: unknown): void {
    const node = findNodeAtLocation(parseTree(this.text)!, path);
    if (!node || node.type !== 'array') throw new TargetError(`${SETTINGS}: ${path.join('.')} is not a list`);
    this.addChild(node, '', value);
  }

  private addChild(container: Node, prefix: string, value: unknown): void {
    const kids = container.children ?? [];
    const close = container.offset + container.length - 1;
    const containerIndent = this.indentAt(container.parent?.type === 'property' ? container.parent.offset : container.offset);
    if (kids.length === 0) {
      const inner = containerIndent + this.unit;
      const body = `${this.eol}${inner}${prefix}${this.render(value, inner, false)}${this.eol}${containerIndent}`;
      this.splice(container.offset + 1, close - container.offset - 1, body);
      return;
    }
    const last = kids[kids.length - 1]!;
    const end = last.offset + last.length;
    if (this.isInline(container)) {
      this.splice(end, 0, `, ${prefix}${JSON.stringify(value)}`);
    } else {
      const indent = this.indentAt(last.offset);
      this.splice(end, 0, `,${this.eol}${indent}${prefix}${this.render(value, indent, false)}`);
    }
  }

  private isInline(node: Node | undefined): boolean {
    return node !== undefined && !this.text.slice(node.offset, node.offset + node.length).includes('\n');
  }

  private indentAt(offset: number): string {
    const lineStart = this.text.lastIndexOf('\n', offset - 1) + 1;
    return /^[ \t]*/.exec(this.text.slice(lineStart, offset))![0];
  }

  private render(value: unknown, indent: string, inline: boolean): string {
    if (inline || value === null || typeof value !== 'object') return JSON.stringify(value);
    return JSON.stringify(value, null, this.unit).split('\n').join(this.eol + indent);
  }

  private splice(offset: number, length: number, content: string): void {
    this.apply([{ offset, length, content }]);
  }

  private apply(edits: Edit[]): void {
    this.text = applyEdits(this.text, edits);
    this.value = JSON.parse(this.text);
  }
}

/** The hook decides the rule, or a permission entry in settings.json enforces it. */
function enforced(r: MergedRule): boolean {
  return hookChecks(r) || claudePermissions(r) !== undefined;
}

export const claudeCode: Target = {
  name: 'claude-code',
  detect: (ctx) => ctx.exists(CLAUDE_MD) || ctx.exists('.claude'),
  compile,
  enforces: (policy) => policy.rules.filter((r) => enforced(r)).map((r) => r.id),
  advises: (policy) => policy.rules.filter((r) => !enforced(r)).map((r) => r.id),
};
