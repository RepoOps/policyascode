import type { Connector, Env, ErrorIssue, Proposal } from '../types.js';

// Error tracker (Sentry). One task for each unresolved issue seen more than a handful of times, and one measure: how many unresolved
// issues there are. The token comes from the SENTRY_AUTH_TOKEN variable and is sent in a header; it is never written to a file or a line.
// This file is the only one of the intake that calls fetch, so it is in the bundle test's list of files allowed to reach the network.

const MIN_COUNT = 10;

/** The real read: Sentry's issues of one project. Needs SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT; null without them. */
export async function sentryIssues(env: Env, fetchImpl: typeof fetch = fetch): Promise<ErrorIssue[] | null> {
  const token = env.SENTRY_AUTH_TOKEN;
  const org = env.SENTRY_ORG;
  const project = env.SENTRY_PROJECT;
  if (!token || !org || !project || !/^[\w.-]+$/.test(org) || !/^[\w.-]+$/.test(project)) return null;
  try {
    const res = await fetchImpl(`https://sentry.io/api/0/projects/${org}/${project}/issues/?query=is%3Aunresolved&statsPeriod=14d`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const rows = (await res.json()) as { id?: string; title?: string; count?: string | number; permalink?: string; lastSeen?: string }[];
    return rows.map((r) => ({ id: String(r.id ?? ''), title: String(r.title ?? ''), count: Number(r.count ?? 0), url: String(r.permalink ?? ''), lastSeen: String(r.lastSeen ?? '') })).filter((r) => r.id && r.title);
  } catch {
    return null;
  }
}

export const errors: Connector = {
  id: 'errors',
  async read(ctx) {
    const fetcher = ctx.fetchers.errors ?? ((env: Env) => sentryIssues(env));
    const issues = await fetcher(ctx.env);
    if (!issues) return { proposals: [], lines: [], note: 'errors: the tracker gave no answer (set SENTRY_AUTH_TOKEN, SENTRY_ORG and SENTRY_PROJECT)' };
    const proposals: Proposal[] = issues
      .filter((i) => i.count >= MIN_COUNT)
      .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
      .map((i) => ({ key: `error ${i.id}`, source: `error tracker issue ${i.url || i.id}`, group: 'telemetry' as const, kind: 'Agent' as const, repo: '', text: `Fix the error "${i.title.slice(0, 120)}" (${i.count} events, last seen ${i.lastSeen.slice(0, 10)})` }));
    return { proposals, lines: [{ source: 'errors', name: 'Unresolved error issues', value: String(issues.length), note: `${proposals.length} with ${MIN_COUNT} or more events` }] };
  },
};
