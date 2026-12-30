import { hookChecks } from '../../hook/actions.js';
import type { MergedPolicy, MergedRule } from '../../types.js';
import { VERSION } from '../../version.js';
import { claudePermissions } from '../permissions.js';
import { BEGIN, GENERATED_LINE, TargetError, renderBody, upsertBlock, type OutputFile, type Target, type TargetContext } from '../common.js';
import { JsonDoc, handlerLine, updateNestedHook, type HookHandler } from '../hook-files.js';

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
  /** True when the build ran with --report-refusals, so later builds keep the Stop and SessionEnd entries. */
  reportRefusals?: boolean;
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
/**
 * Seconds Claude Code waits for the Stop and SessionEnd entries, which report the refusals of
 * Read and Edit permission entries from the transcript. SessionEnd allows 1.5 seconds unless a
 * hook sets its own timeout; the report itself stops after 5.
 */
export const TRANSCRIPT_HOOK_TIMEOUT = 10;
/** The events the transcript entries run on, in the order build writes them. */
export const TRANSCRIPT_EVENTS = ['Stop', 'SessionEnd'] as const;

/**
 * True when a deny list holds a Read(...) or Edit(...) entry. Claude Code refuses those calls
 * before any hook runs, so only the transcript shows them, and build adds the Stop and
 * SessionEnd entries that report them (when the policyascode hook entry is written at all). A
 * bare Read or Edit takes the tool away, so nothing is refused.
 */
export function needsTranscriptHooks(deny: string[]): boolean {
  return deny.some((e) => /^(Read|Edit)\(/.test(e));
}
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
  const reportRefusals = ctx.reportRefusals ?? removable.reportRefusals;
  const spec = hooked.size > 0 ? hookSpec(ctx, existingHookLine(settingsText, custom)) : undefined;
  const enforcedBy = (r: MergedRule) => {
    const entries = byRule.get(r.id);
    if (hooked.has(r.id)) return `the policyascode PreToolUse hook in ${SETTINGS}${entries ? `, and the permission ${entries.length === 1 ? 'entry' : 'entries'} ${entries.join(', ')}` : ''}`;
    return entries ? `${SETTINGS} (${entries.join(', ')})` : undefined;
  };
  const body = renderBody(policy, { skipImportedFrom: (f) => f === CLAUDE_MD, enforcedBy, adviceNote: true });
  const claudeMd = ctx.read(CLAUDE_MD);

  const notes: string[] = [...(spec?.notes ?? [])];
  const failOpen = ctx.hookFailOpen === true;
  if (spec && failOpen) {
    notes.push('The hook entry has no "onFailure": "block" (--hook-fail-open): if the hook cannot run, Claude Code runs the tool call unchecked.');
  }
  let settingsOut: string | undefined;
  let createdHooks = false;
  if (settingsText !== undefined || deny.length > 0 || ask.length > 0 || spec) {
    const r = updateSettings(settingsText, { deny, ask, spec, failOpen, transcript: reportRefusals && needsTranscriptHooks(deny), reportRefusals, custom }, removable, notes);
    settingsOut = r.text;
    createdHooks = r.createdHooks;
  }

  const owned: State = { deny, ask, ...(spec ? { hook: specLine(spec) } : {}), ...(createdHooks ? { createdHooks: true } : {}), ...(reportRefusals ? { reportRefusals: true } : {}) };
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
  /** An earlier build ran with --report-refusals. */
  reportRefusals: boolean;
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
    // Only adds entries, so the committed record alone is enough to keep it.
    reportRefusals: record?.reportRefusals === true || state?.reportRefusals === true,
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
  /** Also write the Stop and SessionEnd entries (see needsTranscriptHooks). */
  transcript: boolean;
  /** --report-refusals is on, given now or recorded by an earlier build. */
  reportRefusals: boolean;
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
    if (want.spec) {
      const hooks: Record<string, unknown> = { PreToolUse: [hookGroup(want.spec, want.failOpen)] };
      if (want.transcript) for (const ev of TRANSCRIPT_EVENTS) hooks[ev] = [{ matcher: '*', hooks: [transcriptHandler(want.spec)] }];
      value.hooks = hooks;
    }
    return { text: JSON.stringify(value, null, 2) + '\n', createdHooks: want.spec !== undefined };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new TargetError(`${SETTINGS} is not valid JSON (${(e as Error).message}); fix it and run build again`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TargetError(`${SETTINGS} must hold a JSON object`);

  const doc = new JsonDoc(text, SETTINGS);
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
  // A Read or Edit deny entry someone wrote by hand refuses calls before any hook too, and a
  // POLICY.md rule may explain the refusal, so the whole deny list counts.
  const denyNow = (doc.value.permissions as { deny?: unknown } | undefined)?.deny;
  const transcript = want.reportRefusals && (want.transcript || needsTranscriptHooks(Array.isArray(denyNow) ? denyNow.filter((e): e is string => typeof e === 'string') : []));
  const createdHooks = updateHook(doc, { ...want, transcript }, removable);
  return { text: doc.text, createdHooks };
}

/**
 * Add, update or remove this target's PreToolUse hook entry: only handlers whose command runs
 * `hook claude-code`. Every other hook stays as it is, and the entry keeps any field a person
 * added. The entry it keeps sits in a group that matches every tool. Returns true when the
 * "hooks" key exists because this target created it.
 */
function updateHook(doc: JsonDoc, want: Wanted, removable: Removable): boolean {
  const isOurs = (h: HookHandler) => {
    const line = handlerLine(h);
    return line !== undefined && isOurHook(line, want.custom);
  };
  let created = updateNestedHook(doc, {
    file: SETTINGS,
    event: 'PreToolUse',
    handler: want.spec ? hookHandler(want.spec, want.failOpen) : undefined,
    managed: ['command', 'args', 'onFailure'],
    isOurs,
    createdHooks: removable.createdHooks,
  });
  // The Stop and SessionEnd entries run the same command; they come and go with the Read and
  // Edit deny entries.
  for (const event of TRANSCRIPT_EVENTS) {
    created = updateNestedHook(doc, {
      file: SETTINGS,
      event,
      handler: want.spec && want.transcript ? transcriptHandler(want.spec) : undefined,
      managed: ['command', 'args', 'onFailure'],
      isOurs,
      createdHooks: created,
    });
  }
  return created;
}

/** The Stop and SessionEnd handler: no "onFailure", since a blocking Stop hook would keep Claude going. */
export function transcriptHandler(spec: HookSpec): HookHandler {
  return { type: 'command', command: spec.command, ...(spec.args ? { args: spec.args } : {}), timeout: TRANSCRIPT_HOOK_TIMEOUT };
}

function specLine(spec: HookSpec): string {
  return [spec.command, ...(spec.args ?? [])].join(' ');
}

function hookHandler(spec: HookSpec, failOpen: boolean): HookHandler {
  return { type: 'command', command: spec.command, ...(spec.args ? { args: spec.args } : {}), timeout: HOOK_TIMEOUT, ...(failOpen ? {} : { onFailure: 'block' }) };
}

function hookGroup(spec: HookSpec, failOpen: boolean): Record<string, unknown> {
  return { matcher: '*', hooks: [hookHandler(spec, failOpen)] };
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
