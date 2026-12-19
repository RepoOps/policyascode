import type { Suggestion, ScanReport } from './types.js';

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[], max: number) => (xs.length > max ? `${xs.slice(0, max).join(', ')}, and ${xs.length - max} more` : xs.join(', '));

/** The report as plain text. Names and counts only: no value from any file or variable appears here. */
/** A name from a repo, a config or a login file can hold terminal escape codes. Control characters never reach the screen. */
export function plain(s: string): string {
  return s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '?');
}

export function renderText(r: ScanReport, opts: { verbose?: boolean } = {}): string[] {
  const out: string[] = [];
  const h = (t: string) => out.push('', t);
  out.push(`policyascode scan ${r.version}: read only. Everything below was read on this machine, and nothing was sent.`);

  out.push(`found: ${plural(r.machine.tools.length, 'AI tool')}, ${plural(r.mcp.length, 'MCP server')}, ${plural(r.repos.length, 'repo')}, ${plural(r.services.filter((s) => s.category !== 'family').length, 'service')}; ${plural(r.gaps.length, 'gap')} and ${plural(r.suggestions.length, 'suggested rule')}`);

  h('AI tools on this machine');
  if (!r.machine.tools.length) out.push('  none found');
  for (const t of r.machine.tools) out.push(`  ${t.label}: ${t.evidence.join(', ')}`);
  out.push(`  managed settings: Claude Code ${r.machine.managed.claudeCode ? 'yes' : 'no'}, Codex ${r.machine.managed.codex ? 'yes' : 'no'}`);

  h(`MCP servers (${r.mcp.length})`);
  if (!r.mcp.length) out.push('  none found');
  for (const m of r.mcp.slice(0, opts.verbose ? 200 : 25)) {
    const holds = m.holds.length ? `; holds ${list(m.holds, 4)}` : '';
    out.push(`  ${m.name}: ${m.transport} ${m.target || '(no target)'}${holds}${m.inlineSecret ? '; SECRET IN CONFIG' : ''} [${m.source}]`);
  }
  if (r.mcp.length > 25 && !opts.verbose) out.push(`  and ${r.mcp.length - 25} more (--verbose lists all)`);

  h('Logins, config folders and programs on PATH');
  if (!r.connections.length) out.push('  nothing found');
  for (const c of r.connections) out.push(`  ${c.label}${c.names.length ? ` (${list(c.names, 6)})` : ''}: ${c.evidence.join(', ')}`);

  h('Environment variables (names only, for services scan knows)');
  const procNames = r.env.filter((e) => e.where === 'process');
  if (!procNames.length) out.push('  none set in this shell');
  for (const e of procNames) out.push(`  ${e.name}${e.mode ? ` (${e.mode} key)` : ''}`);
  if (r.otherSecretNames) out.push(`  and ${plural(r.otherSecretNames, 'other name')} that look like secrets and match no known service (not listed)`);

  h(`Repos (${r.repos.length}${r.worktrees ? `, ${plural(r.worktrees, 'linked worktree')} skipped` : ''})`);
  for (const p of r.repos.slice(0, opts.verbose ? 500 : 40)) {
    const bits = [p.policy === 'none' ? 'no POLICY.md' : p.policy === 'built' ? 'POLICY.md, built' : 'POLICY.md, not built'];
    if (p.agentFiles.some((f) => f !== 'POLICY.md')) bits.push(list(p.agentFiles.filter((f) => f !== 'POLICY.md'), 3));
    if (p.services.length) bits.push(`touches ${list(p.services, 5)}`);
    if (p.envFiles.length) bits.push(`${plural(p.envFiles.length, 'env file')}`);
    out.push(`  ${p.name}${p.remote ? ` (${p.remote})` : ''}: ${bits.join('; ')}`);
  }
  if (r.repos.length > 40 && !opts.verbose) out.push(`  and ${r.repos.length - 40} more (--verbose lists all)`);

  h('Services found');
  if (!r.services.length) out.push('  none found');
  for (const s of r.services) out.push(`  ${s.label} [${s.category}]: ${list(s.evidence, 3)}`);

  h(`Gaps (${r.gaps.length})`);
  if (!r.gaps.length) out.push('  none found');
  const shownGaps = opts.verbose ? r.gaps : r.gaps.slice(0, 20);
  shownGaps.forEach((g, i) => {
    out.push(`  ${i + 1}. ${g.text}`);
    out.push(`     fix: ${g.fix}`);
  });
  if (r.gaps.length > shownGaps.length) out.push(`  and ${r.gaps.length - shownGaps.length} more (--verbose lists all)`);

  h(`Suggested rules (${r.suggestions.length}, each with a test)`);
  for (const s of r.suggestions) out.push(`  ${s.effect === 'deny' ? 'deny   ' : s.effect === 'auto_approve' ? 'allow  ' : 'ask    '} ${s.id} (${s.because}): ${s.note}`);
  out.push('  Run "policyascode scan --write" to add them to POLICY.md. They are checked against your file first.');

  h('Starting with the PromptReports family');
  for (const f of r.family) {
    out.push(`  ${f.state === 'done' ? '[x]' : f.state === 'optional' ? '[-]' : '[ ]'} ${f.product}${f.state === 'done' && f.found ? ` (${f.found})` : ''}: ${f.why}`);
    if (f.state !== 'done') out.push(`      ${f.how}`);
  }
  for (const n of r.notes) out.push('', `note: ${n}`);
  return out.map(plain);
}

