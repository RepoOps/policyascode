import { matchAction, parseExpr, type Expr } from '../eval/index.js';
import type { Loc, MergedPolicy, MergedRule } from '../types.js';
import { STRICTNESS } from '../types.js';

/**
 * wp-201 16.2, 16.3: a warning for a rule that an earlier rule makes useless.
 *
 * The first matching rule in a file decides, so a later rule that an earlier rule in the same file
 * already matches every call of never decides anything. Each file is read on its own, because
 * across the extends chain every file answers for itself and the strictest answer wins: a rule in
 * a child file is never hidden by a rule in its parent.
 *
 * The check only reads. It changes no rule, no decision and no digest, and a warning never makes a
 * command fail. It reports only what it can prove. When it cannot compare two conditions it says
 * so as a note and never calls the rule fine.
 *
 * Levels, lowest first:
 *   note           the check could not compare a rule's condition with an earlier rule on the same action.
 *   warning        a later rule with the same effect that an earlier rule already decides every call of.
 *   contradiction  a later rule with a different effect that an earlier rule already decides every
 *                  call of. When the later rule is the stricter one, the stricter answer never applies.
 */
export type RuleLintLevel = 'note' | 'warning' | 'contradiction';
export type RuleLintCode = 'rules/shadowed' | 'rules/contradiction' | 'rules/not-compared';

export interface RuleLint {
  level: RuleLintLevel;
  code: RuleLintCode;
  /** The later rule the finding is about. For `not-compared`, the first of the rules it names. */
  rule: string;
  /** The earlier rule that decides the same calls, for a warning or a contradiction. */
  by?: string;
  /** Rule ids a `not-compared` note names. */
  rules?: string[];
  file: string;
  line: number;
  column: number;
  message: string;
}

/** The expression with its positions left out, so two spellings of one condition compare equal. */
function shape(e: Expr): unknown {
  const { pos: _pos, ...rest } = e as Expr & { pos: number };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (Array.isArray(v)) out[k] = v.map((x) => (x && typeof x === 'object' && 'kind' in x ? shape(x as Expr) : x));
    else if (v && typeof v === 'object' && 'kind' in (v as object)) out[k] = shape(v as Expr);
    else out[k] = v;
  }
  return out;
}

type Cond = { kind: 'none' } | { kind: 'expr'; key: string; source: string } | { kind: 'unreadable' };

function conditionOf(rule: MergedRule): Cond {
  const when = rule.match.when;
  if (when === undefined || when === null || String(when).trim() === '') return { kind: 'none' };
  try {
    return { kind: 'expr', key: JSON.stringify(shape(parseExpr(String(when)))), source: String(when) };
  } catch {
    return { kind: 'unreadable' };
  }
}

/**
 * True when every action the later pattern matches is matched by the earlier one. A `*` segment in
 * the later pattern is read as itself, so the earlier pattern covers it only through a `*` of its
 * own. That can miss a cover, never invent one.
 */
function covers(earlier: string, later: string): boolean {
  return matchAction(earlier, later);
}

type Verdict = 'shadows' | 'unknown' | 'no';

/** Whether `earlier` decides every call `later` could match. */
function shadows(earlier: MergedRule, later: MergedRule, spec: MergedPolicy['spec']): Verdict {
  if (!covers(earlier.match.action, later.match.action)) return 'no';
  const e = conditionOf(earlier);
  const l = conditionOf(later);
  if (e.kind === 'unreadable' || l.kind === 'unreadable') return 'unknown';
  if (e.kind === 'none') return 'shadows';
  if (l.kind === 'none') return 'no';
  if (e.key !== l.key) return 'unknown';
  // Spec 0.2 reads glob() paths one way for an approval and another for a hold, so an approval
  // earlier and a hold later on the same glob condition is not provably the same set of calls.
  if (spec === '0.2' && earlier.effect === 'auto_approve' && later.effect !== 'auto_approve' && e.source.includes('glob(')) return 'unknown';
  return 'shadows';
}

function at(rule: MergedRule): Loc {
  return { file: rule.file, line: rule.loc.line, column: rule.loc.column };
}

const TAKEN: Record<string, string> = { auto_approve: 'approves', require_approval: 'asks a person', deny: 'denies' };

export function lintRules(policy: Pick<MergedPolicy, 'rules' | 'layers' | 'spec'>): RuleLint[] {
  const layers = policy.layers ?? [{ rules: policy.rules }];
  const out: RuleLint[] = [];
  const notCompared: MergedRule[] = [];
  for (const layer of layers) {
    const rules = layer.rules;
    rules.forEach((later, j) => {
      let unknownFrom = false;
      let found: MergedRule | undefined;
      for (let i = 0; i < j; i++) {
        const v = shadows(rules[i]!, later, policy.spec);
        if (v === 'shadows') {
          found = rules[i]!;
          break;
        }
        if (v === 'unknown') unknownFrom = true;
      }
      if (found) {
        const stricter = STRICTNESS[later.effect] > STRICTNESS[found.effect];
        const same = later.effect === found.effect;
        const where = `${found.file}:${found.loc.line}`;
        if (same) {
          out.push({
            level: 'warning',
            code: 'rules/shadowed',
            rule: later.id,
            by: found.id,
            ...at(later),
            message: `rule "${later.id}" never decides a call: rule "${found.id}" at ${where} comes first, matches every call it could match and gives the same answer (${TAKEN[later.effect]}). Remove it, or move it above "${found.id}" and narrow "${found.id}".`,
          });
        } else {
          out.push({
            level: 'contradiction',
            code: 'rules/contradiction',
            rule: later.id,
            by: found.id,
            ...at(later),
            message: `rule "${later.id}" ${TAKEN[later.effect]} but never applies: rule "${found.id}" at ${where} comes first, matches every call it could match and ${TAKEN[found.effect]}${stricter ? ', so the stricter answer is never given' : ''}. Move "${later.id}" above "${found.id}" or narrow "${found.id}".`,
          });
        }
      } else if (unknownFrom) {
        notCompared.push(later);
      }
    });
  }
  if (notCompared.length) {
    const ids = notCompared.map((r) => r.id);
    const first = notCompared[0]!;
    const shown = ids.slice(0, 10).map((id) => `"${id}"`).join(', ');
    out.push({
      level: 'note',
      code: 'rules/not-compared',
      rule: first.id,
      rules: ids,
      ...at(first),
      message: `could not check ${ids.length} rule${ids.length === 1 ? '' : 's'} against the earlier rules on the same action, because their conditions differ or cannot be compared: ${shown}${ids.length > 10 ? ` and ${ids.length - 10} more` : ''}. They are not reported as fine; read the order by hand.`,
    });
  }
  const order = { contradiction: 0, warning: 1, note: 2 } as const;
  return out.sort((a, b) => order[a.level] - order[b.level] || a.file.localeCompare(b.file) || a.line - b.line);
}

export function formatRuleLint(l: RuleLint): string {
  return `${l.file}:${l.line}:${l.column} ${l.code} ${l.level}: ${l.message}`;
}
