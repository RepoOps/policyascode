import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { packageRoot } from '../version.js';
import type { Diagnostic, Effect, Loc, ParsedPolicy, ParsedRule, RuleBody, Spec } from '../types.js';
import { EFFECTS, SPECS } from '../types.js';
import { checkActionPattern, oldKeysIn, OLD_ACTION_KEYS } from '../eval/index.js';
import { checkExpr, hostedIn, parseExpr, rootNames, ExprError, HOSTED_NAMES, type Expr } from '../eval/expr.js';
import { criticalClasses, listedKeysDecided, someKeys, touchesCritical } from './critical.js';
import { packProblem, parsePackRef } from '../packs/index.js';
import { checkSection, SETTINGS_SECTIONS, type SettingsSection } from './sections.js';
import { checkGtm } from '../gtm/index.js';
import { checkRoles } from '../roles/index.js';
import { checkOrchestration } from '../work/orchestration.js';
import { checkFactory, checkWork } from '../work/section.js';
import { pinProblem } from '../semver.js';
import { VERSION } from '../version.js';
import { checkModels } from '../route/models.js';

export { CRITICAL_PREFIXES, criticalClasses, criticalKeys, touchesCritical } from './critical.js';

export const TARGET_NAMES = ['claude-code', 'codex', 'cursor', 'copilot', 'json', 'droid', 'warp', 'salesascode', 'ofs'] as const;

/** Path of the JSON Schema for the newest spec version, shipped with the package. */
export const schemaPath = join(packageRoot(), 'policy.schema.json');

/** The JSON Schema for a spec version. Default: the newest. */
export function loadSchema(spec: Spec = '0.2'): Record<string, unknown> {
  const path = spec === '0.1' ? join(packageRoot(), 'policy.schema.v0.1.json') : schemaPath;
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

const RULE_KEYS = ['id', 'match', 'effect', 'approvers', 'required_approvals', 'timeout', 'escalate', 'on_expire', 'risk'];
const DEFAULT_KEYS = RULE_KEYS.filter((k) => k !== 'id' && k !== 'match');
const FRONT_MATTER_KEYS = ['policy', 'applies_to', 'extends', 'default', 'spec', 'policyascode'];
const TEST_KEYS = ['name', 'action', 'args', 'env', 'expect'];
const DURATION = /^([0-9]+(s|m|h|d|w))+$/;
const APPROVER = /^(group|role):\S+$/;

const APPROVER_V02 = /^(group|role|member|user):\S+$/;
/** The roles the hub knows. It refuses any other `role:`. */
export const HUB_ROLES = ['owner', 'admin', 'policy_editor', 'approver', 'auditor', 'developer'] as const;
/** The hub's limits: longest wait, most approvals, longest note. */
const MAX_WAIT_S = 90 * 86_400;
const MAX_APPROVALS = 10;
const MAX_NOTE = 200;
const MAX_RULES = 200;
const MAX_STEPS = 5;
const MAX_WHEN = 2000;
const MAX_GLOB = 200;
const MAX_GLOB_WILDCARDS = 8;
/** The approver form the hub takes. */
const HUB_APPROVER = /^(group|role|member|user):[A-Za-z0-9_.@+-]{1,120}$/;
/** The words the hub gives `env`: the environment of the API key. */
const HUB_ENVS = ['production', 'test'];

/**
 * How `default: auto_approve` is reported when it leaves critical keys to the default (spec 0.2).
 * A rule that auto-approves a listed key is always an error. The default is a warning, because
 * most coding agent files allow what no rule covers and no one lists every key by hand. The hub
 * refuses both at push, so `validate --for-push` makes this an error too.
 */
const DEFAULT_ON_LISTED_KEYS: 'warning' | 'error' = 'warning';

export interface ValidateOptions {
  /** Report what the hub refuses at push as an error. */
  forPush?: boolean;
  /** The version the `policyascode` pin is checked against. Default: the running package. Tests set it. */
  installed?: string;
}

/** The spec version a file names. No `spec` is 0.1; one this package cannot read is undefined. */
export function specOf(p: ParsedPolicy): Spec | undefined {
  const s = p.frontMatter.spec;
  return s === undefined ? '0.1' : SPECS.find((x) => x === String(s));
}

/** Seconds in a duration such as 1h30m. */
export function durationSeconds(d: string): number {
  const unit: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 };
  let total = 0;
  let digits = 0;
  for (const c of d) {
    if (c >= '0' && c <= '9') digits = digits * 10 + Number(c);
    else {
      total += digits * (unit[c] ?? 0);
      digits = 0;
    }
  }
  return total;
}

