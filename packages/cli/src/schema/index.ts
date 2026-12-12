import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { packageRoot } from '../version.js';
import type { Diagnostic, Effect, Loc, ParsedPolicy, ParsedRule, RuleBody } from '../types.js';
import { EFFECTS } from '../types.js';
import { checkActionPattern, oldKeysIn, OLD_ACTION_KEYS } from '../eval/index.js';
import { checkExpr, parseExpr, ExprError } from '../eval/expr.js';

export const TARGET_NAMES = ['claude-code', 'codex', 'cursor', 'copilot', 'json'] as const;

export const CRITICAL_PREFIXES = [
  'code.deploy.',
  'database.migration.',
  'access.',
  'credentials.',
  'bank.',
  'payment.',
  'payout.',
  'members.',
  'comms.public_statement.',
] as const;

/** Path of the JSON Schema shipped with the package. */
export const schemaPath = join(packageRoot(), 'policy.schema.json');

export function loadSchema(): Record<string, unknown> {
  return JSON.parse(readFileSync(schemaPath, 'utf8')) as Record<string, unknown>;
}

const RULE_KEYS = ['id', 'match', 'effect', 'approvers', 'required_approvals', 'timeout', 'escalate', 'on_expire', 'risk'];
const DEFAULT_KEYS = RULE_KEYS.filter((k) => k !== 'id' && k !== 'match');
const FRONT_MATTER_KEYS = ['policy', 'applies_to', 'extends', 'default', 'spec'];
const TEST_KEYS = ['name', 'action', 'args', 'env', 'expect'];
const DURATION = /^([0-9]+(s|m|h|d|w))+$/;
const APPROVER = /^(group|role):\S+$/;

/** True when an action pattern can match an action in a critical class. */
export function touchesCritical(pattern: string): boolean {
  const wildcard = pattern.endsWith('*');
  const prefix = wildcard ? pattern.slice(0, -1) : pattern;
  return CRITICAL_PREFIXES.some((c) => prefix.startsWith(c) || (wildcard && c.startsWith(prefix)));
}

