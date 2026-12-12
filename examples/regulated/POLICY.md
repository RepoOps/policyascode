---
policy: regulated-bank-eng
spec: "0.2"
default:
  effect: deny
---

# Engineering policy for a regulated team

Anything this file does not name is denied. Every rule that lets an agent act on its own
is listed here, so an auditor can read the whole list in one sitting. The `tests` block at
the end is the evidence that the rules do what the prose says.

## Read-only work

Agents may check status and diffs and read source files. The `.env` file and everything
under `data/` hold secrets or customer data and are never read.

```rules
- id: read-only-git
  match:
    action: shell.command.run
    when: "args.command == 'git status' || args.command == 'git diff'"
  effect: auto_approve
- id: no-env-read
  match:
    action: file.read
    when: "args.path == '.env' || glob(args.path, 'data/**')"
  effect: deny
- id: read-source
  match:
    action: file.read
  effect: auto_approve
```

## Changes

Every file write needs a person from engineering. Migrations and deploys need two people,
one of them from compliance, and expire as a denial.

```rules
- id: writes
  match:
    action: file.write
  effect: require_approval
  approvers: [group:engineering]
  timeout: 4h
  on_expire: reject
- id: migrations
  match:
    action: database.migration.*
  effect: require_approval
  approvers: [group:dba, group:compliance]
  required_approvals: 2
  timeout: 1d
  escalate:
    - after: 4h
      to: [group:cto, group:compliance]
  on_expire: deny
  risk: critical
- id: deploys
  match:
    action: code.deploy.*
  effect: require_approval
  approvers: [group:release-managers, group:compliance]
  required_approvals: 2
  timeout: 1d
  on_expire: deny
  risk: critical
```

## Data, access and statements

Exports that carry personal data are denied. Other exports go to compliance. Agents never
touch credentials or make public statements. Access requests need two people from
security.

```rules
- id: no-pii-export
  match:
    action: data.export.bulk
    when: "args.pii == true"
  effect: deny
- id: export-review
  match:
    action: data.export.bulk
  effect: require_approval
  approvers: [group:compliance]
  timeout: 1d
  on_expire: deny
- id: no-credentials
  match:
    action: infra.secret.*
  effect: deny
- id: access-requests
  match:
    action: access.*
  effect: require_approval
  approvers: [group:security]
  required_approvals: 2
  on_expire: deny
  risk: critical
- id: no-public-statements
  match:
    action: comms.public_statement.*
  effect: deny
```

```tests
- action: shell.command.run
  args: { command: "git status" }
  expect: auto_approve
- action: shell.command.run
  args: { command: "curl https://example.com" }
  expect: deny
- action: file.read
  args: { path: "data/exports/customers.csv" }
  expect: deny
- action: file.read
  args: { path: ".env" }
  expect: deny
- action: file.read
  args: { path: "src/ledger.ts" }
  expect: auto_approve
- action: file.write
  args: { path: "src/ledger.ts" }
  expect: require_approval
- action: database.migration.run
  expect: require_approval
- action: code.deploy.production
  expect: require_approval
- action: data.export.bulk
  args: { pii: true }
  expect: deny
- action: data.export.bulk
  args: { pii: false }
  expect: require_approval
- action: infra.secret.rotate
  expect: deny
- action: comms.public_statement.publish
  expect: deny
- action: payment.refund
  expect: deny
```
