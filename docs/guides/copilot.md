---
title: GitHub Copilot
description: What the copilot target writes to .github/copilot-instructions.md, how to get it to every machine, and what is advice.
order: 4
section: Guides
---

## What gets written

```sh
npx policyascode build --target copilot
```

The `copilot` target writes a managed block into `.github/copilot-instructions.md`, between
`<!-- policyascode:begin -->` and `<!-- policyascode:end -->`. The block holds your policy's
prose and a summary of its rules. Text outside the block is never touched.

## What Copilot enforces

In v0.1, nothing. Every rule reaches Copilot as text. That is advice: the model reads it,
and no setting stops an action if the model does not follow it.

`build` prints the advice list for the `copilot` target. For a rule that must hold, use
branch protection and required reviews on GitHub for the actions they cover, or check the
action with the [json target or the MCP server](../for-tool-builders.md).

## Getting it to every machine

Commit `POLICY.md` and `.github/copilot-instructions.md`. Copilot reads the file from the
repo, so everyone who works in it gets the same instructions.

```sh
git add POLICY.md .github/copilot-instructions.md
git commit -m "Update agent policy"
```

## Org-wide settings

For instructions and policies that apply across an organization, see GitHub's Copilot
documentation. v0.1 does not write them.
