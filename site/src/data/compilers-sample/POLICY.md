---
policy: compilers-sample
spec: "0.2"
default:
  effect: auto_approve
---

# Sample policy for the compilers page

The site builds every target from this file and asks each target which rules it enforces
and which it passes on as advice. The targets table on /compilers is made from the answers.
It holds one deny rule and one require_approval rule for each kind of action a tool might
check, and one of each that no tool call maps to.

```rules
- id: no-rm-rf
  match:
    action: shell.command.run
    when: "args.command.contains('rm -rf')"
  effect: deny
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: no-env-files
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: no-pastebin
  match:
    action: web.fetch
    when: "args.host == 'pastebin.com'"
  effect: deny
- id: no-repo-delete
  match:
    action: mcp.github.delete_repo
  effect: deny
- id: no-prod-deploy-from-laptops
  match:
    action: code.deploy.*
    when: "context.ci != 'true'"
  effect: deny
- id: workflows-need-review
  match:
    action: file.write
    when: "glob(args.path, '.github/workflows/**')"
  effect: require_approval
  approvers: [group:maintainers]
- id: stripe-needs-review
  match:
    action: mcp.stripe.*
  effect: require_approval
  approvers: [group:finance]
- id: migrations-need-review
  match:
    action: database.migration.*
  effect: require_approval
  approvers: [group:dba]
```

```tests
- action: code.branch.push
  args: { force: true, branch: main }
  expect: deny
- action: database.migration.run
  expect: require_approval
```
