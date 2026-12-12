// Cases the PromptCompute hub and this CLI must decide the same way. The hub repository writes
// policy-vectors.v1.json; this copy is the same bytes. Copy it again when its version rises.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/eval/index.js';
import { loadPolicy } from '../src/merge/index.js';
import { durationSeconds } from '../src/schema/index.js';
import { FIXTURES } from './helpers.js';

interface Body {
  default?: Record<string, unknown>;
  rules?: Array<Record<string, unknown>>;
}
interface Vectors {
  format: string;
  spec: string;
  decide: Array<{ name: string; policy: Body; overlays?: Body[]; action: string; args?: Record<string, unknown>; env?: string; context?: Record<string, unknown>; expect: { effect: string; rule: string; route?: { approvers: string[]; required_approvals: number; timeout_seconds: number } } }>;
  validate: Array<{ name: string; policy: Body; ok: boolean; push?: boolean; overlay?: Body }>;
  durations: Array<{ value: string; seconds: number | null }>;
}
const v = JSON.parse(readFileSync(join(FIXTURES, 'shared', 'policy-vectors.v1.json'), 'utf8')) as Vectors;

const md = (b: Body, parent?: string) =>
  ['---', 'policy: v', `spec: "${v.spec}"`, ...(parent ? [`extends: ${parent}`] : []), ...(b.default ? [`default: ${JSON.stringify(b.default)}`] : []), '---', '', '```rules', ...(b.rules ?? []).map((r) => `- ${JSON.stringify(r)}`), '```', ''].join('\n');

/** The org file and its overlays, each extending the one before. */
function load(policy: Body, overlays: Body[] = [], forPush = false) {
  const files = [policy, ...overlays].map((b, i) => md(b, i ? `P${i - 1}.md` : undefined));
  return loadPolicy(`P${files.length - 1}.md`, {
    cwd: process.cwd(),
    readFile: (abs) => files[Number(/P(\d+)\.md$/.exec(abs)?.[1] ?? -1)],
    ...(forPush ? { forPush } : {}),
  });
}
const errors = (p: ReturnType<typeof load>) => p.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.message}`);

describe('the cases shared with the hub', () => {
  it('is the format this test reads', () => {
    expect(v).toMatchObject({ format: 'policyascode-vectors/v1', spec: '0.2' });
    expect(v.decide.length).toBeGreaterThan(50);
  });

  it.each(v.decide.map((c) => [c.name, c] as const))('decides: %s', (_name, c) => {
    const p = load(c.policy, c.overlays);
    expect(errors(p)).toEqual([]);
    const d = evaluate(p, { action: c.action, args: c.args ?? {}, env: c.env, context: c.context });
    expect({ effect: d.effect, rule: d.rule === '(default)' ? 'default' : d.rule }).toEqual({ effect: c.expect.effect, rule: c.expect.rule });
    if (c.expect.route) {
      // The route the hub would send the request on: the deciding rule's own.
      const r = d.matched ?? p.default!;
      expect({ approvers: d.approvers, required_approvals: r.required_approvals ?? 1, timeout_seconds: durationSeconds(r.timeout ?? '24h') }).toEqual(c.expect.route);
    }
  });

  it.each(v.validate.map((c) => [c.name, c] as const))('validates: %s', (_name, c) => {
    const overlays = c.overlay ? [c.overlay] : [];
    if (c.push) expect(errors(load(c.policy, overlays))).toEqual([]);
    const found = errors(load(c.policy, overlays, c.push));
    if (c.ok) expect(found).toEqual([]);
    else expect(found).not.toEqual([]);
  });

  it.each(v.durations.map((c) => [c.value, c] as const))('duration %s', (_name, c) => {
    const p = load({ default: { effect: 'require_approval', approvers: ['role:owner'], timeout: c.value } }, [], true);
    if (c.seconds === null) expect(errors(p)).not.toEqual([]);
    else expect(errors(p)).toEqual([]);
  });
});
