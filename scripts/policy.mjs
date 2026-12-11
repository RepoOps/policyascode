// Build or diff this repo's own POLICY.md files. The Claude Code hook entry runs the CLI built
// in this checkout, so this repo checks its tool calls with the code in it. dist/ is not
// committed, so a fresh clone cannot run the hook until "npm run build": the entry is fail-open
// (--hook-fail-open) so Claude Code can still run that build, and the exact permission entries
// build writes (force push to main, npm publish, workflow and spec edits) still apply.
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
  '--hook-fail-open',
  ...(command === 'diff' ? ['--exit-code'] : []),
];
const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
