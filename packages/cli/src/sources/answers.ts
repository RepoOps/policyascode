import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROPOSAL_MARK } from '../plan/tasks.js';
import { emptyValue, valueFileFromPolicy, VALUE_SCHEMA } from '../work/value.js';
import { cleanLine, slug } from './build.js';
import type { Answers } from './interview.js';

// What the interview answers put into the plan (wp-201 43.12). "Launched means" and "what must not slip" become launch tasks in the
// person's own words, each with an outcome, and the outcomes get a weight. A weight, a launch flag or a date that is already there
// is never changed, and a line that is already in the file is never rewritten.

export const INTERVIEW_LAUNCH = 'openspec/changes/launch-interview/tasks.md';
/** The weight of an outcome that says what launched means, and of one that must not slip. A person can change either. */
export const LAUNCH_WEIGHT = 5;
export const SLIP_WEIGHT = 4;

export interface LaunchItem {
  /** The product the person named in front of it, or ''. */
  product: string;
  text: string;
  outcome: string;
  weight: number;
  critical: boolean;
  neededBy: string | null;
}

const NOTHING = /^(nothing|none|no|not sure|unsure|n\/a|tbd|-)\.?$/i;

/** A statement without the stops at its end, cut by hand so a long run of them costs one pass. */
function unstop(s: string): string {
  let end = s.length;
  while (end > 0 && '.!?'.includes(s[end - 1] as string)) end--;
  return s.slice(0, end);
}

/** One answer as its separate statements: by sentence or semicolon. */
const statements = (answer: string | undefined): string[] => (answer ?? '').split(/;|(?<=[.!?])\s+(?=[A-Z0-9])/).map((s) => unstop(s.trim())).filter((s) => s.length > 3 && !NOTHING.test(s));

/** The launch items the answers hold. Pure. */
export function launchItems(a: Answers): LaunchItem[] {
  const out: LaunchItem[] = [];
  const seen = new Set<string>();
  const add = (answer: string | undefined, kind: 'launched' | 'slip') => {
    for (const statement of statements(answer)) {
      const named = /^([^:]{1,30}):\s+(\S.*)$/.exec(statement);
      const product = named && named[1]!.trim().split(/\s+/).length <= 3 ? named[1]!.trim() : '';
      const rest = cleanLine(product ? named![2]! : statement);
      const date = /\b(\d{4}-\d{2}-\d{2})\b/.exec(rest)?.[1] ?? null;
      const outcome = `${kind === 'launched' ? 'launched' : 'on-time'}-${slug(product || rest)}`;
      if (rest.length < 4 || seen.has(outcome)) continue;
      seen.add(outcome);
      out.push({ product, text: rest, outcome, weight: kind === 'launched' ? LAUNCH_WEIGHT : SLIP_WEIGHT, critical: kind === 'launched', neededBy: date && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ? date : null });
    }
  };
  add(a.launched, 'launched');
  add(a.cannot_slip, 'slip');
  return out;
}

function write(root: string, rel: string, text: string): void {
  let at = root;
  for (const part of rel.split('/')) {
    at = join(at, part);
    if (existsSync(at) && lstatSync(at).isSymbolicLink()) throw new Error(`${rel} goes through a link; not writing through it`);
  }
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, text);
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** applyAnswers, saying what it wrote. Called after the last question, so a run that stops part way asks again. */
export function applyInterview(root: string, a: Answers, out: (line: string) => void): void {
  const applied = applyAnswers(root, a);
  for (const f of applied.wrote) out(`wrote ${f} from your answers`);
  for (const n of applied.notes) out(`note: ${n}`);
}

/** Writes the launch tasks and the value weights of the answers. Returns the files it changed, and what it could not do. */
export function applyAnswers(root: string, a: Answers): { wrote: string[]; notes: string[] } {
  const items = launchItems(a);
  const out: { wrote: string[]; notes: string[] } = { wrote: [], notes: [] };
  if (!items.length) return out;

  const path = join(root, INTERVIEW_LAUNCH);
  const have = existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '') : null;
  if (have?.startsWith(PROPOSAL_MARK)) return { wrote: [], notes: [`${INTERVIEW_LAUNCH} is a proposal that is not accepted, so it is left as it is`] };
  const lines = have === null ? ['# Launch list from your interview', ''] : have.split('\n');
  let next = Math.max(0, ...lines.map((l) => Number(/^- \[[ xX]\] 1\.(\d+) /.exec(l)?.[1] ?? 0)));
  const refs = new Map<string, string>();
  let added = 0;
  for (const i of items) {
    // the outcome is the identity of an item: a line a person edited keeps it, so it is not added a second time
    const line = lines.find((l) => l.includes(`(outcome: ${i.outcome})`));
    const n = line ? /^- \[[ xX]\] (\S+) /.exec(line)?.[1] : `1.${++next}`;
    if (!line) {
      lines.push(`- [ ] ${n} Owner: ${i.product ? `${slug(i.product)}: ` : ''}${i.critical ? 'Launched means' : 'Must not slip'}: ${i.text} (outcome: ${i.outcome}) (source: your interview)`);
      added++;
    }
    if (n) refs.set(i.outcome, `launch-interview ${n}`);
  }
  if (added) {
    write(root, INTERVIEW_LAUNCH, `${lines.join('\n')}\n`);
    out.wrote.push(INTERVIEW_LAUNCH);
  }

  const policy = join(root, 'POLICY.md');
  const rel = valueFileFromPolicy(existsSync(policy) ? readFileSync(policy, 'utf8') : '');
  const file = join(root, rel);
  let value: Record<string, unknown> = { ...emptyValue() };
  if (existsSync(file)) {
    try {
      const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (!isMap(v) || v.schema !== VALUE_SCHEMA) throw new Error('not a value file');
      value = v;
    } catch {
      out.notes.push(`${rel} could not be read, so no weight was added to it`);
      return out;
    }
  }
  const outcomes = isMap(value.outcomes) ? { ...value.outcomes } : {};
  const neededBy = isMap(value.neededBy) ? { ...value.neededBy } : {};
  let changed = false;
  for (const i of items) {
    if (!(i.outcome in outcomes)) {
      outcomes[i.outcome] = { weight: i.weight, ...(i.critical ? { launchCritical: true } : {}) };
      changed = true;
    }
    const ref = refs.get(i.outcome);
    if (i.neededBy && ref && !(ref in neededBy)) {
      neededBy[ref] = i.neededBy;
      changed = true;
    }
  }
  if (changed) {
    write(root, rel, `${JSON.stringify({ ...value, outcomes, neededBy }, null, 2)}\n`);
    out.wrote.push(rel);
  }
  return out;
}
