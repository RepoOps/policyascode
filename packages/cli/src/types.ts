import type { MergedGtm } from './gtm/index.js';

/** Versions of the POLICY.md format this package reads. A file with no `spec` is 0.1. */
export type Spec = '0.1' | '0.2';
export const SPECS: readonly Spec[] = ['0.1', '0.2'];

export type Risk = 'low' | 'medium' | 'high' | 'critical';

export type Effect = 'auto_approve' | 'require_approval' | 'deny';

export const EFFECTS: readonly Effect[] = ['auto_approve', 'require_approval', 'deny'];

/** Strictness order: deny > require_approval > auto_approve. */
export const STRICTNESS: Record<Effect, number> = {
  auto_approve: 0,
  require_approval: 1,
  deny: 2,
};

export interface Loc {
  file: string;
  line: number;
  column: number;
}

export interface Diagnostic extends Loc {
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface Escalation {
  after: string;
  to: string | string[];
}

/** The rule fields as written in a rules block. */
export interface RuleBody {
  id?: string;
  match?: { action?: string; when?: string };
  effect?: Effect;
  approvers?: string[];
  required_approvals?: number;
  timeout?: string;
  escalate?: Escalation[];
  on_expire?: 'reject' | 'deny';
  risk?: Risk;
  note?: string;
  [key: string]: unknown;
}

export interface Rule {
  id: string;
  match: { action: string; when?: string };
  effect: Effect;
  approvers?: string[];
  required_approvals?: number;
  timeout?: string;
  escalate?: Escalation[];
  on_expire?: 'reject' | 'deny';
  /** low and medium are spec 0.2. */
  risk?: Risk;
  /** Spec 0.2: a sentence on why the rule is there. */
  note?: string;
}

export interface ParsedRule {
  /** Raw YAML value, validated later. */
  body: RuleBody;
  loc: Loc;
  /** Location of individual keys, e.g. "id", "effect", "match.action", "match.when". */
  keyLocs: Record<string, Loc>;
  /** Column offset of the first character of the when expression inside its line, if known. */
  whenLoc?: Loc;
  sectionIndex: number;
}

export type TestExpect = Effect;

export interface TestCaseBody {
  action?: string;
  args?: Record<string, unknown>;
  /** A map in spec 0.1, a word in spec 0.2. */
  env?: Record<string, unknown> | string;
  /** Spec 0.2: facts about where the action runs. */
  context?: Record<string, unknown>;
  expect?: Effect;
  name?: string;
  [key: string]: unknown;
}

export interface ParsedTest {
  body: TestCaseBody;
  loc: Loc;
  keyLocs: Record<string, Loc>;
  sectionIndex: number;
}

export interface Section {
  heading: string | null;
  level: number;
  /** Prose with rules and tests blocks removed. */
  prose: string;
  line: number;
  /** Set when `policyascode init` copied this prose from an agent file. */
  importedFrom?: string;
}

export interface FrontMatter {
  policy?: string;
  applies_to?: string[];
  extends?: string;
  default?: RuleBody;
  spec?: string;
  [key: string]: unknown;
}

export interface ParsedPolicy {
  file: string;
  source: string;
  frontMatter: FrontMatter;
  frontMatterKeyLocs: Record<string, Loc>;
  sections: Section[];
  rules: ParsedRule[];
  tests: ParsedTest[];
  diagnostics: Diagnostic[];
}

export interface MergedRule extends Rule {
  /** Which file the rule came from. */
  file: string;
  /** The policy name of that file. */
  policy: string;
  loc: Loc;
  section: Section;
  /** Set on a rule a pack added, as `name@major`. */
  pack?: string;
}

export interface MergedTest {
  action: string;
  args: Record<string, unknown>;
  /** A map in spec 0.1. In spec 0.2 a word, or undefined when the case names none. */
  env?: Record<string, unknown> | string;
  context?: Record<string, unknown>;
  expect: TestExpect;
  name?: string;
  loc: Loc;
}

export interface MergedPolicy {
  /** Name of the entry policy. */
  policy: string;
  spec: Spec;
  file: string;
  /** Files in merge order: parent first. */
  chain: string[];
  appliesTo?: string[];
  default?: Rule & { file: string; policy: string };
  /** All rules, parent file first, in file order. */
  rules: MergedRule[];
  /** Rules grouped by file, parent first. Each file is evaluated on its own; the strictest result wins. */
  layers: Array<{ file: string; policy: string; rules: MergedRule[] }>;
  tests: MergedTest[];
  sections: Array<Section & { file: string }>;
  /** Spec 0.2: the merged `gtm` section, when a file in the chain has one. */
  gtm?: MergedGtm;
  /** The rule packs the files name, in the order loaded. Left out when no file names one. */
  packs?: Array<{ name: string; major: number; digest: string; file: string }>;
  digest: string;
  diagnostics: Diagnostic[];
}

export interface Decision {
  effect: Effect;
  /** Rule id, "(default)" or "(no rule)". */
  rule: string;
  approvers: string[];
  matched?: MergedRule;
  /**
   * Every file's first matching rule, parent first. In spec 0.2 the org default can be stricter
   * than these; then `matched` is undefined and `rule` is "(default)" or "(no rule)".
   */
  matches?: MergedRule[];
}
