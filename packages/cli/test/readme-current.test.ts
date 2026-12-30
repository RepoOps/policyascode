import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The README is what the npm page shows, and npm fixes a version's page when it is published. So a version bump has to carry
// a README that says what is built and what is coming for that version. This fails a bump that leaves the section behind.

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, p), 'utf8').replace(/\r\n/g, '\n');
const version = (JSON.parse(read('../package.json')) as { version: string }).version;
const otherVersion = (JSON.parse(read('../../policyascode/package.json')) as { version: string }).version;

describe('the package READMEs say what is built and what is coming, for this version', () => {
  it('both packages carry the same version', () => {
    expect(otherVersion).toBe(version);
  });

  for (const file of ['../README.md', '../../policyascode/README.md']) {
    it(`${file.replace('../', '')} has the section and names this version`, () => {
      const text = read(file);
      expect(text).toContain('## What is built, and what is coming');
      expect(text, `update the section for ${version}`).toContain(`Written for version ${version},`);
      const section = text.slice(text.indexOf('## What is built, and what is coming'));
      expect(section).toContain('**Built.**');
      expect(section).toContain('**Coming.**');
      expect(section, 'a plan must not be worded as a date').not.toMatch(/\b(by|in) (Q[1-4]|January|February|March|April|May|June|July|August|September|October|November|December)\b/i);
    });
  }
});
