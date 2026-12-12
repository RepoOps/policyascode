---
policy: acme-payments
spec: "0.1"
extends: ../../POLICY.md
---

# Payments service

This folder file extends the org file. The org file and this file are each checked on
their own, and the stricter answer wins. Rules here can only deny or ask for approval, so
they can tighten the org file and never loosen it.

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

The org file lets agents run `infra.plan` without asking. Here, a plan against the
production payments workspace reads live payment state, so it needs a person from the
payments group. Never apply to that workspace from an agent session.

```rules
- id: payments-prod-plan
  match:
    action: infra.plan
    when: "args.workspace == 'payments-prod'"
  effect: require_approval
  approvers: [group:payments]
  timeout: 1h
  on_expire: reject
- id: no-prod-apply
  match:
    action: infra.apply
    when: "args.workspace == 'payments-prod'"
  effect: deny
```

## Deploys

The org file already asks the platform group about deploys. For this service, someone
from the payments group must approve too. When both files give the same effect, the
answer names this file's rule and keeps both approver lists.

```rules
- id: payments-deploy
  match:
    action: code.deploy.*
  effect: require_approval
  approvers: [group:payments]
  timeout: 1h
  on_expire: reject
  risk: critical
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
  args: { workspace: "payments-prod" }
  expect: require_approval
- action: infra.plan
  args: { workspace: "payments-staging" }
  expect: auto_approve
- action: code.deploy.payments
  args: { environment: "staging" }
  expect: require_approval
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
```
