/**
 * A small, safe evaluator for the CEL subset POLICY.md allows in `match.when`.
 *
 * Supported: literals (strings in single or double quotes, numbers, true, false, null, lists),
 * dotted paths rooted at `args` or `env`, index access `a['b']`, `== != < <= > >= && || !`,
 * unary minus, `in` (list membership or map key), parentheses, `size(x)` and `x.size()`, the
 * string methods `startsWith`, `endsWith` and `contains`, and `glob(x, pattern)`.
 * A path the action did not send is null, and any comparison with null is false.
 *
 * No eval, no Function constructor, no regular expressions built from policy text except the
 * escaped glob translation.
 */

import type { Spec } from '../types.js';

export type Expr =
  | { kind: 'lit'; value: unknown; pos: number }
  | { kind: 'list'; items: Expr[]; pos: number }
  | { kind: 'ident'; name: string; pos: number }
  | { kind: 'member'; object: Expr; name: string; pos: number }
  | { kind: 'index'; object: Expr; index: Expr; pos: number }
  | { kind: 'call'; name: string; target?: Expr; args: Expr[]; pos: number }
  | { kind: 'unary'; op: '!' | '-'; arg: Expr; pos: number }
  | { kind: 'binary'; op: BinaryOp; left: Expr; right: Expr; pos: number };

export type BinaryOp = '==' | '!=' | '<' | '<=' | '>' | '>=' | '&&' | '||' | 'in';

export const GLOBAL_FUNCTIONS = ['size', 'glob'] as const;
export const METHODS = ['size', 'startsWith', 'endsWith', 'contains'] as const;
export const ROOTS = ['args', 'env'] as const;

/** Spec 0.2 adds `context`, the map 0.1 called `env`. */
export const ROOTS_V02 = ['args', 'env', 'context'] as const;
/**
 * Names only the hub (PromptCompute) fills in. A 0.2 file may read them; here each one is null,
 * so a comparison with it is false, and validate warns.
 */
export const HOSTED_NAMES = ['agent', 'requester', 'provenance', 'cost', 'now', 'on_behalf_of', 'action'] as const;

/** Functions only the hub runs. A 0.2 file may call them; here each call is false, and validate warns. */
export const HOSTED_FUNCTIONS = ['business_hours', 'matches'] as const;

export class ExprError extends Error {
  constructor(
    message: string,
    /** 0-based offset into the expression. */
    readonly pos: number,
    readonly code: string = 'when/syntax',
  ) {
    super(message);
  }
}

type Token =
  | { t: 'num'; v: number; pos: number }
  | { t: 'str'; v: string; pos: number }
  | { t: 'id'; v: string; pos: number }
  | { t: 'op'; v: string; pos: number }
  | { t: 'eof'; pos: number };

const OPERATORS = ['==', '!=', '<=', '>=', '&&', '||', '<', '>', '!', '(', ')', '[', ']', ',', '.', '-'];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i;
      i++;
      let value = '';
      let closed = false;
      while (i < src.length) {
        const d = src[i]!;
        if (d === '\\') {
          const n = src[i + 1];
          if (n === undefined) break;
          const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' };
          value += map[n] ?? n;
          i += 2;
          continue;
        }
        if (d === c) {
          closed = true;
          i++;
          break;
        }
        value += d;
        i++;
      }
      if (!closed) throw new ExprError('unterminated string', start);
      out.push({ t: 'str', v: value, pos: start });
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(src.slice(i))!;
      out.push({ t: 'num', v: Number(m[0]), pos: i });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (op) {
      out.push({ t: 'op', v: op, pos: i });
      i += op.length;
      continue;
    }
    if (c === '=' ) throw new ExprError('use == to compare, not =', i);
    if (c === '&' || c === '|') throw new ExprError(`use ${c}${c}, not a single ${c}`, i);
    throw new ExprError(`unexpected character "${c}"`, i);
  }
  out.push({ t: 'eof', pos: src.length });
  return out;
}

