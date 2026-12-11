---
title: Other agents
description: The one setting that makes goose, Aider, OpenCode, Gemini CLI, Continue and Cline read POLICY.md, until they read it on their own.
order: 7
section: Guides
---

`policyascode build` writes the files Claude Code, Codex, Cursor and GitHub Copilot already read. Other agents do not read POLICY.md by name yet, but most of them can load an extra file you name. The settings below make each one read POLICY.md as context, so the agent sees your prose and your rules.

Loading the file this way is advice: the agent reads the rules and is trusted to follow them. For rules a program checks, call `policy_explain` from `npx policyascode mcp` (any MCP client), or load `.policyascode/policy.json` in your own code. See [Compilers](/compilers) for what each tool enforces.

| Agent | Where | Setting |
| --- | --- | --- |
| goose | your shell profile, or the environment goose starts in | `export CONTEXT_FILE_NAMES='["AGENTS.md", ".goosehints", "POLICY.md"]'` |
| Aider | `.aider.conf.yml` in the repo root | `read: [POLICY.md]` |
| OpenCode | `opencode.jsonc` in the repo root, or your global config | `{ "$schema": "https://opencode.ai/config.json", "instructions": ["POLICY.md"] }` |
| Gemini CLI | `.gemini/settings.json` in the repo | `{ "context": { "fileName": ["GEMINI.md", "AGENTS.md", "POLICY.md"] } }` |
| Continue | `.continue/rules/policy.md` | A rule file with the contents of POLICY.md (see below) |
| Cline | `.clinerules/policy.md` | A rule file with the contents of POLICY.md (see below) |

## Notes for each agent

**goose.** `CONTEXT_FILE_NAMES` replaces the default list, so keep `AGENTS.md` and `.goosehints` in it. goose looks for each name in `~/.config/goose/` and in your project folders. Source: the goose guide to hints files, "Custom Context Files".

**Aider.** You can also pass `--read POLICY.md` on the command line, or type `/read POLICY.md` in a chat. Aider marks the file read-only and caches it when prompt caching is on.

**OpenCode.** Files in `instructions` load after `AGENTS.md`. A relative path is searched from the working folder up to the project root, and a missing file is skipped, so a global setting does nothing in repos without a POLICY.md.

**Gemini CLI.** The setting is `context.fileName`. Listing names replaces the default, so keep `GEMINI.md` (and `AGENTS.md` if you use it).

**Continue and Cline.** Neither has a documented way to point a rule at another file, so the rule file holds a copy. Regenerate the copy when POLICY.md changes, for example in the same commit:

```bash
cp POLICY.md .clinerules/policy.md
```

Cline already reads `AGENTS.md`, so if you build the `codex` target, Cline sees the managed POLICY.md block there with no copy.

## When an agent reads POLICY.md on its own

If you maintain one of these agents, the [reading rules for tool builders](/docs/for-tool-builders) fit on one page. We have opened requests with goose, Aider, Cline and Continue.
