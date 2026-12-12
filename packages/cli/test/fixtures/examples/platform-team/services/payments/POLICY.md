---
policy: acme-payments
spec: "0.1"
extends: ../../POLICY.md
---

# Payments service

This folder file extends the org file. The org rules are checked first, then these. Rules
here can only deny or ask for approval.

## Money movement

Agents never create payouts from this repo. Any change to payment settings needs two
people from the payments group.

```rules
- id: no-payouts
  match:
    action: payout.*
  effect: deny
- id: payment-changes
  match:
    action: payment.*
  effect: require_approval
  approvers: [group:payments]
  required_approvals: 2
  timeout: 4h
  on_expire: deny
  risk: critical
```

## Infrastructure

Plans are fine (the org file allows them). Never apply to the production payments
workspace from an agent session.

```rules
- id: no-prod-apply
  match:
    action: infra.apply
    when: "args.workspace == 'payments-prod'"
  effect: deny
```

```tests
- action: payout.create
  args: { amount: 100 }
  expect: deny
- action: payment.settings.update
  expect: require_approval
- action: infra.apply
  args: { workspace: "payments-prod" }
  expect: deny
- action: infra.apply
  args: { workspace: "payments-staging" }
  expect: require_approval
- action: infra.plan
  expect: auto_approve
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
```
