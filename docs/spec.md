---
title: POLICY.md spec v0.1
description: The POLICY.md file format, version 0.1. Front matter, prose, rules blocks, when expressions, tests blocks, merging and critical classes.
order: 1
section: Reference
---

This page defines the `POLICY.md` file format. It is the reference for the policyascode CLI
and for any tool that reads the file on its own. The words "must", "must not" and "should"
mean what RFC 2119 says they mean.

## Layout

A `POLICY.md` is a Markdown file with optional YAML front matter. It has three kinds of
content:

1. Front matter, between `---` lines at the top of the file.
2. Prose: all Markdown outside a `rules` or `tests` block.
3. Fenced code blocks with the info string `rules` or `tests`.

````md
---
policy: example
default:
  effect: require_approval
  approvers: [group:eng]
---

# Example policy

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
```
````

The file is named `POLICY.md`. A repo has one at the root (the org file) and may have more
in folders (folder files); see [Merging](#merging-and-tighten-only).

## Front matter

| Key | Type | Required | Notes |
|---|---|---|---|
| `policy` | string | yes | Name of the policy. Shown in the header of every managed block. |
| `applies_to` | list of target names | no | Targets to build, such as `[claude-code, codex]`. |
| `extends` | string | no | Path to a parent `POLICY.md`, relative to this file. |
| `default` | rule without `id` and `match` | no | The rule used when no rule matches. Org file only. |
| `spec` | string | no | Format version. `"0.1"` for this version. |

Because `policy` is required, a file needs front matter to pass validation. A folder file must
not set `default`; it inherits the org file's.

## Prose

Prose is guidance for agents and people. No tool enforces it.

The heading and prose of a section travel with the `rules` blocks in that section. When a
compiler writes a rules summary, it keeps each rule next to the prose that explains it.

## Rules blocks

A `rules` block holds a YAML list of rules. A file may have any number of `rules` blocks.

Evaluation within one file:

1. Collect the rules from every `rules` block, in file order.
2. For an action, check each rule in order. A rule matches when its `match.action` matches
   the action key and its `match.when`, if present, is true.
3. The first matching rule gives the file's answer. Later rules in the file are not
   checked.
4. If no rule in the file matches, the file gives no answer.

For a single file, or for a chain of files joined by `extends`, the final result is:

1. The strictest answer from any file in the chain (see
   [Merging](#merging-and-tighten-only)).
2. If no file gives an answer, the org file's `default`.
3. If there is no `default`, `require_approval` with the rule name `(no rule)`.

### Rule fields

The fields follow the PromptCompute approval YAML grammar.

| Field | Type | Notes |
|---|---|---|
| `id` | string | Must be unique in the merged policy. |
| `match.action` | string | Action key, such as `code.branch.push`. A `*` at the end matches one or more dot-separated segments: `code.deploy.*` matches `code.deploy.web` and `code.deploy.web.eu`, but not `code.deploy`. |
| `match.when` | string | Optional expression over `args` and `env`. See [When expressions](#when-expressions). |
| `effect` | enum | `auto_approve`, `require_approval` or `deny`. |
| `approvers` | list | Each item is `group:<name>` or `role:<name>`. Required when `effect` is `require_approval`. |
| `required_approvals` | integer, 1 or more | How many approvers must say yes. |
| `timeout` | duration | How long to wait for approvers, such as `30m`, `4h` or `1d`. |
| `escalate` | list of `{ after, to }` | `after` is a duration; `to` is one approver or a list of them. |
| `on_expire` | enum | `reject` or `deny`: what happens when `timeout` runs out. |
| `risk` | enum | `high` or `critical`. |

A full rule:

```rules
- id: migrations
  match:
    action: database.migration.*
  effect: require_approval
  approvers: [group:dba, group:compliance]
  required_approvals: 2
  timeout: 1d
  escalate:
    - after: 4h
      to: [role:cto, group:compliance]
  on_expire: deny
  risk: critical
```

### The default rule

`default` in front matter is a rule without `id` and `match`. It has `effect` and, when
the effect is `require_approval`, `approvers`. It may also carry `required_approvals`,
`timeout`, `escalate`, `on_expire` and `risk`.

```yaml
default:
  effect: require_approval
  approvers: [group:platform]
  timeout: 1d
  on_expire: reject
