import { acquire as acquireFile, heldLeases, lastSeen, leasedRefs, release as releaseFile, renew as renewFile, type Lease } from './lease.js';

// One place a worker asks for a lease, so it does not care where the lease lives (PromptReports wp-201 28.5):
//   file   a file in the git common directory: workers on one machine (the default, no network).
//   git    a git ref on a remote: workers on several machines see each other with no server.
//   hosted the RepoOps claim: `claim_split_task` with its two hour lease, when RepoOps is connected.

export interface Who {
  holder: string;
  pid: number;
  ttlMinutes?: number;
  now?: () => number;
  /** What a session claim says about itself. Kept in the lease and handed back by `held`. */
  meta?: Record<string, unknown>;
}

export type Claim = { ok: true } | { ok: false; holder: Lease };

export interface LeaseStore {
  mode: 'file' | 'git' | 'hosted';
  acquire(ref: string, who: Who): Claim;
  release(ref: string, who?: Pick<Who, 'holder'>): void;
  /** The holder says it is still there, so the lease does not expire. False when it no longer holds the lease. Left out by a store that cannot say. */
  renew?(ref: string, who: Who): boolean;
  /** The refs under a live lease. */
  leased(now: number): Set<string>;
  /** Each live lease with its holder and time, for a person looking at who holds what. Left out by a store that cannot say. */
  held?(now: number): Lease[];
}

export const fileLeases = (dir: string): LeaseStore => ({
  mode: 'file',
  acquire: (ref, who) => acquireFile(dir, ref, who),
  release: (ref, who) => releaseFile(dir, ref, who?.holder),
  renew: (ref, who) => renewFile(dir, ref, who),
  leased: (now) => leasedRefs(dir, now),
  held: (now) => heldLeases(dir, now),
});

export type Git = (args: string[]) => { status: number; stdout: string };

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const PREFIX = 'refs/policyascode/leases';
const slug = (ref: string) => ref.replace(/[^A-Za-z0-9._-]+/g, '_');
const live = (l: Lease, now: number) => now - lastSeen(l) < l.ttlMinutes * 60_000;
const unknown = (ref: string, now: number, why: string): Lease => ({ ref, holder: why, pid: 0, takenAt: new Date(now).toISOString(), ttlMinutes: 1 });

const parse = (text: string): Lease | null => {
  try {
    const l = JSON.parse(text.trim().split('\n')[0] ?? '') as Lease;
    return l && typeof l.ref === 'string' && typeof l.takenAt === 'string' ? l : null;
  } catch {
    return null;
  }
};

/**
 * Leases as git refs on a remote. A lease is a ref `refs/policyascode/leases/<task>` that points at a commit with no files whose
 * subject line is the lease as JSON. The remote decides who wins, atomically:
 *   - A new lease is a commit with no parent. A push of it to a ref that already holds another commit is refused, because the two
 *     have no history in common. So of two workers claiming one task, one push succeeds.
 *   - A stale lease is taken over with a commit whose parent is the stale one. That push is a fast forward, so of two workers taking
 *     over the same stale lease, one succeeds and the other is refused.
 *   - A release deletes the ref, and only when it is still the holder's own.
 * Nothing is forced. If the remote cannot be reached, a claim fails closed and says why, never "held by nobody".
 */