const q = (s: string) => JSON.stringify(s);

/** The rules and tests for a set of suggestions, as the two fenced blocks POLICY.md reads. */
export function renderBlocks(rules: Suggestion[], approver: string, spec: string): string[] {
  const lines: string[] = ['```rules'];
  // Spec 0.1 has no note field and allows only high and critical risk; its rules carry the note as a comment.
  const v1 = spec === '0.1';
  for (const r of rules) {
    if (v1) lines.push(`# ${r.note.replace(/[\r\n]+/g, ' ')}`);
    lines.push(`- id: ${r.id}`, '  match:', `    action: ${r.action}`);
    if (r.when) lines.push(`    when: ${q(r.when)}`);
    lines.push(`  effect: ${r.effect}`);
    if (r.effect === 'require_approval') lines.push(`  approvers: [${approver}]`);
    if (r.risk && (!v1 || r.risk === 'high' || r.risk === 'critical')) lines.push(`  risk: ${r.risk}`);
    if (!v1) lines.push(`  note: ${q(r.note.slice(0, 200))}`);
  }
  lines.push('```', '', '```tests');
  for (const r of rules) {
    lines.push(`- name: ${q(r.test.name)}`, `  action: ${r.test.action}`, `  args: ${JSON.stringify(r.test.args)}`, `  expect: ${r.effect}`);
  }
  lines.push('```');
  return lines;
}

export const BLOCK_START = '<!-- policyascode:scan:start -->';
export const BLOCK_END = '<!-- policyascode:scan:end -->';

/** The section scan --write adds to POLICY.md, between markers so the next run replaces it. */
export function renderSection(r: ScanReport, rules: Suggestion[], approver: string, spec: string): string {
  const found = r.services.filter((s) => s.category !== 'family').map((s) => s.label);
  return [
    BLOCK_START,
    '## Found on this machine',
    '',
    `Written by \`policyascode scan\`. It looked at the AI tools, repos, logins, MCP servers and environment variable names on this machine${found.length ? ` and found ${list(found, 8)}` : ''}. The rules below hold the risky actions for what it found. Each has a test. Edit them freely; run \`policyascode scan --write\` again and this section is replaced, so move a rule above the marker to keep your version.`,
    '',
    ...renderBlocks(rules, approver, spec),
    BLOCK_END,
  ].join('\n');
}
