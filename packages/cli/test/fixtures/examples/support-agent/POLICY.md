---
policy: support-agent
spec: "0.1"
applies_to: [json]
default:
  effect: require_approval
  approvers: [group:support-leads]
  timeout: 4h
  on_expire: reject
---

# Customer support agent

This policy is for an AI agent that answers customer tickets. It does not write code. The
agent's own instructions cover tone and product facts; this file says what it may do on
its own and who signs off on the rest. Build it with `policyascode build --target json`
and have the agent's framework read `.policyascode/policy.json`, or ask the local MCP
server with `policy_explain`.

## Refunds

Refunds over $1,000 are never issued by the agent; it hands the ticket to a person. Over
$100, a support lead approves, and finance hears about it after two hours. Small refunds
still need one click from the support lead on duty. `payment.` is a critical class in
v0.1: a rule that let the agent refund on its own would get a warning from the CLI, and
PromptReports would still hold the refund for a person.

```rules
- id: refund-over-limit
  match:
    action: payment.refund
    when: "args.amount > 1000"
  effect: deny
- id: refund-large
  match:
    action: payment.refund
    when: "args.amount > 100"
  effect: require_approval
  approvers: [group:support-leads]
  timeout: 4h
  escalate:
    - after: 2h
      to: group:finance
  on_expire: reject
  risk: high
- id: refund-small
  match:
    action: payment.refund
  effect: require_approval
  approvers: [role:support-lead-on-duty]
  timeout: 30m
  on_expire: reject
```

## Email

Order status and shipping updates go out without review. Any other email waits for a
support lead. The agent never posts public statements.

```rules
- id: routine-email
  match:
    action: comms.email.send
    when: "args.template == 'order_status' || args.template == 'shipping_update'"
  effect: auto_approve
- id: other-email
  match:
    action: comms.email.send
  effect: require_approval
  approvers: [group:support-leads]
  timeout: 1h
  on_expire: reject
- id: no-public-statements
  match:
    action: comms.public_statement.*
  effect: deny
```

## Account changes

The agent may update a shipping address. A change to the email or phone on an account
can hand the account to someone else, so a lead approves it. The agent never closes an
account.

```rules
- id: account-contact-change
  match:
    action: account.update
    when: "args.field == 'email' || args.field == 'phone'"
  effect: require_approval
  approvers: [group:support-leads]
  timeout: 4h
  on_expire: reject
  risk: high
- id: account-address
  match:
    action: account.update
    when: "args.field == 'shipping_address'"
  effect: auto_approve
- id: no-account-close
  match:
    action: account.close
  effect: deny
```

```tests
- action: payment.refund
  args: { amount: 2500 }
  expect: deny
- action: payment.refund
  args: { amount: 250 }
  expect: require_approval
- action: payment.refund
  args: { amount: 20 }
  expect: require_approval
- action: comms.email.send
  args: { template: "shipping_update" }
  expect: auto_approve
- action: comms.email.send
  args: { template: "apology_with_credit" }
  expect: require_approval
- action: comms.public_statement.post
  expect: deny
- action: account.update
  args: { field: "email" }
  expect: require_approval
- action: account.update
  args: { field: "shipping_address" }
  expect: auto_approve
- action: account.update
  args: { field: "name" }
  expect: require_approval
- action: account.close
  expect: deny
```
