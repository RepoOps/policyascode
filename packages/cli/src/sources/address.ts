// Which IP addresses the website reader may connect to: public ones only. Written without node:net so it holds no network code.

function v4(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((n) => n <= 255) ? p : null;
}

/** The eight groups of an IPv6 address, or null. */
function v6(ip: string): number[] | null {
  let s = ip.replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
  if (!s.includes(':')) return null;
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const q = v4(tail[2] as string);
    if (!q) return null;
    s = `${tail[1]}${(((q[0] as number) << 8) | (q[1] as number)).toString(16)}:${(((q[2] as number) << 8) | (q[3] as number)).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const groups = (h: string) => (h === '' ? [] : h.split(':'));
  const a = groups(halves[0] as string);
  const b = halves.length === 2 ? groups(halves[1] as string) : [];
  const fill = halves.length === 2 ? 8 - a.length - b.length : 0;
  const all = [...a, ...Array<string>(Math.max(fill, 0)).fill('0'), ...b];
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

export const isIP = (host: string): boolean => v4(host) !== null || v6(host) !== null;

/** True only for an address on the public internet. Loopback, private, link local, shared, reserved and multicast ones are not. */
export function publicAddress(ip: string): boolean {
  const q = v4(ip);
  if (q) {
    const [a, b, c] = q as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) return false;
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  const g = v6(ip);
  if (!g) return false;
  // Global unicast only (2000::/3), less the documentation, benchmarking, Teredo and 6to4 blocks. Mapped and NAT64 forms fall outside it.
  const first = g[0] as number;
  if ((first & 0xe000) !== 0x2000) return false;
  if (first === 0x2002) return false;
  if (first === 0x2001 && ((g[1] as number) < 0x0200 || g[1] === 0x0db8)) return false;
  if (first === 0x3fff) return false;
  return true;
}
