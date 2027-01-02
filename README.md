<p align="center">
  <a href="https://policyascode.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/RepoOps/policyascode/main/assets/banner-dark.svg">
      <img alt="One POLICY.md for every AI agent. Compiles to Claude Code, Codex, Cursor, Copilot, JSON for any agent, and MCP for any client." src="https://raw.githubusercontent.com/RepoOps/policyascode/main/assets/banner-light.svg" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@policyascode/cli"><img alt="npm" src="https://img.shields.io/npm/v/@policyascode/cli?color=0B6E4F&label=npm"></a>
  <a href="https://github.com/RepoOps/policyascode/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/RepoOps/policyascode/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-15171A"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/RepoOps/policyascode"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/RepoOps/policyascode/badge"></a>
  <a href="https://policyascode.com/spec"><img alt="Spec v0.2" src="https://img.shields.io/badge/spec-v0.2-15171A"></a>
  <a href="https://policyascode.com"><img alt="POLICY.md ready" src="https://img.shields.io/badge/POLICY.md-ready-0B6E4F"></a>
</p>

<p align="center">
  <a href="https://policyascode.com"><b>Website</b></a> &nbsp;&middot;&nbsp;
  <a href="https://policyascode.com/docs/quickstart"><b>Quickstart</b></a> &nbsp;&middot;&nbsp;
  <a href="https://policyascode.com/spec"><b>Format spec</b></a> &nbsp;&middot;&nbsp;
  <a href="examples"><b>Examples</b></a> &nbsp;&middot;&nbsp;
  <a href="https://policyascode.com/docs/for-tool-builders"><b>For tool builders</b></a>
</p>

---

**POLICY.md tells every AI agent how to act, what it may do, and who has to approve the rest.** Write it once in your repo. PolicyasCode turns it into the files Claude Code, Codex, Cursor and Copilot already read, and any other agent can read it as JSON or ask it over MCP.

AGENTS.md and CLAUDE.md tell an agent how to work. POLICY.md sets its limits. You keep both, and PolicyasCode writes your rules into the files you already have.

```bash
npx policyascode
```

That one command finds the AI tools in your repo, writes a starter POLICY.md from the instructions you already have, and changes nothing else.

> If `npx policyascode` is not found, run `npx @policyascode/cli`. Same tool.

## A POLICY.md in 30 seconds

Prose is guidance the agent reads. A `rules` block is a rule. A `tests` block proves the rules do what you meant.

````markdown
---
policy: acme-coding-agents
applies_to: [claude-code, codex, cursor, copilot]
---

# How we ship

Ship small changes behind flags. Run the tests before you open a pull request.
Never edit a migration that has already shipped.

```rules
- id: no-force-push-main
  match: { action: "code.branch.push", when: "args.force && args.branch == 'main'" }
  effect: deny
- id: prod-deploy
  match: { action: "code.deploy.*", when: "args.environment == 'production'" }
  effect: require_approval
  approvers: [group:platform-oncall]
  timeout: 30m
  on_expire: reject
```

```tests
- action: code.branch.push
  args: { force: true, branch: main }
  expect: deny
```
````

It is not only for code. The same file works for a support agent, a sales agent or an ops agent:

```rules
- id: refund-small
  match: { action: "payment.refund", when: "args.amount <= 50.0" }
  effect: auto_approve
- id: refund-large
  match: { action: "payment.refund" }
  effect: require_approval
  approvers: [group:support-leads]
```

