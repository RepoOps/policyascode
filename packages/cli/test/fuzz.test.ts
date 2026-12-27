// Property tests (fast-check): random and near-valid input against the code that reads files
// other people wrote. A failure prints the smallest input that breaks the property and its seed.
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parsePolicy } from '../src/parse/index.js';
import { redact } from '../src/redact.js';

// Pieces of a real POLICY.md, in any order, so the generator gets past the first line.
const piece = fc.constantFrom(
  '---\n',
  'policy: p\n',
  'extends: ../POLICY.md\n',
  '# H\n',
  '## Section\n',
  '```rules\n',
  '```tests\n',
  '```\n',
  '- id: a\n',
  '  match:\n',
  '    action: file.read\n',
  `    when: "glob(args.path, 'x/**')"\n`,
  '  effect: deny\n',
  '  effect: require_approval\n',
  '  approvers: [role:owner]\n',
  '- &a [*a]\n',
  '\t- {\n',
  '<!-- policyascode:begin -->\n',
  '\r\n',
);
const anyText = fc.string({ unit: 'binary', maxLength: 400 });
const policyLike = fc.array(fc.oneof({ weight: 5, arbitrary: piece }, { weight: 1, arbitrary: anyText }), { maxLength: 40 }).map((p) => p.join(''));

describe('parsePolicy on any input', () => {
  it('never throws, and puts every problem on a line of the file', () => {
    fc.assert(
      fc.property(fc.oneof(policyLike, anyText), (text) => {
        const lines = text.split(/\r\n?|\n/).length;
        const p = parsePolicy(text);
        for (const d of p.diagnostics) {
          expect(d.line).toBeGreaterThanOrEqual(1);
          expect(d.line).toBeLessThanOrEqual(lines + 1);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('reads CRLF and LF copies of a file the same way', () => {
    fc.assert(
      fc.property(fc.array(piece, { maxLength: 30 }), (parts) => {
        const lf = parts.join('').replace(/\r\n/g, '\n');
        const of = (s: string) => {
          const p = parsePolicy(s);
          return JSON.stringify([p.frontMatter, p.rules, p.tests, p.diagnostics]);
        };
        expect(of(lf.replace(/\n/g, '\r\n'))).toBe(of(lf));
      }),
      { numRuns: 300 },
    );
  });
});

describe('redact on any input', () => {
  it('takes out a known token, whatever text is around it', () => {
    const token = fc.constantFrom('ghp_', 'sk-ant-api03-').chain((p) => fc.stringMatching(/^[A-Za-z0-9]{36}$/).map((s) => p + s));
    fc.assert(
      fc.property(anyText, token, anyText, (before, secret, after) => {
        const out = redact(`${before} ${secret} ${after}`);
        expect(out).not.toContain(secret);
      }),
      { numRuns: 300 },
    );
  });
});
