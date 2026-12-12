---
policy: solo
spec: "0.2"
default:
  effect: require_approval
  approvers: [role:owner]
---

# Policy for my projects

I work alone, so "approval" means the agent stops and asks me. Anything a rule does not
cover gets the same treatment.

## Code and tests

Work in small steps. Run the tests before you say a change is done. Prefer editing a file
to adding a new one.

```rules
- id: run-tests
  match:
    action: shell.command.run
    when: "args.command == 'npm test'"
  effect: auto_approve
```

## Files

Read what you need. Never read `.env` files or anything under `secrets/`; ask me for the
value instead.

```rules
- id: no-env-read
  match:
    action: file.read
    when: "glob(args.path, '**/.env') || glob(args.path, 'secrets/**')"
  effect: deny
- id: read-files
  match:
    action: file.read
  effect: auto_approve
```

## Git and deploys

Never force push to main. Ask before any deploy, and give up if I do not answer within a
day.

```rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: ask-before-deploy
  match:
    action: code.deploy.*
  effect: require_approval
  approvers: [role:owner]
  timeout: 1d
  on_expire: reject
  risk: high
```

```tests
- action: shell.command.run
  args: { command: "npm test" }
  expect: auto_approve
- action: shell.command.run
  args: { command: "npm publish" }
  expect: require_approval
- action: file.read
  args: { path: "apps/web/.env" }
  expect: deny
- action: file.read
  args: { path: "secrets/stripe.key" }
  expect: deny
- action: file.read
  args: { path: "src/index.ts" }
  expect: auto_approve
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
- action: code.branch.push
  args: { force: false, branch: "main" }
  expect: require_approval
- action: code.deploy.production
  expect: require_approval
```
