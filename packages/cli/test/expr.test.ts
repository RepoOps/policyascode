import { describe, expect, it } from 'vitest';
import { checkExpr, evaluateExpr, ExprError, globToRegExp, parseExpr } from '../src/eval/expr.js';
import { evaluate, matchAction, checkActionPattern } from '../src/eval/index.js';

const run = (src: string, args: Record<string, unknown> = {}, env: Record<string, unknown> = {}) => evaluateExpr(parseExpr(src), { args, env });

describe('when expressions', () => {
  it('compares strings, numbers and booleans', () => {
    expect(run("args.branch == 'main'", { branch: 'main' })).toBe(true);
    expect(run('args.branch == "main"', { branch: 'dev' })).toBe(false);
    expect(run('args.amount > 100', { amount: 101 })).toBe(true);
    expect(run('args.amount <= 100', { amount: 100 })).toBe(true);
    expect(run('args.amount >= 100.5', { amount: 100 })).toBe(false);
    expect(run('args.force == true', { force: true })).toBe(true);
    expect(run('args.force', { force: 'true' })).toBe(false); // strings are not booleans
    expect(run('args.n == -1', { n: -1 })).toBe(true);
  });

  it('applies precedence: && binds tighter than ||, ! applies to the next term', () => {
    expect(run('true || false && false')).toBe(true);
    expect(run('(true || false) && false')).toBe(false);
    expect(run('!args.force && args.branch == "main"', { force: false, branch: 'main' })).toBe(true);
    expect(run('!(args.a == 1 || args.b == 2)', { a: 0, b: 2 })).toBe(false);
  });

  it('reads a missing path as null, and every comparison with null is false', () => {
    expect(run("args.branch == 'main'", {})).toBe(false);
    expect(run("args.branch != 'main'", {})).toBe(false);
    expect(run('args.branch == null', {})).toBe(false);
    expect(run('args.deep.er.path == 1', { deep: 'x' })).toBe(false);
    expect(run('args.n < 5', {})).toBe(false);
    expect(run("args.x in ['a']", {})).toBe(false);
    expect(run('args.force && args.branch == "main"', { branch: 'main' })).toBe(false);
    expect(run('!args.force', {})).toBe(true);
  });

  it('supports in with list literals and map keys', () => {
    expect(run("args.env in ['prod', 'staging']", { env: 'prod' })).toBe(true);
    expect(run("args.env in ['prod', 'staging']", { env: 'dev' })).toBe(false);
    expect(run("'admin' in args.roles", { roles: ['user', 'admin'] })).toBe(true);
    expect(run("'k' in args.map", { map: { k: 1 } })).toBe(true);
    expect(run('3 in [1, 2, 3]')).toBe(true);
  });

  it('supports size, startsWith, endsWith, contains and glob', () => {
    expect(run('size(args.files) > 2', { files: [1, 2, 3] })).toBe(true);
    expect(run('args.files.size() == 0', { files: [] })).toBe(true);
    expect(run("size('héllo') == 5")).toBe(true);
    expect(run("args.command.startsWith('rm -rf')", { command: 'rm -rf /' })).toBe(true);
    expect(run("args.path.endsWith('.sql')", { path: 'a/b.sql' })).toBe(true);
    expect(run("args.command.contains('| sh')", { command: 'curl x | sh' })).toBe(true);
    expect(run("glob(args.path, 'src/*.ts')", { path: 'src/a.ts' })).toBe(true);
    expect(run("glob(args.path, 'src/*.ts')", { path: 'src/deep/a.ts' })).toBe(false);
    expect(run("glob(args.path, 'src/**/*.ts')", { path: 'src/deep/er/a.ts' })).toBe(true);
    expect(run("glob(args.path, '**/.env')", { path: '.env' })).toBe(true);
    expect(run("glob(args.path, '**/.env')", { path: 'a/b/.env' })).toBe(true);
    expect(run("glob(args.path, 'a.?s')", { path: 'a.ts' })).toBe(true);
  });

  it('treats type errors as no match instead of throwing', () => {
    expect(run('size(args.n) > 0', { n: 5 })).toBe(false);
    expect(run("args.n.startsWith('a')", { n: 5 })).toBe(false);
    expect(run("args.s < 5", { s: 'a' })).toBe(false);
  });

  it('does not reach prototype properties', () => {
    expect(run("args.constructor == null", {})).toBe(false);
    expect(run("size(args.__proto__) == 0", {})).toBe(false);
    expect(run("args.toString.startsWith('f')", {})).toBe(false);
  });

  it('handles escapes inside strings', () => {
    expect(run("args.s == 'it\\'s'", { s: "it's" })).toBe(true);
    expect(run('args.s == "a\\"b"', { s: 'a"b' })).toBe(true);
  });

  it('rejects syntax errors with a position', () => {
    const cases: Array<[string, number]> = [
      ["args.a = 'x'", 7],
      ['args.a == ', 10],
      ["args.a == 'x", 10],
      ['args.a & args.b', 7],
      ['(args.a', 7],
      ['', 0],
    ];
    for (const [src, pos] of cases) {
      try {
        parseExpr(src);
        throw new Error(`no error for ${src}`);
      } catch (e) {
        expect(e).toBeInstanceOf(ExprError);
        expect((e as ExprError).pos).toBe(pos);
      }
    }
  });

  it('flags unknown functions and names', () => {
    const codes = (src: string) => checkExpr(parseExpr(src)).map((e) => `${e.code}@${e.pos}`);
    expect(codes("args.a.matches('x')")).toEqual(['when/unknown-function@7']);
    expect(codes('exists(args.a)')).toEqual(['when/unknown-function@0']);
    expect(codes('request.user == 1')).toEqual(['when/unknown-name@0']);
    expect(codes("glob(args.p)")).toEqual(['when/arity@0']);
    expect(codes("args.p.glob('x')")).toEqual(['when/unknown-function@7']);
    expect(codes("size(args.p) > 1 && env.ci == true")).toEqual([]);
  });

  it('translates globs without treating other characters as regex', () => {
    expect(globToRegExp('a+b(c).md').test('a+b(c).md')).toBe(true);
    expect(globToRegExp('a.md').test('aXmd')).toBe(false);
  });
});