/** Validate one parsed file. Merge checks (extends, duplicate ids across files) live in merge/. */
export function validateParsed(p: ParsedPolicy): Diagnostic[] {
  const out: Diagnostic[] = [];
  const top: Loc = { file: p.file, line: 1, column: 1 };
  const fm = p.frontMatter;
  const fmLoc = (key: string): Loc => p.frontMatterKeyLocs[`${key}#value`] ?? p.frontMatterKeyLocs[key] ?? top;
  const err = (loc: Loc, code: string, message: string) => out.push({ ...loc, severity: 'error', code, message });
  const warn = (loc: Loc, code: string, message: string) => out.push({ ...loc, severity: 'warning', code, message });

  if (fm.policy === undefined) {
    err(top, 'front-matter/policy', 'front matter needs "policy: <name>"');
  } else if (typeof fm.policy !== 'string' || fm.policy.trim() === '') {
    err(fmLoc('policy'), 'front-matter/policy', '"policy" must be a non-empty string');
  }
  if (fm.spec !== undefined && String(fm.spec) !== '0.1') {
    err(fmLoc('spec'), 'front-matter/spec', `this CLI reads spec "0.1", not "${String(fm.spec)}"`);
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
  for (const key of Object.keys(fm)) {
    if (!FRONT_MATTER_KEYS.includes(key)) {
      warn(p.frontMatterKeyLocs[key] ?? top, 'front-matter/unknown-key', `unknown front matter key "${key}"; known keys: ${FRONT_MATTER_KEYS.join(', ')}`);
    }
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
      checkRuleFields(fm.default, () => loc, err, 'default');
      if (fm.default.effect === 'auto_approve') {
        warn(loc, 'critical/auto-approve', 'default is auto_approve, which also covers critical actions (code.deploy.*, payment.* and others); PromptReports will still hold those for a person');
      }
    }
  }

  const seen = new Map<string, Loc>();
  for (const rule of p.rules) {
    validateRule(rule, p.file, seen, err, warn);
  }

  for (const t of p.tests) {
    const at = (k: string): Loc => t.keyLocs[`${k}#value`] ?? t.keyLocs[k] ?? t.loc;
    const b = t.body;
    if (!isObject(b)) {
      err(t.loc, 'test/not-a-map', 'each test must be a map with "action" and "expect"');
      continue;
    }
    for (const key of Object.keys(b)) {
      if (!TEST_KEYS.includes(key)) err(t.keyLocs[key] ?? t.loc, 'test/unknown-field', `unknown field "${key}" in test; allowed: ${TEST_KEYS.join(', ')}`);
    }
    if (typeof b.action !== 'string' || b.action === '') {
      err(at('action'), 'test/action', 'a test needs "action: <action key>"');
    } else if (b.action.includes('*') || checkActionPattern(b.action)) {
      err(at('action'), 'test/action', `"${b.action}" is not a concrete action key (no "*" in tests)`);
    } else if (OLD_ACTION_KEYS[b.action]) {
      warn(at('action'), 'action/old-key', oldKeyMessage(b.action));
    }
    if (b.args !== undefined && !isObject(b.args)) err(at('args'), 'test/args', '"args" must be a map');
    if (b.env !== undefined && !isObject(b.env)) err(at('env'), 'test/env', '"env" must be a map');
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

function validateRule(rule: ParsedRule, file: string, seen: Map<string, Loc>, err: Report, warn: Report): void {
  const b = rule.body;
  const at = (k: string): Loc => rule.keyLocs[`${k}#value`] ?? rule.keyLocs[k] ?? rule.loc;
  if (!isObject(b)) {
    err(rule.loc, 'rule/not-a-map', 'each rule must be a map with id, match and effect');
    return;
  }
  for (const key of Object.keys(b)) {
    if (!RULE_KEYS.includes(key)) {
      err(rule.keyLocs[key] ?? rule.loc, 'rule/unknown-field', `unknown field "${key}"; allowed: ${RULE_KEYS.join(', ')}`);
    }
  }
  if (typeof b.id !== 'string' || b.id.trim() === '') {
    err(at('id'), 'rule/id', 'a rule needs "id: <unique name>"');
  } else {
    const prev = seen.get(b.id);
    if (prev) err(at('id'), 'rule/duplicate-id', `rule id "${b.id}" is already used at ${prev.file}:${prev.line}:${prev.column}`);
    else seen.set(b.id, at('id'));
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
      const problem = checkActionPattern(action);
      if (problem) err(at('match.action'), 'rule/action', problem);
      else if (OLD_ACTION_KEYS[action]) warn(at('match.action'), 'action/old-key', oldKeyMessage(action));
      else for (const k of oldKeysIn(action)) warn(at('match.action'), 'action/old-key', `${action} matches ${k.now} only through its old name ${k.old}; it still matches, but name ${k.now} (or a pattern such as ${k.now.split('.').slice(0, -1).join('.')}.*) instead`);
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
          for (const e of checkExpr(expr)) err(locAt(e.pos), e.code, e.message);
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
  checkRuleFields(b, at, err, typeof b.id === 'string' ? `rule "${b.id}"` : 'rule');
  if (b.effect === 'auto_approve' && isObject(b.match) && typeof b.match.action === 'string' && touchesCritical(b.match.action)) {
    warn(at('effect'), 'critical/auto-approve', `rule "${String(b.id)}" auto-approves ${b.match.action}, a critical action class; PromptReports will still hold it for a person`);
  }
  void file;
}

/** The warning for an old action key: it still matches, and names the key to use. */
function oldKeyMessage(key: string): string {
  return `${key} is the old name for ${OLD_ACTION_KEYS[key]}; it still matches, but use ${OLD_ACTION_KEYS[key]}, the PromptReports catalog key`;
}

function checkRuleFields(b: RuleBody, at: (k: string) => Loc, err: Report, label: string): void {
  if (b.effect !== undefined && !EFFECTS.includes(b.effect as Effect)) {
    err(at('effect'), 'rule/effect', `"${String(b.effect)}" is not an effect; use ${EFFECTS.join(', ')}`);
  }
  if (b.approvers !== undefined) {
    if (!Array.isArray(b.approvers) || b.approvers.length === 0) {
      err(at('approvers'), 'rule/approvers', 'approvers must be a list such as [group:platform, role:owner]');
    } else {
      for (const a of b.approvers) {
        if (typeof a !== 'string' || !APPROVER.test(a)) err(at('approvers'), 'rule/approvers', `approver "${String(a)}" must look like group:<name> or role:<name>`);
      }
    }
  } else if (b.effect === 'require_approval') {
    err(at('effect'), 'rule/approvers', `${label} is require_approval, so it needs approvers (group:<name> or role:<name>)`);
  }
  if (b.required_approvals !== undefined && (!Number.isInteger(b.required_approvals) || (b.required_approvals as number) < 1)) {
    err(at('required_approvals'), 'rule/required_approvals', 'required_approvals must be a whole number of 1 or more');
  }
  if (b.timeout !== undefined && (typeof b.timeout !== 'string' || !DURATION.test(b.timeout))) {
    err(at('timeout'), 'rule/timeout', `timeout "${String(b.timeout)}" must be a duration such as 30m, 4h or 1d`);
  }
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
        const to = step.to;
        const okTo = (typeof to === 'string' && to.length > 0) || (Array.isArray(to) && to.length > 0 && to.every((x) => typeof x === 'string' && x.length > 0));
        if (!okTo) err(at('escalate'), 'rule/escalate', 'escalate.to must be a name or a list of names');
        for (const key of Object.keys(step)) if (key !== 'after' && key !== 'to') err(at('escalate'), 'rule/escalate', `unknown field "${key}" in escalate`);
      }
    }
  }
  if (b.on_expire !== undefined && b.on_expire !== 'reject' && b.on_expire !== 'deny') {
    err(at('on_expire'), 'rule/on_expire', 'on_expire must be reject or deny');
  }
  if (b.risk !== undefined && b.risk !== 'high' && b.risk !== 'critical') {
    err(at('risk'), 'rule/risk', 'risk must be high or critical');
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
