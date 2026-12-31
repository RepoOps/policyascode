import type { HostedClient } from './lease-store.js';

/**
 * A stand in for the RepoOps lease (`claim_split_task` with its release), for tests and for a person trying `work up` with no account.
 * It keeps claims in memory, so two stores built on one fake behave as two machines on one hosted service. It makes no network call.
 * The real client is the PromptReports half of wp-201 31.10 and is handed to `openLeases` by whoever holds the RepoOps connection.
 */
export function fakeHostedService(now: () => number = Date.now): HostedClient & { calls: string[] } {
  const claims = new Map<string, { holder: string; takenAt: number; ttlMinutes: number }>();
  const calls: string[] = [];
  const live = (c: { takenAt: number; ttlMinutes: number }) => now() - c.takenAt < c.ttlMinutes * 60_000;
  return {
    calls,
    claim(ref, who) {
      calls.push(`claim ${ref} ${who.holder}`);
      const have = claims.get(ref);
      if (have && live(have)) return { ok: false, holder: have.holder, takenAt: new Date(have.takenAt).toISOString(), ttlMinutes: have.ttlMinutes };
      claims.set(ref, { holder: who.holder, takenAt: now(), ttlMinutes: who.ttlMinutes });
      return { ok: true };
    },
    release(ref, holder) {
      calls.push(`release ${ref} ${holder}`);
      const have = claims.get(ref);
      if (have && (!holder || have.holder === holder)) claims.delete(ref);
    },
    claimed: () => [...claims].filter(([, c]) => live(c)).map(([ref]) => ref),
  };
}
