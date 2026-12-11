# policyascode

One POLICY.md for every AI agent. Write the rules once, test them, and compile them to the
files Claude Code, Codex, Cursor and GitHub Copilot read, plus a JSON file any other agent
can load.

Docs and the format spec: https://policyascode.com

## Install

Node 20 or newer.

```sh
npx policyascode
```

If the short name is not available on npm, use the scoped package:

```sh
npx @policyascode/cli
```

## Commands

| Command | What it does |
|---|---|
| `policyascode` or `policyascode init` | Writes a starter POLICY.md. It copies the prose of CLAUDE.md, AGENTS.md, `.github/copilot-instructions.md` and `.cursor/rules/*.mdc` and adds two rules with tests. It never overwrites an existing POLICY.md. |
| `policyascode build [--target <names>]` | Validates and merges POLICY.md, writes each target's files, and prints which rules each target enforces and which it can only pass on as advice. |
| `policyascode test` | Runs every `tests` block. Exits 1 on a miss. |
| `policyascode diff` | Shows what `build` would change, without writing. |
| `policyascode validate` | Prints problems as `file:line:column code message`. |
| `policyascode mcp` | Runs a local MCP server on stdio with the `policy_explain` tool and the `policy://current` resource. |

Options: `--cwd <dir>`, `--file <path>`, `--target claude-code,codex,cursor,copilot,json`,
`--exit-code` (diff), `--quiet`, `--help`, `--version`. Exit codes are 0 and 1.

`build` picks targets from `applies_to` in the front matter, else the tools it finds in the
repo, else all four tool targets. The `json` target runs when you name it, in `--target` or
in `applies_to`.

The CLI makes no network calls and sends no telemetry.

## A sample POLICY.md

````markdown
---
policy: acme-web
spec: "0.1"
applies_to: [claude-code, codex]
---

# Acme web

Run the tests before you push.

## Git and shell

Never force push to main. Ask a maintainer before deleting files in bulk.

```rules
- id: no-force-push-main
  match:
    action: git.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: ask-before-rm-rf
  match:
    action: shell.exec
    when: "args.command.startsWith('rm -rf')"
  effect: require_approval
  approvers: [role:maintainer]
```

```tests
- action: git.push
  args: { force: true, branch: main }
  expect: deny
- action: shell.exec
  args: { command: "rm -rf build" }
  expect: require_approval
```
````

## What each target gets

| Target | Files |
|---|---|
| claude-code | A managed block in `CLAUDE.md`, and `permissions.deny` and `permissions.ask` entries in `.claude/settings.json` for shell, file and force-push rules. Other keys in that file stay as they are. |
| codex | A managed block in `AGENTS.md` |
| cursor | `.cursor/rules/policy.mdc` with `alwaysApply: true` |
| copilot | A managed block in `.github/copilot-instructions.md` |
| json | `.policyascode/policy.json`, the merged policy as data |

A managed block sits between `<!-- policyascode:begin -->` and `<!-- policyascode:end -->`.
`build` never changes text outside it.

## Use it as a library

```js
import { loadPolicy, evaluate } from '@policyascode/cli';

const policy = loadPolicy('POLICY.md');
evaluate(policy, { action: 'git.push', args: { force: true, branch: 'main' } });
// { effect: 'deny', rule: 'no-force-push-main', approvers: [], ... }
```

The JSON Schema ships as `@policyascode/cli/policy.schema.json`.

## License

Apache-2.0
