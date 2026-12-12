// Build or diff this repo's own POLICY.md files. The Claude Code and Codex hook entries run the
// CLI built in this checkout, so this repo checks its tool calls with the code in it. The
// Cursor hooks are experimental and not installed here.
// dist/ is not committed, so a fresh clone cannot run the hooks until "npm run build": the
// entries are fail-open (--hook-fail-open) so the agent can still run that build, and the exact
// permission entries build writes for Claude Code (force push to main, npm publish, workflow and
// spec edits) still apply.
import { spawnSync } from 'node:child_process';

const command = process.argv[2];
if (command !== 'build' && command !== 'diff') {
  console.error('usage: node scripts/policy.mjs build|diff');
  process.exit(1);
}
const args = [
  'packages/cli/dist/cli.js',
  command,
  // Read POLICY.md as Markdown: never load a policy.config file as code.
  '--file',
  'POLICY.md',
  '--target',
  'claude-code,codex,cursor,copilot',
  '--hook-command',
  'node "${CLAUDE_PROJECT_DIR}/packages/cli/dist/cli.js" hook claude-code',
  '--hook-command',
  'codex=node "$(git rev-parse --show-toplevel)/packages/cli/dist/cli.js" hook codex',
  '--hook-fail-open',
  ...(command === 'diff' ? ['--exit-code'] : []),
];
const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
