---
policy: policyascode
spec: "0.1"
default:
  effect: auto_approve
---

# How AI agents work in this repository

This repository builds the POLICY.md format and the policyascode CLI, and it follows its own
format. This file is the source for CLAUDE.md, AGENTS.md and the deny and ask entries in
.claude/settings.json. After you edit it, run `npm run policy:test`, then
`npm run policy:build`, and commit the generated files with it.

## Everyday work

Run the tests, the builds and the CLI as often as you like. Open pull requests freely; a
maintainer reviews each one before it merges.

- `npm test` runs the CLI tests. `npm run build` builds the CLI and the site.
- Keep the CLI, `docs/` and `SPEC-CONTRACT.md` in step. A change to how the CLI reads or
  compiles POLICY.md needs a matching change to `docs/spec.md` and a test.
- Every example in `examples/` must pass `policyascode test`. CI runs them.
- Prose in docs, READMEs and the site uses American English and plain words. Never use an
  em dash or an en dash, and never use curly quotes.

## Git

Never force push to main. Work on a branch.

```rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
```

## Releases

Releases ship from CI when a version bump merges to main, so every package carries npm
provenance. Agents never publish to npm from a laptop. Changes to the CI and release
workflows need a maintainer, because they decide what reaches npm.

```rules
- id: no-local-publish
  match:
    action: shell.command.run
    when: "args.command.startsWith('npm publish')"
  effect: deny
- id: workflows-need-a-maintainer
  match:
    action: file.write
    when: "glob(args.path, '.github/workflows/**')"
  effect: require_approval
  approvers: [role:maintainer]
```

## The format

The format spec is a public contract that other tools build on. Changes to it go through an
RFC in `rfcs/` and need a maintainer.

```rules
- id: spec-needs-a-maintainer
  match:
    action: file.write
    when: "args.path == 'docs/spec.md'"
  effect: require_approval
  approvers: [role:maintainer]
```

## The brain

`.claude/brain/` is this repository's memory: decisions, errors, anti-patterns and lessons that
the SessionStart briefing hands to every agent. Read `.claude/brain/INDEX.md` first. When the
brain and the code disagree, the code and its tests win, and the brain page is stale: say so.

- When you fix a bug, a failed check or a repeated mistake, add an entry to
  `.claude/brain/errors.md` with what broke, the fix and the check that keeps it fixed.
- A lesson you write goes in `.claude/brain/lessons/lessons.jsonl` with `"active": false`. Only a
  person sets it to true, because an active lesson is copied into CLAUDE.md and AGENTS.md.
- The hooks in `.claude/hooks/` run code at the start and end of every session. A change to
  them needs a maintainer.
- Never write a credential, a token or a person's account id into the brain or into this file.

```rules
- id: brain-hooks-need-a-maintainer
  match:
    action: file.write
    when: "glob(args.path, '.claude/hooks/**')"
  effect: require_approval
  approvers: [role:maintainer]
```

## Value of work

The plan weighs each outcome from 1 to 5, marks the launch critical ones and gives some tasks a needed-by date. Those
are a person's call: a worker, the tuner or an agent never changes a weight, a launch flag or a date, and a
suggestion that touches one becomes a proposal for a person to accept.

Value file: `openspec/value.json`

## Secrets

Agents never create, read or rotate credentials. Ask a person.

```rules
- id: no-credentials
  match:
    action: credentials.*
  effect: deny
```

```tests
- action: shell.command.run
  args: { command: "npm test" }
  expect: auto_approve
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
- action: code.branch.push
  args: { force: false, branch: "fix-parser" }
  expect: auto_approve
- action: shell.command.run
  args: { command: "npm publish -w packages/cli" }
  expect: deny
- action: file.write
  args: { path: ".github/workflows/release.yml" }
  expect: require_approval
- action: file.write
  args: { path: "docs/spec.md" }
  expect: require_approval
- action: file.write
  args: { path: "docs/quickstart.md" }
  expect: auto_approve
- action: file.write
  args: { path: ".claude/hooks/repoops-briefing.mjs" }
  expect: require_approval
- action: file.write
  args: { path: ".claude/brain/errors.md" }
  expect: auto_approve
- action: credentials.read
  expect: deny
```
