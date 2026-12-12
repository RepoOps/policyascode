// A folder POLICY.md that does not load used to be ignored, so its deny rules stopped without a
// word (0.2.0 and 0.3.0). Each hook now stops the calls it could cover.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHook } from '../src/hook/claude-code.js';
import { runCodexHook } from '../src/hook/codex.js';
import { runCursorHook } from '../src/hook/cursor.js';
import { cleanup, tempDir } from './helpers.js';

let dir: string;
beforeAll(() => {
  dir = tempDir().replace(/\\/g, '/');
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(dir, 'svc', 'migrations'), { recursive: true });
  mkdirSync(join(dir, 'web'));
});
afterAll(() => cleanup(dir));

const org = (spec = '') => `---\npolicy: o\n${spec}default: { effect: auto_approve }\n---\n\n\`\`\`rules\n- { id: no-push, match: { action: code.branch.push }, effect: deny }\n\`\`\`\n`;
const folder = (spec = '', extra = '') =>
  `---\npolicy: s\n${spec}extends: ../POLICY.md\n---\n\n\`\`\`rules\n- { id: no-migrations, match: { action: file.write, when: "glob(args.path, 'svc/migrations/**')" }, effect: deny }\n${extra}\`\`\`\n`;
const V2 = 'spec: "0.2"\n';

const BROKEN: Array<[string, string, string]> = [
  ['a typing mistake in another rule', org(), folder('', '- { id: z, match: { action: file.read }, effect: denny }\n')],
  ['the org file moved to 0.2 and the folder did not', org(V2), folder()],
  ['the folder moved to 0.2 and the org file did not', org(), folder(V2)],
  ['front matter that is not YAML', org(), folder('spec: "0.1\n')],
  ['a rules block that is not YAML', org(), '---\npolicy: s\nextends: ../POLICY.md\n---\n\n```rules\n- { id: a, match: {\n```\n'],
  ['a parent that is not there', org(), folder().replace('../POLICY.md', '../NOPE.md')],
];

const call = (tool: string, input: Record<string, unknown>) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: dir });
const claude = (tool: string, input: Record<string, unknown>) => {
  const out = runHook(call(tool, input), { projectDir: dir });
  return out ? (JSON.parse(out).hookSpecificOutput as { permissionDecision: string; permissionDecisionReason: string }) : undefined;
};

describe('a folder POLICY.md that does not load', () => {
  it.each(BROKEN)('%s: Claude Code asks, with the reason', (_name, top, sub) => {
    writeFileSync(join(dir, 'POLICY.md'), top);
    writeFileSync(join(dir, 'svc', 'POLICY.md'), sub);
    const r = claude('Write', { file_path: `${dir}/svc/migrations/1.sql`, content: '' });
    expect(r?.permissionDecision).toBe('ask');
    expect(r?.permissionDecisionReason).toMatch(/svc.POLICY\.md/);
    expect(r?.permissionDecisionReason).toContain('in that folder asks first');
    expect(claude('Read', { file_path: `${dir}/svc/a.txt` })?.permissionDecision).toBe('ask');
    // Other folders go on as before, and a rule of the org file still denies.
    expect(claude('Write', { file_path: `${dir}/web/a.txt`, content: '' })).toBeUndefined();
    expect(claude('Bash', { command: 'cd svc && git push' })?.permissionDecision).toBe('deny');
  });

  it.each(BROKEN)('%s: Codex denies and Cursor stops the call', (_name, top, sub) => {
    writeFileSync(join(dir, 'POLICY.md'), top);
    writeFileSync(join(dir, 'svc', 'POLICY.md'), sub);
    const patch = '*** Begin Patch\n*** Add File: svc/migrations/1.sql\n+x\n*** End Patch';
    expect(runCodexHook(call('apply_patch', { command: patch }), { cwd: dir })).toContain('"deny"');
    const cursor = runCursorHook(JSON.stringify({ hook_event_name: 'beforeShellExecution', command: 'touch svc/migrations/1.sql && echo x > svc/migrations/1.sql', cwd: dir, workspace_roots: [dir] }), { projectDir: dir });
    expect(JSON.parse(cursor).permission).toBe('ask');
    const read = runCursorHook(JSON.stringify({ hook_event_name: 'beforeReadFile', file_path: `${dir}/svc/a.txt`, content: '', workspace_roots: [dir] }), { projectDir: dir });
    expect(JSON.parse(read).permission).toBe('deny');
  });

  const good = folder();
  const deniesIn = (sub: string) => claude('Write', { file_path: `${dir}/svc/${sub}/1.sql`, content: '' })?.permissionDecision;

  it('counts a fence in any case, UTF-16 and NUL bytes as a policy', () => {
    writeFileSync(join(dir, 'POLICY.md'), org());
    const rules = '- { id: a, match: { action: x.y }, effect: deny }\n```\n';
    const files: Array<string | Buffer> = ['```Rules\n' + rules, '```RULES\n' + rules, '~~~ Rules\n' + rules.replace('```', '~~~'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(good, 'utf16le')]), Buffer.from(good, 'utf16le'), '\0' + good, '---\n{ "policy": "s", "extends": "../POLICY.md", "spec": "0.9" }\n---\n'];
    for (const f of files) {
      writeFileSync(join(dir, 'svc', 'POLICY.md'), f);
      expect(claude('Write', { file_path: `${dir}/svc/a.txt`, content: '' })?.permissionDecision, String(f).slice(0, 20)).toBe('ask');
    }
  });

  it('a file below that is not part of this policy does not hide the folder rules above it', () => {
    writeFileSync(join(dir, 'POLICY.md'), org());
    writeFileSync(join(dir, 'svc', 'POLICY.md'), good);
    const below = join(dir, 'svc', 'migrations', 'POLICY.md');
    for (const other of ['# Privacy policy\n\nText.\n', '', '---\npolicy: q\n---\n\nText.\n']) {
      writeFileSync(below, other);
      expect(deniesIn('migrations'), other).toBe('deny');
    }
    // A broken one asks, and a rule above it still denies.
    writeFileSync(below, '---\npolicy: m\nextends: ../POLICY.md\nspec: "9"\n---\n');
    expect(deniesIn('migrations')).toBe('deny');
    expect(claude('Read', { file_path: `${dir}/svc/migrations/a.txt` })?.permissionDecision).toBe('ask');
    rmSync(below);
  });

  it('a good folder file decides, and another kind of POLICY.md is ignored', () => {
    writeFileSync(join(dir, 'POLICY.md'), org());
    writeFileSync(join(dir, 'svc', 'POLICY.md'), folder());
    expect(claude('Write', { file_path: `${dir}/svc/migrations/1.sql`, content: '' })?.permissionDecision).toBe('deny');
    for (const other of ['# Privacy policy\n\nWe keep your data safe.\n', '---\ntitle: Privacy\n---\n\nText.\n', '']) {
      writeFileSync(join(dir, 'svc', 'POLICY.md'), other);
      expect(claude('Write', { file_path: `${dir}/svc/a.txt`, content: '' }), other).toBeUndefined();
    }
  });
});
