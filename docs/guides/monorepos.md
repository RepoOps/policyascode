---
title: Monorepos
description: One org POLICY.md at the root, stricter folder files below it, and how the strictest answer wins when they merge.
order: 6
section: Guides
---

A large repo can have one org `POLICY.md` at the root and a folder file in any folder that
needs more care. The [platform team example](../../examples/platform-team/) has both.

```text
POLICY.md                          org file: default, shared rules
services/
  payments/
    POLICY.md                      extends ../../POLICY.md, adds payment rules
  web/                             no folder file, uses the org file
```

## Writing a folder file

```md
---
policy: acme-payments
extends: ../../POLICY.md
---
```

`extends` is a path relative to the folder file. A folder file:

- may add `deny` and `require_approval` rules;
- must not add `auto_approve` rules (that is a validation error naming the parent);
- must not set `default` (it uses the org file's);
- must use rule `id` values that the parent does not use.

## How the merge plays out

Each file is checked on its own: within a file, the first matching rule gives that file's
answer. Across the chain, the strictest answer wins (`deny`, then `require_approval`, then
`auto_approve`). If no file has a matching rule, the org file's `default` applies.

So a folder file can tighten any action, even one the org file already decides. In the
[platform team example](../../examples/platform-team/), the org file auto-approves
`infra.plan`. The payments folder asks for approval when the plan targets the production
payments workspace:

```rules
- id: payments-prod-plan
  match:
    action: infra.plan
    when: "args.workspace == 'payments-prod'"
  effect: require_approval
  approvers: [group:payments]
  timeout: 1h
  on_expire: reject
```

Its tests prove both sides:

```tests
- action: infra.plan
  args: { workspace: "payments-prod" }
  expect: require_approval
- action: infra.plan
  args: { workspace: "payments-staging" }
  expect: auto_approve
```

When the org file and a folder file give the same effect, the result names the folder
file's rule and keeps both approver lists. In the example, a deploy of the payments service
needs the platform group (org file) and the payments group (folder file).

A folder file can never loosen the org file. An `auto_approve` rule in a folder file is a
validation error, because the strictest answer would win anyway.

## Building and testing

Run commands from the folder whose policy you want, or pass `--cwd`:

```sh
npx policyascode test --cwd services/payments
npx policyascode build --cwd services/payments
```

The CLI reads the folder's `POLICY.md`, follows `extends` up to the org file, and works on
the merged result. `build` writes the target files in the folder you name. Whether a tool
reads instruction files from a subfolder is up to that tool; check its documentation.

In CI, run `test` for every `POLICY.md`; see [GitHub Actions](github-actions.md).
