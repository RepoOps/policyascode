---
title: Concepts
description: Prose is guidance, rules are enforced where a tool or PromptReports enforces them, and tests prove the rules.
order: 2
section: Get started
---

A `POLICY.md` has three kinds of content. They do different jobs, and it helps to keep
them apart in your head.

## Prose is guidance

Everything outside a fenced `rules` or `tests` block is prose. It explains the intent:
why production deploys need two people, what counts as customer data. Agents read it, and
so do the people who review the policy.

Prose is advice. Nothing stops an agent from ignoring a sentence. The compilers copy the
prose into the files each tool reads, so the agent sees it, and that is all prose can do.

## Rules are enforced where something enforces them

A `rules` block is a YAML list. Each rule matches an action (such as `code.branch.push` or
`payment.refund`), may test the action's arguments, and gives an effect: `auto_approve`,
`require_approval` or `deny`. Within a file, rules are checked in order and the first match wins.

A rule is only as strong as the thing that checks it. There are three cases.

| Where the rule lands | What happens | Example |
|---|---|---|
| A hook or setting the tool runs before each action | Enforced by the tool | Claude Code and Codex run the PolicyasCode `PreToolUse` hook, which denies `git push --force origin main` |
| A system that holds actions for approval | Enforced by that system | PromptReports reads the same rules and holds an action until the approvers answer |
| Text in an instructions file | Advice only | The rules summary in `.cursor/rules/policy.mdc` or `copilot-instructions.md` |

The Claude Code and Codex targets enforce rules with a hook that checks tool calls against
POLICY.md before they run. In Claude Code it sees shell commands (read best effort), git
pushes, the file tools and the files a command names, web fetches and searches, and MCP tool
calls. In Codex it sees shell commands, git pushes, patch edits and MCP tool calls, and it denies
where Claude Code would ask. Cursor gets every rule as text, and `build --cursor-hook` adds
experimental hooks. Copilot gets text only. A rule on an action no tool call maps to, such as
`code.deploy.production`, or one that reads `env` or `context`, stays advice everywhere.
`policyascode build` prints a table with the split for each target. See
[Compilers](compilers.md) for the details.

An agent framework, or your own code, can also enforce the rules by reading
`POLICY.md` before it acts. [For tool builders](for-tool-builders.md) shows how.

## Tests prove it

A `tests` block lists actions and the effect you expect:

```tests
- action: payment.refund
  args: { amount: 2500 }
  expect: deny
```

`policyascode test` runs every case against the merged policy and exits with code 1 if any
case gets a different effect. Tests catch the common mistake with first-match-wins: a broad
rule placed above a narrow one, so the narrow one never fires.

Tests prove what the policy says. They do not prove that a given tool obeys it. For that,
look at the table from `build`, which says for each rule and tool whether a hook, a permission
entry or only advice holds it. `policyascode test --strict` fails when a deny rule is advice only.

## One file, many folders

A repo can have an org `POLICY.md` at the root and folder files that `extends` it. The
files are checked one by one and the strictest answer wins. A child may add `deny` and
`require_approval` rules but never `auto_approve`, so a folder can make the policy stricter
and never looser.
See [Monorepos](guides/monorepos.md).

## Critical actions

Some actions are too risky to wave through: deploys, migrations, access, credentials,
money movement, member changes and public statements. If a rule gives one of these
`auto_approve`, the CLI warns, or stops with an error when the file is spec 0.2 and the action
is on the critical key list. PromptCompute holds the listed actions for a person either way.
See the [spec](spec.md#critical-classes). To have a person approve them, [run your policy on
PromptCompute](https://promptcompute.ai/signup?from=policyascode).
