import { createHash } from 'node:crypto';

/**
 * Task ids, and the three way merge of a plan by task (wp-201 32.8).
 *
 * A task line may end with an id marker, `<!-- id: t-1a2b3c -->`. The id stays with the task when it is renumbered, moved or
 * reworded, so two copies of a plan can be merged task by task. A task with no marker is known by its number inside its file.
 *
 * The merge takes the last common copy (base) and two changed copies (ours and theirs) of a tasks.md. For each task:
 *   - the same on both sides, or changed on one side only: take the change (a task removed on one side only is removed);
 *   - changed on both sides, differently: a conflict card, holding the base and both versions.
 * Two edits to different tasks never conflict. When any task conflicts, nothing is merged: `text` is null, so nothing can be
 * written over either side. The order of tasks follows the side that reordered them; when both reordered, ours wins the order
 * (an order is not content, and no task is lost by it). Text between tasks (headings, notes) is merged the same way, by the task it
 * follows.
 *
 * Pure: it reads and writes no file. `mergePlanTrees` in commands/plan-merge.ts does that.
 */

/** The id inside a marker, like t-1a2b3c. */
const ID_VALUE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,40}$/;
const TASK_LINE = /^- \[( |x|X)\] (\d+(?:\.\d+)*[a-z]?)\s+/;

/** Finds the marker at the end of a line by string search, not by a pattern that scans the whole line. */
function markerAt(line: string): { start: number; id: string } | null {
  const t = line.trimEnd();
  if (!t.endsWith('-->')) return null;
  const start = t.lastIndexOf('<!--');
  if (start < 0) return null;
  const inner = t.slice(start + 4, -3).trim();
  if (!inner.startsWith('id:')) return null;
  const id = inner.slice(3).trim();
  return ID_VALUE.test(id) ? { start, id } : null;
}

/** The id a task line carries, or null. */
export function idOfLine(line: string): string | null {
  return markerAt(line)?.id ?? null;
}

/** The task text without its id marker. */
export function withoutId(line: string): string {
  const m = markerAt(line);
  return m ? line.slice(0, m.start).trimEnd() : line;
}

export interface Block {
  /** The key the merge matches on: the id, else `n:<number>`, with `#2`, `#3` for a repeat. A text block is `t:<key of the task it follows>`. */
  key: string;
  kind: 'task' | 'text';
  /** For a task: its id marker, or null. */
  id: string | null;
  num: string | null;
  lines: string[];
}

const isHeading = (l: string): boolean => /^#{1,6}\s/.test(l);
const isListItem = (l: string): boolean => /^[-*]\s/.test(l);

/** Splits a tasks.md into task blocks and the text between them. Every line lands in exactly one block, so joining them gives the file back. */
export function splitBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: Block[] = [];
  const seen = new Map<string, number>();
  let anchor = '^';
  let textBlock: Block | null = null;
  let i = 0;
  const flushText = () => { if (textBlock) { out.push(textBlock); textBlock = null; } };
  while (i < lines.length) {
    const line = lines[i] as string;
    const m = TASK_LINE.exec(line);
    if (m) {
      flushText();
      const id = idOfLine(line);
      let key = id ?? `n:${m[2]}`;
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      if (n > 1) key = `${key}#${n}`;
      const block: Block = { key, kind: 'task', id, num: m[2] as string, lines: [line] };
      i++;
      while (i < lines.length) {
        const next = lines[i] as string;
        if (!next.trim() || TASK_LINE.test(next) || isHeading(next) || isListItem(next)) break;
        block.lines.push(next);
        i++;
      }
      out.push(block);
      anchor = key;
    } else {
      if (!textBlock) textBlock = { key: `t:${anchor}`, kind: 'text', id: null, num: null, lines: [] };
      textBlock.lines.push(line);
      i++;
    }
  }
  flushText();
  return out;
}

export interface ConflictCard {
  /** The task's key: its id or `n:<number>`; a text block is `t:<key>`. */
  key: string;
  /** The task number as ours has it, else theirs, else base. */
  num: string | null;
  file: string;
  kind: 'both-edited' | 'edited-and-removed' | 'both-added';
  base: string | null;
  ours: string | null;
  theirs: string | null;
}

export interface MergeResult {
  /** The merged text, or null when any task conflicts. */
  text: string | null;
  conflicts: ConflictCard[];
  /** Keys whose content came from theirs, from ours, and removed on one side. For the summary a person reads. */
  tookTheirs: string[];
  tookOurs: string[];
}

const join = (b: Block | undefined): string | null => (b ? b.lines.join('\n') : null);