/** Validate one parsed file. Merge checks (extends, duplicate ids across files) live in merge/. */
export function validateParsed(p: ParsedPolicy, opts: ValidateOptions = {}): Diagnostic[] {
  const out: Diagnostic[] = [];
  const top: Loc = { file: p.file, line: 1, column: 1 };
  const fm = p.frontMatter;
  const fmLoc = (key: string): Loc => p.frontMatterKeyLocs[`${key}#value`] ?? p.frontMatterKeyLocs[key] ?? top;
  const err = (loc: Loc, code: string, message: string) => out.push({ ...loc, severity: 'error', code, message });
  const warn = (loc: Loc, code: string, message: string) => out.push({ ...loc, severity: 'warning', code, message });

  const spec = specOf(p) ?? '0.1';
  const v02 = spec !== '0.1';
  /** A problem only the hub has with the file: an error for a push, a warning in 0.2, nothing in 0.1. */
  const push: Report = (loc, code, message) => {
    if (opts.forPush) err(loc, code, message);
    else if (v02) warn(loc, code, message);
  };
  /** Said only before a push: the hub takes the file, but the rule does not work there. */
  const note: Report = (loc, code, message) => {
    if (opts.forPush) warn(loc, code, message);
  };
  const ctx: Ctx = { spec, forPush: opts.forPush === true, err, warn, push, note };

  if (fm.policy === undefined) {
    err(top, 'front-matter/policy', 'front matter needs "policy: <name>"');
  } else if (typeof fm.policy !== 'string' || fm.policy.trim() === '') {
    err(fmLoc('policy'), 'front-matter/policy', '"policy" must be a non-empty string');
  }
  if (specOf(p) === undefined) {
    err(fmLoc('spec'), 'front-matter/spec', `this CLI reads spec ${SPECS.map((s) => `"${s}"`).join(' and ')}, not "${String(fm.spec)}"`);
  }
  if (fm.applies_to !== undefined) {
    if (!Array.isArray(fm.applies_to) || fm.applies_to.some((t) => typeof t !== 'string')) {
      err(fmLoc('applies_to'), 'front-matter/applies_to', '"applies_to" must be a list of target names');
    } else {
      for (const t of fm.applies_to) {
        if (!(TARGET_NAMES as readonly string[]).includes(t)) {
          warn(fmLoc('applies_to'), 'front-matter/unknown-target', `unknown target "${t}"; known targets: ${TARGET_NAMES.join(', ')}`);
        }
      }
    }
  }
  if (fm.extends !== undefined && (typeof fm.extends !== 'string' || fm.extends.trim() === '')) {
    err(fmLoc('extends'), 'front-matter/extends', '"extends" must be a path to a parent POLICY.md');
  }
  if (fm.policyascode !== undefined) {
    const problem = pinProblem(fm.policyascode, opts.installed ?? VERSION);
    if (problem) err(fmLoc('policyascode'), problem.code, problem.message);
    if (opts.forPush) err(fmLoc('policyascode'), 'push/pin', 'the hub does not read the "policyascode" pin and refuses a file with a key it does not know. Remove it before a push');
  }
  for (const key of Object.keys(fm)) {
    if (FRONT_MATTER_KEYS.includes(key)) continue;
    const at = p.frontMatterKeyLocs[key] ?? top;
    if (key === 'gtm') {
      if (v02) {
        for (const problem of checkGtm(fm.gtm, { overlay: fm.extends !== undefined })) err(at, 'gtm/section', problem);
        if (opts.forPush) err(at, 'push/gtm', 'the hub does not read the gtm section yet and refuses a file with a section it does not know. The gtm section reaches Sales as Code through the salesascode target');
      } else warn(at, 'front-matter/unknown-key', '"gtm" needs spec: "0.2"; a 0.1 file ignores it');
      continue;
    }
    if (key === 'roles') {
      for (const problem of checkRoles(fm.roles)) err(at, 'roles/section', problem);
      if (isObject(fm.roles) && Array.isArray(fm.roles.team_owners) && fm.roles.team_owners.length === 0) warn(at, 'roles/no-owner', 'the organization has no team owner; run "policyascode roles assign <login> team-owner"');
      if (opts.forPush) err(at, 'push/roles', 'the hub does not read the roles section yet and refuses a file with a key it does not know. Remove "roles" before a push');
      continue;
    }
    if (key === 'work') {
      for (const problem of checkWork(fm.work)) err(at, 'work/section', problem);
      if (opts.forPush) err(at, 'push/work', 'the hub does not read the work section yet and refuses a file with a key it does not know. Remove "work" before a push');
      continue;
    }
    if (key === 'factory') {
      for (const problem of checkFactory(fm.factory, 'factory', fm.work)) err(at, 'factory/section', problem);
      if (opts.forPush) err(at, 'push/factory', 'the hub does not read the factory section yet and refuses a file with a key it does not know. Remove "factory" before a push');
      continue;
    }
    if (key === 'orchestration') {
      for (const problem of checkOrchestration(fm.orchestration)) err(at, 'orchestration/section', problem);
      if (opts.forPush) err(at, 'push/orchestration', 'the hub does not read the orchestration section yet and refuses a file with a key it does not know. Remove "orchestration" before a push');
      continue;
    }
    if (key === 'models') {
      for (const problem of checkModels(fm.models)) err(at, 'models/section', problem);
      if (opts.forPush) err(at, 'push/models', 'the hub does not read the models section yet and refuses a file with a key it does not know. Remove "models" before a push');
      continue;
    }
    if (key === 'packs') {
      if (!v02) {
        warn(at, 'front-matter/unknown-key', '"packs" needs spec: "0.2"; a 0.1 file ignores it');
        continue;
      }
      const list = fm.packs;
      if (!Array.isArray(list) || list.length === 0) {
        err(at, 'packs/list', '"packs" must be a list of pack references such as deploys-only-through-the-deploy-workflow@1');
        continue;
      }
      const names = new Set<string>();
      for (const ref of list) {
        const problem = packProblem(ref);
        if (problem) {
          err(at, 'packs/unknown', problem);
          continue;
        }
        const name = parsePackRef(ref as string)!.name;
        if (names.has(name)) err(at, 'packs/duplicate', `pack "${name}" is listed twice; pin one major version`);
        names.add(name);
      }
      if (opts.forPush) err(at, 'push/packs', 'the hub does not read packs yet and refuses a file with a key it does not know. Remove "packs" before a push');
      continue;
    }
    if ((SETTINGS_SECTIONS as readonly string[]).includes(key)) {
      if (v02) {
        for (const problem of checkSection(key as SettingsSection, fm[key])) err(at, 'front-matter/section', problem);
        if (key === 'critical_classes' && isObject(fm[key]) && !sameClasses(fm[key])) {
          push(at, 'front-matter/critical-classes', 'critical_classes is read only, and it differs from the list this CLI ships; the hub refuses that at push. Remove the section');
        }
      } else warn(at, 'front-matter/unknown-key', `"${key}" needs spec: "0.2"; a 0.1 file ignores it`);
      continue;
    }
    warn(at, 'front-matter/unknown-key', `unknown front matter key "${key}"; known keys: ${[...FRONT_MATTER_KEYS, ...(v02 ? [...SETTINGS_SECTIONS, 'gtm', 'packs'] : []), 'roles', 'models', 'work', 'factory', 'orchestration'].join(', ')}`);
  }
  if (fm.default !== undefined) {
    const loc = fmLoc('default');
    if (!isObject(fm.default)) {
      err(loc, 'default/not-a-map', '"default" must be a map with at least "effect"');
    } else {
      for (const key of Object.keys(fm.default)) {
        if (key === 'id' || key === 'match') err(loc, 'default/field', `"default" has no "${key}"; it applies when no rule matches`);
        else if (!DEFAULT_KEYS.includes(key)) err(loc, 'default/unknown-field', `unknown field "${key}" in default`);
      }
      checkRuleFields(fm.default, () => loc, ctx, 'default');
      if (fm.default.effect === 'auto_approve' && !v02 && !opts.forPush) {
        warn(loc, 'critical/auto-approve', 'default is auto_approve, which also covers critical actions (code.deploy.*, payment.* and others); PromptReports will still hold those for a person');
      }
    }
  }

  if (opts.forPush && fm.default === undefined && fm.extends === undefined) {
    err(top, 'push/default', 'the hub needs "default:" in the org file, with at least "effect"');
  }

  if (p.rules.length > MAX_RULES) push(p.rules[MAX_RULES]!.loc, 'push/rules', `the hub takes at most ${MAX_RULES} rules in a file, and this one has ${p.rules.length}`);

  const listed = v02 || opts.forPush ? checkListedKeys(p, ctx, fmLoc('default'), opts) : new Set<ParsedRule>();
  const seen = new Map<string, Loc>();
  for (const rule of p.rules) {
    validateRule(rule, seen, ctx, listed.has(rule));
  }

  for (const t of p.tests) {
    const at = (k: string): Loc => t.keyLocs[`${k}#value`] ?? t.keyLocs[k] ?? t.loc;
    const b = t.body;
    if (!isObject(b)) {
      err(t.loc, 'test/not-a-map', 'each test must be a map with "action" and "expect"');
      continue;
    }
    for (const key of Object.keys(b)) {
      const known = v02 ? [...TEST_KEYS, 'context'] : TEST_KEYS;
      if (!known.includes(key)) err(t.keyLocs[key] ?? t.loc, 'test/unknown-field', `unknown field "${key}" in test; allowed: ${known.join(', ')}`);
    }
    if (typeof b.action !== 'string' || b.action === '') {
      err(at('action'), 'test/action', 'a test needs "action: <action key>"');
    } else if (b.action.includes('*') || checkActionPattern(b.action, spec)) {
      err(at('action'), 'test/action', `"${b.action}" is not a concrete action key (${b.action.includes('*') ? 'no "*" in tests' : checkActionPattern(b.action, spec)})`);
    } else if (OLD_ACTION_KEYS[b.action]) {
      (opts.forPush ? err : warn)(at('action'), 'action/old-key', oldKeyMessage(b.action, opts.forPush));
    }
    if (b.args !== undefined && !isObject(b.args)) err(at('args'), 'test/args', '"args" must be a map');
    if (b.env !== undefined && !v02 && !isObject(b.env)) err(at('env'), 'test/env', '"env" must be a map');
    if (b.env !== undefined && v02 && (typeof b.env !== 'string' || b.env === '')) {
      err(at('env'), 'test/env', isObject(b.env) ? '"env" is a word in spec 0.2, such as production; put the map under "context"' : '"env" must be a word, such as production');
    }
    if (b.context !== undefined && v02 && !isObject(b.context)) err(at('context'), 'test/context', '"context" must be a map');
    const e = b.expect;
    if (e === undefined) {
      err(t.loc, 'test/expect', `a test needs "expect: <effect>" (${EFFECTS.join(', ')})`);
    } else if (typeof e === 'string') {
      if (!EFFECTS.includes(e as Effect)) err(at('expect'), 'test/expect', `"${e}" is not an effect; use ${EFFECTS.join(', ')}`);
    } else {
      err(at('expect'), 'test/expect', `"expect" must be one of ${EFFECTS.join(', ')}`);
    }
  }
  return out;
}

