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

Given an action your agent is about to take, with its key, `args`, `env` and `context`:

1. **Find the file.** Start at the agent's working folder and use the nearest `POLICY.md`.
   If it has `extends`, load that file (the path is relative to the file that names it),
   and keep going until a file has no `extends`. The last file loaded is the org file.
2. **Parse front matter.** Read the YAML between the opening `---` lines. Note `policy`,
   `extends`, `default` and `spec`. If `spec` is a version you do not know, stop. No `spec` means
   0.1. These steps are for 0.2; the spec lists [what 0.1 does differently](spec.md#what-changed-in-02).
3. **Collect blocks in order.** In each file, take every fenced block with the info string
   `rules` or `tests`, top to bottom. Each block is a YAML list. Everything else is prose;
   show it to your model as guidance if you like.
4. **Check the chain.** Reject a rule with `effect: auto_approve` in any file that has
   `extends`. Reject duplicate `id` values across the chain. Take `default` from the org
   file only.
5. **First match within each file.** For each file, walk its rules in order. A rule
   matches when `match.action` equals the action key, with each `*` segment standing for one or
   more segments, and `match.when`, if present, is true. The first match is that file's
   answer. With no match, the org file answers with its `default`, or `require_approval` with
   the rule name `(no rule)`, and a folder file gives no answer.
6. **Strictest answer wins.** Take the strictest answer across the files:
   `deny`, then `require_approval`, then `auto_approve`. On a tie, name the deepest file's
   rule and join all the approver lists.

Then act on the effect: go ahead on `auto_approve`, stop and ask the listed `approvers` on
`require_approval`, and refuse on `deny`. Treat the [critical classes](spec.md#critical-classes)
with extra care: ask a person for a key on the list, whatever the file says.

The [spec](spec.md) defines each field and the `when` expression subset. Run your reader
against the `tests` blocks in [`examples/`](../examples/); every case there must pass.

## Route 1: the json target

```sh
policyascode build --target json
```

This writes `.policyascode/policy.json`, the policy and its `extends` chain as JSON. The
file starts with `"$schema": "https://policyascode.com/schema/v0.2.json"` (or `v0.1.json` for a
spec 0.1 policy), so you can
validate it before you trust it. Your code skips steps 1 to 4 and runs steps 5 and 6 on
the JSON.

Treat the file as build output. Rebuild it whenever `POLICY.md` changes, in CI or when
your agent starts.

## Route 2: the local MCP server

```sh
policyascode mcp
```

This starts an MCP server on standard input and output. It does all six steps for you.

| Name | Kind | Use |
|---|---|---|
| `policy_explain` | tool | Send `{ action, args?, env?, context? }`. Get back `{ verdict, rule_id, approvers, reason, policy, digest }`. |
| `policy://current` | resource | Read the policy the server loaded. |

`verdict` is `auto_approve`, `require_approval` or `deny`. `rule_id` is the rule that
decided, or `(default)` or `(no rule)`. `approvers` holds every approver list that applies.
`reason` says why in words. `policy` and `digest` name the policy and its sha256 digest, so
you can log which version of the policy made the call.

Any agent that speaks MCP can call `policy_explain` before it acts. The server runs on the
user's machine and makes no network calls unless it is started with `--connect`.

## Tell us what you need

If your tool needs a field the spec lacks, or reads the file in a way the spec does not
cover, open an RFC. See [Contributing](../CONTRIBUTING.md). We would rather change the spec
than have readers drift apart.
