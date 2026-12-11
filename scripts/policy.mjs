// Build or diff this repo's own POLICY.md files. The Claude Code hook entry runs the CLI built
// in this checkout, so this repo always checks its tool calls with the code in it.
import { spawnSync } from 'node:child_process';

const command = process.argv[2];
if (command !== 'build' && command !== 'diff') {
  console.error('usage: node scripts/policy.mjs build|diff');
  process.exit(1);
}
const args = [
  'packages/cli/dist/cli.js',
  command,
  '--target',
  'claude-code,codex,cursor,copilot',
  '--hook-command',
  'node "${CLAUDE_PROJECT_DIR}/packages/cli/dist/cli.js" hook claude-code',
  ...(command === 'diff' ? ['--exit-code'] : []),
];
const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
