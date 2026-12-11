import { allIds, renderBody, upsertBlock, type Target } from '../common.js';

export const AGENTS_MD = 'AGENTS.md';

export const codex: Target = {
  name: 'codex',
  detect: (ctx) => ctx.exists(AGENTS_MD) || ctx.exists('.codex'),
  compile: (policy, ctx) => [
    { path: AGENTS_MD, content: upsertBlock(ctx.read(AGENTS_MD), renderBody(policy, { skipImportedFrom: (f) => f === AGENTS_MD })) },
  ],
  enforces: () => [],
  advises: allIds,
};
