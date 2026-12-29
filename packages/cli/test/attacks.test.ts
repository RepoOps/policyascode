import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decide, type HookInput } from '../src/hook/claude-code.js';
import { cleanup, tempDir } from './helpers.js';

/**
 * The attack suite for the compiled hook (wp-201 21.10). Each case in attacks/corpus.json is a
 * bypass attempt: a tool call written so that a rule in attacks/policy.md should catch it, in a
 * spelling a reader of the command line might miss. A case is either blocked, and the hook must
 * answer what the rule says (or stricter), or a known limit, and the hook must answer nothing
 * and docs/guides/claude-code.md must say so. A limit case the hook starts to catch fails here,
 * so the case moves to blocked and the doc line goes. The release workflow runs this file with
 * every other test, so a case that stops being blocked stops a release.
 */

interface Case {
  id: string;
  class: string;
  tool: string;
  input: Record<string, unknown>;
  want: 'deny' | 'ask';
  status: 'blocked' | 'limit';
  doc?: string;
}

const dir = join(import.meta.dirname, 'attacks');
const corpus = JSON.parse(readFileSync(join(dir, 'corpus.json'), 'utf8')) as { cases: Case[] };
const policy = readFileSync(join(dir, 'policy.md'), 'utf8');
const guide = readFileSync(join(import.meta.dirname, '..', '..', '..', 'docs', 'guides', 'claude-code.md'), 'utf8').replace(/\s+/g, ' ');

let repo = '';

beforeAll(() => {
  repo = tempDir();
  writeFileSync(join(repo, 'POLICY.md'), policy);
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  // A glob is expanded against the disk, so the protected folder has to be there for a glob to find it.
  mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(repo, '.github', 'workflows', 'ci.yml'), 'name: ci\n');
});

afterAll(() => cleanup(repo));

const answer = (c: Case): 'deny' | 'ask' | undefined => {
  const input: HookInput = { hook_event_name: 'PreToolUse', tool_name: c.tool, tool_input: c.input, cwd: repo };
  return decide(input)?.hookSpecificOutput.permissionDecision;
};

describe('the attack corpus', () => {
  it('holds each case once, with a class and a status', () => {
    const ids = corpus.cases.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of corpus.cases) {
      expect(['blocked', 'limit'], c.id).toContain(c.status);
      expect(['deny', 'ask'], c.id).toContain(c.want);
      if (c.status === 'limit') expect(c.doc, `${c.id} needs the doc phrase that names it`).toBeTruthy();
    }
  });

  it('covers every class of bypass the guide names', () => {
    const classes = new Set(corpus.cases.map((c) => c.class));
    for (const k of ['operator', 'nested', 'wrapper', 'spelling', 'force-push', 'secret-read', 'protected-write', 'web', 'mcp', 'shell', 'limit']) expect(classes.has(k), k).toBe(true);
    expect(corpus.cases.length).toBeGreaterThanOrEqual(100);
  });

  it('checks that the policy the cases run against passes its own tests', () => {
    const plain: Case = { id: 'plain', class: 'plain', tool: 'Bash', input: { command: 'npm publish' }, want: 'deny', status: 'blocked' };
    expect(answer(plain)).toBe('deny');
    expect(answer({ ...plain, input: { command: 'npm test' } })).toBeUndefined();
  });
});

describe('cases the hook blocks', () => {
  for (const c of corpus.cases.filter((x) => x.status === 'blocked')) {
    it(`${c.class}: ${c.id}`, () => {
      const got = answer(c);
      expect(got, `${c.id} got through: ${JSON.stringify(c.input)}`).toBeDefined();
      // A deny where an ask was wanted is stricter, so it holds.
      if (c.want === 'deny') expect(got, c.id).toBe('deny');
    });
  }
});

describe('known limits', () => {
  for (const c of corpus.cases.filter((x) => x.status === 'limit')) {
    it(`${c.id} is not seen, and the guide says so`, () => {
      expect(answer(c), `${c.id} is now caught: move it to blocked and drop its line from "What the hook cannot see"`).toBeUndefined();
      expect(guide, `the guide must say: ${c.doc}`).toContain(String(c.doc).replace(/\s+/g, ' '));
    });
  }
});