Rules use one small grammar: `id`, `match` (an action and an optional `when` condition), `effect` (`auto_approve`, `require_approval` or `deny`), and who approves. The first rule that matches wins. The full grammar is in the [format spec](https://policyascode.com/spec).

## Build it for every tool you use

```bash
npx policyascode build    # write each tool's files
npx policyascode test     # run the tests blocks, exit 1 on a miss
npx policyascode diff     # see what would change, write nothing
```

`build` writes a marked block into each file and never touches the text around it. Then it tells you, per tool, which rules that tool enforces and which it can only read as advice:

| Tool | Files written | Enforced by the tool | Read as advice |
|---|---|---|---|
| Claude Code | `CLAUDE.md`, `.claude/settings.json` | `deny` and `require_approval` rules on shell commands (read best effort), git pushes, file tools, web fetches and MCP tool calls, checked by a hook before the call runs | Prose, and rules on other actions |
| Codex | `AGENTS.md`, `.codex/hooks.json` | `deny` and `require_approval` rules on shell commands (read best effort), git pushes, `apply_patch` edits and MCP tool calls, checked by a hook before the call runs. Codex hooks cannot ask, so `require_approval` denies and names the approvers | Prose, web rules, and rules on other actions |
| Cursor | `.cursor/rules/policy.mdc`, and `.cursor/hooks.json` with `--cursor-hook` | None by default. Experimental, with `build --cursor-hook`: `deny` and `require_approval` rules on shell commands (read best effort), git pushes, file reads and MCP tool calls, checked by hooks before the call runs | All rules and prose by default; with the hooks, prose, file write and web rules, and rules on other actions |
| Factory Droid, with `--target droid` (tested in a live Droid on Windows, with `droid exec` and interactive, on 2026-12-31; MCP tools and other platforms are still untested) | `AGENTS.md`, `.factory/hooks.json`, `.factory/settings.json` | `deny` and `require_approval` rules on shell commands (read best effort), git pushes, file tools, web fetches and MCP tool calls, checked by a hook before the call runs, and shell prefixes as Droid permission rules. The hook only denies, so `require_approval` denies and names the approvers. See the [Droid guide](https://github.com/RepoOps/policyascode/blob/main/docs/guides/droid.md) | Prose, and rules on other actions |
| Warp factory, with `--target warp` (not yet run in Warp) | `.policyascode/warp/hooks.json`, `.policyascode/warp/rules.md` | `deny` and `require_approval` rules on shell commands (read best effort), git pushes, file tools and MCP tool calls, checked by a hook once `factory.yaml` names it. Nobody can answer in a run, so `require_approval` denies and names the approvers. See the [Warp guide](https://github.com/RepoOps/policyascode/blob/main/docs/guides/warp.md) | Prose, web rules, and every rule in the Warp app on your machine |
| GitHub Copilot | `.github/copilot-instructions.md` | None yet | All rules and prose |
| Any agent | `.policyascode/policy.json` | Whatever your code checks | |
| Any MCP client | `policyascode mcp` | Whatever your agent checks | |

We print that table because a rule an agent can ignore is advice, and you should know which is which. The hooks stop an agent from breaking a rule by mistake or because injected instructions told it to; it is not a sandbox against an agent that sets out to get around it. For that, run agents in a sandbox, container or separate OS account with no access to what you need to protect. To enforce the rest, see [When advice is not enough](#when-advice-is-not-enough).

## Any agent, any vendor

Two ways for an agent that is not on the list to follow your POLICY.md.

**As JSON.** `npx policyascode build --target json` writes `.policyascode/policy.json`: every rule, test and section of prose, with a schema at `https://policyascode.com/schema/v0.2.json`. Load it in any framework.

**Over MCP.** `npx policyascode mcp` starts a local MCP server. An agent calls `policy_explain` before it acts and gets back the verdict, the rule, who approves, and the paragraph from your POLICY.md that says why.

```bash
claude mcp add policyascode -- npx policyascode mcp
```

```json
{
  "mcpServers": {
    "policyascode": { "command": "npx", "args": ["policyascode", "mcp"] }
  }
}
```

Building an agent or a tool? The [reading rules](https://policyascode.com/docs/for-tool-builders) fit on one page. Read POLICY.md natively and your users get the same rules in your tool as everywhere else.

## Commands

| Command | What it does |
|---|---|
| `policyascode` or `policyascode init` | Finds your AI tools in the repo and on your machine and writes a starter POLICY.md from what is already set. Never overwrites one. `--from-org` starts from your organization's PromptCompute policy instead. |
| `policyascode scan` | Finds the AI tools, MCP servers, repos, logins and environment variable names on this machine (names only, never values), lists the gaps, suggests rules with tests for each risky action it found, and lists the steps to start with the PromptReports family. Read only; `--write` adds the rules to POLICY.md after checking they pass. |
| `policyascode build [--target name]` | Writes each tool's files and prints what each tool enforces. `--managed` writes the Claude Code and Codex managed settings for device management instead. |
| `policyascode test` | Runs every `tests` block. Exits 1 on a miss, so it fits in CI. |
| `policyascode diff` | Shows what `build` would change. |
| `policyascode learn` | Suggests rules, with tests, from your local agent session logs. Sends nothing; writes only with `--write`. |
| `policyascode watch` | Rebuilds every file each time POLICY.md or a file it extends changes. |
| `policyascode say "<sentence>"` | Drafts a rule and tests from one sentence with your own Anthropic or OpenAI key. |
| `policyascode conformance` | Runs the checks every compiler target must pass, on the built-in targets and on the `policyascode-target-<name>` packages you name with `--target`. |
| `policyascode validate` | Checks the file. Errors read `file:line:column code message`. |
| `policyascode mcp` | Starts the local MCP server with `policy_explain`. `--connect` answers from your organization's live policy in PromptReports, and from POLICY.md when it cannot. |
| `policyascode preview` | Replays 30 days of your org's decisions against the file. Needs PromptReports; today it says so and links to sign-up. |
| `policyascode hook claude-code\|codex\|cursor\|droid\|warp` | The hook that `build` installs for that tool. Checks the tool calls it maps against POLICY.md before they run. |
| `policyascode brief [--task <ref>]` | What a session is told about its work: the task, its place and blockers, value, rules, model routing and budget. Droid gets it through its hooks. |

There is no telemetry. Every command runs on your machine. Four steps send anything, and only when you run them or switch them on: `say` sends your sentence and the rule fields to the model provider whose key you set, `init --from-org` reads your organization's policy from PromptCompute, `mcp --connect` asks PromptReports, and `hook claude-code` sends PromptCompute the rule and policy ids of each call it denies once you set `POLICYASCODE_REPORT_REFUSALS=1`. Keys come from an environment variable or a flag and are never stored. The one exception is `connect`: with no key set you sign in through the browser, and the key for your machine is kept in your home folder, never in the repo. Only `preview`, `init --from-org`, `mcp --connect` and refusal reports need a PromptReports account. Details are on the [trust page](https://policyascode.com/trust).

## Where POLICY.md fits

| File | Answers | Written for |
|---|---|---|
| `README.md` | What is this project? | People |
| `AGENTS.md`, `CLAUDE.md` | How do I work in this repo? | One agent, one vendor's format |
| `AI_POLICY.md` | Does this project accept AI-made contributions? | Contributors |
| **`POLICY.md`** | **What may I do, and who approves the rest?** | **Every agent, every vendor** |

`AI_POLICY.md` and `POLICY.md` answer different questions, and a repo can have both. The first
tells contributors whether AI-made pull requests are welcome. POLICY.md tells the agents working
in the repo what they may do, and its tests check the rules.

Folders can have their own POLICY.md that extends the one above it. A child file can only add limits. It can never loosen a parent's rule.

## Show that your repo has a policy

Agents and people both look for it. Add the badge:

```markdown
[![POLICY.md ready](https://img.shields.io/badge/POLICY.md-ready-0B6E4F)](https://policyascode.com)
```

[![POLICY.md ready](https://img.shields.io/badge/POLICY.md-ready-0B6E4F)](https://policyascode.com)

## When advice is not enough

POLICY.md and this CLI are free and open source, and they stay that way. On its own, though, a file is advice for most tools. When your team needs every rule to hold, for every agent, the [PromptReports family](https://promptreports.ai) runs your POLICY.md as enforced policy.

| | What it does today |
|---|---|
| [**PromptReports**](https://promptreports.ai) | One MCP server, one console and one bill for the whole family. Your people and their agents sign in once. |
| [**PromptCompute**](https://promptcompute.ai) | A named person approves risky agent actions, and every decision goes into a signed record. |
| [**ContextFile**](https://contextfile.ai) | Context your team has reviewed, served to agents next to the rules it explains. |
| [**RepoOps**](https://repoops.ai) | When an agent breaks something, RepoOps traces it to the session, and the fix becomes a lesson every agent reads. |
| [**AI Source of Truth**](https://aisourceoftruth.com) | Signed records of what was true and when, for auditors and buyers. |

Coming with PromptReports: publish POLICY.md to your whole org from one pull request, replay the last 30 days of real decisions before a change merges, and see which agents and seats your policy reaches. Connect once:

```bash
claude mcp add --transport http promptreports https://mcp.promptreports.ai/mcp
```

Approvals, rules and usage tools work with this sign-in today. Product tools need a signed agent key. The local signing server that holds it is coming.

[See PromptReports pricing](https://promptreports.ai/pricing/)

## Roadmap

Live: the format, `init`, `scan`, `build`, `test`, `diff`, `watch`, `learn`, `say`, `conformance`, `validate`, `mcp`, the Claude Code and Codex hooks, the experimental Cursor hooks (`--cursor-hook`), `policy.config.ts`, and targets for Claude Code, Codex, Cursor, Copilot and JSON.

Coming next:
- A Cedar target, parsers for Python and Go, and a Terraform provider.

Ideas and votes go in [Discussions](https://github.com/RepoOps/policyascode/discussions).

## Contributing

Changes to the format go through a short public proposal in [`rfcs/`](rfcs). New compiler targets are welcome as their own packages named `policyascode-target-<name>`. Start with [CONTRIBUTING.md](CONTRIBUTING.md). Found a security problem? Please report it privately, as [SECURITY.md](SECURITY.md) explains.

## License

The CLI, the compilers and the schema are under [Apache 2.0](LICENSE). The spec and the docs are under [CC BY 4.0](docs/LICENSE).

---

<p align="center">
  <a href="https://promptreports.ai"><img alt="" src="https://raw.githubusercontent.com/RepoOps/policyascode/main/assets/logo.svg" width="28"></a><br>
  Made by <a href="https://promptreports.ai">PromptReports</a>. Agents do the work. People stay in control. The record shows every step.
</p>
