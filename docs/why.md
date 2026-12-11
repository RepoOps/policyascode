---
title: Why one policy file
description: Every agent vendor has its own rules format. POLICY.md is one file that says what any agent may do, and who approves the rest.
order: 0
section: Get started
---

## The problem

A team today runs more than one kind of AI agent. Coding assistants work in the editor and
the terminal. A support agent answers tickets. A sales agent drafts outreach. An ops agent
watches dashboards and restarts things.

Each vendor has its own place for rules, its own format, and its own idea of which rule wins
when an org rule and a project rule disagree. So the rule "never force push to main" gets
written four times, in four formats, and drifts. The rule "refunds over $100 need a
person" lives in a prompt where nobody can test it. When an auditor asks what your agents
are allowed to do, the honest answer is a tour of config files.

## The idea

Keep one file, `POLICY.md`, in the repo. It says what an agent may do on its own, what
needs a person, who that person is, and what is never allowed. It sits next to the files
you already have:

- `AGENTS.md` and `CLAUDE.md` say how to work: the build command, the code style, where
  things live.
- `POLICY.md` says what an agent may and may not do, and who approves.

You do not choose between them. The policyascode compilers write a summary of `POLICY.md`
into `AGENTS.md`, `CLAUDE.md` and the other files each tool reads, inside a marked block
that leaves the rest of the file alone. Where a tool can block an action, the compiler also
writes the setting that blocks it.

The same file works for agents that never touch code. The
[support agent example](../examples/support-agent/POLICY.md) covers refunds, emails and
account changes.

`POLICY.md` is plain Markdown. The prose is guidance for the agent and for people. The
`rules` blocks are short YAML that a program can check. The `tests` blocks prove the rules
do what the prose says, and `policyascode test` runs them in CI. One rule order applies
everywhere: within a file the first matching rule counts, across files the strictest
answer wins, and a folder file can only make the org file stricter.

## POLICY.md and AI_POLICY.md

Many projects now keep an `AI_POLICY.md` that says whether they accept contributions made with
AI. That file is for contributors. POLICY.md is for the agents working in the repo: what they may
do, who approves the rest, and tests that check the rules. A repo can have both.

## An open format

The format is open. The [spec](spec.md) is CC BY 4.0, the CLI is Apache 2.0, and you need
neither to read a `POLICY.md`.

If you build an agent, a framework or a developer tool, we invite you to read `POLICY.md`
yourself. [For tool builders](for-tool-builders.md) gives the reading order in six steps,
and two shortcuts: a JSON file the CLI writes, and a local MCP server that answers "may I do
this?". Changes to the format go through an RFC in the open, and we would like your tool's
needs in those RFCs.
