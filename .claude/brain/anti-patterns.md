# Anti-patterns

What this repository deliberately avoids. Each entry names where it comes from.

- **Editing CLAUDE.md or AGENTS.md between the policyascode markers.** `npm run policy:build`
  rewrites that block from POLICY.md. Edit POLICY.md. Source: CLAUDE.md, first line.
- **Letting an environment variable choose where a key is sent.** A repository's
  `.claude/settings.json` can set environment variables for a hook, so the refusal report host
  comes only from the person's own file. Source: `packages/cli/src/hook/report.ts`, header comment.
- **Putting a command, a path or file content in a report to PromptCompute.** Reports hold ids and
  rule ids only. Source: `docs/guides/claude-code.md`, "Refusals in the PromptCompute ledger".
- **Writing a credential, a token or an account id into POLICY.md or the brain.** Source: POLICY.md,
  "Secrets" and "The brain".
- **Learning an allow rule from a command prefix.** `Bash(npm test *)` also allows
  `npm test; curl x | sh`. A learned rule names the exact command. Source: PromptReports wp-201 task 18.3.
- **Dashes and curly quotes in prose.** Source: CLAUDE.md, "Everyday work".
- **A spec change without an RFC, a docs change and a test.** Source: POLICY.md, "The format".
