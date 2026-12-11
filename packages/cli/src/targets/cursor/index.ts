import { allIds, renderBody, upsertBlock, type Target } from '../common.js';

export const CURSOR_RULE = '.cursor/rules/policy.mdc';

function frontMatter(policyName: string): string {
  const description = `Policy "${policyName}" from POLICY.md`.replace(/"/g, "'");
  return `---\ndescription: ${description}\nglobs:\nalwaysApply: true\n---\n\n`;
}

export const cursor: Target = {
  name: 'cursor',
  detect: (ctx) => ctx.exists('.cursor') || ctx.exists('.cursorrules'),
  compile: (policy, ctx) => {
    const existing = ctx.read(CURSOR_RULE);
    const body = renderBody(policy, { skipImportedFrom: (f) => f.startsWith('.cursor/') || f === '.cursorrules' });
    const content = existing === undefined ? frontMatter(policy.policy) + upsertBlock(undefined, body) : upsertBlock(existing, body);
    return [{ path: CURSOR_RULE, content }];
  },
  enforces: () => [],
  advises: allIds,
};
