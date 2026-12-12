import { applyEdits, findNodeAtLocation, parseTree, type Edit, type Node } from 'jsonc-parser';
import { VERSION } from '../version.js';
import { TargetError, type TargetContext } from './common.js';

/**
 * Editing the JSON files that hold agent hook entries (Claude Code's .claude/settings.json,
 * Codex's .codex/hooks.json, Cursor's .cursor/hooks.json) without disturbing anything a person
 * wrote there.
 */

export type HookHandler = Record<string, unknown> & { command?: unknown; args?: unknown };

/** The handler's command and args as one line, or undefined when it is not a command hook. */
export function handlerLine(h: HookHandler): string | undefined {
  if (typeof h.command !== 'string') return undefined;
  return [h.command, ...(Array.isArray(h.args) ? h.args.map(String) : [])].join(' ');
}

export function isAllMatcher(m: unknown): boolean {
  return m === undefined || m === '*' || m === '';
}

/** Parse a hook settings file that must hold a JSON object, or throw a TargetError. */
export function parseObject(text: string, file: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new TargetError(`${file} is not valid JSON (${(e as Error).message}); fix it and run build again`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TargetError(`${file} must hold a JSON object`);
  return parsed as Record<string, unknown>;
}

export interface NestedHookWant {
  /** The file, for error messages. */
  file: string;
  /** The event the entry sits under, such as PreToolUse. */
  event: string;
  /** The handler to keep, or undefined to remove this target's handlers. */
  handler: HookHandler | undefined;
  /** Handler fields this target sets; every other field a person added stays. */
  managed: string[];
  /** True for a handler this target wrote. */
  isOurs: (h: HookHandler) => boolean;
  /** True when this target created the "hooks" key, so it may remove it when empty. */
  createdHooks: boolean;
}

/**
 * Add, update or remove this target's handler in a file shaped
 * `{ "hooks": { "<event>": [ { "matcher": ..., "hooks": [ handler ] } ] } }` (Claude Code and
 * Codex). Only handlers `isOurs` accepts change. The handler it keeps sits in its own group that
 * matches every tool. Returns true when the "hooks" key exists because this target created it.
 */
export function updateNestedHook(doc: JsonDoc, want: NestedHookWant): boolean {
  const { event, handler } = want;
  const isOurs = (h: unknown) => h !== null && typeof h === 'object' && want.isOurs(h as HookHandler);
  const group = (h: HookHandler) => ({ matcher: '*', hooks: [h] });
  const hooksValue = doc.value.hooks;
  if (hooksValue !== undefined && (hooksValue === null || typeof hooksValue !== 'object' || Array.isArray(hooksValue))) {
    throw new TargetError(`${want.file} has a "hooks" value that is not an object; fix it and run build again`);
  }
  if (hooksValue === undefined) {
    if (!handler) return false;
    doc.set(['hooks'], { [event]: [group(handler)] });
    return true;
  }
  let created = want.createdHooks;
  const groups = (hooksValue as Record<string, unknown>)[event];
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
  if (handler && found.length) {
    keep = found.find(([gi]) => isAllMatcher(groupList[gi]!.matcher) && groupList[gi]!.hooks.length === 1);
    if (!keep) {
      // Our entry sits in a group with a narrower matcher or other hooks: move it to its own group.
      const [gi, hi] = found[0]!;
      carried = groupList[gi]!.hooks[hi]!;
    }
  }
  if (keep) {
    const path = ['hooks', event, keep[0], 'hooks', keep[1]];
    const h = groupList[keep[0]]!.hooks[keep[1]]!;
    for (const k of want.managed) {
      if (JSON.stringify(h[k]) !== JSON.stringify(handler![k])) doc.set([...path, k], handler![k]);
    }
    if (groupList[keep[0]]!.matcher !== '*') doc.set(['hooks', event, keep[0], 'matcher'], '*');
  }
  // Remove the rest, last first, so earlier indexes stay valid.
  const drop = found.filter((f) => f !== keep).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  for (const [gi, hi] of drop) {
    doc.set(['hooks', event, gi, 'hooks', hi], undefined);
    const g = (doc.value.hooks as Record<string, Array<{ hooks: unknown[] }>>)[event]![gi]!;
    if (g.hooks.length === 0) doc.set(['hooks', event, gi], undefined);
  }
  if (handler && !keep) {
    let h = handler;
    if (carried) {
      const extra = Object.fromEntries(Object.entries(carried).filter(([k]) => !want.managed.includes(k)));
      h = { ...extra, ...handler };
    }
    const now = (doc.value.hooks as Record<string, unknown>)[event];
    if (Array.isArray(now)) doc.push(['hooks', event], group(h));
    else doc.set(['hooks', event], [group(h)]);
  }
  const after = doc.value.hooks as Record<string, unknown>;
  if (drop.length && Array.isArray(after[event]) && (after[event] as unknown[]).length === 0) doc.set(['hooks', event], undefined);
  if (created && Object.keys(doc.value.hooks as object).length === 0) {
    doc.set(['hooks'], undefined);
    created = false;
  }
  return created;
}

/**
 * JSON text with edits that touch only the bytes they must. A new property or list
 * entry copies the indent of its neighbors, a list written on one line stays on one line, and
 * every other byte (order, blank lines, spacing) stays as it was. `value` is the parsed text
 * after each edit.
 */
export class JsonDoc {
  value: Record<string, any>;
  private unit: string;
  private eol: string;
  constructor(
    public text: string,
    private file: string,
  ) {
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
    if (parent.type !== 'object' || typeof key !== 'string') throw new TargetError(`${this.file}: cannot set ${path.join('.')}`);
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
    if (!node || node.type !== 'array') throw new TargetError(`${this.file}: ${path.join('.')} is not a list`);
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

/** How the hook command runs the CLI: a copy in the repo's node_modules, one on PATH, or npx. */
export interface Install {
  kind: 'local' | 'global' | 'npx';
  /** For local: the package name in node_modules. */
  pkg?: string;
  /** Problems to tell the person about. */
  notes: string[];
}

/** What we measured for the npx form of the Claude Code hook, for the build note. */
const NPX_COST_NOTE = 'in our tests of the Claude Code hook on a Windows laptop, 3 to 4 seconds per tool call, against about 0.3 seconds for a local install';

/**
 * Pick how a hook entry for `tool` runs, the way the claude-code target does: a repo whose
 * package.json lists policyascode or @policyascode/cli runs that copy; otherwise the global
 * policyascode when the entry already uses it, or (for a new entry) when one is on PATH;
 * otherwise npx, pinned to the version that ran build. `existingGlobal` is true when the entry
 * in the file already runs the global command, false when it runs another form, and undefined
 * when there is no entry.
 */
export function pickInstall(ctx: TargetContext, tool: string, existingGlobal: boolean | undefined): Install {
  const pkgText = ctx.read('package.json');
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText) as Record<string, Record<string, string> | undefined>;
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const name = deps['policyascode'] ? 'policyascode' : deps['@policyascode/cli'] ? '@policyascode/cli' : undefined;
      if (name) {
        const notes: string[] = [];
        if (!ctx.exists(`node_modules/${name}/dist/cli.js`)) {
          notes.push(`package.json lists ${name}, but node_modules/${name} is not installed here. Run "npm install" before you start ${tool}; until then the hook cannot run.`);
        }
        return { kind: 'local', pkg: name, notes };
      }
    } catch {
      // fall through
    }
  }
  const installLine = pkgText !== undefined ? `npm install --save-dev policyascode@${VERSION}` : `npm install --global policyascode@${VERSION}`;
  if (existingGlobal === true || (existingGlobal === undefined && (ctx.onPath?.('policyascode') ?? false))) {
    return {
      kind: 'global',
      notes: ['The hook runs the policyascode on PATH. Everyone who works in this repo needs it installed ("npm install --global policyascode"), or the hook cannot run.'],
    };
  }
  return { kind: 'npx', notes: [`The hook runs through npx on every tool call: ${NPX_COST_NOTE}. Run "${installLine}", then build again, to use a local copy.`] };
}

