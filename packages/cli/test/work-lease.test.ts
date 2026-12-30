import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fileLeases, gitRefLeases, hostedLeases, type Git, type HostedClient } from '../src/work/lease-store.js';
import { cleanup, tempDir } from './helpers.js';

const made: string[] = [];
const temp = () => { const d = tempDir(); made.push(d); return d; };
const sweep = () => { for (const d of made.splice(0)) cleanup(d); };

const run = (cwd: string, args: string[]) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  return { status: r.status ?? 1, stdout: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const gitIn = (cwd: string): Git => (args) => run(cwd, args);

// A bare remote and two clones of it, standing for two machines.
function machines() {
  const base = temp();
  const remote = join(base, 'remote.git');
  spawnSync('git', ['init', '-q', '--bare', remote]);
  const clone = (name: string) => {
    const dir = join(base, name);
    spawnSync('git', ['clone', '-q', remote, dir], { encoding: 'utf8' });
    return dir;
  };
  return { a: clone('a'), b: clone('b'), remote };
}

const T0 = Date.parse('2026-12-30T12:00:00Z');
const who = (holder: string, over: { ttlMinutes?: number; now?: number } = {}) => ({ holder, pid: 1, ttlMinutes: over.ttlMinutes ?? 60, now: () => over.now ?? T0 });

describe('git ref leases (28.5)', { timeout: 120_000 }, () => {
  afterEach(sweep);

  it('two machines claiming one task leave exactly one holder', () => {
    const m = machines();
    const a = gitRefLeases(gitIn(m.a));
    const b = gitRefLeases(gitIn(m.b));
    const first = a.acquire('wp-1 1.1', who('worker-a'));
    const second = b.acquire('wp-1 1.1', who('worker-b'));
    expect(first).toEqual({ ok: true });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.holder.holder).toBe('worker-a');
  });

  it('a claim that lost the race on the remote reports the winner and does not hold the task', () => {
    const m = machines();
    const a = gitRefLeases(gitIn(m.a));
    // b reads "no lease", then a wins before b pushes: b's own push must be refused
    const b = gitRefLeases(((args) => {
      const r = run(m.b, args);
      if (args[0] === 'ls-remote' && !args[2]?.endsWith('*')) a.acquire('wp-1 1.2', who('worker-a'));
      return r;
    }) as Git);
    const lost = b.acquire('wp-1 1.2', who('worker-b'));
    expect(lost.ok).toBe(false);
    if (!lost.ok) expect(lost.holder.holder).toBe('worker-a');
    expect([...a.leased(T0)]).toEqual(['wp-1 1.2']);
  });

  it('each machine sees the other\'s lease, and a release frees the task', () => {
    const m = machines();
    const a = gitRefLeases(gitIn(m.a));
    const b = gitRefLeases(gitIn(m.b));
    a.acquire('wp-1 1.1', who('worker-a'));
    expect([...b.leased(T0)]).toEqual(['wp-1 1.1']);
    b.release('wp-1 1.1', { holder: 'worker-b' });
    expect([...a.leased(T0)]).toEqual(['wp-1 1.1']);
    a.release('wp-1 1.1', { holder: 'worker-a' });
    expect([...b.leased(T0)]).toEqual([]);
    expect(b.acquire('wp-1 1.1', who('worker-b'))).toEqual({ ok: true });
  });

  it('a stale lease can be taken, and of two takeovers only one wins', () => {
    const m = machines();
    gitRefLeases(gitIn(m.a)).acquire('wp-1 1.1', who('worker-a', { ttlMinutes: 10 }));
    const later = T0 + 30 * 60_000;
    expect([...gitRefLeases(gitIn(m.b)).leased(later)]).toEqual([]);
    const b = gitRefLeases(gitIn(m.b));
    // a reads the stale lease; before a pushes, b takes it over; a's push is then not a fast forward
    let once = false;
    const a2 = gitRefLeases(((args) => {
      const r = run(m.a, args);
      if (!once && args[0] === 'fetch') {
        once = true;
        expect(b.acquire('wp-1 1.1', who('worker-b', { now: later }))).toEqual({ ok: true });
      }
      return r;
    }) as Git);
    const lost = a2.acquire('wp-1 1.1', who('worker-a2', { now: later }));
    expect(lost.ok).toBe(false);
    if (!lost.ok) expect(lost.holder.holder).toBe('worker-b');
  });

  it('fails closed, and says why, when the remote cannot be reached', () => {
    const m = machines();
    const lone = gitRefLeases(gitIn(m.a), 'nowhere');
    const r = lone.acquire('wp-1 1.1', who('worker-a'));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.holder.holder).toMatch(/could not reach nowhere/);
  });

  it('never forces: a push to the lease ref is a plain push', () => {
    const calls: string[][] = [];
    const m = machines();
    const spy: Git = (args) => { calls.push(args); return run(m.a, args); };
    gitRefLeases(spy).acquire('wp-1 1.1', who('worker-a'));
    const pushes = calls.filter((c) => c[0] === 'push');
    expect(pushes.length).toBeGreaterThan(0);
    for (const p of pushes) expect(p.join(' ')).not.toMatch(/--force|-f\b|\+refs|--force-with-lease/);
  });
});

describe('the same two modes behind one function', () => {
  afterEach(sweep);

  it('file leases: two claims on one machine leave one holder', () => {
    const dir = join(temp(), 'leases');
    const s = fileLeases(dir);
    expect(s.acquire('wp-1 1.1', who('worker-a'))).toEqual({ ok: true });
    expect(s.acquire('wp-1 1.1', who('worker-b')).ok).toBe(false);
    expect([...s.leased(T0)]).toEqual(['wp-1 1.1']);
    s.release('wp-1 1.1');
    expect(s.acquire('wp-1 1.1', who('worker-b'))).toEqual({ ok: true });
  });

  it('hosted leases pass the claim to the RepoOps client and make no call of their own', () => {
    const held = new Map<string, string>();
    const client: HostedClient = {
      claim: (ref, w) => (held.has(ref) ? { ok: false, holder: held.get(ref) as string } : (held.set(ref, w.holder), { ok: true })),
      release: (ref, holder) => { if (held.get(ref) === holder) held.delete(ref); },
      claimed: () => [...held.keys()],
    };
    const s = hostedLeases(client);
    expect(s.acquire('wp-1 1.1', who('worker-a'))).toEqual({ ok: true });
    const lost = s.acquire('wp-1 1.1', who('worker-b'));
    expect(lost.ok).toBe(false);
    if (!lost.ok) expect(lost.holder.holder).toBe('worker-a');
    expect([...s.leased(T0)]).toEqual(['wp-1 1.1']);
    s.release('wp-1 1.1', { holder: 'worker-a' });
    expect([...s.leased(T0)]).toEqual([]);
  });
});
