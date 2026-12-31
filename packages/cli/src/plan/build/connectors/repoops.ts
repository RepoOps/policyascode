import type { Connector } from '../types.js';

// The hosted RepoOps measures. They come through `fetchers.repoops`, which returns { name, value, note } rows; there is no default
// fetcher, so with nothing injected the source answers that it is not connected and adds nothing. A hosted connection reads its token from
// the environment and never writes it.

export const repoops: Connector = {
  id: 'repoops',
  async read(ctx) {
    const fetcher = ctx.fetchers.repoops;
    if (!fetcher) return { proposals: [], lines: [], note: 'repoops: not connected in this build' };
    const rows = await fetcher(ctx.env);
    if (!rows) return { proposals: [], lines: [], note: 'repoops: the hosted measures gave no answer' };
    return { proposals: [], lines: rows.map((r) => ({ source: 'repoops' as const, name: r.name.slice(0, 80), value: r.value.slice(0, 80), ...(r.note ? { note: r.note.slice(0, 120) } : {}) })) };
  },
};
