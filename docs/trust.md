---
title: Trust
description: What each command reads and sends, what is enforced and what is advice, how releases are built, licenses, and how to report a security problem.
order: 1
section: Trust
---

## What each command reads and sends

In v0.1, nothing leaves your machine. The CLI makes no network calls and has no telemetry.

| Command | Reads | Writes | Sends |
|---|---|---|---|
| `init` | `CLAUDE.md`, `.claude/` (with the permission entries in its settings files), `AGENTS.md`, `.cursor/`, `.github/copilot-instructions.md`. On this machine: whether AI tools' config folders exist under your home folder, the program names on `PATH`, the VS Code extension folder names, and `~/.claude/settings.json`. `--repo-only` skips the machine. | `POLICY.md`, only if none exists | Nothing |
| `build` | `POLICY.md` and its `extends` chain; the target files it updates | Target files (see [Compilers](compilers.md)) | Nothing |
| `test` | `POLICY.md` and its `extends` chain | Nothing | Nothing |
| `diff` | `POLICY.md`, its `extends` chain, and the target files | Nothing | Nothing |
| `validate` | `POLICY.md` and its `extends` chain | Nothing | Nothing |
| `mcp` | `POLICY.md` and its `extends` chain | Nothing | Answers only to the MCP client that started it, over standard input and output |

`npx policyascode` downloads the package from the npm registry the first time you run it.
That is npm's network call, not ours. Install the package as a dev dependency if you want
to pin the version.

## Enforced and advice

`POLICY.md` prose is guidance. A rule is enforced only where a tool or a service checks it.

The hook stops an agent from doing what the policy forbids by mistake, or because
instructions injected into its context told it to. It is not a sandbox against an agent that
sets out to work around it: a shell is too expressive to read completely, and a determined
agent can always find a form the hook does not see. To contain that, run agents in a
sandbox, a container or a separate OS account that has no access to the resources you need
to protect.

Today:

- Claude Code runs the `PreToolUse` hook that `build` adds to `.claude/settings.json` before
  each tool call. The hook checks the calls it maps: shell commands (read best effort; it
  cannot see values only known at run time, scripts in files, or programs that build
  commands from their input), git pushes, the file tools and files a command names, web
  fetches and searches, and MCP tool calls. If the hook cannot run (Node or the package is
  missing), Claude Code blocks the call when the entry has `"onFailure": "block"`, which
  `build` writes by default, and runs it unchecked otherwise. The hook reads the policy
  files, `.git/HEAD` and the folders on the way to a path, and makes no network call. If the
  hook entry runs `npx`, npm may download the package; that is npm's network call.
- Codex, Cursor and Copilot get every rule as text. They are advice for those tools.
- The `json` target and the MCP server give the full rules to any program that checks them.
- Coming: PromptReports will enforce these rules for actions routed through it, and will hold
  critical actions for a person even when a rule says `auto_approve`.

`policyascode build` prints the split for your own policy. See [Concepts](concepts.md) and
[Compilers](compilers.md).

## How releases are built

- The source is public at [github.com/RepoOps/policyascode](https://github.com/RepoOps/policyascode).
- From the next release on, the public GitHub Actions workflow
  `.github/workflows/release.yml` builds and publishes the packages when a maintainer pushes
  a `v*` tag.
- That workflow publishes with `npm publish --provenance`, so npm shows which commit and
  workflow built each package. Check it on the package page on npmjs.com, or with
  `npm audit signatures`.
- Each release it makes on GitHub has an SBOM attached, made by `npm sbom`.
- Version 0.1.0 was published before that workflow was in place, so it has no provenance
  attestation and no GitHub release or SBOM.

## Licenses

- Code: [Apache License 2.0](../LICENSE).
- Docs, including the POLICY.md spec: [CC BY 4.0](LICENSE).

## Reporting a security problem

Report it privately through a GitHub security advisory:
[github.com/RepoOps/policyascode/security/advisories/new](https://github.com/RepoOps/policyascode/security/advisories/new).
Please do not open a public issue. [SECURITY.md](../SECURITY.md) says what to include and
what happens next.