type Report = (loc: Loc, code: string, message: string) => void;

interface Ctx {
  spec: Spec;
  forPush: boolean;
  err: Report;
  warn: Report;
  push: Report;
  note: Report;
}

/**
 * Spec 0.2: no rule may auto-approve a key on the critical list, counting each rule that can
 * decide the key. Returns the rules it reported. Only the org file's rules count: a child file
 * may not auto-approve at all.
 */
function checkListedKeys(p: ParsedPolicy, ctx: Ctx, defaultLoc: Loc, opts: ValidateOptions): Set<ParsedRule> {
  const bad = new Set<ParsedRule>();
  if (p.frontMatter.extends !== undefined) return bad;
  const rules = p.rules.filter((r) => isObject(r.body) && isObject(r.body.match) && typeof r.body.match.action === 'string');
  const { byRule, byDefault } = listedKeysDecided(rules.map((r) => ({ action: r.body.match!.action!, when: r.body.match!.when, effect: r.body.effect })));
  for (const [i, keys] of byRule) {
    const r = rules[i]!;
    ctx.err(
      r.keyLocs['effect#value'] ?? r.loc,
      'critical/listed-key',
      `rule "${String(r.body.id)}" auto-approves ${someKeys(keys)}, on the critical list that always waits for a person. Use deny or require_approval, or put a rule for ${keys.length === 1 ? 'it' : 'them'} with no "when" before this one`,
    );
    bad.add(r);
  }
  const d = p.frontMatter.default;
  if (isObject(d) && d.effect === 'auto_approve' && byDefault.length) {
    const report = opts.forPush || DEFAULT_ON_LISTED_KEYS === 'error' ? ctx.err : ctx.warn;
    report(
      defaultLoc,
      'critical/default',
      `default auto-approves ${byDefault.length} keys on the critical list, such as ${byDefault.slice(0, 2).join(' and ')}. The hub refuses this default at push. To fix it, set the default to require_approval with approvers and add auto_approve rules for what agents may do alone`,
    );
  }
  return bad;
}

