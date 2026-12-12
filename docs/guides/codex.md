---
title: Codex
description: What the codex target writes into AGENTS.md, how to get it to every machine, and what is advice.
order: 2
section: Guides
---

## What gets written

```sh
npx policyascode build --target codex
```

The `codex` target writes a managed block into `AGENTS.md`, between
`<!-- policyascode:begin -->` and `<!-- policyascode:end -->`. The block holds your policy's
prose and a summary of its rules. Text outside the block is never touched, so `AGENTS.md`
keeps saying how to work in the repo, and the block adds what the agent may do and who
approves.

Other agents that read `AGENTS.md` see the same block.

## What Codex enforces

Nothing yet. Every rule reaches Codex as text in `AGENTS.md`. That is advice: the
model reads it and should follow it, and no setting stops it if it does not.

`build` prints the advice list for the `codex` target. If a rule must hold, do one of
these:

- Run the action through a system that enforces approvals, such as PromptReports.
- Have your own wrapper check the action with the [json target or the MCP
  server](../for-tool-builders.md) before it runs.

Codex now runs `PreToolUse` hooks for shell commands, `apply_patch` and MCP tools, and a hook
can deny a call. A later version of the `codex` target will use them the way the
`claude-code` target does. See [Compilers](../compilers.md#next-codex-and-cursor-hooks).

## Getting it to every machine

Commit `POLICY.md` and `AGENTS.md`. Codex reads `AGENTS.md` from the repo, so everyone who
pulls gets the same policy.

```sh
git add POLICY.md AGENTS.md
git commit -m "Update agent policy"
```

## Org-wide settings

For settings that apply across an organization, and for Codex's own approval and sandbox
settings, see OpenAI's Codex documentation. policyascode does not write them yet.
