import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runHook } from '../src/hook/claude-code.js';
import { runCodexHook } from '../src/hook/codex.js';
import { runCursorHook } from '../src/hook/cursor.js';
import { cleanup, tempDir } from './helpers.js';

/**
 * Replay of real hook payloads (wp-201 21.6). Each vendor event has one payload in test/payloads,
 * either captured from the tool or assembled from its documentation, named in manifest.json. The
 * test checks that the payload still has the fields the hook reads, runs it through the hook with
 * a command the policy allows and one it denies, and checks the answer in that vendor's format.
 * A payload whose shape changed fails the build with the vendor and the event in the name, and a
 * shell call whose command the hook cannot read is asked about, never let through in silence.
 */

interface Entry {
  file: string;
  vendor: string;
  event: string;
  runner: 'claude-code' | 'codex' | 'cursor';
  source: 'captured' | 'documentation';
  commandPath: string;
  cwdPaths: string[];
  requires: string[];
}

const dir = join(import.meta.dirname, 'payloads');
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { fixtures: Entry[] };

const POLICY = `---
policy: payloads
default:
  effect: auto_approve
---

# Payloads

\`\`\`rules
- id: no-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: deny
\`\`\`
`;

type Json = Record<string, unknown>;

function get(o: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Json)[k] : undefined), o);
}

function set(o: Json, path: string, value: unknown): void {
  const keys = path.split('.');
  let v: Json = o;
  for (const k of keys.slice(0, -1)) v = v[k] as Json;
  v[keys[keys.length - 1]!] = value;
}

function remove(o: Json, path: string): void {
  const keys = path.split('.');
  let v: Json = o;
  for (const k of keys.slice(0, -1)) v = v[k] as Json;
  delete v[keys[keys.length - 1]!];
}

let repo = '';
beforeAll(() => {
  repo = tempDir();
  writeFileSync(join(repo, 'POLICY.md'), POLICY);
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
});
afterAll(() => cleanup(repo));

const load = (e: Entry): Json => JSON.parse(readFileSync(join(dir, e.file), 'utf8')) as Json;

/** The payload with a command put where the vendor puts it, and its folders pointing at the repo. */
function payload(e: Entry, command: string | undefined): string {
  const p = load(e);
  for (const c of e.cwdPaths) set(p, c, repo);
  if (command === undefined) remove(p, e.commandPath);
  else set(p, e.commandPath, command);
  return JSON.stringify(p);
}

function run(e: Entry, text: string): string {
  const opts = { cwd: repo };
  return e.runner === 'claude-code' ? runHook(text, opts) : e.runner === 'codex' ? runCodexHook(text, opts) : runCursorHook(text, opts);
}

/** The decision in the vendor's output format: deny, ask, or none. */
function decision(e: Entry, out: string): 'deny' | 'ask' | 'none' {
  if (!out) return 'none';
  const o = JSON.parse(out) as Json;
  const d = e.runner === 'cursor' ? o.permission : get(o, 'hookSpecificOutput.permissionDecision');
  return d === 'deny' ? 'deny' : d === 'ask' ? 'ask' : 'none';
}

function files(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe('the payload fixtures', () => {
  it('are all in the manifest, each once, with a source line that says how it was made', () => {
    const onDisk = files(dir)
      .map((f) => relative(dir, f).replace(/\\/g, '/'))
      .filter((f) => f !== 'manifest.json')
      .sort();
    expect(manifest.fixtures.map((f) => f.file).sort()).toEqual(onDisk);
    for (const e of manifest.fixtures) {
      const source = String(load(e)._source ?? '');
      expect(source.startsWith(e.source), `${e.vendor} ${e.event}: _source must start with "${e.source}"`).toBe(true);
    }
  });

  it('has a captured payload for Claude Code, and says plainly which others are only documentation', () => {
    const captured = manifest.fixtures.filter((f) => f.source === 'captured').map((f) => f.vendor);
    expect(captured).toContain('Claude Code');
    // Codex and Cursor stay documentation until a real payload is captured (wp-201 21.7).
    expect(manifest.fixtures.filter((f) => f.source === 'documentation').map((f) => f.vendor).sort()).toEqual(['Codex', 'Cursor']);
  });
});

for (const e of manifest.fixtures) {
  describe(`${e.vendor} ${e.event} (${e.source})`, () => {
    it('still has every field the hook reads', () => {
      const p = load(e);
      for (const path of e.requires) expect(get(p, path), `${e.vendor} ${e.event}: the payload has no ${path}; the vendor may have changed it`).toBeDefined();
    });

    it('lets a command the policy allows through, and denies one it denies, in the vendor\'s format', () => {
      expect(decision(e, run(e, payload(e, 'npm test'))), `${e.vendor} ${e.event}: an allowed command`).toBe('none');
      expect(decision(e, run(e, payload(e, 'npm publish'))), `${e.vendor} ${e.event}: a denied command`).toBe('deny');
    });

    it('does not let a call through in silence when its command cannot be read', () => {
      const out = run(e, payload(e, undefined));
      expect(decision(e, out), `${e.vendor} ${e.event}: a call with no readable command got no answer`).not.toBe('none');
      expect(out).toMatch(/could not read the command|no readable command/);
    });
  });
}
