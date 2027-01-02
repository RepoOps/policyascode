import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRIEF_HEADER, BRIEF_LIMIT, buildBrief, droidBrief } from '../src/hook/droid-brief.js';
import { cli, read, tempDir } from './helpers.js';

const POLICY = `---
policy: "t"
spec: "0.2"
default:
  effect: auto_approve
models:
  schema: models/v1
  default: { model: sonnet }
  floor: { model: opus }
  ceilings: { task_usd: 5 }
---

# t

\`\`\`rules
- id: ask-before-rm-rf
  match:
    action: shell.command.run
    when: "args.command.startsWith('rm -rf')"
  effect: require_approval
  approvers: [role:maintainer]
\`\`\`
`;

function repo(): string {
  // its own parent folder: the claims hook reads the repos next to this one, and another test file may be running beside it
  const root = join(tempDir(), 'repo');
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put('.git/HEAD', 'ref: refs/heads/main\n');
  put('POLICY.md', POLICY);
  put('openspec/changes/wp-1-checkout/tasks.md', '- [x] 1.1 Agent: build the cart\n- [ ] 1.2 Agent: take a payment (outcome: checkout)\n- [ ] 1.3 Agent: send the receipt after 1.2 with key ' + 'sk_' + 'live_' + 'abcdefghij0123456789abcd\n');
  put('openspec/changes/wp-2-proposed/tasks.md', '<!-- policyascode:proposed -->\n- [ ] 1.1 Agent: a line nobody accepted\n');
  put('openspec/value.json', JSON.stringify({ schema: 'policyascode-value/v1', outcomes: { checkout: { weight: 5, launchCritical: true } }, neededBy: { 'wp-1 1.2': '2027-01-15' }, proposals: {} }));
  return root;
}

describe('the briefing', () => {
  it('gives the task, its place, blockers, value, rules, routing and budget as data', () => {
    const text = buildBrief(repo(), { names: 'wp-1 task 1.3' });
    expect(text.startsWith(BRIEF_HEADER)).toBe(true);
    expect(text).toContain('Task wp-1 1.3');
    expect(text).toContain('task 3 of 3, 1 done');
    expect(text).toContain('Waits on: wp-1 1.2');
    expect(text).toContain('ask-before-rm-rf: needs approval from role:maintainer');
    expect(text).toContain('default sonnet, high risk opus');
    expect(text).toContain('5 USD a task');
    expect(text).not.toContain('sk_live_abcdefghij');
    expect(buildBrief(repo(), { names: 'wp-1 task 1.2' })).toContain('weight 5, launch critical, needed by 2027-01-15');
  });

  it('names the decision records, those about the task first', () => {
    const dir = repo();
    mkdirSync(join(dir, 'docs', 'decisions'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'decisions', '0001-cart.md'), '# Carts expire in a day\nSet for wp-1 1.2.\n');
    writeFileSync(join(dir, 'docs', 'decisions', '0002-logs.md'), '# Logs are kept a week\n');
    const text = buildBrief(dir, { names: 'task 1.2 of wp-1' });
    expect(text).toContain('docs/decisions/0001-cart.md: Carts expire in a day');
    expect(text.indexOf('0001-cart')).toBeLessThan(text.indexOf('0002-logs'));
  });

  it('offers ready tasks when none is named, never a proposal, and stays under the limit', () => {
    const root = repo();
    const text = buildBrief(root);
    expect(text).toContain('No task is named yet');
    expect(text).not.toContain('nobody accepted');
    writeFileSync(join(root, 'openspec/changes/wp-1-checkout/tasks.md'), Array.from({ length: 3 }, (_, i) => `- [ ] 1.${i + 1} Agent: ${'long '.repeat(2000)}`).join('\n'));
    expect(buildBrief(root, { names: 'wp-1 tasks 1.1, 1.2, 1.3' }).length).toBeLessThanOrEqual(BRIEF_LIMIT);
  });

  it('is added at the start of a Droid session and when a prompt names a task', () => {
    const root = repo();
    const event = (hook_event_name: string, extra: Record<string, unknown> = {}) => droidBrief(JSON.stringify({ hook_event_name, session_id: 'sess-1', cwd: root, ...extra }));
    const start = JSON.parse(event('SessionStart')!.out) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(start.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(start.hookSpecificOutput.additionalContext).toContain('briefing');
    expect(event('UserPromptSubmit', { prompt: 'hello' })!.out).toBe('');
    expect(event('UserPromptSubmit', { prompt: 'do wp-1 task 1.2' })!.out).toContain('Task wp-1 1.2');
    expect(event('PreToolUse')).toBeUndefined();
  });

  it('is printed by policyascode brief, and build adds its hook entries', async () => {
    const root = repo();
    expect((await cli(['brief', '--task', 'wp-1 1.2', '--cwd', root])).out).toContain('Task wp-1 1.2');
    expect((await cli(['build', '--target', 'droid', '--cwd', root])).code).toBe(0);
    const hooks = JSON.parse(read(root, '.factory/hooks.json'));
    for (const e of ['SessionStart', 'UserPromptSubmit']) {
      expect(hooks[e]).toEqual([{ hooks: [expect.objectContaining({ type: 'command', command: expect.stringContaining('hook droid') })] }]);
      expect(hooks[e][0].hooks[0].onFailure).toBeUndefined();
    }
    expect((await cli(['build', '--target', 'droid', '--cwd', root])).out).not.toMatch(/wrote\s+\.factory\/hooks\.json/);
  });

  it('leaves an event that settings.json holds alone', async () => {
    const root = repo();
    mkdirSync(join(root, '.factory'));
    writeFileSync(join(root, '.factory/settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
    const r = await cli(['build', '--target', 'droid', '--cwd', root]);
    expect(r.code).toBe(0);
    expect(JSON.parse(read(root, '.factory/hooks.json')).SessionStart).toBeUndefined();
    expect(r.out).toContain('SessionStart hooks');
  });
});
