---
title: Terraform (planned)
description: Planned. A Terraform provider for POLICY.md, so platform teams can roll out one policy across many repos.
order: 5
section: Reference
---

**Status: planned. Not released.** Nothing on this page works yet.

Platform teams that manage many repos with Terraform will be able to manage `POLICY.md`
the same way. The plan:

- A Terraform provider will read a `POLICY.md` and validate it at plan time, with the same
  errors as `policyascode validate`.
- It will expose the merged policy and its sha256 digest as data, so other resources can
  depend on them.
- It will let you place an org `POLICY.md` in many repos from one module, and show the
  difference in `terraform plan` before anything changes.

The design will go through an RFC in [`rfcs/`](../rfcs/) first. If you want this, say so in
that RFC or open an issue with how you manage repos today.

Until then, keep the org `POLICY.md` in one repo and copy it into others with the tools you
already use, then run `policyascode test` in each repo's CI.