/** True when a critical_classes section lists the same keys as the list this CLI ships. */
function sameClasses(v: Record<string, unknown>): boolean {
  const want = criticalClasses().classes;
  const norm = (c: Record<string, unknown>) => JSON.stringify(Object.keys(c).sort().map((k) => [k, Array.isArray(c[k]) ? [...(c[k] as unknown[])].map(String).sort() : c[k]]));
  return norm(v) === norm(want);
}

function validateRule(rule: ParsedRule, seen: Map<string, Loc>, ctx: Ctx, listed: boolean): void {
  const { spec, err, warn, push, forPush } = ctx;
  // The hub knows only the new names, so a rule with an old key never matches there.
  const oldKey = forPush ? err : warn;
  const v02 = spec !== '0.1';
  const allowed = v02 ? [...RULE_KEYS, 'note'] : RULE_KEYS;
  const b = rule.body;
  const at = (k: string): Loc => rule.keyLocs[`${k}#value`] ?? rule.keyLocs[k] ?? rule.loc;
  if (!isObject(b)) {
    err(rule.loc, 'rule/not-a-map', 'each rule must be a map with id, match and effect');
    return;
  }
  for (const key of Object.keys(b)) {
    if (!allowed.includes(key)) {
      err(rule.keyLocs[key] ?? rule.loc, 'rule/unknown-field', `unknown field "${key}"; allowed: ${allowed.join(', ')}${key === 'note' ? ' ("note" needs spec: "0.2")' : ''}`);
    }
  }
  if (typeof b.id !== 'string' || b.id.trim() === '') {
    err(at('id'), 'rule/id', 'a rule needs "id: <unique name>"');
  } else {
    const prev = seen.get(b.id);
    if (prev) err(at('id'), 'rule/duplicate-id', `rule id "${b.id}" is already used at ${prev.file}:${prev.line}:${prev.column}`);
    else seen.set(b.id, at('id'));
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(b.id)) push(at('id'), 'push/id', `the hub refuses rule id "${b.id}" at push; use lower case letters, digits, "-" and "_", up to 64 characters`);
  }
  if (!isObject(b.match)) {
    err(b.match === undefined ? rule.loc : at('match'), 'rule/match', 'a rule needs "match:" with at least "action"');
  } else {
    for (const key of Object.keys(b.match)) {
      if (key !== 'action' && key !== 'when') err(rule.keyLocs[`match.${key}`] ?? at('match'), 'rule/match', `unknown field "match.${key}"; allowed: action, when`);
    }
    const action = b.match.action;
    if (typeof action !== 'string') {
      err(at('match'), 'rule/action', 'match.action must be an action key such as shell.command.run or code.deploy.*');
    } else {
      const problem = checkActionPattern(action, spec);
      if (problem) err(at('match.action'), 'rule/action', problem);
      else if (action.startsWith('*.')) push(at('match.action'), 'push/action', `the hub refuses a key that starts with "*.", such as ${action}; name the first part, or use "*" alone`);
      else if (OLD_ACTION_KEYS[action]) oldKey(at('match.action'), 'action/old-key', oldKeyMessage(action, forPush));
      else for (const k of oldKeysIn(action)) oldKey(at('match.action'), 'action/old-key', `${action} matches ${k.now} only through its old name ${k.old}; ${forPush ? 'the hub has no old names, so there it never matches:' : 'it still matches, but'} name ${k.now} (or a pattern such as ${k.now.split('.').slice(0, -1).join('.')}.*) instead`);
    }
    const when = b.match.when;
    if (when !== undefined && when !== null) {
      if (typeof when !== 'string') {
        err(at('match.when'), 'when/type', 'match.when must be a string expression');
      } else {
        const base = rule.whenLoc ?? at('match.when');
        const single = !when.includes('\n');
        const locAt = (pos: number): Loc => (single ? { ...base, column: base.column + pos } : base);
        try {
          const expr = parseExpr(when);
          for (const e of checkExpr(expr, spec)) err(locAt(e.pos), e.code, e.message);
          if (when.length > MAX_WHEN) push(at('match.when'), 'push/when', `the hub takes a condition of up to ${MAX_WHEN} characters, and this one has ${when.length}`);
          checkForHub(expr, (pos) => locAt(pos), ctx, b.effect === 'auto_approve');
          if (v02) {
            const names = rootNames(expr);
            const hosted = hostedIn(expr);
            if (hosted.length) {
              const list = [...new Set(hosted.map((n) => n.name))].join(', ');
              warn(locAt(hosted[0]!.pos), 'when/hosted-name', `${list} ${list.includes(',') ? 'are' : 'is'} filled in by the hub only; here ${list.includes(',') ? 'they are' : 'it is'} empty or false, so this rule decides fully only on the hub`);
            }
            const env = names.find((n) => n.name === 'env' && n.object !== undefined);
            if (env) err(locAt(env.pos), 'when/env-word', `env is a word in spec 0.2, such as production; read facts from context${env.object === '[]' ? '' : `, as in context.${env.object}`}`);
          }
        } catch (e) {
          if (e instanceof ExprError) err(locAt(e.pos), e.code, e.message);
          else throw e;
        }
      }
    }
  }
  if (b.effect === undefined) {
    err(rule.loc, 'rule/effect', `a rule needs "effect:" (${EFFECTS.join(', ')})`);
  }
  if (v02 && b.note !== undefined && (typeof b.note !== 'string' || b.note.trim() === '' || b.note.length > MAX_NOTE)) {
    err(at('note'), 'rule/note', `note must be text of up to ${MAX_NOTE} characters`);
  }
  checkRuleFields(b, at, ctx, typeof b.id === 'string' ? `rule "${b.id}"` : 'rule');
  if (!listed && b.effect === 'auto_approve' && isObject(b.match) && typeof b.match.action === 'string' && touchesCritical(b.match.action)) {
    warn(at('effect'), 'critical/auto-approve', `rule "${String(b.id)}" auto-approves ${b.match.action}, a critical action class; PromptReports will still hold it for a person`);
  }
}

