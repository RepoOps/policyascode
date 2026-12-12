<p align="center">
  <a href="https://policyascode.com"><img alt="One POLICY.md for every AI agent" src="https://raw.githubusercontent.com/RepoOps/policyascode/main/assets/banner-light.svg" width="100%"></a>
</p>

# policyascode

**One POLICY.md for every AI agent.** Tell every agent how to act, what it may do, and who has to approve the rest. policyascode turns your POLICY.md into the files Claude Code, Codex, Cursor and Copilot already read, and any other agent can read it as JSON or ask it over MCP.

[Website](https://policyascode.com) &middot; [Quickstart](https://policyascode.com/docs/quickstart) &middot; [Format spec](https://policyascode.com/spec) &middot; [GitHub](https://github.com/RepoOps/policyascode)

This package gives you the short command, `npx policyascode`. It ships the same bundled code as [`@policyascode/cli`](https://www.npmjs.com/package/@policyascode/cli), with no dependencies of its own, and both packages ship at the same version from the same repository.

## Start

```bash
npx policyascode            # find your AI tools, write a starter POLICY.md
npx policyascode build      # write each tool's files
npx policyascode test       # run the tests blocks, exit 1 on a miss
```

Install it in a project to pin the version:

```bash
npm install --save-dev policyascode
```

It needs Node.js 20 or later.

## A POLICY.md

````markdown
---
policy: acme-coding-agents
---

# How we ship

Ship small changes behind flags. Run the tests before you open a pull request.

```rules
- id: no-force-push-main
  match: { action: "code.branch.push", when: "args.force && args.branch == 'main'" }
  effect: deny
- id: prod-deploy
  match: { action: "code.deploy.*", when: "env == 'production'" }
  effect: require_approval
  approvers: [group:platform-oncall]
```

```tests
- action: code.branch.push
  args: { force: true, branch: main }
  expect: deny
```
````

Prose is guidance. A `rules` block is a rule. A `tests` block proves it. It works the same for a support agent (`payment.refund`) or an ops agent as for code.

## Commands

| Command | What it does |
|---|---|
| `policyascode` / `init` | Writes a starter POLICY.md from your existing AGENTS.md, CLAUDE.md and other files. Never overwrites one. |
| `build [--target name]` | Writes the files for `claude-code`, `codex`, `cursor`, `copilot` or `json`, and prints what each tool enforces and what it only reads as advice. |
| `test` | Runs every `tests` block. |
| `diff` | Shows what `build` would change. |
| `validate` | Checks the file. Errors read `file:line:column code message`. |
| `mcp` | A local MCP server. Agents call `policy_explain` before they act. |
| `hook claude-code` | The Claude Code `PreToolUse` hook that `build` installs. It checks the tool calls it maps against POLICY.md and blocks or asks before they run. Install the package in the repo (`npm install --save-dev policyascode`) so the hook does not start npx on each call. |

Add it to any MCP client:

```bash
claude mcp add policyascode -- npx policyascode mcp
```

Everything runs on your machine. Nothing is sent anywhere, and there is no telemetry.

## In CI

`test` exits 1 when a rule does not give the answer its test expects, and `diff` shows when the generated files are out of date, so a pull request can run both:

```bash
npx policyascode validate
npx policyascode test
```

## When advice is not enough

Most tools read a file as advice. When your team needs every rule to hold, for every agent, the [PromptReports family](https://promptreports.ai) has a named person approve risky actions and keeps a signed record of every decision, all through one MCP server.

```bash
claude mcp add --transport http promptreports https://mcp.promptreports.ai/mcp
```

## License

Apache 2.0. The spec and docs are under CC BY 4.0. Made by [PromptReports](https://promptreports.ai).
