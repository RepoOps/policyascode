---
title: Compilers
description: The targets, the files they write, which rules each one enforces, and how to publish your own target.
order: 3
section: Reference
---

A compiler, also called a target, turns the merged policy into the files one tool reads.
`policyascode build` runs them. There are five targets.

## Targets

| Target | Files it writes | What the tool gets |
|---|---|---|
| `claude-code` | `CLAUDE.md` (managed block), `.claude/settings.json` (a `PreToolUse` hook entry, and `permissions.deny` and `permissions.ask` entries) | Prose and a rules summary in `CLAUDE.md`; a hook that checks the tool calls it maps against POLICY.md; `Bash(...)`, `Read(...)` and `Edit(...)` patterns where a pattern means exactly what the rule means |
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

A rule is enforced for a target only when the tool itself checks it before the agent acts.
Everything else reaches the tool as text in the rules summary.

For `claude-code`, `build` installs a `PreToolUse` hook that runs `policyascode hook
claude-code` before each tool call. The hook maps shell commands, git pushes, file tools,
web fetches and searches, and MCP tool calls to POLICY.md actions and checks them against the
merged policy. Shell commands are read best effort: the hook cannot see values only known at
run time, scripts in files, or programs that build commands from their input, and file rules
reach shell commands only where the command's words name the file. See the
[Claude Code guide](guides/claude-code.md) for exactly what it maps and what it cannot see.

| Rule | claude-code | codex | cursor | copilot | json |
|---|---|---|---|---|---|
| `deny` or `require_approval` on `shell.exec`, `code.branch.push`, `file.read`, `file.write`, `web.fetch`, `web.search` or `mcp.<server>.<tool>`, reading only the `args` the hook fills in | Enforced by the hook, for the tool calls it maps | Advice | Advice | Advice | Data |
| A rule that reads `env` | Advice | Advice | Advice | Advice | Data |
| A rule on any other action, such as `code.deploy.*` or `payment.refund` | Advice | Advice | Advice | Advice | Data |
| `auto_approve` | Claude Code's own settings decide | Advice | Advice | Advice | Data |

For `claude-code`, a `deny` rule becomes "deny" from the hook and a `require_approval` rule
becomes "ask". The hook never answers "allow": an `auto_approve` rule, or a call no rule
matches, leaves the decision to Claude Code's permission settings. Where a permission pattern
means exactly what a rule means, `build` also writes it to `permissions.deny` or
`permissions.ask` as a second check, and never a pattern broader than the rule.

"Data" means the `json` target writes the rule in full. Whether it is enforced depends on
the program that reads the file. See [For tool builders](for-tool-builders.md).

`build` prints this split for your own policy, rule by rule. It asks each target's
`enforces` and `advises` functions.

### Next: Codex and Cursor hooks

Both tools now document a hook that runs before a tool call and can block it. The `codex` and
`cursor` targets do not use them yet, so every rule is still advice for them.

- **Codex** runs `PreToolUse` hooks from `.codex/hooks.json` or `.codex/config.toml`, for
  shell commands, `apply_patch` and MCP tools. A hook can deny a call; Codex does not support
  "ask" from a hook. See [Codex hooks](https://developers.openai.com/codex/hooks).
- **Cursor** runs hooks from `.cursor/hooks.json`, such as `beforeShellExecution`,
  `beforeMCPExecution` and `beforeReadFile`, which can answer allow, deny or ask. See
  [Cursor hooks](https://cursor.com/docs/agent/hooks).

## The target interface

A target is a JavaScript module that exports an object with five members. This is the
interface in `packages/cli/src/targets/common.ts`:

```ts
interface Target {
  /** Short name used in applies_to and --target, such as "claude-code". */
  name: string;
  /** True when the repo already uses this tool. */
  detect(ctx: TargetContext): boolean;
  /** The full new contents of every file this target writes. */
  compile(policy: MergedPolicy, ctx: TargetContext): OutputFile[];
  /** Ids of rules this target turns into settings the tool itself enforces. */
  enforces(policy: MergedPolicy): string[];
  /** Ids of rules this target can only pass on as text for the agent to follow. */
  advises(policy: MergedPolicy): string[];
}
```

`TargetContext` gives the repo folder and lets a target read files in it. The exact types of
`MergedPolicy`, `TargetContext` and `OutputFile` live in `packages/cli/src/targets/` and may
change before 1.0; read the built-in targets there before you write your own.

A target should write a managed block when the file is shared with people, and must never
change text outside it. Every rule it does not turn into a tool setting belongs in
`advises`, so `build` can tell the truth about it.

## Publishing a target (coming)

The CLI loads only its built-in targets. Targets installed as their own npm
packages are coming; until then, add a target with a pull request (see
[Contributing](../CONTRIBUTING.md)).

To write one:

1. Copy the layout of a built-in target in `packages/cli/src/targets/`.
2. Add tests that build each policy in `examples/` and check the output files.
3. Return from `enforces` only the rules the tool really checks. If you are not sure a tool
   enforces a setting, return the rule from `advises`.
