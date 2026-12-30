import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';

/** A small plan folder for the plan page tests. No family names anywhere in it. */
export const WP1 = `# Ship the app
- [x] 1.1 Agent: app: already built
- [ ] 1.2 Operator: sign in at the console. Unlocks 1.3 and 1.4
- [ ] 1.3 Agent: app: build the page after 1.2
- [ ] 1.4 Agent: app: check it, which waits on 1.2
- [ ] 1.5 Agent: api: a ready task (done when the test passes)
`;
export const WP2 = `- [ ] 2.1 Owner: pick the name
- [ ] 2.2 Owner only: sign the terms
`;

export function planFolder(files: Record<string, string> = { 'wp-1-first': WP1, 'wp-2-second': WP2 }): string {
  const dir = tempDir();
  for (const [change, text] of Object.entries(files)) {
    mkdirSync(join(dir, 'openspec', 'changes', change), { recursive: true });
    writeFileSync(join(dir, 'openspec', 'changes', change, 'tasks.md'), text);
  }
  return dir;
}

export const git = (dir: string, ...args: string[]) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' });

export function withFactory(dir: string, files: Record<string, string>): void {
  mkdirSync(join(dir, 'openspec', 'factory'), { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, 'openspec', 'factory', f), text);
}

export const RUNS = [
  '{"at":"2026-12-29T10:00:00Z","worker":"w1","repo":"app","task":"wp-1 1.5","outcome":"finished","minutes":60,"costUsd":3}',
  '{"at":"2026-12-30T10:00:00Z","worker":"w2","repo":"api","task":"wp-1 1.3","outcome":"stopped","minutes":30,"costUsd":1.5}',
  'not json',
].join('\n');