describe('action keys', () => {
  it('matches * as one or more segments at the end', () => {
    expect(matchAction('code.deploy.*', 'code.deploy.prod')).toBe(true);
    expect(matchAction('code.deploy.*', 'code.deploy.prod.eu')).toBe(true);
    expect(matchAction('code.deploy.*', 'code.deploy')).toBe(false);
    expect(matchAction('code.deploy.*', 'code.deployment.x')).toBe(false);
    expect(matchAction('shell.command.run', 'shell.command.run')).toBe(true);
    expect(matchAction('shell.command.run', 'shell.command.run.x')).toBe(false);
    expect(matchAction('*', 'anything.at.all')).toBe(true);
  });

  it('rejects * in the middle or inside a segment', () => {
    expect(checkActionPattern('code.*.prod')).toMatch(/last segment/);
    expect(checkActionPattern('code.dep*')).toMatch(/whole segment/);
    expect(checkActionPattern('code..x')).toBeDefined();
    expect(checkActionPattern('code.deploy.*')).toBeUndefined();
  });
});

describe('evaluate', () => {
  const rule = (id: string, action: string, effect: 'deny' | 'require_approval' | 'auto_approve', when?: string, approvers?: string[]) =>
    ({ id, match: { action, ...(when ? { when } : {}) }, effect, ...(approvers ? { approvers } : {}) }) as never;

  it('takes the first match in a file', () => {
    const p = { rules: [rule('a', 'shell.command.run', 'auto_approve', "args.command == 'ls'"), rule('b', 'shell.command.run', 'deny')] };
    expect(evaluate(p, { action: 'shell.command.run', args: { command: 'ls' } }).rule).toBe('a');
    expect(evaluate(p, { action: 'shell.command.run', args: { command: 'rm' } }).rule).toBe('b');
  });

  it('falls back to default, then to require_approval with (no rule)', () => {
    const withDefault = { rules: [], default: { id: '(default)', match: { action: '*' }, effect: 'deny', file: 'P', policy: 'p' } as never };
    expect(evaluate(withDefault, { action: 'x.y' })).toMatchObject({ effect: 'deny', rule: '(default)' });
    expect(evaluate({ rules: [] }, { action: 'x.y' })).toEqual({ effect: 'require_approval', rule: '(no rule)', approvers: [] });
  });
});
