import { allIds, renderBody, upsertBlock, type Target } from '../common.js';

export const COPILOT_MD = '.github/copilot-instructions.md';

export const copilot: Target = {
  name: 'copilot',
  detect: (ctx) => ctx.exists(COPILOT_MD),
  compile: (policy, ctx) => [
    { path: COPILOT_MD, content: upsertBlock(ctx.read(COPILOT_MD), renderBody(policy, { skipImportedFrom: (f) => f === COPILOT_MD, adviceNote: true })) },
  ],
  enforces: () => [],
  advises: allIds,
};
