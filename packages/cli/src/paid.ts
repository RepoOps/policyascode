/**
 * The steps that need a PromptReports account. Everything else in the CLI runs on this machine
 * with no account. Without a key or token these make no network call: they say what the step
 * needs and stop.
 */
export const SIGNUP_URL = 'https://promptreports.ai/signin/';
export const PRICING_URL = 'https://promptreports.ai/pricing/';

export const PREVIEW_NEEDS_ACCOUNT = [
  'policyascode preview replays the last 30 days of your organization\'s real agent decisions',
  'against this POLICY.md, so you see what a change would have allowed, asked about or denied.',
  'The decisions live in PromptReports, so preview needs a PromptReports account.',
  '',
  `Create an account: ${SIGNUP_URL}`,
  `Pricing: ${PRICING_URL}`,
  '',
  'Everything else runs here with no account: init, build, test, diff, validate, watch, learn,',
  'and mcp for the local POLICY.md. "policyascode test" checks your rules against your own tests.',
].join('\n');

export const CONNECTED_MCP_NEEDS_ACCOUNT = [
  'policyascode mcp --connect serves your organization\'s live policy from PromptReports, so it',
  'needs a PromptReports account and a PromptReports access token for this run.',
  'Set PROMPTREPORTS_TOKEN in this shell, or pass --key. policyascode never stores it.',
  '',
  `Create an account: ${SIGNUP_URL}`,
  `Pricing: ${PRICING_URL}`,
  '',
  'Without --connect, "policyascode mcp" serves the local POLICY.md with no account.',
].join('\n');