/** What in a condition the hub refuses, or reads so that the rule does not do what it says. */
function checkForHub(expr: Expr, at: (pos: number) => Loc, ctx: Ctx, approves: boolean): void {
  const v02 = ctx.spec !== '0.1';
  const missing = (n: Expr): string[] => [
    ...rootNames(n).map((x) => x.name).filter((x) => x === 'env' || x === 'context' || (HOSTED_NAMES as readonly string[]).includes(x)),
    ...hostedIn(n).map((x) => x.name).filter((x) => x.endsWith('()')),
  ];
  const isEnv = (n: Expr) => n.kind === 'ident' && n.name === 'env';
  const words = (n: Expr): Array<{ value: string; pos: number }> =>
    n.kind === 'lit' && typeof n.value === 'string' ? [{ value: n.value, pos: n.pos }] : n.kind === 'list' ? n.items.flatMap(words) : [];
  const contexts = rootNames(expr).filter((n) => n.name === 'context');
  if (v02 && contexts.length) ctx.note(at(contexts[0]!.pos), 'push/context', 'context is always empty on the hub, so there a comparison with it is false');
  const walk = (n: Expr): void => {
    switch (n.kind) {
      case 'list':
        n.items.forEach(walk);
        return;
      case 'member':
        walk(n.object);
        return;
      case 'index':
        walk(n.object);
        walk(n.index);
        return;
      case 'unary': {
        const names = n.op === '!' && approves && v02 ? [...new Set(missing(n.arg))] : [];
        if (names.length) ctx.warn(at(n.pos), 'when/negated-missing', `this rule approves when ${names.join(', ')} is missing, because "!" of a comparison with a missing value is true. Write the case you mean without "!", such as env == 'test'`);
        walk(n.arg);
        return;
      }
      case 'binary':
        if (v02 && ['==', '!=', 'in'].includes(n.op)) {
          for (const w of [...(isEnv(n.left) ? words(n.right) : []), ...(isEnv(n.right) ? words(n.left) : [])]) {
            if (!HUB_ENVS.includes(w.value)) ctx.note(at(w.pos), 'push/env', `env is only ${HUB_ENVS.join(' or ')} on the hub, never "${w.value}", so there ${n.op === '!=' ? 'this comparison is always true' : 'this rule never matches'}`);
          }
        }
        for (const [a, b] of [[n.left, n.right], [n.right, n.left]] as const) {
          if (a.kind === 'ident' && a.name === 'now' && words(b).length) ctx.push(at(n.pos), 'push/now', 'the hub refuses now compared with text; compare it with timestamp values there');
        }
        walk(n.left);
        walk(n.right);
        return;
      case 'call': {
        const pattern = n.name === 'glob' && !n.target ? n.args[1] : undefined;
        if (pattern) {
          if (pattern.kind !== 'lit' || typeof pattern.value !== 'string') ctx.push(at(pattern.pos), 'push/glob', 'the hub refuses a glob() pattern that is not written out in quotes');
          else {
            if (pattern.value.length > MAX_GLOB) ctx.push(at(pattern.pos), 'push/glob', `the hub takes a glob() pattern of up to ${MAX_GLOB} characters`);
            if ((pattern.value.match(/\*+|\?/g) ?? []).length > MAX_GLOB_WILDCARDS) ctx.push(at(pattern.pos), 'push/glob', `the hub takes at most ${MAX_GLOB_WILDCARDS} wildcards in a glob() pattern`);
          }
        }
        if (n.target) walk(n.target);
        n.args.forEach(walk);
        return;
      }
      default:
    }
  };
  walk(expr);
}