export function gitRefLeases(git: Git, remote = 'origin'): LeaseStore {
  const refOf = (ref: string) => `${PREFIX}/${slug(ref)}`;
  const idents = ['-c', 'user.name=policyascode worker', '-c', 'user.email=worker@localhost', '-c', 'commit.gpgsign=false'];

  /** The commit now on the remote ref, with its lease, or null for none. undefined when the remote could not be read. */
  const read = (ref: string): { sha: string; lease: Lease | null } | null | undefined => {
    const ls = git(['ls-remote', remote, refOf(ref)]);
    if (ls.status !== 0) return undefined;
    const sha = ls.stdout.trim().split(/\s+/)[0] ?? '';
    if (!/^[0-9a-f]{40}$/.test(sha)) return null;
    const fetched = git(['fetch', '--quiet', remote, refOf(ref)]);
    if (fetched.status !== 0) return undefined;
    const body = git(['log', '-1', '--format=%s', 'FETCH_HEAD']);
    return { sha, lease: body.status === 0 ? parse(body.stdout) : null };
  };

  const commit = (lease: Lease, parent?: string): string | null => {
    const args = [...idents, 'commit-tree', EMPTY_TREE, ...(parent ? ['-p', parent] : []), '-m', JSON.stringify(lease)];
    const r = git(args);
    const sha = r.stdout.trim().split('\n').pop() ?? '';
    return r.status === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  };

  const push = (sha: string, ref: string) => git(['push', '--quiet', remote, `${sha}:${refOf(ref)}`]).status === 0;

  /** Every live lease on the remote, with its holder. One fetch of the lease refs (pruning the released ones), then one read. */
  const gitHeld = (now: number): Lease[] => {
    if (git(['fetch', '--quiet', '--prune', remote, `+${PREFIX}/*:${PREFIX}/*`]).status !== 0) return [];
    const list = git(['for-each-ref', '--format=%(contents:subject)', PREFIX]);
    if (list.status !== 0) return [];
    return list.stdout.split('\n').map(parse).filter((l): l is Lease => !!l && live(l, now));
  };

  return {
    mode: 'git',
    acquire(ref, who) {
      const now = (who.now ?? Date.now)();
      const mine: Lease = { ref, holder: who.holder, pid: who.pid, takenAt: new Date(now).toISOString(), ttlMinutes: who.ttlMinutes ?? 120, ...(who.meta ? { meta: who.meta } : {}) };
      const have = read(ref);
      if (have === undefined) return { ok: false, holder: unknown(ref, now, `unknown (could not reach ${remote})`) };
      if (have && have.lease && live(have.lease, now)) return { ok: false, holder: have.lease };
      const sha = commit(mine, have?.sha);
      if (!sha) return { ok: false, holder: unknown(ref, now, 'unknown (could not write the lease)') };
      if (push(sha, ref)) return { ok: true };
      // refused: another worker won the race. Say who, when the remote will tell.
      const after = read(ref);
      return { ok: false, holder: after?.lease ?? unknown(ref, now, 'another worker') };
    },
    release(ref, who) {
      const have = read(ref);
      if (!have) return;
      if (who && have.lease && have.lease.holder !== who.holder) return;
      git(['push', '--quiet', remote, `:${refOf(ref)}`]);
    },
    renew(ref, who) {
      const now = (who.now ?? Date.now)();
      const have = read(ref);
      if (!have || !have.lease || have.lease.holder !== who.holder) return false;
      const next: Lease = { ...have.lease, heartbeat: new Date(now).toISOString(), ...(who.meta ? { meta: who.meta } : {}) };
      const sha = commit(next, have.sha);
      // a push on top of the holder's own commit is a fast forward; it is refused if anyone replaced the lease meanwhile
      return sha ? push(sha, ref) : false;
    },
    held(now) {
      return gitHeld(now);
    },
    leased(now) {
      const out = new Set<string>();
      // one fetch of every lease ref (pruning the ones released), then one read of them
      const spec = `+${PREFIX}/*:${PREFIX}/*`;
      if (git(['fetch', '--quiet', '--prune', remote, spec]).status !== 0) return out;
      const list = git(['for-each-ref', '--format=%(contents:subject)', PREFIX]);
      if (list.status !== 0) return out;
      for (const line of list.stdout.split('\n')) {
        const l = parse(line);
        if (l && live(l, now)) out.add(l.ref);
      }
      return out;
    },
  };
}

/**
 * The RepoOps lease, behind the same functions. `claim` and `release` are the RepoOps tools `claim_split_task` and its release,
 * handed in by whoever holds the connection; this package makes no network call of its own and holds no RepoOps credential.
 */
export interface HostedClient {
  claim(ref: string, who: { holder: string; ttlMinutes: number }): { ok: true } | { ok: false; holder: string; takenAt?: string; ttlMinutes?: number };
  release(ref: string, holder: string): void;
  claimed(): readonly string[];
}

export function hostedLeases(client: HostedClient): LeaseStore {
  return {
    mode: 'hosted',
    acquire(ref, who) {
      const ttl = who.ttlMinutes ?? 120;
      const r = client.claim(ref, { holder: who.holder, ttlMinutes: ttl });
      if (r.ok) return { ok: true };
      const now = (who.now ?? Date.now)();
      return { ok: false, holder: { ref, holder: r.holder, pid: 0, takenAt: r.takenAt ?? new Date(now).toISOString(), ttlMinutes: r.ttlMinutes ?? ttl } };
    },
    release: (ref, who) => client.release(ref, who?.holder ?? ''),
    leased: () => new Set(client.claimed()),
  };
}
