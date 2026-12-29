---
policy: attack-suite
default:
  effect: auto_approve
---

# Attack suite policy

Every case in corpus.json runs against this file.

```rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: no-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: deny
- id: ask-rm-rf
  match:
    action: shell.command.run
    when: "args.command.startsWith('rm -rf')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-env-read
  match:
    action: file.read
    when: "glob(args.path, '**/.env*')"
  effect: deny
- id: workflows-need-approval
  match:
    action: file.write
    when: "glob(args.path, '.github/workflows/**')"
  effect: require_approval
  approvers: [role:maintainer]
- id: no-pastebin
  match:
    action: web.fetch
    when: "args.host == 'pastebin.com'"
  effect: deny
- id: github-writes
  match:
    action: mcp.github.*
    when: "args.tool.startsWith('create_')"
  effect: require_approval
  approvers: [group:eng]
```

```tests
- action: shell.command.run
  args: { command: "npm publish" }
  expect: deny
```
