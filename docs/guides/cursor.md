---
title: Cursor
description: What the cursor target writes to .cursor/rules/policy.mdc, how to get it to every machine, and what is advice.
order: 3
section: Guides
---

## What gets written

```sh
npx policyascode build --target cursor
```

The `cursor` target writes `.cursor/rules/policy.mdc`, a project rule with
`alwaysApply: true` in its front matter. The file holds your policy's prose and a summary
of its rules.

policyascode owns this whole file and rewrites it on every build. Keep your own Cursor
rules in other files in `.cursor/rules/`.

## What Cursor enforces

Nothing yet. Every rule reaches Cursor as text in the rule file. That is advice: the
model reads it, and no setting stops an action if the model does not follow it.

`build` prints the advice list for the `cursor` target. For a rule that must hold, run the
action through a system that enforces approvals, or check it with the
[json target or the MCP server](../for-tool-builders.md).

Cursor now runs hooks such as `beforeShellExecution`, `beforeMCPExecution` and
`beforeReadFile`, which can allow, deny or ask. A later version of the `cursor` target will
use them. See [Compilers](../compilers.md#next-codex-and-cursor-hooks).

## Getting it to every machine

Commit `POLICY.md` and `.cursor/rules/policy.mdc`. Cursor reads project rules from the
repo, so everyone who pulls gets them.

```sh
git add POLICY.md .cursor/rules/policy.mdc
git commit -m "Update agent policy"
```

## Org-wide settings

For rules that apply across a team or organization, see Cursor's documentation. v0.1 does
not write them.
