import { TargetError } from '../targets/index.js';
import { changesOf, diffed } from '../ui/screens.js';
import { UsageError, compileAll, fsContext, loadWithTargets, selectTargets, type CommandOptions } from './shared.js';

export async function diffCommand(opts: CommandOptions): Promise<number> {
  const loaded = await loadWithTargets(opts, true);
  if (!loaded) return 1;
  const { policy, extra } = loaded;
  const ctx = fsContext(opts.cwd, opts);
  let compiled;
  try {
    compiled = compileAll(policy, ctx, selectTargets(policy, ctx, opts.target, extra));
  } catch (e) {
    if (e instanceof UsageError || e instanceof TargetError) {
      opts.io.err(`error: ${e.message}`);
      return 1;
    }
    throw e;
  }
  let changes = 0;
  const { screen } = opts.io;
  const all: string[] = [];
  const files = [...(policy.generated ? [policy.generated] : []), ...compiled.flatMap((c) => c.files)];
  {
    for (const f of files) {
      if (f.internal) continue;
      const before = ctx.read(f.path);
      if (before === f.content) continue;
      changes++;
      for (const line of unifiedDiff(before ?? '', f.content, before === undefined ? '/dev/null' : `a/${f.path}`, `b/${f.path}`)) screen ? all.push(line) : opts.io.out(line);
    }
  }
  if (screen) screen.print(diffed(changesOf(all), policy.source));
  else if (changes === 0) opts.io.out(`No changes: every target file matches ${policy.source}.`);
  else opts.io.out(`${changes} file${changes === 1 ? '' : 's'} would change. Run "policyascode build" to write ${changes === 1 ? 'it' : 'them'}.`);
  return opts.exitCode && changes > 0 ? 1 : 0;
}

/** A plain unified diff with three lines of context. */
export function unifiedDiff(a: string, b: string, nameA: string, nameB: string): string[] {
  const x = splitLines(a);
  const y = splitLines(b);
  const n = x.length;
  const m = y.length;
  // LCS table, sized for the files this tool writes (a few thousand lines at most).
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = x[i] === y[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  type Op = { t: ' ' | '-' | '+'; s: string; ai: number; bi: number };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      ops.push({ t: ' ', s: x[i]!, ai: i, bi: j });
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      ops.push({ t: '+', s: y[j]!, ai: i, bi: j });
      j++;
    } else {
      ops.push({ t: '-', s: x[i]!, ai: i, bi: j });
      i++;
    }
  }
  const out = [`--- ${nameA}`, `+++ ${nameB}`];
  const ctx = 3;
  let k = 0;
  while (k < ops.length) {
    if (ops[k]!.t === ' ') {
      k++;
      continue;
    }
    let start = Math.max(0, k - ctx);
    let end = k;
    // Extend the hunk while changes are within 2*ctx lines of each other.
    let last = k;
    while (end < ops.length) {
      if (ops[end]!.t !== ' ') last = end;
      else if (end - last > ctx * 2) break;
      end++;
    }
    end = Math.min(ops.length, last + ctx + 1);
    const hunk = ops.slice(start, end);
    const aStart = hunk[0]!.ai;
    const bStart = hunk[0]!.bi;
    const aLen = hunk.filter((o) => o.t !== '+').length;
    const bLen = hunk.filter((o) => o.t !== '-').length;
    out.push(`@@ -${aLen ? aStart + 1 : aStart},${aLen} +${bLen ? bStart + 1 : bStart},${bLen} @@`);
    for (const o of hunk) out.push(o.t + o.s);
    k = end;
    start = end;
  }
  return out;
}

function splitLines(s: string): string[] {
  if (s === '') return [];
  const lines = s.replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}
