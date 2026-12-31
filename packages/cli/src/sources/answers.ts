import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROPOSAL_MARK } from '../plan/tasks.js';
import type { Prompter } from '../setup/prompter.js';
import { emptyValue, valueFileFromPolicy, VALUE_SCHEMA } from '../work/value.js';
import { cleanLine, slug } from './build.js';
import type { Answers } from './interview.js';

// What the interview answers put into the plan (wp-201 43.12). "Launched means" and "what must not slip" become launch tasks in the
// person's own words, each with an outcome, and the outcomes get a weight. Both are shown with the answer they came from and written
// only after a yes, one for the tasks and one for the weights and dates. A weight, a launch flag or a date that is already there is
// never changed, and a line that is already in the file is never rewritten.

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

interface Row { line: string; from: string }
interface Weighing extends Row { outcome: string; value?: { weight: number; launchCritical?: true }; ref?: string; date?: string }

/** What the answers would add to the plan. Nothing is written by making this. */
export interface Proposed {
  /** Launch task lines that are not in the file yet, and the file they would make. */
  tasks: Row[];
  tasksText: string;
  /** Weights and needed-by dates the value file does not hold yet. */
  weights: Weighing[];
  valueRel: string;
  value: Record<string, unknown>;
  notes: string[];
}

export function proposeAnswers(root: string, a: Answers): Proposed {
  const items = launchItems(a);
  const out: Proposed = { tasks: [], tasksText: '', weights: [], valueRel: '', value: {}, notes: [] };
  if (!items.length) return out;

  const path = join(root, INTERVIEW_LAUNCH);
  const have = existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '') : null;
  if (have?.startsWith(PROPOSAL_MARK)) {
    out.notes.push(`${INTERVIEW_LAUNCH} is a proposal that is not accepted, so it is left as it is`);
    return out;
  }
  const lines = have === null ? ['# Launch list from your interview', ''] : have.split('\n');
  let next = Math.max(0, ...lines.map((l) => Number(/^- \[[ xX]\] 1\.(\d+) /.exec(l)?.[1] ?? 0)));
  const refs = new Map<string, string>();
  const source = (i: LaunchItem) => `your answer to "${i.critical ? 'Launched means' : 'What must not slip, and by when'}": ${i.text}`;
  for (const i of items) {
    // the outcome is the identity of an item: a line a person edited keeps it, so it is not added a second time
    const line = lines.find((l) => l.includes(`(outcome: ${i.outcome})`));
    const n = line ? /^- \[[ xX]\] (\S+) /.exec(line)?.[1] : `1.${++next}`;
    if (!line) {
      const added = `- [ ] ${n} Owner: ${i.product ? `${slug(i.product)}: ` : ''}${i.critical ? 'Launched means' : 'Must not slip'}: ${i.text} (outcome: ${i.outcome}) (source: your interview)`;
      lines.push(added);
      out.tasks.push({ line: added, from: source(i) });
    }
    if (n) refs.set(i.outcome, `launch-interview ${n}`);
  }
  out.tasksText = `${lines.join('\n')}\n`;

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
  out.valueRel = rel;
  out.value = value;
  const outcomes = isMap(value.outcomes) ? value.outcomes : {};
  const neededBy = isMap(value.neededBy) ? value.neededBy : {};
  for (const i of items) {
    if (!(i.outcome in outcomes)) {
      out.weights.push({ outcome: i.outcome, value: { weight: i.weight, ...(i.critical ? { launchCritical: true as const } : {}) }, line: `${i.outcome}: weight ${i.weight}${i.critical ? ', launch critical' : ''}`, from: source(i) });
    }
    const ref = refs.get(i.outcome);
    if (i.neededBy && ref && !(ref in neededBy)) out.weights.push({ outcome: i.outcome, ref, date: i.neededBy, line: `${ref}: needed by ${i.neededBy}`, from: source(i) });
  }
  return out;
}

export interface Accepted { tasks: boolean; weights: boolean }

/** Writes the groups a person said yes to. Returns the files it changed. */
function writeAccepted(root: string, p: Proposed, yes: Accepted): string[] {
  const wrote: string[] = [];
  if (yes.tasks && p.tasks.length) {
    write(root, INTERVIEW_LAUNCH, p.tasksText);
    wrote.push(INTERVIEW_LAUNCH);
  }
  if (!yes.weights) return wrote;
  const outcomes = isMap(p.value.outcomes) ? { ...p.value.outcomes } : {};
  const neededBy = isMap(p.value.neededBy) ? { ...p.value.neededBy } : {};
  // a date belongs to a task line, so it is written only when the line is in the file
  const path = join(root, INTERVIEW_LAUNCH);
  const lines = existsSync(path) ? readFileSync(path, 'utf8') : '';
  let changed = false;
  for (const w of p.weights) {
    if (w.value) outcomes[w.outcome] = w.value;
    else if (w.ref && lines.includes(`(outcome: ${w.outcome})`)) neededBy[w.ref] = w.date;
    else continue;
    changed = true;
  }
  if (changed) {
    write(root, p.valueRel, `${JSON.stringify({ ...p.value, outcomes, neededBy }, null, 2)}\n`);
    wrote.push(p.valueRel);
  }
  return wrote;
}

/**
 * Shows the tasks and the weights the answers would make, each with its source, and writes a group only after a yes. The default is
 * no, so --yes alone accepts nothing. Called after the last question, so a run that stops part way asks again.
 */
export async function applyInterview(root: string, a: Answers, prompter: Prompter, out: (line: string) => void): Promise<void> {
  const p = proposeAnswers(root, a);
  for (const n of p.notes) out(`note: ${n}`);
  // both lists are printed before the first question, so a person sees the whole of it
  const show = (title: string, rows: Row[]) => {
    if (!rows.length) return;
    out(title);
    for (const r of rows) {
      out(`  ${r.line}`);
      out(`    from ${r.from}`);
    }
  };
  show(`Launch tasks from your answers, for ${INTERVIEW_LAUNCH}:`, p.tasks);
  show(`Weights and dates from your answers, for ${p.valueRel} (yours to set; one already there is never changed):`, p.weights);
  // an assistant's answers are kept, so its key changes with the list: a yes holds only for what was shown
  const key = (name: string, rows: Row[]) => (prompter.said ? `${name}.${createHash('sha256').update(rows.map((r) => r.line).join('\n')).digest('hex').slice(0, 8)}` : name);
  const yes: Accepted = { tasks: false, weights: false };
  if (p.tasks.length) yes.tasks = await prompter.confirm(key('interview.write_tasks', p.tasks), 'Write these launch tasks into the plan?', false);
  if (p.weights.length) yes.weights = await prompter.confirm(key('interview.write_weights', p.weights), 'Write these weights and dates?', false);
  for (const f of writeAccepted(root, p, yes)) out(`wrote ${f} from your answers`);
  if (p.tasks.length && !yes.tasks) out('The launch tasks were not written. To see them again: policyascode sources interview');
  if (p.weights.length && !yes.weights) out('The weights and dates were not written. To see them again: policyascode sources interview');
}

/** Writes both groups, for a caller that already holds the person's yes. */
export function applyAnswers(root: string, a: Answers): { wrote: string[]; notes: string[] } {
  const p = proposeAnswers(root, a);
  return { wrote: writeAccepted(root, p, { tasks: true, weights: true }), notes: p.notes };
}