/** A three way merge of one tasks.md by task. `file` only labels the conflict cards. Pure. */
export function mergePlanText(base: string, ours: string, theirs: string, file = 'tasks.md'): MergeResult {
  const B = splitBlocks(base);
  const O = splitBlocks(ours);
  const T = splitBlocks(theirs);
  const byKey = (bs: Block[]) => new Map(bs.map((b) => [b.key, b] as const));
  const bm = byKey(B);
  const om = byKey(O);
  const tm = byKey(T);
  const taskKeys = (bs: Block[]) => bs.filter((b) => b.kind === 'task').map((b) => b.key);
  const bo = taskKeys(B);
  const oo = taskKeys(O);
  const to = taskKeys(T);

  const conflicts: ConflictCard[] = [];
  const tookTheirs: string[] = [];
  const tookOurs: string[] = [];
  const merged = new Map<string, string | null>();
  const keys = new Set<string>([...bm.keys(), ...om.keys(), ...tm.keys()]);
  for (const key of keys) {
    const b = join(bm.get(key));
    const o = join(om.get(key));
    const t = join(tm.get(key));
    let value: string | null;
    if (o === t) value = o;
    else if (o === b) { value = t; tookTheirs.push(key); }
    else if (t === b) { value = o; tookOurs.push(key); }
    else {
      value = o;
      conflicts.push({
        key, num: (om.get(key) ?? tm.get(key) ?? bm.get(key))?.num ?? null, file,
        kind: b === null ? 'both-added' : o === null || t === null ? 'edited-and-removed' : 'both-edited',
        base: b, ours: o, theirs: t,
      });
    }
    merged.set(key, value);
  }
  if (conflicts.length) return { text: null, conflicts, tookTheirs, tookOurs };

  // the order of the tasks that survive
  const alive = (k: string) => merged.get(k) !== null && merged.get(k) !== undefined && !k.startsWith('t:');
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const common = (xs: string[], ys: string[]) => xs.filter((k) => ys.includes(k));
  const theirsMoved = !same(common(to, bo), common(bo, to));
  const oursMoved = !same(common(oo, bo), common(bo, oo));
  const [primary, other] = theirsMoved && !oursMoved ? [to, oo] : [oo, to];
  const order = primary.filter(alive);
  for (const k of other.filter(alive)) {
    if (order.includes(k)) continue;
    // place it after the nearest task before it, on its own side, that is already placed
    const at = other.indexOf(k);
    let after = -1;
    for (let j = at - 1; j >= 0; j--) { const p = order.indexOf(other[j] as string); if (p >= 0) { after = p; break; } }
    order.splice(after + 1, 0, k);
  }

  // the text between tasks, by the task it follows; text whose task is gone moves to the nearest task before it that stays
  const textBy = new Map<string, string>();
  const heldFor = (anchor: string): string => {
    if (anchor === '^' || order.includes(anchor)) return anchor;
    for (const list of [oo, to, bo]) {
      const at = list.indexOf(anchor);
      for (let j = at - 1; j >= 0; j--) if (order.includes(list[j] as string)) return list[j] as string;
      if (at >= 0) break;
    }
    return '^';
  };
  for (const [key, v] of merged) {
    if (!key.startsWith('t:') || v === null || v === undefined) continue;
    const to2 = heldFor(key.slice(2));
    textBy.set(to2, textBy.has(to2) ? `${textBy.get(to2)}\n${v}` : v);
  }
  const lines: string[] = [];
  const text0 = textBy.get('^');
  if (text0 !== undefined) lines.push(text0);
  for (const k of order) {
    lines.push(merged.get(k) as string);
    const after = textBy.get(k);
    if (after !== undefined) lines.push(after);
  }
  const eol = ours.includes('\r\n') ? '\r\n' : '\n';
  return { text: lines.join('\n').replace(/\n/g, eol), conflicts, tookTheirs, tookOurs };
}

/** What a person reads for one conflict: the task and the three versions. */
export function renderCard(c: ConflictCard): string {
  const what = c.kind === 'both-added' ? 'both sides added a task with this id and wrote it differently' : c.kind === 'edited-and-removed' ? 'one side edited it and the other removed it' : 'both sides edited it';
  const show = (label: string, v: string | null) => `  ${label}: ${v === null ? '(not there)' : v.split('\n').join('\n         ')}`;
  return [`Conflict in ${c.file}, task ${c.num ?? c.key}${c.key.startsWith('n:') ? '' : ` (id ${c.key})`}: ${what}.`, show('base  ', c.base), show('ours  ', c.ours), show('theirs', c.theirs)].join('\n');
}

/** The id a task with none gets: `t-` and the first hex digits of a hash of its change, number and text. Longer when that id is taken. */
export function makeId(change: string, num: string, text: string, taken: ReadonlySet<string>): string {
  const h = createHash('sha256').update(`${change}\n${num}\n${text}`).digest('hex');
  for (let n = 6; n <= h.length; n += 2) {
    const id = `t-${h.slice(0, n)}`;
    if (!taken.has(id)) return id;
  }
  return `t-${h}`;
}

/** The text of a tasks.md with an id marker on every task line that has none. Existing ids are kept. `taken` collects all ids so they stay unique. */
export function addIds(text: string, change: string, taken: Set<string>): { text: string; added: number } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (const l of lines) { const id = TASK_LINE.test(l) ? idOfLine(l) : null; if (id) taken.add(id); }
  let added = 0;
  const out = lines.map((l) => {
    const m = TASK_LINE.exec(l);
    if (!m || idOfLine(l)) return l;
    const id = makeId(change, m[2] as string, l.slice(m[0].length), taken);
    taken.add(id);
    added++;
    return `${l.trimEnd()} <!-- id: ${id} -->`;
  });
  return { text: out.join('\n').replace(/\n/g, eol), added };
}