/** The warning for an old action key: it still matches, and names the key to use. */
function oldKeyMessage(key: string, forPush = false): string {
  return `${key} is the old name for ${OLD_ACTION_KEYS[key]}; ${forPush ? 'the hub has no old names, so there it never matches:' : 'it still matches, but'} use ${OLD_ACTION_KEYS[key]}, the PromptReports catalog key`;
}

function checkRuleFields(b: RuleBody, at: (k: string) => Loc, ctx: Ctx, label: string): void {
  const { spec, err, push } = ctx;
  const v02 = spec !== '0.1';
  const forms = v02 ? 'group:<name>, role:<name>, member:<id> or user:<email>' : 'group:<name> or role:<name>';
  const checkRole = (a: unknown, loc: Loc) => {
    if (typeof a === 'string' && a.startsWith('role:') && !(HUB_ROLES as readonly string[]).includes(a.slice(5))) {
      push(loc, 'rule/unknown-role', `"${a}" is not a role the hub knows (${HUB_ROLES.join(', ')}), and the hub refuses it at push; for other people use a group, such as group:${a.slice(5)}s`);
    }
  };
  const checkWait = (d: string, loc: Loc, what: string) => {
    const s = durationSeconds(d);
    if (s < 1 || s > MAX_WAIT_S) push(loc, 'rule/duration-limit', `${what} "${d}" is outside 1 second to 90 days, and the hub refuses it at push`);
  };
  if (b.effect !== undefined && !EFFECTS.includes(b.effect as Effect)) {
    err(at('effect'), 'rule/effect', `"${String(b.effect)}" is not an effect; use ${EFFECTS.join(', ')}`);
  }
  if (b.approvers !== undefined) {
    if (!Array.isArray(b.approvers) || b.approvers.length === 0) {
      err(at('approvers'), 'rule/approvers', 'approvers must be a list such as [group:platform, role:owner]');
    } else {
      for (const a of b.approvers) {
        if (typeof a !== 'string' || !(v02 ? APPROVER_V02 : APPROVER).test(a)) err(at('approvers'), 'rule/approvers', `approver "${String(a)}" must look like ${forms}`);
        else if (!HUB_APPROVER.test(a)) push(at('approvers'), 'push/approver', `the hub refuses approver "${a}" at push; after the ":" use letters, digits and _ . @ + -, up to 120 characters`);
        else checkRole(a, at('approvers'));
      }
    }
  } else if (b.effect === 'require_approval') {
    err(at('effect'), 'rule/approvers', `${label} is require_approval, so it needs approvers (${forms})`);
  }
  if (b.required_approvals !== undefined && (!Number.isInteger(b.required_approvals) || (b.required_approvals as number) < 1)) {
    err(at('required_approvals'), 'rule/required_approvals', 'required_approvals must be a whole number of 1 or more');
  } else if (typeof b.required_approvals === 'number' && b.required_approvals > MAX_APPROVALS) {
    if (v02) err(at('required_approvals'), 'rule/required_approvals', `required_approvals may be at most ${MAX_APPROVALS}`);
    else push(at('required_approvals'), 'rule/required_approvals', `the hub takes at most ${MAX_APPROVALS} required_approvals`);
  }
  if (b.timeout !== undefined && (typeof b.timeout !== 'string' || !DURATION.test(b.timeout))) {
    err(at('timeout'), 'rule/timeout', `timeout "${String(b.timeout)}" must be a duration such as 30m, 4h or 1d`);
  } else if (b.timeout !== undefined) checkWait(b.timeout, at('timeout'), 'timeout');
  if (b.escalate !== undefined) {
    if (!Array.isArray(b.escalate)) {
      err(at('escalate'), 'rule/escalate', 'escalate must be a list of { after, to }');
    } else {
      for (const step of b.escalate) {
        if (!isObject(step)) {
          err(at('escalate'), 'rule/escalate', 'each escalate step must be { after, to }');
          continue;
        }
        if (typeof step.after !== 'string' || !DURATION.test(step.after)) err(at('escalate'), 'rule/escalate', 'escalate.after must be a duration such as 30m, 4h or 1d');
        else checkWait(step.after, at('escalate'), 'escalate.after');
        const to = step.to;
        const okTo = (typeof to === 'string' && to.length > 0) || (Array.isArray(to) && to.length > 0 && to.every((x) => typeof x === 'string' && x.length > 0));
        if (!okTo) err(at('escalate'), 'rule/escalate', 'escalate.to must be a name or a list of names');
        else {
          for (const a of Array.isArray(to) ? to : [to]) {
            if (!HUB_APPROVER.test(a)) push(at('escalate'), 'push/escalate', `the hub refuses escalate.to "${a}" at push; it must look like group:<name>, role:<name>, member:<id> or user:<email>`);
            else checkRole(a, at('escalate'));
          }
        }
        for (const key of Object.keys(step)) if (key !== 'after' && key !== 'to') err(at('escalate'), 'rule/escalate', `unknown field "${key}" in escalate`);
      }
    }
  }
  if (Array.isArray(b.escalate) && b.escalate.length) {
    if (b.escalate.length > MAX_STEPS) push(at('escalate'), 'push/escalate', `the hub takes at most ${MAX_STEPS} escalation steps, and this rule has ${b.escalate.length}`);
    const wait = typeof b.timeout === 'string' && DURATION.test(b.timeout) ? durationSeconds(b.timeout) : 86_400;
    let last = 0;
    for (const step of b.escalate) {
      if (!isObject(step) || typeof step.after !== 'string' || !DURATION.test(step.after)) continue;
      const s = durationSeconds(step.after);
      if (s <= last || s >= wait) push(at('escalate'), 'push/escalate', `the hub takes escalation steps in order of time, each before the timeout (${typeof b.timeout === 'string' ? b.timeout : '24h'}); ${step.after} is not`);
      if (s <= last || s >= wait) break;
      last = s;
    }
  }
  if (b.on_expire !== undefined && b.on_expire !== 'reject' && b.on_expire !== 'deny') {
    err(at('on_expire'), 'rule/on_expire', 'on_expire must be reject or deny');
  }
  const risks = v02 ? ['low', 'medium', 'high', 'critical'] : ['high', 'critical'];
  if (b.risk !== undefined && !risks.includes(b.risk)) {
    err(at('risk'), 'rule/risk', v02 ? 'risk must be low, medium, high or critical' : 'risk must be high or critical');
  }
}

function isObject(v: unknown): v is Record<string, any> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function formatDiagnostic(d: Diagnostic, cwd?: string): string {
  const file = cwd ? relativeDisplay(d.file, cwd) : d.file;
  const suffix = d.severity === 'warning' ? ' (warning)' : '';
  return `${file}:${d.line}:${d.column} ${d.code} ${d.message}${suffix}`;
}

function relativeDisplay(file: string, cwd: string): string {
  const norm = (s: string) => s.replace(/\\/g, '/');
  const f = norm(file);
  const c = norm(cwd).replace(/\/$/, '') + '/';
  return f.toLowerCase().startsWith(c.toLowerCase()) ? f.slice(c.length) : f;
}
