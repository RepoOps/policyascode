/**
 * Version numbers and the ranges a POLICY.md pins. No network and no file access: the update check, the pin check in
 * validate, the hook and `doctor` all use this file, so it stays free of anything the bundle test watches.
 */

export class VersionError extends Error {}

/** A version as numbers plus the pre-release text, or undefined when it is not x.y.z. */
export function parseVersion(v: string): { nums: [number, number, number]; pre: string } | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(v.trim());
  if (!m) return undefined;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' };
}

/** Negative when a is older than b, 0 when equal, positive when newer. A pre-release is older than its release. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new VersionError(`cannot compare versions "${a}" and "${b}"`);
  for (let i = 0; i < 3; i++) if (pa.nums[i]! !== pb.nums[i]!) return pa.nums[i]! - pb.nums[i]!;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  const xs = pa.pre.split('.');
  const ys = pb.pre.split('.');
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    const x = xs[i];
    const y = ys[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y);
    } else if (xn !== yn) return xn ? -1 : 1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

type Op = '>=' | '>' | '<=' | '<' | '=';
interface Bound {
  op: Op;
  version: string;
}

/** A pin: alternatives (`||`), each a list of bounds that must all hold. */
export interface VersionRange {
  text: string;
  sets: Bound[][];
}

const COMPARATOR = /^(>=|<=|>|<|=|\^|~)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/;

function comparator(token: string): Bound[] | undefined {
  if (token === '*' || token.toLowerCase() === 'x') return [{ op: '>=', version: '0.0.0' }];
  const m = COMPARATOR.exec(token);
  if (!m) return undefined;
  const sign = m[1] ?? '';
  const major = Number(m[2]);
  const minor = m[3] === undefined ? undefined : Number(m[3]);
  const patch = m[4] === undefined ? undefined : Number(m[4]);
  const pre = m[5] ? `-${m[5]}` : '';
  const v = (a: number, b: number, c: number, p = '') => `${a}.${b}.${c}${p}`;
  const lo = v(major, minor ?? 0, patch ?? 0, pre);
  // The first version past everything the partial version names: 1 is below 2.0.0, 1.2 below 1.3.0.
  const next = patch !== undefined ? undefined : minor !== undefined ? v(major, minor + 1, 0) : v(major + 1, 0, 0);
  switch (sign) {
    case '>=':
      return [{ op: '>=', version: lo }];
    case '<':
      return [{ op: '<', version: lo }];
    case '>':
      return next ? [{ op: '>=', version: next }] : [{ op: '>', version: lo }];
    case '<=':
      return next ? [{ op: '<', version: next }] : [{ op: '<=', version: lo }];
    case '^': {
      const top = major > 0 ? v(major + 1, 0, 0) : minor === undefined ? v(1, 0, 0) : minor > 0 || patch === undefined ? v(0, minor + 1, 0) : v(0, 0, (patch ?? 0) + 1);
      return [{ op: '>=', version: lo }, { op: '<', version: top }];
    }
    case '~':
      return [{ op: '>=', version: lo }, { op: '<', version: minor === undefined ? v(major + 1, 0, 0) : v(major, minor + 1, 0) }];
    default:
      return next ? [{ op: '>=', version: lo }, { op: '<', version: next }] : [{ op: '=', version: lo }];
  }
}

/** Read a pin such as `>=0.9 <1`, `^0.9.0`, `~0.9`, `0.9` or `>=1 <2 || >=3`. Undefined when it is not a range. */
export function parseRange(text: string): VersionRange | undefined {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 200) return undefined;
  const sets: Bound[][] = [];
  for (const alt of trimmed.split('||')) {
    const tokens = alt.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return undefined;
    const set: Bound[] = [];
    for (const t of tokens) {
      const bounds = comparator(t);
      if (!bounds) return undefined;
      set.push(...bounds);
    }
    sets.push(set);
  }
  return { text: trimmed, sets };
}

/** True when the version is inside the range. */
export function satisfies(version: string, range: VersionRange): boolean {
  return range.sets.some((set) =>
    set.every((b) => {
      const c = compareVersions(version, b.version);
      return b.op === '>=' ? c >= 0 : b.op === '>' ? c > 0 : b.op === '<=' ? c <= 0 : b.op === '<' ? c < 0 : c === 0;
    }),
  );
}

/** The command that puts a version inside the pin on this machine. Quoted so the shell leaves `<` and `>` alone. */
export function pinFixCommand(range: VersionRange): string {
  return `npm install --save-dev "policyascode@${range.text.replace(/"/g, '')}"`;
}

/**
 * What is wrong with a pin, or undefined when the running version is inside it. `value` is the front matter value.
 * The text is the whole message: what is pinned, what runs, and the command that fixes it.
 */
export function pinProblem(value: unknown, installed: string): { code: 'pin/range' | 'pin/version'; message: string } | undefined {
  if (typeof value !== 'string') return { code: 'pin/range', message: '"policyascode" must be a version range in quotes, such as ">=0.9 <1"' };
  const range = parseRange(value);
  if (!range) return { code: 'pin/range', message: `"policyascode: ${JSON.stringify(value)}" is not a version range. Use something like ">=0.9 <1" or "^0.9.0"` };
  if (!parseVersion(installed)) return undefined;
  if (satisfies(installed, range)) return undefined;
  return {
    code: 'pin/version',
    message: `this is policyascode ${installed}, and POLICY.md pins policyascode: ${JSON.stringify(range.text)}. Install a version inside the pin with: ${pinFixCommand(range)} (or change the pin in POLICY.md)`,
  };
}
