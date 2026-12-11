import { describe, expect, it } from 'vitest';
import { stripComments } from '../src/targets/common.js';

describe('stripComments', () => {
  it('drops HTML comments, including multi-line ones', () => {
    expect(stripComments('Use pnpm.\n\n<!-- note\nfor editors -->\n\nNo force push.')).toBe('Use pnpm.\n\nNo force push.');
  });
  it('keeps comments inside fenced code', () => {
    const text = 'Example:\n\n```html\n<!-- keep -->\n```';
    expect(stripComments(text)).toBe(text);
  });
});

import { hasPolicyFrontMatter } from '../src/commands/init.js';

describe('hasPolicyFrontMatter', () => {
  it('knows a policyascode file', () => {
    expect(hasPolicyFrontMatter('---\npolicy: acme\nspec: "0.1"\n---\n# Policy\n')).toBe(true);
  });
  it('rejects a POLICY.md of another kind', () => {
    expect(hasPolicyFrontMatter('# Cryptographic algorithm policy\n\nWe use SHA-256.\n')).toBe(false);
    expect(hasPolicyFrontMatter('---\ntitle: Security\n---\n')).toBe(false);
  });
});
