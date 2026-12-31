import type { Connector, Proposal } from '../types.js';

// CI runs and failures, through gh. One task per workflow that failed on its latest run, and one measure per repo: the share of the last
// runs that failed. Read only.

export const ci: Connector = {
  id: 'ci',
  async read(ctx) {
    const proposals: Proposal[] = [];
    const lines: import('../types.js').IntakeLine[] = [];
    const notes: string[] = [];
    for (const repo of ctx.repos) {
      const runs = ctx.gh.runs(repo);
      if (!runs) { notes.push(`ci: could not read the runs of ${repo}`); continue; }
      const done = runs.filter((r) => r.conclusion);
      if (!done.length) continue;
      const failed = done.filter((r) => r.conclusion === 'failure' || r.conclusion === 'timed_out');
      lines.push({ source: 'ci', name: `CI runs failed, ${repo}`, value: `${failed.length} of ${done.length}`, note: 'latest runs' });
      const latest = new Map<string, (typeof done)[number]>();
      for (const r of done) if (!latest.has(r.name) || r.createdAt > (latest.get(r.name)?.createdAt ?? '')) latest.set(r.name, r);
      for (const r of [...latest.values()].sort((a, b) => a.name.localeCompare(b.name))) {
        if (r.conclusion !== 'failure' && r.conclusion !== 'timed_out') continue;
        proposals.push({ key: `ci ${repo} ${r.name}`, source: `ci run ${r.url || `${repo} ${r.name}`}`, group: 'telemetry', kind: 'Agent', repo: repo.split('/').pop() ?? repo, text: `Fix the failing "${r.name}" workflow on ${r.branch || 'its branch'} (its latest run ${r.conclusion})` });
      }
    }
    return { proposals, lines, ...(notes.length ? { note: notes.join('; ') } : {}) };
  },
};
