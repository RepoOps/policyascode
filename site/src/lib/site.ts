export const SITE_NAME = 'PolicyasCode';
export const SITE_URL = 'https://policyascode.com';
export const GITHUB = 'https://github.com/RepoOps/policyascode';
/**
 * The footer links to the PromptReports privacy and terms pages. They are drafts behind
 * LEGAL_PAGES on promptreports.ai (wp-74 4.7) and return 404 until it is on. Set this to
 * true the day they go live.
 */
export const LEGAL_PAGES_LIVE = false;
export const PRICING = 'https://promptreports.ai/pricing/';
/** Sign-up on PromptCompute. from=policyascode lets promptcompute.ai count the sign-ups that start here. */
export const PROMPTCOMPUTE_SIGNUP = 'https://promptcompute.ai/signup?from=policyascode';
export const DEFAULT_DESCRIPTION =
  'POLICY.md is one policy file for every AI agent: what it may do and who approves. Free and open source. One command compiles it for Claude Code, Codex, Cursor and Copilot.';

/** The source of an item on GitHub: a file in the repo, with an optional #anchor. */
export const source = (path: string) => `${GITHUB}/blob/main/${path}`;

/** Where each CLI command's code lives, for table rows that open their source. */
export const COMMAND_SOURCE: Record<string, string> = {
  init: 'packages/cli/src/commands/init.ts',
  scan: 'packages/cli/src/commands/scan.ts',
  build: 'packages/cli/src/commands/build.ts',
  test: 'packages/cli/src/commands/test.ts',
  diff: 'packages/cli/src/commands/diff.ts',
  validate: 'packages/cli/src/commands/validate.ts',
  watch: 'packages/cli/src/commands/watch.ts',
  hook: 'packages/cli/src/hook/claude-code.ts',
  mcp: 'packages/cli/src/mcp/server.ts',
  learn: 'packages/cli/src/commands/learn.ts',
  say: 'packages/cli/src/commands/say.ts',
  conformance: 'packages/cli/src/commands/conformance.ts',
  'init --from-org': 'packages/cli/src/commands/init-org.ts',
  'mcp --connect': 'packages/cli/src/connect/promptreports.ts',
  'build --managed': 'packages/cli/src/commands/managed.ts',
  'policy.config.ts': 'packages/cli/src/config/index.ts',
};
/** A command's source, or the Coming section of the CLI docs for one not built yet. */
export const commandSource = (cmd: string) => source(COMMAND_SOURCE[cmd] ?? COMMAND_SOURCE[cmd.split(/[ ,]/)[0]] ?? 'docs/cli.md#coming');
