---
policy: acme-platform
spec: "0.1"
applies_to: [claude-code, codex, cursor, copilot]
default:
  effect: require_approval
  approvers: [group:platform]
  timeout: 1d
  on_expire: reject
---

# Acme platform policy

This is the org file. Every repo and service folder extends it. A folder file can add
`deny` and `require_approval` rules but can never loosen a rule here.

## Everyday work

Run tests and read Terraform plans without asking.

```rules
- id: run-tests
  match:
    action: shell.command.run
    when: "args.command == 'npm test'"
  effect: auto_approve
- id: infra-plan
  match:
    action: infra.plan
  effect: auto_approve
```

## Git

Never force push to main.

```rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
```

## Deploys

Production deploys need two people from the release group. If nobody answers in an hour,
the on-call lead is paged.

```rules
- id: deploy-production
  match:
    action: code.deploy.*
    when: "args.environment == 'production'"
  effect: require_approval
  approvers: [group:release]
  required_approvals: 2
  timeout: 4h
  escalate:
    - after: 1h
      to: role:oncall-lead
  on_expire: reject
  risk: critical
- id: deploy-other
  match:
    action: code.deploy.*
  effect: require_approval
  approvers: [group:platform]
  timeout: 1h
  on_expire: reject
```

## Access and the database

Access grants need two people from security. Migrations go to the DBA group.

```rules
- id: access-changes
  match:
    action: access.*
  effect: require_approval
  approvers: [group:security]
  required_approvals: 2
  on_expire: deny
  risk: critical
- id: migrations
  match:
    action: database.migration.*
  effect: require_approval
  approvers: [group:dba]
  timeout: 1d
  on_expire: reject
  risk: high
```

```tests
- action: shell.command.run
  args: { command: "npm test" }
  expect: auto_approve
- action: infra.plan
  expect: auto_approve
- action: infra.apply
  expect: require_approval
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
- action: code.deploy.api
  args: { environment: "production" }
  expect: require_approval
- action: access.grant
  args: { role: "admin" }
  expect: require_approval
- action: database.migration.apply
  expect: require_approval
```
