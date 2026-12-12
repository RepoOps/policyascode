---
policy: startup-team
spec: "0.2"
default:
  effect: require_approval
  approvers: [group:eng]
---

# Engineering policy

Eight engineers, one product, agents in every editor. This file says what an agent may do
on its own and who signs off on the rest. How we write code lives in AGENTS.md and
CLAUDE.md; the compilers add a summary of this file to both.

## Everyday work

Run the tests and the linter as often as you like. Comment on pull requests freely; a
person reviews each one before it merges.

```rules
- id: tests-and-lint
  match:
    action: shell.command.run
    when: "args.command == 'npm test' || args.command == 'npm run lint'"
  effect: auto_approve
- id: comment-on-prs
  match:
    action: code.pr.comment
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

## Deploys and the database

A production deploy needs two engineers. A staging deploy needs one. Migrations go to the
backend group; if nobody answers in two hours, the CTO hears about it.

```rules
- id: deploy-production
  match:
    action: code.deploy.*
    when: "args.environment == 'production'"
  effect: require_approval
  approvers: [group:eng]
  required_approvals: 2
  timeout: 4h
  on_expire: reject
  risk: high
- id: deploy-other
  match:
    action: code.deploy.*
  effect: require_approval
  approvers: [group:eng]
  timeout: 30m
  on_expire: reject
- id: migrations
  match:
    action: database.migration.*
  effect: require_approval
  approvers: [group:backend]
  timeout: 4h
  escalate:
    - after: 2h
      to: group:cto
  on_expire: reject
  risk: high
```

## Secrets

Agents never create, read or rotate credentials. Ask a person.

```rules
- id: no-credentials
  match:
    action: infra.secret.*
  effect: deny
```

```tests
- action: shell.command.run
  args: { command: "npm run lint" }
  expect: auto_approve
- action: shell.command.run
  args: { command: "npm install left-pad" }
  expect: require_approval
- action: code.pr.comment
  expect: auto_approve
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
- action: code.deploy.production
  args: { environment: "production" }
  expect: require_approval
- action: code.deploy.production
  args: { environment: "staging" }
  expect: require_approval
- action: database.migration.run
  expect: require_approval
- action: infra.secret.rotate
  expect: deny
```
