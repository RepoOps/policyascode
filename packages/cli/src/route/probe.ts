import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { invocation, type Adapter, type Invocation } from './adapter.js';

/**
 * Tests an assistant before its adapter is promised: does it run headless, take a model flag, and report usage and cost. The run is passed
 * in, so a test uses a fake and nothing here starts a real assistant. The result is a dated note and a line in a file next to the factory
 * record. An adapter declared in POLICY.md is used by `work run --go` only when its latest probe passed; Claude Code is built in.
 */

export const PROBE_SCHEMA = 'policyascode-assistant-probe/v1';
export const PROBE_PATH = join('openspec', 'factory', 'assistant-probes.jsonl');
export const PROBE_PROMPT = 'Reply with one word.';

export interface ProbeRun {
  code: number | null;
  timedOut: boolean;
  /** What the assistant printed. */
  output: string;
}

export type ProbeRunner = (inv: Invocation, input: string) => Promise<ProbeRun>;

export interface Check {
  ok: boolean;
  detail: string;
}

export interface ProbeResult {
  schema: typeof PROBE_SCHEMA;
  adapter: string;
  vendor: string;
  /** YYYY-MM-DD. */
  date: string;
  model: string | null;
  headless: Check;
  modelFlag: Check;
  usage: Check;
  cost: Check;
  passed: boolean;
}

/** Runs the checks. Two runs at most: one with no model, to see headless, usage and cost, and one with the model flag. */
export async function probeAdapter(adapter: Adapter, o: { run: ProbeRunner; date: string; model?: string | null }): Promise<ProbeResult> {
  const base = await o.run(invocation(adapter), PROBE_PROMPT).catch((e: unknown): ProbeRun => ({ code: null, timedOut: false, output: String(e instanceof Error ? e.message : e) }));
  const ran = base.code === 0 && !base.timedOut && base.output.trim().length > 0;
  const known = !ran && !base.timedOut && base.code !== null ? (adapter.failure?.(base.output, base.code)?.message ?? null) : null;
  const headless: Check = ran ? { ok: true, detail: 'ran with a prompt on standard input and exited 0' } : { ok: false, detail: known ?? (base.timedOut ? 'did not finish in time' : base.code === null ? 'could not be started' : base.code !== 0 ? `exited ${base.code}` : 'printed nothing') };
  const usedBase = ran ? adapter.parse(base.output) : null;
  const usage: Check = !usedBase ? { ok: false, detail: 'no run to read' } : usedBase.tokens ? { ok: true, detail: 'token counts were read from its output' } : { ok: false, detail: 'its output had no token counts the adapter could read' };
  const cost: Check = !usedBase ? { ok: false, detail: 'no run to read' } : adapter.reportsDollars === false && usedBase.factoryCredits !== undefined ? { ok: true, detail: 'it reports Factory credits, not dollars; a dollar cost needs the price table' } : usedBase.costUsd !== null ? { ok: true, detail: 'a cost was read from its output' } : { ok: false, detail: 'its output had no cost; runs would be estimated from the price table' };

  let modelFlag: Check;
  if (!adapter.modelFlag) modelFlag = { ok: false, detail: 'the adapter declares no model flag' };
  else if (!o.model) modelFlag = { ok: false, detail: 'no model was given to test the flag with; pass one with --model' };
  else if (!ran) modelFlag = { ok: false, detail: 'the first run failed, so the flag was not tested' };
  else {
    const r = await o.run(invocation(adapter, { model: o.model }), PROBE_PROMPT).catch((e: unknown): ProbeRun => ({ code: null, timedOut: false, output: String(e instanceof Error ? e.message : e) }));
    const reported = r.code === 0 && !r.timedOut ? adapter.parse(r.output).model : null;
    if (r.code !== 0 || r.timedOut) modelFlag = { ok: false, detail: `the run with ${adapter.modelFlag} ${o.model} ${r.timedOut ? 'did not finish' : `exited ${r.code}`}` };
    else if (!reported && adapter.reportsModel === false) {
      const warned = /^.*\bwarn(?:ing)?\b.*\bmodel\b.*$/im.exec(r.output);
      modelFlag = warned ? { ok: false, detail: `it warned: ${warned[0].trim().slice(0, 160)}` } : { ok: true, detail: `${adapter.modelFlag} ${o.model} was accepted; its output does not name the model that ran` };
    } else if (!reported) modelFlag = { ok: false, detail: 'its output does not say which model ran, so the flag cannot be confirmed' };
    else if (!reported.toLowerCase().includes(o.model.toLowerCase())) modelFlag = { ok: false, detail: `asked for ${o.model} and the output names ${reported}` };
    else modelFlag = { ok: true, detail: `${adapter.modelFlag} ${o.model} ran that model` };
  }
  return { schema: PROBE_SCHEMA, adapter: adapter.id, vendor: adapter.vendor, date: o.date, model: o.model ?? null, headless, modelFlag, usage, cost, passed: headless.ok && modelFlag.ok && usage.ok && cost.ok };
}

/** The dated note for the plan, in one line. */
export function probeNote(r: ProbeResult): string {
  const part = (name: string, c: Check) => `${name} ${c.ok ? 'pass' : `fail (${c.detail})`}`;
  const head = `Tested ${r.date}: ${r.adapter} (${r.vendor}): ${part('headless', r.headless)}, ${part('model flag', r.modelFlag)}, ${part('usage', r.usage)}, ${part('cost', r.cost)}.`;
  return `${head} ${r.passed ? 'It passes: an adapter may be used.' : 'It does not pass: no adapter is promised for it.'}`;
}

export function appendProbe(file: string, r: ProbeResult): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(r)}\n`, 'utf8');
}

/** The newest probe of an adapter, or null. A later line wins; a line that does not read is skipped. */
export function latestProbe(file: string, adapterId: string): ProbeResult | null {
  if (!existsSync(file)) return null;
  let best: ProbeResult | null = null;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line) as ProbeResult;
      if (v && v.schema === PROBE_SCHEMA && v.adapter === adapterId && typeof v.passed === 'boolean') best = v;
    } catch {
      /* skip */
    }
  }
  return best;
}

/** Whether `work run --go` may use the adapter: Claude Code always, Droid and a declared one only after a probe that passed. */
export function promised(adapter: Adapter, file: string): { ok: boolean; reason: string | null } {
  if (adapter.builtin && !adapter.needsProbe) return { ok: true, reason: null };
  const p = latestProbe(file, adapter.id);
  if (!p) return { ok: false, reason: `adapter "${adapter.id}" has not been tested; run "policyascode work probe ${adapter.id} --model <model> --go" first` };
  if (!p.passed) return { ok: false, reason: `adapter "${adapter.id}" failed its probe on ${p.date}: ${probeNote(p)}` };
  return { ok: true, reason: null };
}
