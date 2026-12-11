# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-11

### Added

- `policyascode hook claude-code`, a Claude Code `PreToolUse` hook. It reads one tool call as
  JSON on stdin, maps it to POLICY.md actions, checks them with the same engine as `test` and
  `policy_explain`, and prints `deny` for a matching `deny` rule and `ask` for a matching
  `require_approval` rule. It prints nothing for `auto_approve`, for the policy's `default`
  and for calls no action maps to, so Claude Code's own settings decide those. It never
  prints `allow`. When POLICY.md is missing or has errors it prints `ask` with the reason.
  It reads only the policy files and makes no network call.
- The mapping: `Bash` and `PowerShell` become `shell.exec` for the whole command line and for
  each command in it (split at `&&`, `||`, `;`, `|`, inside `$( )`, backticks and `sh -c`,
  with leading assignments and wrappers such as `timeout` and `nohup` removed), `git.push`
  with `force`, `branch` and `remote` for each `git push`, and `file.write` for `>` and `>>`
  targets. `Write`, `Edit`, `MultiEdit` and `NotebookEdit` become `file.write`; `Read`, `Grep`
  and `Glob` become `file.read`. Paths are relative to the org POLICY.md's folder, with
  forward slashes.
- New action keys for the Claude Code compiler, added to the spec's action key table:
  `web.fetch` (`args.url`, `args.host`), `web.search` (`args.query`) and
  `mcp.<server>.<tool>` (`args.server`, `args.tool`, `args.input`). `git.push` also gets
  `args.remote`. The format version stays 0.1: v0.1 never fixed a list of keys.
- `build --hook-command <command>` and `diff --hook-command <command>` set the command the
  hook entry runs.
- `THIRD_PARTY_NOTICES.md` in both packages, with the license of every bundled package.

### Changed

- The `claude-code` target adds a `PreToolUse` hook entry for all tools to
  `.claude/settings.json`. It runs the local copy with `node` when `package.json` lists
  `policyascode` or `@policyascode/cli`, and `npx -y --prefer-offline policyascode@0.2`
  otherwise. `build` now reports every `deny` and `require_approval` rule the hook can check
  as enforced for Claude Code. Rules that read `env`, rules on other actions, and
  `auto_approve` rules stay advice.
- `build` edits `.claude/settings.json` in place: it adds, changes or removes only its own
  entries and keeps every other byte, including order, blank lines, one-line lists and
  indents. It used to rewrite the whole file.
- The record of the settings entries `build` added now lives in a comment at the end of the
  `CLAUDE.md` block, which repos commit, as well as in `.policyascode/claude-code.json`. A
  build in a fresh clone finds and replaces them. On the first build after 0.1, entries that
  0.1 would have written for the current rules count as its own.
- Permission entries are never broader than the rule. A force push rule that names a branch
  gets no `Bash(git push --force*)` entry, since that blocked force pushes to every branch;
  the hook checks the branch. Path entries start with `/` so they match only at the repo
  root, and a path pattern whose last part has a single `*` gets no entry.
- Both npm packages are one esbuild bundle with no runtime dependencies. `policyascode` ships
  the same bundle as `@policyascode/cli` and no longer depends on it, so `npx policyascode`
  installs one package (about 240 kB packed) instead of 98.

## [0.1.2] - 2026-12-11

### Changed

- The `policyascode` package's npm page now carries the full README: the format, an
  example, every command, MCP setup and use in CI. It was a two-line pointer to
  `@policyascode/cli`.
- `init` now says when an existing POLICY.md is some other kind of policy document, and
  suggests writing yours to another file with `--file`, instead of telling you to run `build`.

## [0.1.1] - 2026-12-11

### Changed

- Released from GitHub Actions through npm trusted publishing, with npm provenance and a
  CycloneDX software bill of materials on the GitHub release. The code is the same as 0.1.0.

## [0.1.0] - 2026-12-11

First release.

### Added

- The `POLICY.md` format, spec version 0.1: front matter, prose, `rules` and `tests`
  blocks, `when` expressions with list literals and `startsWith`, `endsWith`, `contains`
  and `glob`, `extends` chains where the strictest answer wins, and critical classes.
- The `@policyascode/cli` package (command `policyascode`, also run as
  `npx policyascode`) with `init`, `build`, `test`, `diff`, `validate` and `mcp`.
- Compiler targets: `claude-code`, `codex`, `cursor`, `copilot` and `json`.
- A local MCP server with the `policy_explain` tool and the `policy://current` resource.
- Five examples: solo, startup team, platform team (with a folder file), regulated team,
  and a customer support agent.
- Docs for each command, target and tool, and a guide for tool builders.
