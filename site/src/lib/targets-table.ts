// The targets table on /compilers, made at build time from the CLI's own targets (wp-201
// 13.3). Each target in TARGETS compiles the sample policy in src/data/compilers-sample/ and
// says, through its own enforces and advises lists, which rules the tool checks itself and
// which it only reads as text. A target added to packages/cli/src/targets gets a row with no
// change here.
import { resolve } from 'node:path';
import { TARGETS } from '../../../packages/cli/src/targets/index.ts';
import { loadPolicy, hasErrors } from '../../../packages/cli/src/merge/index.ts';
import type { MergedPolicy, MergedRule } from '../../../packages/cli/src/types.ts';
import { GITHUB } from './site';

export const SAMPLE_PATH = 'site/src/data/compilers-sample/POLICY.md';
// Read as text through Vite, so the bundled build finds it wherever the chunk lands.
import sampleText from '../data/compilers-sample/POLICY.md?raw';

export interface Coverage {
  /** "Enforced", "Advice", or "2 of 6 enforced". */
  label: string;
  strong: boolean;
  /** Plain words for the tooltip: which rules, and what happens to the rest. */
  tip: string;
}

export interface TargetRow {
  name: string;
  files: string[];
  deny: Coverage;
  approval: Coverage;
  prose: { label: string; tip: string };
  source: string;
}

function coverage(rules: MergedRule[], enforced: Set<string>, kind: string): Coverage {
  const on = rules.filter((r) => enforced.has(r.id));
  const off = rules.filter((r) => !enforced.has(r.id));
  const list = (rs: MergedRule[]) => rs.map((r) => `${r.id} (${r.match.action})`).join(', ');
  if (off.length === 0) return { label: 'Enforced', strong: true, tip: `The tool blocks or holds every ${kind} rule in the sample: ${list(on)}` };
  if (on.length === 0) return { label: 'Advice', strong: false, tip: `The tool reads every ${kind} rule in the sample as text and may not follow it` };
  return {
    label: `${on.length} of ${rules.length} enforced`,
    strong: false,
    tip: `Enforced: ${list(on)}. Read as advice: ${list(off)}`,
  };
}

export function samplePolicy(): MergedPolicy {
  const file = resolve('/sample/POLICY.md');
  const policy = loadPolicy(file, { cwd: resolve('/sample'), readFile: (p) => (p === file ? sampleText : undefined) });
  if (hasErrors(policy)) throw new Error(`${SAMPLE_PATH} has errors: ${policy.diagnostics.map((d) => d.message).join('; ')}`);
  return policy;
}

export function targetRows(): TargetRow[] {
  const policy = samplePolicy();
  const ctx = { cwd: '/repo', read: () => undefined, exists: () => false, onPath: () => false };
  const deny = policy.rules.filter((r) => r.effect === 'deny');
  const approval = policy.rules.filter((r) => r.effect === 'require_approval');
  const prose = policy.sections.map((s) => s.prose ?? '').find((p) => p.trim())?.trim().split('\n')[0] ?? '';
  return TARGETS.map((t) => {
    const out = t.compile(policy, ctx).filter((f) => !f.internal);
    const enforced = new Set(t.enforces(policy));
    const advised = new Set(t.advises(policy));
    const unknown = policy.rules.filter((r) => !enforced.has(r.id) && !advised.has(r.id));
    if (unknown.length) throw new Error(`target ${t.name} neither enforces nor advises ${unknown.map((r) => r.id).join(', ')}`);
    const carries = out.filter((f) => prose && f.content.includes(prose));
    const textFiles = carries.filter((f) => !f.path.endsWith('.json'));
    return {
      name: t.name,
      files: out.map((f) => f.path),
      deny: coverage(deny, enforced, 'deny'),
      approval: coverage(approval, enforced, 'require_approval'),
      prose: textFiles.length
        ? { label: 'Advice', tip: `Copied into ${textFiles.map((f) => f.path).join(', ')} for the agent to read` }
        : carries.length
          ? { label: 'Included', tip: `Kept in ${carries.map((f) => f.path).join(', ')} for any tool that reads it` }
          : { label: 'Not used', tip: 'This target does not pass the prose on' },
      source: `${GITHUB}/tree/main/packages/cli/src/targets/${t.name}`,
    };
  });
}
