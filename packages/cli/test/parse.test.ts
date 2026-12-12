import { describe, expect, it } from 'vitest';
import { parsePolicy } from '../src/parse/index.js';

const doc = `---
policy: demo
spec: "0.1"
---

Intro prose before any heading.

# Title

Top prose.

## Shell

Ask before deleting.

\`\`\`rules
- id: ask-rm
  match:
    action: shell.command.run
    when: "args.command.startsWith('rm')"
  effect: require_approval
  approvers: [role:owner]
- id: second
  match: { action: code.branch.push }
  effect: deny
\`\`\`

\`\`\`bash
# not a heading
echo hi
\`\`\`

More prose after the block.

\`\`\`tests
- action: shell.command.run
  args: { command: rm -rf / }
  expect: require_approval
\`\`\`
`;

describe('parsePolicy', () => {
  const p = parsePolicy(doc, 'POLICY.md');

  it('reads front matter', () => {
    expect(p.frontMatter.policy).toBe('demo');
    expect(p.frontMatter.spec).toBe('0.1');
    expect(p.diagnostics).toEqual([]);
  });

  it('splits sections by heading and keeps prose without the rules and tests blocks', () => {
    expect(p.sections.map((s) => s.heading)).toEqual([null, 'Title', 'Shell']);
    expect(p.sections[0]!.prose).toBe('Intro prose before any heading.');
    const shell = p.sections[2]!;
    expect(shell.level).toBe(2);
    expect(shell.prose).toContain('Ask before deleting.');
    expect(shell.prose).toContain('# not a heading');
    expect(shell.prose).toContain('More prose after the block.');
    expect(shell.prose).not.toContain('ask-rm');
    expect(shell.prose).not.toContain('expect:');
  });

  it('gives rules and tests file line numbers and their section', () => {
    expect(p.rules).toHaveLength(2);
    expect(p.rules[0]!.loc).toEqual({ file: 'POLICY.md', line: 17, column: 3 });
    expect(p.rules[1]!.loc.line).toBe(23);
    expect(p.rules[0]!.sectionIndex).toBe(2);
    expect(p.rules[0]!.keyLocs['effect']).toEqual({ file: 'POLICY.md', line: 21, column: 3 });
    expect(p.rules[0]!.whenLoc).toEqual({ file: 'POLICY.md', line: 20, column: 12 });
    expect(p.tests).toHaveLength(1);
    expect(p.tests[0]!.loc.line).toBe(36);
  });

  it('handles CRLF line endings and a BOM', () => {
    const crlf = parsePolicy('\uFEFF' + doc.replace(/\n/g, '\r\n'), 'POLICY.md');
    expect(crlf.rules[0]!.loc.line).toBe(17);
    expect(crlf.frontMatter.policy).toBe('demo');
  });

  it('reports YAML syntax errors at the file line', () => {
    const bad = parsePolicy('---\npolicy: x\n---\n\n```rules\n- id: a\n  match: [unclosed\n```\n', 'P.md');
    expect(bad.diagnostics.length).toBeGreaterThan(0);
    expect(bad.diagnostics[0]!.code).toBe('yaml/syntax');
    expect(bad.diagnostics[0]!.line).toBeGreaterThanOrEqual(6);
  });

  it('reports an unclosed rules block', () => {
    const bad = parsePolicy('---\npolicy: x\n---\n```rules\n- id: a\n', 'P.md');
    expect(bad.diagnostics.map((d) => d.code)).toContain('block/unclosed');
  });

  it('reports a rules block that is not a list', () => {
    const bad = parsePolicy('---\npolicy: x\n---\n```rules\nid: a\n```\n', 'P.md');
    expect(bad.diagnostics.map((d) => `${d.line} ${d.code}`)).toEqual(['5 rules/not-a-list']);
  });

  it('works without front matter', () => {
    const p2 = parsePolicy('# Only prose\n\nHello.\n');
    expect(p2.frontMatter).toEqual({});
    expect(p2.sections).toHaveLength(1);
  });

  it('marks sections that init imported, including their subsections', () => {
    const p3 = parsePolicy('## From CLAUDE.md\n\n<!-- policyascode:imported-from CLAUDE.md -->\n\nA\n\n### Sub\n\nB\n\n## Mine\n\nC\n');
    expect(p3.sections.map((s) => [s.heading, s.importedFrom ?? null])).toEqual([
      ['From CLAUDE.md', 'CLAUDE.md'],
      ['Sub', 'CLAUDE.md'],
      ['Mine', null],
    ]);
    expect(p3.sections[0]!.prose).toBe('A');
  });
});
