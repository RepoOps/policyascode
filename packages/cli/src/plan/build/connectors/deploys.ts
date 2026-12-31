import type { Connector } from '../types.js';

// Deploy history, through gh: how many deployments each repo had in the last 30 days and when the latest went out. It adds measures, not
// tasks, because a deploy is not work to do. Read only.

const DAYS = 30;

export const deploys: Connector = {
  id: 'deploys',
  async read(ctx) {
    const lines: import('../types.js').IntakeLine[] = [];
    const notes: string[] = [];
    const from = new Date(Date.parse(`${ctx.today}T00:00:00Z`) - DAYS * 86_400_000).toISOString();
    for (const repo of ctx.repos) {
      const d = ctx.gh.deployments(repo);
      if (!d) { notes.push(`deploys: could not read the deployments of ${repo}`); continue; }
      const recent = d.filter((x) => x.createdAt >= from);
      if (!d.length) continue;
      const newest = d.map((x) => x.createdAt).sort().pop() ?? '';
      lines.push({ source: 'deploys', name: `Deployments in ${DAYS} days, ${repo}`, value: String(recent.length), note: `latest ${newest.slice(0, 10)}` });
    }
    return { proposals: [], lines, ...(notes.length ? { note: notes.join('; ') } : {}) };
  },
};