class Parser {
  private i = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): Expr {
    const e = this.or();
    const tok = this.peek();
    if (tok.t !== 'eof') throw new ExprError(`unexpected ${describe(tok)}`, tok.pos);
    return e;
  }

  private peek(): Token {
    return this.tokens[this.i]!;
  }
  private next(): Token {
    return this.tokens[this.i++]!;
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t.t === 'op' && t.v === v;
  }
  private expectOp(v: string): Token {
    const t = this.next();
    if (t.t !== 'op' || t.v !== v) throw new ExprError(`expected "${v}" but found ${describe(t)}`, t.pos);
    return t;
  }

  private or(): Expr {
    let left = this.and();
    while (this.isOp('||')) {
      const pos = this.next().pos;
      left = { kind: 'binary', op: '||', left, right: this.and(), pos };
    }
    return left;
  }
  private and(): Expr {
    let left = this.rel();
    while (this.isOp('&&')) {
      const pos = this.next().pos;
      left = { kind: 'binary', op: '&&', left, right: this.rel(), pos };
    }
    return left;
  }
  private rel(): Expr {
    let left = this.unary();
    for (;;) {
      const t = this.peek();
      if (t.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v)) {
        this.next();
        left = { kind: 'binary', op: t.v as BinaryOp, left, right: this.unary(), pos: t.pos };
      } else if (t.t === 'id' && t.v === 'in') {
        this.next();
        left = { kind: 'binary', op: 'in', left, right: this.unary(), pos: t.pos };
      } else {
        return left;
      }
    }
  }
  private unary(): Expr {
    const t = this.peek();
    if (t.t === 'op' && (t.v === '!' || t.v === '-')) {
      this.next();
      return { kind: 'unary', op: t.v, arg: this.unary(), pos: t.pos };
    }
    return this.postfix();
  }
  private postfix(): Expr {
    let e = this.primary();
    for (;;) {
      if (this.isOp('.')) {
        this.next();
        const name = this.next();
        if (name.t !== 'id') throw new ExprError(`expected a field name after "." but found ${describe(name)}`, name.pos);
        if (this.isOp('(')) {
          const args = this.callArgs();
          e = { kind: 'call', name: name.v, target: e, args, pos: name.pos };
        } else {
          e = { kind: 'member', object: e, name: name.v, pos: name.pos };
        }
      } else if (this.isOp('[')) {
        const pos = this.next().pos;
        const index = this.or();
        this.expectOp(']');
        e = { kind: 'index', object: e, index, pos };
      } else {
        return e;
      }
    }
  }
  private callArgs(): Expr[] {
    this.expectOp('(');
    const args: Expr[] = [];
    if (!this.isOp(')')) {
      args.push(this.or());
      while (this.isOp(',')) {
        this.next();
        args.push(this.or());
      }
    }
    this.expectOp(')');
    return args;
  }
  private primary(): Expr {
    const t = this.next();
    switch (t.t) {
      case 'num':
        return { kind: 'lit', value: t.v, pos: t.pos };
      case 'str':
        return { kind: 'lit', value: t.v, pos: t.pos };
      case 'id': {
        if (t.v === 'true') return { kind: 'lit', value: true, pos: t.pos };
        if (t.v === 'false') return { kind: 'lit', value: false, pos: t.pos };
        if (t.v === 'null') return { kind: 'lit', value: null, pos: t.pos };
        if (this.isOp('(')) {
          const args = this.callArgs();
          return { kind: 'call', name: t.v, args, pos: t.pos };
        }
        return { kind: 'ident', name: t.v, pos: t.pos };
      }
      case 'op': {
        if (t.v === '(') {
          const e = this.or();
          this.expectOp(')');
          return e;
        }
        if (t.v === '[') {
          const items: Expr[] = [];
          if (!this.isOp(']')) {
            items.push(this.or());
            while (this.isOp(',')) {
              this.next();
              items.push(this.or());
            }
          }
          this.expectOp(']');
          return { kind: 'list', items, pos: t.pos };
        }
        throw new ExprError(`unexpected ${describe(t)}`, t.pos);
      }
      case 'eof':
        throw new ExprError('the expression ends too early', t.pos);
    }
  }
}

