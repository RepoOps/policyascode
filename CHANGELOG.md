# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.1.0] - [RELEASE DATE]

First release.

### Added

- The `POLICY.md` format, spec version 0.1: front matter, prose, `rules` and `tests`
  blocks, `when` expressions, `extends` with tighten-only merging, and critical classes.
- The `policyascode` CLI with `init`, `build`, `test`, `diff`, `validate` and `mcp`.
- Compiler targets: `claude-code`, `codex`, `cursor`, `copilot` and `json`.
- A local MCP server with the `policy_explain` tool and the `policy://current` resource.
- Five examples: solo, startup team, platform team (with a folder file), regulated team,
  and a customer support agent.
- Docs for each command, target and tool, and a guide for tool builders.
