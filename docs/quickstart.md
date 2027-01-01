---
title: Quickstart
description: Write a POLICY.md, compile it for your agents and test it, in about two minutes.
order: 1
section: Get started
---

You need Node.js 20 or later. Run these commands in the root of a repo.

## 1. Create POLICY.md

```sh
npx policyascode
```

If your setup cannot find the `policyascode` package, run `npx @policyascode/cli` instead;
it is the same CLI.

With no command, `policyascode` runs `init`. It looks for the files your tools already
read (`CLAUDE.md`, `.claude/`, `AGENTS.md`, `.cursor/`, `.github/copilot-instructions.md`)
and writes a starter `POLICY.md` that keeps their existing prose and adds two starter rules
with tests. If a `POLICY.md` already exists, `init` leaves it alone.

`init` writes `spec: "0.1"`. The [spec](spec.md) describes 0.2, the newer version, and lists
[what changed](spec.md#what-changed-in-02). Both work, and everything on this page is the same in
each.

Starting on a new machine? Run `npx policyascode scan` first. It finds the AI tools, MCP servers,
repos, logins and environment variable names on the machine, lists what is unguarded, and
`scan --write` adds rules with tests for the risky actions it found. See
[Onboarding with scan](guides/onboarding.md).

## 2. Read it and add a rule

Open `POLICY.md`. Prose is guidance. A fenced `rules` block holds rules a program can
check. Add one under any heading:

````md
## Git

Never force push to main.

```rules
- id: no-force-push-main
  match:
    action: code.branch.push
    when: "args.force && args.branch == 'main'"
  effect: deny
```
````

## 3. Add a test

Add a `tests` block that says what should happen:

````md
```tests
- action: code.branch.push
  args: { force: true, branch: "main" }
  expect: deny
```
````

## 4. Test

```sh
npx policyascode test
```

`test` checks every case against the policy and exits with code 1 if any case gets a
different result. Put it in CI; see the [GitHub Actions guide](guides/github-actions.md).

## 5. Build

```sh
npx policyascode build
```

`build` validates the file, then writes the files your tools read, such as a managed block
in `CLAUDE.md` and `AGENTS.md`, the file `.cursor/rules/policy.mdc`, and a hook entry in
`.claude/settings.json`. [The CLI reference](cli.md#build) says which targets it
picks. It prints a
table of which rules each tool enforces and which it only sees as advice. For Claude Code,
the hook checks the force push rule above on each `git push` it finds in a command and blocks
`git push --force origin main`; the other tools get it as advice text. If `build` prints a
note that the hook runs through npx, install policyascode in the repo as it says, so each
tool call does not wait for npx.

Commit `POLICY.md` and the built files. Each tool reads its file from the repo on every
machine that checks it out.

## The guided setup

This is in the next release, not in 0.9.0.

Run `npx policyascode` in a repository with no `POLICY.md`. It asks before it writes anything and
walks eleven steps: look, rules, level, roles, plan, value, workers, factory record, costs, page and
next. The plan step asks which sources may be read and six questions about what you are building.
The page step writes `openspec/master-plan.html` and offers to open it. The last step lists what to do
next and asks, each time with no as the default, about the [background service](cli.md#service), the
session claim hooks and a daily update check. Quit with `q` and run it again to go on where you
stopped.

To see a finished example first, run `npx policyascode example`.

Measured: `policyascode setup --yes`, which takes every default, took 14 seconds on a new repository
with one file, on a busy Windows 11 machine. A run where a person answers takes longer, and we have
not timed one.

## Releases

The released version is 0.9.0, and the steps on this page work with it. The
[changelog](https://github.com/RepoOps/policyascode/blob/main/CHANGELOG.md) says what each
release changed.

Merged and not on npm yet, so these are in the next release:

- a guided setup with a design interview;
- a master plan page built from your own sources;
- workers with machine load limits, and model routing;
- Factory Droid support, described in the [Droid guide](guides/droid.md).

For the rest of the PromptReports family, including what is coming, see
[promptreports.ai/docs](https://promptreports.ai/docs/). We sell to businesses located in the United States. Your staff can work from anywhere.

## Next

- [Concepts](concepts.md): what is enforced and what is advice.
- [The POLICY.md spec](spec.md): every field.
- [Examples](../examples/): a solo developer, a startup, a platform team, a regulated team
  and a support agent.
- [Run your policy on PromptCompute](https://promptcompute.ai/signup?from=policyascode): a named
  person approves risky agent actions, and every decision goes into a signed record.