/** The version pattern build writes into an npx command. */
export const NPX_VERSION = String.raw`\d+\.\d+(\.\d+)?(-[0-9A-Za-z.]+)?`;

export interface FlatHookWant {
  file: string;
  /** The events to register the handler under. */
  events: readonly string[];
  /** The handler to keep under each event, or undefined to remove this target's handlers. */
  handler: HookHandler | undefined;
  /** Handler fields this target sets; every other field a person added stays. */
  managed: string[];
  isOurs: (h: HookHandler) => boolean;
  createdHooks: boolean;
}

/**
 * Add, update or remove this target's handler in a file shaped
 * `{ "version": 1, "hooks": { "<event>": [ handler ] } }` (Cursor). Only handlers `isOurs`
 * accepts change; under each event the first one stays (updated) and any others go. Returns
 * true when the "hooks" key exists because this target created it.
 */
export function updateFlatHooks(doc: JsonDoc, want: FlatHookWant): boolean {
  const hooksValue = doc.value.hooks;
  if (hooksValue !== undefined && (hooksValue === null || typeof hooksValue !== 'object' || Array.isArray(hooksValue))) {
    throw new TargetError(`${want.file} has a "hooks" value that is not an object; fix it and run build again`);
  }
  if (want.handler && doc.value.version === undefined) doc.set(['version'], 1);
  if (hooksValue === undefined) {
    if (!want.handler) return false;
    doc.set(['hooks'], Object.fromEntries(want.events.map((e) => [e, [want.handler]])));
    return true;
  }
  let created = want.createdHooks;
  for (const event of want.events) {
    const list = (doc.value.hooks as Record<string, unknown>)[event];
    if (list !== undefined && !Array.isArray(list)) throw new TargetError(`${want.file} has a "hooks.${event}" value that is not a list; fix it and run build again`);
    const found: number[] = [];
    (list ?? []).forEach((h: unknown, i: number) => {
      if (h !== null && typeof h === 'object' && want.isOurs(h as HookHandler)) found.push(i);
    });
    const keep = want.handler ? found[0] : undefined;
    if (keep !== undefined) {
      const h = (list as HookHandler[])[keep]!;
      for (const k of want.managed) {
        if (JSON.stringify(h[k]) !== JSON.stringify(want.handler![k])) doc.set(['hooks', event, keep, k], want.handler![k]);
      }
    }
    const drop = found.filter((i) => i !== keep).sort((a, b) => b - a);
    for (const i of drop) doc.set(['hooks', event, i], undefined);
    if (want.handler && keep === undefined) {
      if (Array.isArray(list)) doc.push(['hooks', event], want.handler);
      else doc.set(['hooks', event], [want.handler]);
    }
    const now = (doc.value.hooks as Record<string, unknown>)[event];
    if (drop.length && Array.isArray(now) && now.length === 0) doc.set(['hooks', event], undefined);
  }
  if (created && Object.keys(doc.value.hooks as object).length === 0) {
    doc.set(['hooks'], undefined);
    created = false;
  }
  return created;
}

/** The record a target keeps of the hook entry it wrote. */
export interface HookState {
  note?: string;
  hook?: string;
  createdHooks?: boolean;
}

/** Hook command lines an earlier build recorded, in the managed block or in the state file. */
export function recordedHooks(record: string | undefined, stateText: string | undefined): string[] {
  const out: string[] = [];
  for (const t of [record, stateText]) {
    if (!t) continue;
    try {
      const h = (JSON.parse(t) as HookState).hook;
      if (typeof h === 'string') out.push(h);
    } catch {
      // ignore
    }
  }
  return out;
}

/**
 * True when an earlier build created the "hooks" key: both the record in the managed block and
 * the state file in .policyascode/ say so. Either file alone could have been edited by anyone.
 */
export function createdHooksBefore(record: string | undefined, stateText: string | undefined): boolean {
  const parse = (t: string | undefined): HookState | undefined => {
    if (!t) return undefined;
    try {
      return JSON.parse(t) as HookState;
    } catch {
      return undefined;
    }
  };
  return parse(record)?.createdHooks === true && parse(stateText)?.createdHooks === true;
}
