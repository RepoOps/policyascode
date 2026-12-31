import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decide } from '../src/hook/claude-code.js';
import { TARGETS } from '../src/targets/index.js';
import { cleanup, cli, tempDir } from './helpers.js';

// What an assistant reads holds the rules and what enforces them, and nothing about how far the tool has been tested or released:
// an assistant that reads "not yet run" reasons about the guard instead of the task. A refusal says what belongs to its rule.

const POLICY = `---
spec: "0.2"
policy: text-test
---

# Rules

## Git

Never force push to main. Ask a maintainer before deleting files in bulk.

\`\`\`rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: ask-before-rm-rf
  match:
    action: shell.command.run
    when: "args.command.startsWith('rm -rf')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-terraform-destroy
  match:
    action: shell.command.run
    when: "args.command.startsWith('terraform destroy')"
  effect: deny
  note: A destroy takes the database with it.
\`\`\`
`;

const STATUS = /not yet|has not been|have not been|not been run|untested|live \w+ session|tested in|next release|in version \d|not released|experimental/i;

const files = (dir: string, root = dir): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? (n === '.git' ? [] : files(p, root)) : [relative(root, p).split('\\').join('/')];
});

const project = (): string => {
  const dir = tempDir();
  writeFileSync(join(dir, 'POLICY.md'), POLICY);
  return dir;
};

describe('the files an assistant reads', () => {
  it('hold no test or release status, for every target', async () => {
    for (const t of TARGETS) {
      const dir = project();
      try {
        const r = await cli(['build', '--cwd', dir, '--target', t.name, ...(t.name === 'cursor' ? ['--cursor-hook'] : [])]);
        expect(r.code, `${t.name}: ${r.err}`).toBe(0);
        const made = files(dir).filter((f) => f !== 'POLICY.md');
        expect(made.length, t.name).toBeGreaterThan(0);
        for (const f of made) expect(readFileSync(join(dir, f), 'utf8'), `${t.name}: ${f}`).not.toMatch(STATUS);
      } finally { cleanup(dir); }
    }
  });
});

describe('the text of a refusal', () => {
  const reason = (command: string): string => {
    const dir = project();
    try {
      return decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir })!.hookSpecificOutput.permissionDecisionReason!;
    } finally { cleanup(dir); }
  };

  it('carries the rule\'s own note when it has one, and nothing of its section', () => {
    const r = reason('terraform destroy');
    expect(r).toContain('A destroy takes the database with it.');
    expect(r).not.toContain('Never force push');
  });

  it('says that the text of a section is the section\'s, when the rule has no note', () => {
    const r = reason('rm -rf build');
    expect(r).toContain('ask-before-rm-rf');
    expect(r).toContain('The note of its POLICY.md section "Git", which is about the whole section and not this rule alone: Never force push to main.');
  });
});
