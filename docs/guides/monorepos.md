---
title: Monorepos
description: One org POLICY.md at the root, stricter folder files below it, and how first-match-wins plays out when they merge.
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

The parent's rules come first, then the folder file's, and the first match wins. So a
folder rule decides only for actions that no parent rule matches.

That works well for new action keys. In the example, the org file says nothing about
`payout.*`, so the payments folder's `deny` rule decides:

```tests
- action: payout.create
  expect: deny
```

It does not work for an action the parent already decides. If the org file auto-approves
`infra.plan`, a folder rule that asks for approval on `infra.plan` never fires. Two ways to
handle that:

- Narrow the parent rule with `when`, so it no longer matches the folder's case.
- Move the stricter rule up into the org file, with a `when` that names the folder's case.

Either way, put a test in the folder file for each rule it adds. If a test fails, a parent
rule is matching first.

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
