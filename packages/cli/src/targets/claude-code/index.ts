import { applyEdits, findNodeAtLocation, parseTree, type Edit, type Node } from 'jsonc-parser';
import { hookChecks } from '../../hook/actions.js';
import type { MergedPolicy, MergedRule } from '../../types.js';
import { VERSION } from '../../version.js';
import { claudePermissions } from '../permissions.js';
import { BEGIN, GENERATED_LINE, TargetError, renderBody, upsertBlock, type OutputFile, type Target, type TargetContext } from '../common.js';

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

/** The hook commands build writes on its own, any version. */
export const BUILD_FORMS: RegExp[] = [
  /^npx -y --prefer-offline policyascode@\d+\.\d+(\.\d+)?(-[0-9A-Za-z.]+)? hook claude-code$/,
  /^policyascode hook claude-code$/,
  /^node \$\{CLAUDE_PROJECT_DIR\}\/node_modules\/(policyascode|@policyascode\/cli)\/dist\/cli\.js hook claude-code$/,
];

/**
 * True when a hook command line is this target's: one of the forms build writes, or a custom
 * command (from --hook-command now, or recorded by an earlier build) that runs `hook claude-code`.
 */
export function isOurHook(line: string, custom: Array<string | undefined>): boolean {
  if (BUILD_FORMS.some((re) => re.test(line))) return true;
  return /\bhook\s+claude-code$/.test(line) && custom.some((c) => c !== undefined && c === line);
}
/** Seconds Claude Code waits for the hook. */
export const HOOK_TIMEOUT = 60;
/** What we measured for the npx form, for the build warning and the docs. */
export const NPX_COST = 'in our tests on a Windows laptop, 3 to 4 seconds per tool call (10 to 13 when the machine was busy), against about 0.3 seconds for a local install';

/** Rule ids the PreToolUse hook decides. */
export function hookRules(policy: MergedPolicy): string[] {
  return policy.rules.filter((r) => hookChecks(r)).map((r) => r.id);
}

/** A command hook: shell form when `args` is absent, exec form (no shell) when present. */
export interface HookSpec {
  command: string;
  args?: string[];
  /** How build picked it: override, local, global or npx. */
  kind: 'override' | 'local' | 'global' | 'npx';
  /** Problems to tell the person about. */
  notes: string[];
}

const NPX_SPEC = (): HookSpec => ({ command: `npx -y --prefer-offline policyascode@${VERSION} hook claude-code`, kind: 'npx', notes: [] });

/**
 * What the hook entry runs.
 * 1. `--hook-command` wins.
 * 2. A repo whose package.json lists policyascode or @policyascode/cli runs that copy with node,
 *    in exec form, so no shell has to expand the project folder.
 * 3. Otherwise, if the entry already runs a global `policyascode`, or one is on PATH now, it runs
 *    that. The choice sticks, so a build on a machine without it does not flip the file.
 * 4. Otherwise npx, pinned to the exact version that ran build.
 */
