---
title: Compilers
description: The v0.1 targets, the files they write, which rules each one enforces, and how to publish your own target.
order: 3
section: Reference
---

A compiler, also called a target, turns the merged policy into the files one tool reads.
`policyascode build` runs them. v0.1 ships five targets.

## Targets in v0.1

| Target | Files it writes | What the tool gets |
|---|---|---|
| `claude-code` | `CLAUDE.md` (managed block), `.claude/settings.json` (`permissions.deny` and `permissions.ask` entries) | Prose and a rules summary in `CLAUDE.md`; enforceable `Bash(...)`, `Read(...)` and `Edit(...)` patterns in settings |
| `codex` | `AGENTS.md` (managed block) | Prose and a rules summary |
| `cursor` | `.cursor/rules/policy.mdc` | Prose and a rules summary, with `alwaysApply: true` |
| `copilot` | `.github/copilot-instructions.md` (managed block) | Prose and a rules summary |
| `json` | `.policyascode/policy.json` | The policy as JSON with a `$schema` link, for agents and frameworks that check actions themselves |

### Managed blocks

In `CLAUDE.md`, `AGENTS.md` and `.github/copilot-instructions.md`, the compiler writes only
between two markers:

```md
<!-- policyascode:begin -->
...
<!-- policyascode:end -->
```

The block starts with a header that names the policy, gives the sha256 digest of the merged
policy, and says "edit POLICY.md, not this file". Text outside the block is never touched,
so your own instructions in `AGENTS.md` or `CLAUDE.md` stay as you wrote them. The digest
lets a reviewer or a CI job check that the block matches the current `POLICY.md`.

`.cursor/rules/policy.mdc` belongs to policyascode as a whole file. Keep your own Cursor
rules in other files in `.cursor/rules/`.

## Enforced and advice

A rule is enforced for a target only when the target writes a setting that the tool itself
checks. Everything else reaches the tool as text in the rules summary.

| Rule shape | claude-code | codex | cursor | copilot | json |
|---|---|---|---|---|---|
| `shell.exec` with `when: "args.command == '<cmd>'"` | Enforced: `Bash(<cmd>)` | Advice | Advice | Advice | Data |
| `shell.exec` with `when: "args.command.startsWith('<prefix>')"` | Enforced: `Bash(<prefix>:*)` | Advice | Advice | Advice | Data |
| `file.read` with `when: "glob(args.path, '<glob>')"` | Enforced: `Read(<glob>)` | Advice | Advice | Advice | Data |
| `file.write` with `when: "glob(args.path, '<glob>')"` | Enforced: `Edit(<glob>)` | Advice | Advice | Advice | Data |
| `git.push` with `args.force && args.branch == 'main'`, effect `deny` | Enforced: `Bash(git push --force*)` deny | Advice | Advice | Advice | Data |
| Any other rule | Advice | Advice | Advice | Advice | Data |

For `claude-code`, a `deny` rule becomes a `permissions.deny` entry and a
`require_approval` rule becomes a `permissions.ask` entry. An `auto_approve` rule stays in
the summary as text.

"Data" means the `json` target writes the rule in full. Whether it is enforced depends on
the program that reads the file. See [For tool builders](for-tool-builders.md).

`build` prints this split for your own policy, rule by rule. It reads the `enforces` and
`advises` lists that each target exports.

## The target interface

A target is a JavaScript module that exports an object with five members:

```ts
interface Target {
  /** Short name used in applies_to and --target, such as "claude-code". */
  name: string;
  /** Returns true when the tool's files are present in the repo. */
  detect(repoRoot: string): boolean | Promise<boolean>;
  /** Turns the merged policy into the files to write. */
  compile(policy: MergedPolicy): CompiledFile[] | Promise<CompiledFile[]>;
  /** Rule shapes this target turns into settings the tool checks. */
  enforces: string[];
  /** Rule shapes this target passes on as text only. */
  advises: string[];
}
```

`name`, `detect`, `compile`, `enforces` and `advises` are the contract. The exact types of
`MergedPolicy` and `CompiledFile` live in `packages/cli/src/targets/` and may change before
1.0; read the built-in targets there before you write your own.

A target should write a managed block when the file is shared with people, and must never
change text outside it. It should list every rule shape it does not enforce in `advises`,
so `build` can tell the truth about it.

## Publishing a target

Publish a target to npm as `policyascode-target-<name>`, for example
`policyascode-target-acme-agent`. Name the target the same as the package suffix.

Before you publish:

1. Copy the layout of a built-in target in `packages/cli/src/targets/`.
2. Add tests that build each policy in `examples/` and check the output files.
3. Fill in `enforces` and `advises` from what the tool really checks. If you are not sure a
   tool enforces a setting, list the rule shape under `advises`.

How the CLI finds and loads third-party targets is not fixed in v0.1. To get a target into
the CLI itself, open a pull request; see [Contributing](../CONTRIBUTING.md).
