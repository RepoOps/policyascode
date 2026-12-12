---
name: write-policy-md
description: Write, test and build a POLICY.md with the policyascode CLI. Use when a repo needs one policy file that says what AI agents may do and who approves, compiled for Claude Code, Codex, Cursor, Copilot or JSON.
license: CC-BY-4.0
compatibility: Needs Node.js 20 or later and npx. The commands here run locally, make no network calls and need no account.
metadata:
  spec-version: "0.2"
  homepage: https://policyascode.com
  spec: https://policyascode.com/spec.md
---

# Write a POLICY.md

POLICY.md is a Markdown file at the root of a repo. Prose in it is guidance for agents and
people. Fenced `rules` blocks hold rules a program can check. Fenced `tests` blocks say what
each action should get. The policyascode CLI validates the file, runs the tests, and writes
the files each AI tool reads.

The full format is at https://policyascode.com/spec.md. The CLI reference is at
https://policyascode.com/docs/cli.md.

## Steps

1. In the repo root, run `npx policyascode`. With no command it runs `init`: it reads
   `CLAUDE.md`, `.claude/`, `AGENTS.md`, `.cursor/` and `.github/copilot-instructions.md`,
   and writes a starter `POLICY.md` that keeps their prose and adds two starter rules with
   tests. It never overwrites an existing `POLICY.md`. If `npx policyascode` cannot find the
   package, run `npx @policyascode/cli`; it is the same CLI.
2. Edit `POLICY.md`. Keep the front matter, write the prose under headings, and put each
   rule in a `rules` block under the heading whose prose explains it.
3. Add a `tests` block for every rule, with at least one case the rule should catch and one
   it should not.
4. Run `npx policyascode validate`. Fix each line it prints (`file:line:column code message`).
5. Run `npx policyascode test`. It exits 1 when a case gets a different effect than its
   `expect`, and names the rule that decided.
6. Run `npx policyascode build`. It writes the files for each target and prints which rules
   each tool enforces and which it reads only as advice. Read that table.
7. Commit `POLICY.md` with the files `build` wrote. In CI, run `npx policyascode test` and
   `npx policyascode diff --exit-code`.

## The file

````md
---
policy: my-repo
spec: "0.2"
default:
  effect: require_approval
  approvers: [group:maintainers]
---

# How agents work in this repo

## Git

Never force push to main.

```rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
```

```tests
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
- action: code.branch.push
  args: { force: false, branch: "main" }
  expect: require_approval
```
````

## Front matter

- `policy` (required): the policy name. A file without front matter fails validation.
- `default`: the rule used when no rule matches, with `effect` and, for
  `require_approval`, `approvers`. Only the org file (the one with no `extends`) may set it.
  With no default, an unmatched action gets `require_approval`.
- `applies_to`: the targets to build, such as `[claude-code, codex]`.
- `extends`: path to a parent `POLICY.md`, for a folder file.
- `spec`: `"0.2"`, which needs policyascode 0.4.0 or later. A file with no `spec` is 0.1, where
  `env` is a map and there is no `context`. Do not change an existing file's `spec` unasked.

## Rule fields

- `id`: unique across the merged policy.
- `match.action`: an action key such as `code.branch.push`. Each `*` segment matches one or
  more segments: `code.deploy.*` matches `code.deploy.production` but not `code.deploy`. Use lower
  case letters, digits and `_`.
- `match.when`: optional expression over `args`, `env` (a word such as `production`) and
  `context` (a map of facts).
- `effect`: `auto_approve`, `require_approval` or `deny`.
- `approvers`: `group:<name>`, `member:<id>`, `user:<email>` or `role:<name>` items, where the role
  is owner, admin, policy_editor, approver, auditor or developer. Required for
  `require_approval`.
- Optional: `required_approvals`, `timeout` (`30m`, `4h`, `1d`), `escalate` (list of
  `{ after, to }`), `on_expire` (`reject` or `deny`), `risk` (`low`, `medium`, `high` or
  `critical`), `note` (why the rule is there, up to 200 characters).

Within one file, the first matching rule decides, so put narrow rules before broad ones.

## Action keys

`shell.command.run` (reads `args.command`), `file.read` and `file.write` (read `args.path`),
`code.branch.push` (reads `args.force`, `args.branch`, `args.remote`), `web.fetch` (reads `args.url`,
`args.host`), `web.search` (reads `args.query`) and `mcp.<server>.<tool>` (reads
`args.server`, `args.tool`, `args.input`) have a meaning for the Claude Code compiler, whose
hook checks rules on them for the tool calls it maps. Other keys are free
to define. Put the general part first (`payment.refund`), so `*` patterns work.

## When expressions

A small subset of CEL: `==` `!=` `<` `<=` `>` `>=`, `&&` `||` `!`, `x in [...]`,
`size(x)`, `x.startsWith(s)`, `x.endsWith(s)`, `x.contains(s)` and `glob(x, pattern)`.
Any other function is a validation error. In `glob`, `*` stays inside one path segment and
`**` crosses segments.

A path the action does not send is `null`, and every comparison with `null` is false. Send
each field a rule reads in its tests.

## Merging

A folder `POLICY.md` with `extends: ../POLICY.md` tightens its parent. Each file answers on
its own and the strictest answer wins: `deny`, then `require_approval`, then
`auto_approve`. A folder file may not set `default`, may not use `auto_approve`, and may only
ask people the org rule for the same action already names.

## Critical actions

A rule that can auto-approve a key on the
[critical key list](https://policyascode.com/critical-classes/v1.json) is a validation error.
Other keys that start with `code.deploy.`, `database.migration.`, `access.`, `credentials.`,
`bank.`, `payment.`, `payout.`, `members.` or `comms.public_statement.` give a warning. Use
`require_approval` or `deny`.

## Targets

`build --target` takes `claude-code`, `codex`, `cursor`, `copilot` and `json`. Without it,
`build` uses `applies_to`, then the tools it finds in the repo, then the four tool targets.
For Claude Code, `build` adds a `PreToolUse` hook to `.claude/settings.json` that checks the
tool calls it maps against POLICY.md: `deny` and `require_approval` rules on `shell.command.run`,
`code.branch.push`, `file.read`, `file.write`, `web.fetch`, `web.search` and `mcp.<server>.<tool>`
are enforced for those calls. Shell commands are read best effort: the hook cannot see values
only known at run time, scripts in files, or programs that build commands from input. File
rules apply to the file tools and to commands whose words name the file (`>`, `>>`, `tee`,
`cp`, `sed -i` and the like).
For Codex, `build` adds the same kind of hook to `.codex/hooks.json`. It checks shell commands,
git pushes, patch edits and MCP calls, and it denies where Claude Code would ask. A person must
trust the project and review the hook in Codex once. Rules that read `env` or `context` or name
other actions, and every rule for Copilot and for Cursor (unless built with the experimental
`--cursor-hook`), reach the tool as advice text. `json` writes `.policyascode/policy.json` for any agent or
framework.

## Asking the policy at run time

`npx -y policyascode mcp` starts a local MCP server over stdio. Its tool `policy_explain`
takes `{ action, args?, env?, context? }` and returns the verdict, the rule that decided, the
approvers, the section prose, the policy name and its digest. Its resource
`policy://current` is the merged policy as Markdown. For Claude Code:
`claude mcp add policyascode -- npx policyascode mcp`.