```

### Action keys

An action key is a dot-separated name, such as `shell.command.run` or `payment.refund`. v0.1 does
not fix a list of keys. These keys have a meaning for the Claude Code compiler, whose hook
sends them for Claude Code's tool calls:

| Action key | Arguments it reads |
|---|---|
| `shell.command.run` | `args.command` |
| `file.read` | `args.path` |
| `file.write` | `args.path` |
| `code.branch.push` | `args.force`, `args.branch`, `args.remote` |
| `web.fetch` | `args.url`, `args.host` |
| `web.search` | `args.query` |
| `mcp.<server>.<tool>` | `args.server`, `args.tool`, `args.input` |

`args.path` is relative to the folder of the org file, with forward slashes. A path outside
that folder is absolute, also with forward slashes.

#### Old action keys

Two keys were renamed to match the PromptReports action catalog. The new names are the
preferred ones. The old names still work everywhere a key is matched (rules, `tests`
blocks, the hooks, `policy_explain` and the `json` target): an old key counts as its new
key on both sides, so a rule with `git.push` matches a `code.branch.push` call, and a
pattern such as `git.*` that reaches the new key only through the old name matches it
too. `validate` and `build` print a warning for each old key and name the new one.

| Old key | New key | Since |
|---|---|---|
| `git.push` | `code.branch.push` | 0.3.0 |
| `shell.exec` | `shell.command.run` | 0.3.0 |

A pattern written for the new names, such as `code.*` or `code.branch.*`, also covers a
push named with the old key.

Other keys are free for you and for tools to define. Keep them short and stable, and put
the most general part first (`payment.refund`, not `refund.payment`), so `*` patterns work.

## When expressions

`match.when` is a string holding an expression in a small subset of CEL (the Common
Expression Language). It reads two inputs: `args`, the arguments of the action, and `env`,
facts about where the action runs.

| Part | Form |
|---|---|
| Comparison | `==` `!=` `<` `<=` `>` `>=` |
| Logic | `&&` `\|\|` `!` |
| Membership | `x in ['a', 'b']`, with a list literal or a path that holds a list |
| Functions | `size(x)`, `x.startsWith(s)`, `x.endsWith(s)`, `x.contains(s)`, `glob(x, pattern)` |
| Literals | strings in single or double quotes, numbers, `true`, `false`, lists in `[ ]` |
| Paths | dotted names starting at `args` or `env`, such as `args.branch` |

`glob(x, pattern)` matches a path against a pattern. `*` matches any characters within one
path segment, and `**` matches across segments: `glob(args.path, 'data/**')` matches
`data/customers.csv` and `data/exports/2026/q4.csv`; `glob(args.path, 'src/*.ts')` matches
`src/index.ts` but not `src/lib/util.ts`.

Examples:

```text
args.force && args.branch == 'main'
args.amount > 100
args.template in ['order_status', 'shipping_update']
args.command.startsWith('terraform apply')
glob(args.path, 'secrets/**')
size(args.files) > 50
env.stage != 'production'
```

A function not in this list is a validation error.

A path the action did not send is `null`, and any comparison with `null` is false. So
`args.amount > 100` is false when the action sends no `amount`, and so is
`args.amount <= 100`. Write a test for each field your rules read, and send that field in
the test.

## Tests blocks

A `tests` block holds a YAML list of cases:

| Field | Required | Notes |
|---|---|---|
| `action` | yes | The action key to check. |
| `args` | no | A map passed as `args`. |
| `env` | no | A map passed as `env`. |
| `expect` | yes | The effect you expect: `auto_approve`, `require_approval` or `deny`. |

```tests
- action: payment.refund
  args: { amount: 250 }
  expect: require_approval
- action: account.close
  expect: deny
```

Tests run against the whole `extends` chain, so a folder file's tests see the parent's
rules too. A run fails if any case gets a different effect.

## Merging and tighten-only

A file with `extends` is a child of the file it names. A chain runs from the org file (the
one with no `extends`) down through each folder file to the one nearest the work.

1. Evaluate each file in the chain on its own, as in [Rules blocks](#rules-blocks): the
   first matching rule in a file gives that file's answer, and a file with no matching rule
   gives none.
2. The strictest answer wins. Strictness order: `deny` is stricter than
   `require_approval`, which is stricter than `auto_approve`.
3. When two or more files give the same effect, the result names the rule from the deepest
   file, and the approvers are all the files' approver lists together: the child's
   approvers must approve as well as the parent's.
4. If no file gives an answer, the org file's `default` applies. With no `default`, the
   result is `require_approval` with the rule name `(no rule)`.

Rules for the files themselves:

- Only the org file may set `default`.
- Every `id` must be unique across the chain.
- A child rule must have the effect `deny` or `require_approval`. A child rule with
  `auto_approve` is a validation error that names the parent file, because it could only
  ever loosen the policy.

Because the strictest answer wins, a child can tighten any action, including one the
parent already decides. Example: the org file auto-approves `infra.plan`, and a folder file
says:

```rules
- id: payments-prod-plan
  match:
    action: infra.plan
    when: "args.workspace == 'payments-prod'"
  effect: require_approval
  approvers: [group:payments]
```

In that folder, `infra.plan` on `payments-prod` needs approval from `group:payments`, and
`infra.plan` on any other workspace is still auto-approved by the org file.

## Critical classes

In v0.1, an action key that starts with one of these prefixes is critical:

- `code.deploy.`
- `database.migration.`
- `access.`
- `credentials.`
- `bank.`
- `payment.`
- `payout.`
- `members.`
- `comms.public_statement.`

A rule that gives a critical action `auto_approve` is a validation warning, not an error.
The warning notes that PromptReports will still hold the action for a person. Use
`require_approval` or `deny` for these actions.

## Versioning

This is version 0.1. A file may say so with `spec: "0.1"` in front matter. A file without
`spec` is read as 0.1.

Changes to the format go through an RFC in [`rfcs/`](../rfcs/). A tool that finds a `spec`
value it does not know should stop with an error rather than guess. A later version will say
how versions relate to each other.

This spec is licensed under CC BY 4.0.
