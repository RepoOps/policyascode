---
title: CLI reference
description: The policyascode commands, with flags and exit codes. init, build, test, diff, validate, mcp and hook.
order: 2
section: Reference
---

The command is `policyascode`. Run it with `npx`:

```sh
npx policyascode
```

The CLI ships in two npm packages with the same code: `policyascode` and `@policyascode/cli`.
If you need the scoped name, use `npx @policyascode/cli`. To pin a version, and to let the
Claude Code hook run a local copy instead of npx, install it as a dev dependency:

```sh
npm install --save-dev policyascode
```

No command makes a network call or sends telemetry. See [Trust](trust.md).

The packages have no runtime dependencies: the CLI ships as one bundle, so `npx policyascode`
downloads a single package.

## Common flags

| Flag | Meaning |
|---|---|
| `--cwd <dir>` | Run as if started in `<dir>`. The CLI reads `<dir>/POLICY.md` and follows its `extends` chain. |
| `--file <path>` | Read this policy file instead of `POLICY.md`. |
| `-q`, `--quiet` | For `init` and `build`, print only errors. |
| `-h`, `--help` | Show the help. |
| `-v`, `--version` | Show the version. |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | The command did its job. Warnings, such as a critical action set to `auto_approve`, do not change the code. |
| `1` | Something failed: a validation error, a test whose result differs from `expect`, or a file that could not be read or written. |

## init

```sh
policyascode
policyascode init
```

`policyascode` with no command runs `init`.

`init` looks for the files your tools read: `CLAUDE.md`, `.claude/`, `AGENTS.md`,
`.cursor/` and `.github/copilot-instructions.md`. It writes a starter `POLICY.md` that keeps
the prose already in those files and adds two starter rules with tests.

`init` never overwrites an existing `POLICY.md`. If one exists, it says so and stops.

## build

```sh
policyascode build
policyascode build --target claude-code
policyascode build --target json
```

| Flag | Meaning |
|---|---|
| `--target <names>` | Build only these targets, comma separated: `claude-code`, `codex`, `cursor`, `copilot`, `json`. |
| `--hook-command <command>` | The command the Claude Code hook entry runs, instead of the one `build` picks. See [The hook command](guides/claude-code.md#the-hook-command). |
| `--hook-fail-open` | Leave `"onFailure": "block"` out of the Claude Code hook entry, so a hook that cannot run lets tool calls through unchecked. |

`build` validates the policy, merges the `extends` chain, and writes the files for each
target. Without `--target`, it builds the targets named in `applies_to`. When a file has no
`applies_to`, it builds the targets whose tools it finds in the repo, and when it finds
none, the four tool targets (`claude-code`, `codex`, `cursor`, `copilot`). The `json`
target is built when `--target` or `applies_to` names it, or, with neither, when
`.policyascode/policy.json` already exists.

When it finishes, `build` prints a table with one row per rule and one column per target,
marking each cell enforced or advice. For `claude-code`, enforced means the hook checks the
rule on the tool calls it maps; see the [Claude Code guide](guides/claude-code.md) for what
the hook can and cannot see. Under the table, `build` prints notes: a hook that would run
through npx (and the install command that avoids it), a hook entry without
`"onFailure": "block"`, each permission entry it removed, and each one it kept because it
could not confirm an earlier build added it. Read it after every change; a rule that you expected
a tool to block may only reach that tool as text.

If validation fails, `build` writes nothing and exits with code 1.

The files each target writes are listed in [Compilers](compilers.md).

## test

```sh
policyascode test
policyascode test --cwd examples/support-agent
```

`test` evaluates every case in every `tests` block against the merged policy. It reports
each case whose effect differs from its `expect`, with the rule that decided, and exits
with code 1 if there is any such case.

## diff

```sh
policyascode diff
policyascode diff --target cursor
```

| Flag | Meaning |
|---|---|
| `--target <names>` | Show only these targets, comma separated. |
| `--exit-code` | Exit with code 1 when a file would change. Use it in CI. |
| `--hook-command <command>`, `--hook-fail-open` | As for `build`. Pass the same values, or `diff` reports the hook entry as changed. |

`diff` shows what `build` would change in each target file, without writing anything.
Use it in review to see how a policy change reaches each tool.

## validate

```sh
policyascode validate
```

`validate` checks the policy and its `extends` chain without building. It prints one line
per problem, for example:

```text
POLICY.md:24:7 unknown-function match.when calls matches(), which is not in the v0.1 subset
```

The form is `file:line:column code message`. It exits with code 1 if there is any error.
Warnings print in the same form and do not fail the run.

## mcp

```sh
policyascode mcp
```

`mcp` starts a local MCP server on standard input and output, for agents and frameworks
that speak the Model Context Protocol. It reads the `POLICY.md` in the current folder and
its `extends` chain. It makes no network calls.

| Name | Kind | What it gives |
|---|---|---|
| `policy_explain` | tool | Takes `{ action, args?, env? }` and returns `{ verdict, rule_id, approvers, reason, policy, digest }`. |
| `policy://current` | resource | The policy the server loaded. |

Register it with your MCP client the way that client adds a local stdio server. See
[For tool builders](for-tool-builders.md).

## hook

```sh
policyascode hook claude-code
```

Claude Code runs this before each tool call; `build` adds it to `.claude/settings.json`. It
reads one `PreToolUse` call as JSON on standard input, checks it against the `POLICY.md`
nearest to the call's working folder and that file's `extends` chain, and prints a decision
as JSON:

```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Denied by POLICY.md rule \"no-force-push-main\" (POLICY.md, policy \"acme\") for code.branch.push (force=true, branch=\"main\", remote=\"origin\"). Never force push to main."}}
```

It prints `deny` for a matching `deny` rule, `ask` for a matching `require_approval` rule or
for one of the [built-in protections](guides/claude-code.md#built-in-protections) (changes
to policy files, Claude Code settings or the hook's own code, `policyascode build`, and
paths it cannot expand), and nothing otherwise, so Claude Code's own settings decide. It
never prints `allow`. When `POLICY.md` is missing or has errors, it prints `ask` with the
reason. In a `bypassPermissions` session it answers `deny` wherever it would answer `ask`, because no
one can approve there. It always exits with code 0. It reads the policy files, `.git/HEAD`, the folders on
the way to a path, and, for a few commands, a folder's contents, a patch file or
`git status`; it makes no network call. `--cwd` and `--file` work as
for the other commands. The [Claude Code guide](guides/claude-code.md) has the full mapping.

## Coming

These commands are planned and not built yet. Each will get its own section here when it
ships.

- `learn`
- `say`
- `watch`

Also planned: Cedar output, a preview mode, and the [Terraform provider](terraform.md).