function describe(t: Token): string {
  if (t.t === 'eof') return 'the end of the expression';
  if (t.t === 'str') return `string '${t.v}'`;
  return `"${t.v}"`;
}

export function parseExpr(src: string): Expr {
  if (src.trim() === '') throw new ExprError('the expression is empty', 0);
  return new Parser(tokenize(src)).parse();
}

/**
 * Static checks: known functions and methods, arity, and the names a path may start with. In
 * spec 0.2 a hosted name is no error; hostedNames() lists them for a warning.
 */
export function checkExpr(e: Expr, spec: Spec = '0.1', only?: readonly string[]): ExprError[] {
  const errors: ExprError[] = [];
  const roots: readonly string[] = only ?? (spec === '0.1' ? ROOTS : ROOTS_V02);
  const walk = (n: Expr): void => {
    switch (n.kind) {
      case 'lit':
        return;
      case 'list':
        n.items.forEach(walk);
        return;
      case 'ident':
        if (!roots.includes(n.name) && !(!only && spec !== '0.1' && (HOSTED_NAMES as readonly string[]).includes(n.name))) {
          const names = only ? only.join(' or ') : spec === '0.1' ? 'args or env' : 'args, env or context';
          errors.push(new ExprError(`unknown name "${n.name}"; paths start with ${names}`, n.pos, 'when/unknown-name'));
        }
        return;
      case 'member':
        walk(n.object);
        return;
      case 'index':
        walk(n.object);
        walk(n.index);
        return;
      case 'unary':
        walk(n.arg);
        return;
      case 'binary':
        walk(n.left);
        walk(n.right);
        return;
      case 'call': {
        if (!only && spec !== '0.1' && (HOSTED_FUNCTIONS as readonly string[]).includes(n.name)) {
          if (n.target) walk(n.target);
          n.args.forEach(walk);
          return;
        }
        if (n.target) {
          walk(n.target);
          if (!(METHODS as readonly string[]).includes(n.name)) {
            errors.push(new ExprError(`unknown function "${n.name}"; allowed: size(x), glob(x, pattern), x.startsWith(s), x.endsWith(s), x.contains(s)`, n.pos, 'when/unknown-function'));
          } else {
            const want = n.name === 'size' ? 0 : 1;
            if (n.args.length !== want) errors.push(new ExprError(`${n.name}() takes ${want} argument${want === 1 ? '' : 's'}`, n.pos, 'when/arity'));
          }
        } else if (!(GLOBAL_FUNCTIONS as readonly string[]).includes(n.name)) {
          errors.push(new ExprError(`unknown function "${n.name}"; allowed: size(x), glob(x, pattern), x.startsWith(s), x.endsWith(s), x.contains(s)`, n.pos, 'when/unknown-function'));
        } else {
          const want = n.name === 'glob' ? 2 : 1;
          if (n.args.length !== want) errors.push(new ExprError(`${n.name}() takes ${want} argument${want === 1 ? '' : 's'}`, n.pos, 'when/arity'));
        }
        n.args.forEach(walk);
        return;
      }
    }
  };
  walk(e);
  return errors;
}

/** The hosted names and functions an expression uses, with the place of the first. */
export function hostedIn(e: Expr): Array<{ name: string; pos: number }> {
  const out = rootNames(e).filter((n) => (HOSTED_NAMES as readonly string[]).includes(n.name)).map(({ name, pos }) => ({ name, pos }));
  const walk = (n: Expr): void => {
    if (n.kind === 'call') {
      if ((HOSTED_FUNCTIONS as readonly string[]).includes(n.name)) out.push({ name: `${n.name}()`, pos: n.pos });
      if (n.target) walk(n.target);
      n.args.forEach(walk);
    } else if (n.kind === 'unary') walk(n.arg);
    else if (n.kind === 'list') n.items.forEach(walk);
    else if (n.kind === 'member') walk(n.object);
    else if (n.kind === 'binary') {
      walk(n.left);
      walk(n.right);
    } else if (n.kind === 'index') {
      walk(n.object);
      walk(n.index);
    }
  };
  walk(e);
  return out.sort((a, b) => a.pos - b.pos);
}

