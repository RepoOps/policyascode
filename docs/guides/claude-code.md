---
title: Claude Code
description: What the claude-code target writes, how to get it to every machine, and which rules Claude Code enforces.
order: 1
section: Guides
---

## What gets written

```sh
npx policyascode build --target claude-code
```

The `claude-code` target writes two files:

- **`CLAUDE.md`**: a managed block between `<!-- policyascode:begin -->` and
  `<!-- policyascode:end -->` with your policy's prose and a rules summary. Your own text in
  `CLAUDE.md` stays as it is. `CLAUDE.md` keeps saying how to work in the repo; the block
  adds what the agent may do and who approves.
- **`.claude/settings.json`**: entries in `permissions.deny` and `permissions.ask` for the
  rules Claude Code can enforce. Other settings in the file stay as they are.

## What Claude Code enforces

| Rule in POLICY.md | Entry in settings.json |
|---|---|
| `shell.exec`, `when: "args.command == 'npm publish'"`, effect `deny` | `permissions.deny`: `Bash(npm publish)` |
| `shell.exec`, `when: "args.command.startsWith('terraform apply')"`, effect `require_approval` | `permissions.ask`: `Bash(terraform apply:*)` |
| `file.read`, `when: "glob(args.path, 'secrets/**')"`, effect `deny` | `permissions.deny`: `Read(secrets/**)` |
| `file.write`, `when: "glob(args.path, 'migrations/**')"`, effect `require_approval` | `permissions.ask`: `Edit(migrations/**)` |
| `git.push`, `when: "args.force && args.branch == 'main'"`, effect `deny` | `permissions.deny`: `Bash(git push --force*)` |

Every other rule, including all `auto_approve` rules, is advice: Claude reads it in the
`CLAUDE.md` block, and nothing stops it. `build` prints which rules fall on each side.

Claude Code checks a permission pattern against the command it is about to run. A pattern
covers the forms you wrote, not every way to reach the same result, so keep important
`deny` rules in your review process and tests too.

## Getting it to every machine

Commit both files:

```sh
git add POLICY.md CLAUDE.md .claude/settings.json
git commit -m "Update agent policy"
```

Claude Code reads the project's `CLAUDE.md` and `.claude/settings.json` from the repo, so
everyone who pulls gets the policy. Do not put policy entries in
`.claude/settings.local.json`; that file is for one person.

To check in CI that the committed files match `POLICY.md`, see
[GitHub Actions](github-actions.md).

## Org-wide settings

Claude Code also has settings that an administrator manages for a whole organization. For
where those live and how they rank against project settings, see Anthropic's Claude Code
documentation. v0.1 does not write them.
