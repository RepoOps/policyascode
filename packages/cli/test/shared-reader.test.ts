import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalReading, readFolder, readingHash, READING_SCHEMA } from '../src/shared/reader.js';
import * as pkg from '../src/index.js';
import { cleanup, FIXTURES, tempDir } from './helpers.js';

// The one reader of POLICY.md and the plan folders that both packages use (wp-201 35.12). The golden file next to the fixture is what
// the reader must return for it, byte for byte. The promptreports package runs its own reader on the same folder and compares with the
// same golden file, so the two cannot disagree on who holds a role, what a weight is or what a setting is after its defaults.

const FIXTURE = join(FIXTURES, 'shared-reading');
const GOLDEN = join(FIXTURE, 'expected.reading.json');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) cleanup(d);
});
const copy = (): string => {
  const d = tempDir();
  dirs.push(d);
  cpSync(FIXTURE, d, { recursive: true });
  return d;
};

describe('the shared reader', () => {
  it('reads the fixture folder to the golden reading, byte for byte', () => {
    const text = canonicalReading(readFolder(FIXTURE));
    if (!existsSync(GOLDEN)) writeFileSync(GOLDEN, text);
    expect(text).toBe(readFileSync(GOLDEN, 'utf8'));
  });

  it('returns the same roles, weights and settings from a copy of the folder anywhere else', () => {
    const a = readFolder(FIXTURE);
    const b = readFolder(copy());
    expect(canonicalReading(b)).toBe(canonicalReading(a));
    expect(readingHash(b)).toBe(readingHash(a));
    expect(readingHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives the roles, the weights and the settings the file means', () => {
    const r = readFolder(FIXTURE);
    expect(r.schema).toBe(READING_SCHEMA);
    expect(r.policy).toEqual({ present: true, loads: true, problems: [] });
    expect(r.roles?.team_owners).toEqual(['dana']);
    expect(r.roles?.holders.approver).toEqual(['dana', 'jo']);
    expect(r.weights.outcomes).toEqual({ 'free-on-ramp': { weight: 3 }, 'launch-ready': { weight: 5, launchCritical: true } });
    expect(r.weights.neededBy).toEqual({ 'wp-1 1.2': '2027-01-15' });
    expect(r.settings.work).toMatchObject({ present: true, workers: 2, budgetMinutes: 45, prCap: 4, riskyWords: ['invoice'], batchSize: 2 });
    expect(r.settings.factory).toMatchObject({ present: true, tuner: 'suggest', sources: ['ci'] });
    expect(r.settings.orchestration).toEqual({ present: true, level: 'orchestration', scope: 'machine', coordinationRepo: null, maxWorkers: 2 });
    expect(r.settings.models?.floor).toMatchObject({ model: 'opus' });
    expect(r.plan).toEqual({ changes: 1, tasks: 3, done: 1, open: 2 });
    expect(r.files.costs).toMatchObject({ source: 'typed', approximate: true });
  });

  it('reads a section with a problem as its defaults and says what the problem is, the same way every time', () => {
    const d = copy();
    writeFileSync(join(d, 'POLICY.md'), readFileSync(join(d, 'POLICY.md'), 'utf8').replace('workers: 2\n  budget_minutes', 'workers: 99\n  budget_minutes'));
    const r = readFolder(d);
    expect(r.policy.problems.join('\n')).toContain('work.workers is 99');
    // the work section is read as if it were not there; the roles are still read
    expect(r.settings.work.present).toBe(false);
    expect(r.settings.work.workers).toBe(3);
    expect(r.roles?.team_owners).toEqual(['dana']);
  });

  it('reads a folder with no policy file and a file that does not parse without throwing', () => {
    const empty = tempDir();
    dirs.push(empty);
    const r = readFolder(empty);
    expect(r.policy).toEqual({ present: false, loads: false, problems: [] });
    expect(r.roles).toBeNull();
    expect(r.settings.work.present).toBe(false);
    writeFileSync(join(empty, 'POLICY.md'), '---\nroles: [a\n---\n');
    const bad = readFolder(empty);
    expect(bad.policy.present).toBe(true);
    expect(bad.policy.loads).toBe(false);
    expect(bad.policy.problems[0]).toContain('POLICY.md:2');
  });

  it('is exported from the package, so the promptreports package imports the same code', () => {
    expect(pkg.readFolder).toBe(readFolder);
    expect(pkg.canonicalReading).toBe(canonicalReading);
    expect(pkg.readingHash).toBe(readingHash);
  });
});