/** Every `ident` in an expression: the names its paths start with. */
export function rootNames(e: Expr): Array<{ name: string; pos: number; object?: string }> {
  const out: Array<{ name: string; pos: number; object?: string }> = [];
  const walk = (n: Expr, member?: string): void => {
    if (n.kind === 'ident') out.push({ name: n.name, pos: n.pos, ...(member !== undefined ? { object: member } : {}) });
    if (n.kind === 'member') walk(n.object, n.name);
    if (n.kind === 'index') {
      walk(n.object, '[]');
      walk(n.index);
    }
    if (n.kind === 'unary') walk(n.arg);
    if (n.kind === 'list') n.items.forEach((x) => walk(x));
    if (n.kind === 'binary') {
      walk(n.left);
      walk(n.right);
    }
    if (n.kind === 'call') {
      if (n.target) walk(n.target);
      n.args.forEach((x) => walk(x));
    }
  };
  walk(e);
  return out;
}

export interface Scope {
  args: Record<string, unknown>;
  /** A map in spec 0.1; a word, or null when none is given, in spec 0.2. */
  env: Record<string, unknown> | string | null;
  /** Spec 0.2 only. */
  context?: Record<string, unknown>;
  /** Default 0.1. */
  spec?: Spec;
  /** Spec 0.2: the second reading of an absolute path in glob(), without its leading slash (see matchesIn). */
  dropSlash?: boolean;
  /**
   * When set, the only names a path may start with, and their values. The gtm section uses this
   * for `item` and `lists`; args, env, context and the hub's names are then unknown.
   */
  roots?: Record<string, unknown>;
}

/**
 * Evaluate an expression. Missing fields read as null. A type error (for example `size(5)`)
 * makes the whole expression false, so a rule with a bad `when` never matches by accident.
 */
export function evaluateExpr(e: Expr, scope: Scope): boolean {
  try {
    return evalNode(e, scope) === true;
  } catch (err) {
    if (err instanceof EvalTypeError) return false;
    throw err;
  }
}

class EvalTypeError extends Error {}

function evalNode(n: Expr, scope: Scope): unknown {
  switch (n.kind) {
    case 'lit':
      return n.value;
    case 'list':
      return n.items.map((x) => evalNode(x, scope));
    case 'ident':
      if (scope.roots) {
        if (Object.prototype.hasOwnProperty.call(scope.roots, n.name)) return scope.roots[n.name] ?? null;
        throw new EvalTypeError(`unknown name ${n.name}`);
      }
      if (n.name === 'args') return scope.args ?? {};
      if (scope.spec === '0.2') {
        if (n.name === 'env') return scope.env ?? null;
        if (n.name === 'context') return scope.context ?? {};
        if ((HOSTED_NAMES as readonly string[]).includes(n.name)) return null;
      } else if (n.name === 'env') return scope.env ?? {};
      throw new EvalTypeError(`unknown name ${n.name}`);
    case 'member':
      return field(evalNode(n.object, scope), n.name);
    case 'index': {
      const obj = evalNode(n.object, scope);
      const idx = evalNode(n.index, scope);
      if (Array.isArray(obj) && typeof idx === 'number') return obj[idx] ?? null;
      if (typeof idx === 'string') return field(obj, idx);
      return null;
    }
    case 'unary': {
      const v = evalNode(n.arg, scope);
      if (n.op === '!') return v !== true;
      if (typeof v !== 'number') throw new EvalTypeError('minus needs a number');
      return -v;
    }
    case 'binary':
      return evalBinary(n, scope);
    case 'call':
      return evalCall(n, scope);
  }
}

