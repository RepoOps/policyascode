---
policy: cmp
spec: "0.1"
default:
  effect: auto_approve
---

## Rules

```rules
- id: no-force-push-main
  match:
    action: git.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: no-force-push-main-2
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: ask-rm
  match:
    action: shell.exec
    when: "args.command.startsWith('rm -rf')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-env
  match:
    action: file.write
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: read-secrets
  match:
    action: file.read
    when: "glob(args.path, 'secrets/**')"
  effect: require_approval
  approvers: [group:sec]
- id: no-npm-publish
  match:
    action: shell.exec
    when: "args.command.startsWith('npm publish')"
  effect: deny
- id: mcp-gh
  match:
    action: mcp.github.*
  effect: require_approval
  approvers: [role:maintainer]
- id: fetch-evil
  match:
    action: web.fetch
    when: "args.host == 'evil.com'"
  effect: deny
```
