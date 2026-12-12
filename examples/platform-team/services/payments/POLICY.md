---
policy: acme-payments
spec: "0.1"
extends: ../../POLICY.md
---

# Payments service

This folder file extends the org file. The org file and this file are each checked on
their own, and the stricter answer wins. A rule here may only deny, or ask for approval from
people the org rule for the same action already names. So this file can tighten the org file
and never loosen it.

## Money movement

Agents never create payouts from this repo. The org file lets one person from payments or
finance approve a refund or a charge. Here it takes two people from payments.

```rules
- id: no-payouts
  match:
    action: payment.payout.create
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

The org file lets agents change the size of a service without asking. In production this
service moves money, so a person from the payments group decides. Never create or change
production infrastructure from an agent session.

```rules
- id: scale-production
  match:
    action: infra.scale.update
    when: "args.environment == 'production'"
  effect: require_approval
  approvers: [group:payments]
  timeout: 1h
  on_expire: reject
- id: no-production-infra
  match:
    action: infra.provision
    when: "args.environment == 'production'"
  effect: deny
```

## Deploys

The org file asks the release group about a production deploy. Agents do not deploy this
service to production at all; a person does it from the release page.

```rules
- id: no-production-deploy
  match:
    action: code.deploy.*
    when: "args.environment == 'production'"
  effect: deny
```

```tests
- action: payment.payout.create
  args: { amount: 100 }
  expect: deny
- action: payment.refund
  args: { amount: 20 }
  expect: require_approval
- action: infra.provision
  args: { environment: "production" }
  expect: deny
- action: infra.provision
  args: { environment: "staging" }
  expect: require_approval
- action: infra.scale.update
  args: { environment: "production" }
  expect: require_approval
- action: infra.scale.update
  args: { environment: "staging" }
  expect: auto_approve
- action: code.deploy.production
  args: { environment: "production" }
  expect: deny
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
```
