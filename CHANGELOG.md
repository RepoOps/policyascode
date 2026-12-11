# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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