export function hookSpec(ctx: TargetContext, existing?: string): HookSpec {
  if (ctx.hookCommand !== undefined && ctx.hookCommand.trim() !== '') return { command: ctx.hookCommand.trim(), kind: 'override', notes: [] };
  const pkgText = ctx.read('package.json');
  let hasPackageJson = false;
  if (pkgText) {
    hasPackageJson = true;
    try {
      const pkg = JSON.parse(pkgText) as Record<string, Record<string, string> | undefined>;
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const name = deps['policyascode'] ? 'policyascode' : deps['@policyascode/cli'] ? '@policyascode/cli' : undefined;
      if (name) {
        const notes: string[] = [];
        if (!ctx.exists(`node_modules/${name}/dist/cli.js`)) {
          notes.push(`package.json lists ${name}, but node_modules/${name} is not installed here. Run "npm install" before you start Claude Code; until then the hook cannot run.`);
        }
        return { command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/node_modules/${name}/dist/cli.js`, 'hook', 'claude-code'], kind: 'local', notes };
      }
    } catch {
      // fall through
    }
  }
  const installLine = hasPackageJson
    ? `npm install --save-dev policyascode@${VERSION}`
    : `npm install --global policyascode@${VERSION}`;
  const global = existing === 'policyascode hook claude-code' || (existing === undefined && (ctx.onPath?.('policyascode') ?? false));
  if (global) {
    return {
      command: 'policyascode hook claude-code',
      kind: 'global',
      notes: ['The hook runs the policyascode on PATH. Everyone who works in this repo needs it installed ("npm install --global policyascode"), or the hook cannot run.'],
    };
  }
  const spec = NPX_SPEC();
  spec.notes.push(`The hook runs through npx on every tool call: ${NPX_COST}. Run "${installLine}", then build again, to use a local copy.`);
  return spec;
}

/** The install command to suggest for this repo. */
export function installAdvice(ctx: TargetContext): string {
  return ctx.read('package.json') !== undefined
    ? `npm install --save-dev policyascode@${VERSION}`
    : `npm install --global policyascode@${VERSION}`;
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
  const settingsText = ctx.read(SETTINGS);
  const removable = removableEntries(ctx.read(CLAUDE_MD), ctx.read(STATE), policy);
  const custom = [ctx.hookCommand?.trim(), ...removable.hooks];
  const spec = hooked.size > 0 ? hookSpec(ctx, existingHookLine(settingsText, custom)) : undefined;
  const enforcedBy = (r: MergedRule) => {
    const entries = byRule.get(r.id);
    if (hooked.has(r.id)) return `the policyascode PreToolUse hook in ${SETTINGS}${entries ? `, and the permission ${entries.length === 1 ? 'entry' : 'entries'} ${entries.join(', ')}` : ''}`;
    return entries ? `${SETTINGS} (${entries.join(', ')})` : undefined;
  };
  const body = renderBody(policy, { skipImportedFrom: (f) => f === CLAUDE_MD, enforcedBy });
  const claudeMd = ctx.read(CLAUDE_MD);

  const notes: string[] = [...(spec?.notes ?? [])];
  const failOpen = ctx.hookFailOpen === true;
  if (spec && failOpen) {
    notes.push('The hook entry has no "onFailure": "block" (--hook-fail-open): if the hook cannot run, Claude Code runs the tool call unchecked.');
  }
  let settingsOut: string | undefined;
  let createdHooks = false;
  if (settingsText !== undefined || deny.length > 0 || ask.length > 0 || spec) {
    const r = updateSettings(settingsText, { deny, ask, spec, failOpen, custom }, removable, notes);
    settingsOut = r.text;
    createdHooks = r.createdHooks;
  }

  const owned: State = { deny, ask, ...(spec ? { hook: specLine(spec) } : {}), ...(createdHooks ? { createdHooks: true } : {}) };
  // The record of owned entries goes in the CLAUDE.md block, which a repo commits. It only
  // documents what build added; build never removes an entry on the record's word alone.
  const record = settingsOut !== undefined ? `\n\n<!-- policyascode:settings ${JSON.stringify(owned)} -->` : '';
  const files: OutputFile[] = [{ path: CLAUDE_MD, content: upsertBlock(claudeMd, body + record) }];
  if (settingsOut !== undefined) {
    files.push({ path: SETTINGS, content: settingsOut, ...(notes.length ? { notes } : {}) });
    const state: State = { note: `${GENERATED_LINE} Permission entries and the hook entry policyascode added to .claude/settings.json, so the next build can replace them. Do not edit.`, ...owned };
    files.push({ path: STATE, content: JSON.stringify(state, null, 2) + '\n', internal: true });
  }
  return files;
}

/** The command line of the policyascode hook entry already in settings.json, if any. */
function existingHookLine(text: string | undefined, custom: Array<string | undefined>): string | undefined {
  if (!text) return undefined;
  try {
    const groups = (JSON.parse(text) as { hooks?: { PreToolUse?: Array<{ hooks?: HookHandler[] }> } }).hooks?.PreToolUse;
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const line = h && typeof h === 'object' ? handlerLine(h) : undefined;
        if (line && isOurHook(line, custom)) return line;
      }
    }
  } catch {
    // updateSettings reports broken JSON
  }
  return undefined;
}

interface Removable {
  deny: string[];
  ask: string[];
  /** Entries the CLAUDE.md record claims but nothing confirms; build leaves them and says so. */
  unconfirmed: string[];
  createdHooks: boolean;
  /** Hook command lines an earlier build recorded. */
  hooks: string[];
}

/**
 * Entries an earlier build added that this build may take out. An entry counts only when both
 * the CLAUDE.md record and the state file in .policyascode/ list it. Anyone can edit either
 * file, and the state file is usually not committed, so one of them alone never removes an
 * entry. The 0.1 mapping of the current rules counts only for a repo 0.1 built: a CLAUDE.md
 * managed block, with neither a record nor a state file.
 */
function removableEntries(claudeMd: string | undefined, stateText: string | undefined, policy: MergedPolicy): Removable {
  const parse = (text: string | undefined): Partial<State> | undefined => {
    if (!text) return undefined;
    try {
      return JSON.parse(text) as Partial<State>;
    } catch {
      return undefined;
    }
  };
  const record = parse(claudeMd ? OWNED_RE.exec(claudeMd)?.[1] : undefined);
  const state = parse(stateText);
  const list = (s: Partial<State> | undefined, k: 'deny' | 'ask') => (Array.isArray(s?.[k]) ? (s![k] as unknown[]).filter((e): e is string => typeof e === 'string') : []);
  const out: Removable = {
    deny: [],
    ask: [],
    unconfirmed: [],
    createdHooks: record?.createdHooks === true && state?.createdHooks === true,
    hooks: [record?.hook, state?.hook].filter((h): h is string => typeof h === 'string'),
  };
  const builtBy01 = !record && !stateText && claudeMd !== undefined && claudeMd.includes(BEGIN);
  for (const k of ['deny', 'ask'] as const) {
    const inRecord = list(record, k);
    const inState = list(state, k);
    for (const e of inState) if (inRecord.includes(e)) out[k].push(e);
    for (const e of [...inRecord, ...inState]) if (!out[k].includes(e) && !out.unconfirmed.includes(e)) out.unconfirmed.push(e);
  }
  if (builtBy01) {
    for (const r of policy.rules) {
      const m = claudePermissions(r, true);
      if (m) out[m.list].push(...m.entries);
    }
  }
  return out;
}

interface Wanted {
  deny: string[];
  ask: string[];
  spec: HookSpec | undefined;
  failOpen: boolean;
  /** Custom hook commands to recognize as this target's. */
  custom: Array<string | undefined>;
}

/**
 * Apply this target's changes to settings.json as small text edits, so every other key, entry,
 * order, blank line and indent stays exactly as it was. A new file is written whole.
 */
function updateSettings(text: string | undefined, want: Wanted, removable: Removable, notes: string[]): { text: string; createdHooks: boolean } {
  if (text === undefined || text.trim() === '') {
    const value: Record<string, unknown> = {};
    const perms: Record<string, string[]> = {};
    if (want.deny.length) perms.deny = want.deny;
    if (want.ask.length) perms.ask = want.ask;
    if (Object.keys(perms).length) value.permissions = perms;
    if (want.spec) value.hooks = { PreToolUse: [hookGroup(want.spec, want.failOpen)] };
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
  const kept: string[] = [];
  for (const key of ['deny', 'ask'] as const) {
    const wanted = want[key];
    const prior = removable[key];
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
    let removed = 0;
    for (let i = current.length - 1; i >= 0; i--) {
      const e = current[i];
      if (typeof e !== 'string' || wanted.includes(e)) continue;
      if (prior.includes(e)) {
        doc.set(['permissions', key, i], undefined);
        notes.push(`removed permissions.${key} entry ${e}: an earlier build added it and no rule needs it now.`);
        removed += 1;
      } else if (removable.unconfirmed.includes(e)) {
        kept.push(`${key} ${e}`);
      }
    }
    for (const e of wanted) {
      const now = (doc.value.permissions as Record<string, unknown[]>)[key]!;
      if (!now.includes(e)) doc.push(['permissions', key], e);
    }
    const after = (doc.value.permissions as Record<string, unknown[]>)[key]!;
    if (after.length === 0 && removed === current.length) {
      doc.set(['permissions', key], undefined);
      const rest = doc.value.permissions as Record<string, unknown>;
      if (Object.keys(rest).length === 0) doc.set(['permissions'], undefined);
    }
  }
  for (const k of kept) {
    notes.push(`kept permissions.${k}: an earlier build may have added it, but its CLAUDE.md record and .policyascode/claude-code.json do not both list it, so build cannot tell it from an entry someone added by hand. It stays.`);
  }
  const createdHooks = updateHook(doc, want, removable);
  return { text: doc.text, createdHooks };
}

/**
 * Add, update or remove this target's PreToolUse hook entry: only handlers whose command runs
 * `hook claude-code`. Every other hook stays as it is, and the entry keeps any field a person
 * added. The entry it keeps sits in a group that matches every tool. Returns true when the
 * "hooks" key exists because this target created it.
 */
function updateHook(doc: JsonDoc, want: Wanted, removable: Removable): boolean {
  const spec = want.spec;
  const isOurs = (h: unknown) => {
    if (!h || typeof h !== 'object') return false;
    const line = handlerLine(h as HookHandler);
    return line !== undefined && isOurHook(line, want.custom);
  };
  const hooksValue = doc.value.hooks;
  if (hooksValue !== undefined && (hooksValue === null || typeof hooksValue !== 'object' || Array.isArray(hooksValue))) {
    throw new TargetError(`${SETTINGS} has a "hooks" value that is not an object; fix it and run build again`);
  }
  if (hooksValue === undefined) {
    if (!spec) return false;
    doc.set(['hooks'], { PreToolUse: [hookGroup(spec, want.failOpen)] });
    return true;
  }
  let created = removable.createdHooks;
  const groups = (hooksValue as Record<string, unknown>).PreToolUse;
  const found: Array<[number, number]> = [];
  if (Array.isArray(groups)) {
    groups.forEach((g, gi) => {
      const list = g && typeof g === 'object' ? (g as Record<string, unknown>).hooks : undefined;
      if (Array.isArray(list)) list.forEach((h, hi) => isOurs(h) && found.push([gi, hi]));
    });
  }
  const groupList = groups as Array<{ matcher?: unknown; hooks: HookHandler[] }>;
  // Keep the first entry whose group matches every tool and holds nothing else, if any.
  let keep: [number, number] | undefined;
  let carried: HookHandler | undefined;
  if (spec && found.length) {
    keep = found.find(([gi]) => isAllMatcher(groupList[gi]!.matcher) && groupList[gi]!.hooks.length === 1);
    if (!keep) {
      // Our entry sits in a group with a narrower matcher or other hooks: move it to its own group.
      const [gi, hi] = found[0]!;
      carried = groupList[gi]!.hooks[hi]!;
    }
  }
  if (keep) {
    const path = ['hooks', 'PreToolUse', keep[0], 'hooks', keep[1]];
    const h = groupList[keep[0]]!.hooks[keep[1]]!;
    if (h.command !== spec!.command) doc.set([...path, 'command'], spec!.command);
    if (JSON.stringify(h.args) !== JSON.stringify(spec!.args)) doc.set([...path, 'args'], spec!.args);
    if (want.failOpen && h.onFailure === 'block') doc.set([...path, 'onFailure'], undefined);
    if (!want.failOpen && h.onFailure !== 'block') doc.set([...path, 'onFailure'], 'block');
    if (groupList[keep[0]]!.matcher !== '*') doc.set(['hooks', 'PreToolUse', keep[0], 'matcher'], '*');
  }
  // Remove the rest, last first, so earlier indexes stay valid.
  const drop = found.filter((f) => f !== keep).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  for (const [gi, hi] of drop) {
    doc.set(['hooks', 'PreToolUse', gi, 'hooks', hi], undefined);
    const g = (doc.value.hooks as { PreToolUse: Array<{ hooks: unknown[] }> }).PreToolUse[gi]!;
    if (g.hooks.length === 0) doc.set(['hooks', 'PreToolUse', gi], undefined);
  }
  if (spec && !keep) {
    const group = hookGroup(spec, want.failOpen);
    if (carried) {
      const { command: _c, args: _a, onFailure: _o, ...extra } = carried;
      (group.hooks as HookHandler[])[0] = { ...extra, ...(group.hooks as HookHandler[])[0] };
    }
    const now = (doc.value.hooks as Record<string, unknown>).PreToolUse;
    if (Array.isArray(now)) doc.push(['hooks', 'PreToolUse'], group);
    else doc.set(['hooks', 'PreToolUse'], [group]);
  }
  const after = doc.value.hooks as Record<string, unknown>;
  if (drop.length && Array.isArray(after.PreToolUse) && after.PreToolUse.length === 0) doc.set(['hooks', 'PreToolUse'], undefined);
  if (created && Object.keys(doc.value.hooks as object).length === 0) {
    doc.set(['hooks'], undefined);
    created = false;
  }
  return created;
}

function isAllMatcher(m: unknown): boolean {
  return m === undefined || m === '*' || m === '';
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

function hookGroup(spec: HookSpec, failOpen: boolean): Record<string, unknown> {
  return {
    matcher: '*',
    hooks: [{ type: 'command', command: spec.command, ...(spec.args ? { args: spec.args } : {}), timeout: HOOK_TIMEOUT, ...(failOpen ? {} : { onFailure: 'block' }) }],
  };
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
      if (value === undefined) this.remove(node.parent?.type === 'property' ? node.parent : node);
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

  /** Take out a property or list element, with the comma that joins it to a neighbor. */
  private remove(node: Node): void {
    const siblings = node.parent?.children ?? [];
    const i = siblings.indexOf(node);
    const end = node.offset + node.length;
    if (i > 0) {
      const prev = siblings[i - 1]!;
      this.splice(prev.offset + prev.length, end - (prev.offset + prev.length), '');
    } else if (i === 0 && siblings.length > 1) {
      this.splice(node.offset, siblings[1]!.offset - node.offset, '');
    } else {
      // The only child: drop it and the space around it, keeping the brackets.
      const container = node.parent!;
      this.splice(container.offset + 1, container.length - 2, '');
    }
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
