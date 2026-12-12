---
title: Quickstart
description: Fixture page. Your first POLICY.md, compiled and tested.
order: 1
section: Get started
---

Fixture text for testing the site build. Read the [spec](spec.md#rule-fields)
or an [example](../examples/solo/POLICY.md).

## Install

```sh
npx policyascode
```

## Write a rule

```rules
- id: no-force-push-main
  match: { action: "code.branch.push", when: "args.force && args.branch == 'main'" }
  effect: deny
```

### Test it

```tests
- { action: code.branch.push, args: { force: true, branch: main }, expect: deny }
```

| Field | Meaning |
|---|---|
| id | unique |
| effect | what happens |
