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
