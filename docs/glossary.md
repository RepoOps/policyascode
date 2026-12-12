---
title: Glossary
description: The terms used in POLICY.md, the spec and the policyascode CLI, each in a sentence or two, with a link to where it is defined.
order: 6
section: Reference
---

## Action

Something an agent wants to do, such as running a shell command or pushing a branch. A
policy decides each action by its action key, its `args`, its `env` and its `context`.

## Action key

The dot-separated name of an action, such as `shell.command.run`, `code.branch.push` or `payment.refund`.
`match.action` matches it, and a trailing `*` matches one or more segments. See
[Action keys](spec.md#action-keys).

## Advice

A rule or a piece of prose that a tool reads as text and that nothing checks. The agent sees
it and may still ignore it. `policyascode build` prints which rules are advice for each
target. See [Concepts](concepts.md).

## Approver

A person or group who must say yes before an action with `require_approval` goes ahead,
written `group:<name>` or `role:<name>`, and in spec 0.2 also `member:<id>` or `user:<email>`.

## args, env and context

The inputs a `when` expression reads. `args` holds the arguments of the action, such as
`args.branch`. In spec 0.2, `env` is a word for the environment, such as `production`, and
`context` holds facts about where the action runs, such as `context.ci`. In spec 0.1, `env` is
that map of facts, and there is no `context`.

## Critical class

One of six groups of actions too risky to wave through: code, access, credentials, money,
members and publishing. In spec 0.2 each is a list of action keys, and a rule that
auto-approves one is a validation error. In spec 0.1 key prefixes such as `code.deploy.` give a
warning. See
[Critical classes](spec.md#critical-classes).

## Default rule

The `default` in the org file's front matter: the rule used when no rule matches. Without
one, an unmatched action needs approval.

## Digest

The sha256 of the merged policy. Each block `build` writes, and every `policy_explain`
answer, names it, so you can tell which policy a tool had.

## Effect

What a rule decides: `auto_approve`, `require_approval` or `deny`. When files disagree,
`deny` is the strictest and `auto_approve` the least strict.

## Enforced

A rule that a tool or system checks itself, so the agent cannot skip it. Claude Code
enforces rules on the tool calls the policyascode `PreToolUse` hook maps: shell commands
(read best effort), git pushes, file tools, web fetches and MCP tool calls. See
[Compilers](compilers.md).

## extends

The front matter key that makes a file a folder file: the path to its parent `POLICY.md`.

## Folder file and org file

The org file is the `POLICY.md` with no `extends`, usually at the repo root. A folder file
extends it and can only make the policy stricter. See [Monorepos](guides/monorepos.md).

## Hook

A command a tool runs before an action, which can block it. `policyascode hook claude-code`
is the Claude Code `PreToolUse` hook: it checks the tool calls it maps against POLICY.md and
answers deny or ask. See the [Claude Code guide](guides/claude-code.md).

## Managed block

The part of a file such as `CLAUDE.md` or `AGENTS.md` that `build` writes, between
`policyascode:begin` and `policyascode:end` markers. `build` changes nothing outside it.

## Merged policy

The result of reading a file and its `extends` chain together. Tests, `build` and the MCP
server all work on the merged policy.

## policy.json

The file the `json` target writes to `.policyascode/policy.json`, with every rule in full,
for an agent or framework to read.

## policy_explain

The tool the local MCP server (`policyascode mcp`) offers. It takes an action and returns
the verdict, the rule that decided, the approvers, the section prose, the policy name and
the digest. See the [CLI reference](cli.md#mcp).

## Prose

Everything in `POLICY.md` outside a `rules` or `tests` block. It is guidance for agents and
people, and the compilers copy it into each tool's file.

## Rule

One item in a `rules` block: an `id`, a `match`, an `effect` and, for
`require_approval`, its approvers. Within one file the first matching rule decides. See
[Rule fields](spec.md#rule-fields).

## Target

A compiler that turns the merged policy into the files one tool reads: `claude-code`,
`codex`, `cursor`, `copilot` or `json`. See [Compilers](compilers.md).

## Tests block

A fenced `tests` block of cases, each an action and the effect you expect.
`policyascode test` fails when a case gets a different effect.

## Tighten-only

The merge rule for folder files: the strictest answer in the chain wins, and a folder file
may not use `auto_approve`, so it can never loosen its parent.

## when expression

The optional `match.when` string: a small subset of CEL over `args`, `env` and `context`, such as
`args.force && args.branch == 'main'`. See [When expressions](spec.md#when-expressions).
