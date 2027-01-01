import { rankScore, valueOf, type ValueFile } from '../work/value.js';
import type { PlanTask } from './tasks.js';

// What to do first to clear the open list fastest. Three signals, all read from the plan's own words:
//   1. a task frees another when the other's text says it waits on it ("after 2.1", "waits on wp-146 2.4", "blocked by",
//      "needs", "until", "once"), or its own text says "Unlocks 3.10, 3.11";
//   2. the biggest sittings: open owner and operator tasks grouped by repo (or change), so one sitting clears the most;
//   3. the agent tasks that are ready, and which of them free others.
// Only written dependencies count, so the ranking undercounts: a task that frees nothing here may still free something no one
// wrote down. `validate` style help for writing them is on the plan.

const WAIT = /(waits? (?:on|for)|waiting (?:on|for)|after|depends on|blocked by|builds? on|needs|until|once)\b[^.;]{0,60}$/i;
const WAITING_WORDS = /\b(blocked|waits? (?:on|for)|waiting (?:on|for)|needs the owner|owner decision|until the owner|after the owner|on hold|deferred)\b/i;
/** Where a dated note starts: what follows says what happened, not what the task is waiting on. */
const NOTE = /\s\((?:Note|Done|Evidence|Re-checked|Checked|Partly|\d{4}-\d{2}-\d{2})/;

const idOf = (ref: string) => ref.slice(0, ref.lastIndexOf(' '));
const numOf = (ref: string) => ref.slice(ref.lastIndexOf(' ') + 1);

/** Map from the ref of a task to the open tasks it frees. Pure. */
export function freeing(tasks: readonly PlanTask[]): Map<string, Set<string>> {
  const open = tasks.filter((t) => !t.done);
  const byRef = new Map(open.map((t) => [t.ref, t]));
  const byNum = new Map<string, PlanTask[]>();
  for (const t of open) {
    const list = byNum.get(t.num);
    if (list) list.push(t);
    else byNum.set(t.num, [t]);
  }
  const out = new Map<string, Set<string>>();
  const add = (blocker: string, blocked: string) => {
    if (blocker === blocked) return;
    const s = out.get(blocker);
    if (s) s.add(blocked);
    else out.set(blocker, new Set([blocked]));
  };
  const sameChange = (ref: string, num: string) => (byNum.get(num) ?? []).find((c) => idOf(c.ref) === idOf(ref))?.ref ?? null;
  for (const y of open) {
    const named = /`?\b([a-z][a-z0-9]*(?:-[a-z0-9]+)*)`? (\d+\.\d+)\b/g;
    let m: RegExpExecArray | null;
    while ((m = named.exec(y.text))) {
      const id = m[1] ?? '';
      const num = m[2] ?? '';
      const cand = byRef.has(`${id} ${num}`) ? `${id} ${num}` : [...byRef.keys()].find((k) => k.endsWith(` ${num}`) && k.startsWith(id));
      if (cand && WAIT.test(y.text.slice(Math.max(0, m.index - 80), m.index))) add(cand, y.ref);
    }
    const same = /\b(?:after|waits? (?:on|for)|depends on|blocked by|builds? on|needs)\s+(?:`?[a-z0-9-]+`? )?(\d+\.\d+(?:(?:,| and|, and) \d+\.\d+)*)/gi;
    while ((m = same.exec(y.text))) for (const n of (m[1] ?? '').match(/\d+\.\d+/g) ?? []) {
      const k = sameChange(y.ref, n);
      if (k) add(k, y.ref);
    }
  }
  for (const x of open) {
    const m = /\bUnlocks\s+((?:\d+\.\d+(?:,| and|, and)?\s*)+)/i.exec(x.text);
    if (m) for (const n of (m[1] ?? '').match(/\d+\.\d+/g) ?? []) {
      const k = sameChange(x.ref, n);
      if (k) add(x.ref, k);
    }
  }
  return out;
}

/** True when the task's own words, not its dated notes, say it is blocked, deferred or on hold. Pure. */
export const saysWaiting = (t: PlanTask): boolean => WAITING_WORDS.test(t.text.split(NOTE)[0] ?? t.text);

/** Map from the ref of an open task to the open tasks it is written to wait on. Pure. */
export function blockers(tasks: readonly PlanTask[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [blocker, set] of freeing(tasks)) for (const y of set) out.set(y, [...(out.get(y) ?? []), blocker].sort());
  return out;
}

export interface Ranked {
  ref: string;
  kind: PlanTask['kind'];
  text: string;
  repo: string;
  file: string;
  line: number;
  launch: boolean;
  /** How many open tasks this one frees, and the first few. */
  frees: number;
  freesRefs: string[];
  /** The weight of the outcome the task serves (1 when it names none or the value file has no entry), and the rank score that uses it. */
  weight: number;
  score: number;
  /** The outcome is launch critical, so the task ranks first. */
  critical: boolean;
  /** The date the task is needed by, when the value file gives one. */
  neededBy: string | null;
}

export interface Sitting {
  where: string;
  kind: PlanTask['kind'];
  count: number;
  frees: number;
  launch: number;
  refs: string[];
}

export interface Priority {
  open: number;
  done: number;
  total: number;
  dependenciesWritten: number;
  /** Open owner and operator tasks. */
  people: number;
  /** Open agent tasks nothing written holds back. */
  ready: number;
  /** Open agent tasks held back by a written wait or a wait word. */
  waiting: number;
  personFrees: Ranked[];
  personLaunch: Ranked[];
  sittings: Sitting[];
  /** Ready agent tasks, ranked: those that free others first, then launch, then the order of the plan. */
  startNext: Ranked[];
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, s.lastIndexOf(' ', n))} ...`);

/** The ranking the command prints and writes. Pure. */
export function priority(tasks: readonly PlanTask[], opts: { top?: number; startTop?: number; value?: ValueFile; today?: string } = {}): Priority {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const top = opts.top ?? 10;
  const startTop = opts.startTop ?? 25;
  const open = tasks.filter((t) => !t.done);
  const frees = freeing(tasks);
  const openRefs = new Set(open.map((t) => t.ref));
  const blockedBy = new Map<string, number>();
  for (const [blocker, set] of frees) if (openRefs.has(blocker)) for (const y of set) blockedBy.set(y, (blockedBy.get(y) ?? 0) + 1);
  const row = (t: PlanTask): Ranked => {
    const f = frees.get(t.ref)?.size ?? 0;
    const v = valueOf(opts.value, t, today);
    return {
      ref: t.ref, kind: t.kind, text: clip((t.text.split(NOTE)[0] ?? t.text).trim(), 220), repo: t.repo, file: t.file, line: t.line, launch: t.launch,
      frees: f, freesRefs: [...(frees.get(t.ref) ?? [])].slice(0, 6), weight: v.weight, score: rankScore(f, v), critical: v.critical, neededBy: v.neededBy,
    };
  };
  // launch critical first, then the score (what it clears times the weight of its outcome and the rise of its date), then a launch list, then the plan's order
  const cmp = (a: Ranked, b: Ranked) => Number(b.critical) - Number(a.critical) || b.score - a.score || Number(b.launch) - Number(a.launch);

  const people = open.filter((t) => t.kind !== 'agent').map(row);
  const agentOpen = open.filter((t) => t.kind === 'agent');
  const isReady = (t: PlanTask) => !blockedBy.has(t.ref) && !saysWaiting(t);
  const ready = agentOpen.filter(isReady);

  const groups = new Map<string, Sitting>();
  for (const r of people) {
    const where = r.repo || r.ref.slice(0, r.ref.lastIndexOf(' '));
    const k = `${where}|${r.kind}`;
    const g = groups.get(k) ?? { where, kind: r.kind, count: 0, frees: 0, launch: 0, refs: [] };
    g.count++;
    g.frees += r.frees;
    g.launch += r.launch ? 1 : 0;
    if (g.refs.length < 4) g.refs.push(r.ref);
    groups.set(k, g);
  }
  return {
    open: open.length,
    done: tasks.length - open.length,
    total: tasks.length,
    dependenciesWritten: [...frees.values()].reduce((a, s) => a + s.size, 0),
    people: people.length,
    ready: ready.length,
    waiting: agentOpen.length - ready.length,
    personFrees: people.filter((r) => r.frees > 0).sort(cmp).slice(0, top),
    personLaunch: people.filter((r) => r.launch).sort(cmp).slice(0, top),
    sittings: [...groups.values()].sort((a, b) => b.count - a.count || b.frees - a.frees).slice(0, top),
    startNext: ready.map(row).sort(cmp).slice(0, startTop),
  };
}

/** What clearing the open list in `days` days takes a day, against the pace now. Pure. */
export function burnDown(open: number, outPerDay: number, inPerDay: number, days = 30): { days: number; need: number; factor: number | null; clearsInDays: number | null } {
  const need = open / days + inPerDay;
  return { days, need, factor: outPerDay > 0 ? need / outPerDay : null, clearsInDays: outPerDay > inPerDay ? Math.ceil(open / (outPerDay - inPerDay)) : null };
}
