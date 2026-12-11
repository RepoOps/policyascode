---
title: For tool builders
description: How any agent, framework or vendor reads POLICY.md without the policyascode CLI, plus the JSON file and the local MCP server.
order: 4
section: Reference
---

If you build an agent, an agent framework or a developer tool, your users can keep their
rules in one `POLICY.md` and you can read it directly. You do not need our CLI or our
service. This page gives the reading order, then two shortcuts that do the work for you.

## Read POLICY.md yourself

Given an action your agent is about to take, with its key, `args` and `env`:

1. **Find the file.** Start at the agent's working folder and use the nearest `POLICY.md`.
   If it has `extends`, load that file (the path is relative to the file that names it),
   and keep going until a file has no `extends`. The last file loaded is the org file.
2. **Parse front matter.** Read the YAML between the opening `---` lines. Note `policy`,
   `extends`, `default` and `spec`. If `spec` is a version you do not know, stop.
3. **Collect blocks in order.** In each file, take every fenced block with the info string
   `rules` or `tests`, top to bottom. Each block is a YAML list. Everything else is prose;
   show it to your model as guidance if you like.
4. **Merge, tighten only.** Put the org file's rules first, then each child's, down to the
   nearest file. Reject a child rule with `effect: auto_approve`. Reject duplicate `id`
   values. Take `default` from the org file.
5. **First match wins.** Walk the merged list. A rule matches when `match.action` equals
   the action key (or, when it ends in `*`, the key has one or more segments after the prefix) and `match.when`, if present, is true for `args` and `env`. The first match
   decides.
6. **Default.** If nothing matches, use `default`. With no `default`, the answer is
   `require_approval` with the rule name `(no rule)`.

Then act on the effect: go ahead on `auto_approve`, stop and ask the listed `approvers` on
`require_approval`, and refuse on `deny`. Treat the [critical classes](spec.md#critical-classes)
with extra care: if a rule auto-approves one, we suggest you ask a person anyway.

The [spec](spec.md) defines each field and the `when` expression subset. Run your reader
against the `tests` blocks in [`examples/`](../examples/); every case there must pass.

## Route 1: the json target

```sh
policyascode build --target json
```

This writes `.policyascode/policy.json`: the merged policy as JSON, with the rules in
order, the default, and the policy's sha256 digest. Your code skips steps 1 to 4 and runs
steps 5 and 6 on the JSON.

Treat the file as build output. Rebuild it whenever `POLICY.md` changes, in CI or when
your agent starts.

## Route 2: the local MCP server

```sh
policyascode mcp
```

This starts an MCP server on standard input and output. It does all six steps for you.

| Name | Kind | Use |
|---|---|---|
| `policy_explain` | tool | Send an action key with optional `args` and `env`. Get back the effect, the rule that decided, and that rule's approvers. |
| `policy://current` | resource | Read the merged policy. |

Any agent that speaks MCP can call `policy_explain` before it acts. The server runs on the
user's machine and makes no network calls.

## Tell us what you need

If your tool needs a field the spec lacks, or reads the file in a way the spec does not
cover, open an RFC. See [Contributing](../CONTRIBUTING.md). We would rather change the spec
than have readers drift apart.