function field(obj: unknown, name: string): unknown {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (!Object.prototype.hasOwnProperty.call(obj, name)) return null;
  const v = (obj as Record<string, unknown>)[name];
  return v === undefined ? null : v;
}

function evalBinary(n: Extract<Expr, { kind: 'binary' }>, scope: Scope): unknown {
  if (n.op === '&&') return evalNode(n.left, scope) === true && evalNode(n.right, scope) === true;
  if (n.op === '||') return evalNode(n.left, scope) === true || evalNode(n.right, scope) === true;
  const l = evalNode(n.left, scope);
  const r = evalNode(n.right, scope);
  // Any comparison with null (a path the action did not send) is false.
  if (l === null || r === null) return false;
  switch (n.op) {
    case '==':
      return deepEqual(l, r);
    case '!=':
      return !deepEqual(l, r);
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const bothNum = typeof l === 'number' && typeof r === 'number';
      const bothStr = typeof l === 'string' && typeof r === 'string';
      if (!bothNum && !bothStr) return false;
      const a = l as number | string;
      const b = r as number | string;
      if (n.op === '<') return a < b;
      if (n.op === '<=') return a <= b;
      if (n.op === '>') return a > b;
      return a >= b;
    }
    case 'in':
      if (Array.isArray(r)) return r.some((x) => deepEqual(l, x));
      if (r !== null && typeof r === 'object') return typeof l === 'string' && Object.prototype.hasOwnProperty.call(r, l);
      return false;
  }
}

function evalCall(n: Extract<Expr, { kind: 'call' }>, scope: Scope): unknown {
  if (scope.spec === '0.2' && (HOSTED_FUNCTIONS as readonly string[]).includes(n.name)) return false;
  const target = n.target ? evalNode(n.target, scope) : evalNode(n.args[0]!, scope);
  const args = (n.target ? n.args : n.args.slice(1)).map((a) => evalNode(a, scope));
  switch (n.name) {
    case 'size':
      if (typeof target === 'string') return [...target].length;
      if (Array.isArray(target)) return target.length;
      if (target !== null && typeof target === 'object') return Object.keys(target).length;
      throw new EvalTypeError('size() needs a string, list or map');
    case 'startsWith':
    case 'endsWith':
    case 'contains':
    case 'glob': {
      const arg = args[0];
      if (typeof target !== 'string' || typeof arg !== 'string') return false;
      if (n.name === 'startsWith') return target.startsWith(arg);
      if (n.name === 'endsWith') return target.endsWith(arg);
      if (n.name === 'contains') return target.includes(arg);
      return scope.spec === '0.2' ? globPath(target, arg, scope.dropSlash === true) : globToRegExp(arg).test(target);
    }
    default:
      throw new EvalTypeError(`unknown function ${n.name}`);
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

/**
 * A path with empty and "." parts dropped and ".." taking the part before it. A leading "/" stays,
 * and so does a ".." with nothing to take. In a pattern, a part with a wildcard is never taken.
 */
export function plainPath(path: string): string {
  const root = path.startsWith('/') ? '/' : '';
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    const last = out[out.length - 1];
    if (part !== '..') out.push(part);
    else if (last !== undefined && last !== '..' && !/[*?]/.test(last)) out.pop();
    else if (last !== undefined || !root) out.push(part);
  }
  return root + out.join('/');
}

/** glob() in spec 0.2: both sides as plain paths. With dropSlash, /etc/x is read as etc/x by a pattern with no leading slash. */
function globPath(path: string, pattern: string, dropSlash: boolean): boolean {
  const p = plainPath(path);
  const g = plainPath(pattern);
  return globToRegExp(g).test(dropSlash && !g.startsWith('/') && p.startsWith('/') ? p.slice(1) : p);
}

/** Glob: `**` matches across slashes, `*` within one path segment, `?` one character. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}
