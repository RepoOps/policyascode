---
title: Threat model for scan
description: What policyascode scan protects, who might attack it or use it against you, what each defense is and which test holds it, and what it cannot stop.
order: 3
section: Trust
---

`policyascode scan` reads the most sensitive places on a developer machine. This page says what it
protects, what could go wrong, and what we did about each. It covers `scan` and `scan --write`. For
the other commands see [Trust](trust.md).

## What is at stake

| Asset | Why it matters |
|---|---|
| Secret values in environment variables, `.env` files, MCP configs and login files | A leak is a breach. |
| The inventory: which repos, services, logins and MCP servers a machine has | A map of what to attack, and of what an employer uses. |
| `POLICY.md` | It decides what every agent may do. A bad rule is a hole, and a hidden rule is a surprise. |
| The machine | `scan` runs with your rights, on files other people wrote. |

## Who it is defended against

- **A repo you did not write.** Its `.env`, `.mcp.json`, `.git/config`, `.gitignore`, workflows and
  folder names are chosen by someone else, and `scan` reads them.
- **An agent that has been told to run it.** Injected text can ask an agent to run `scan` and post the
  output.
- **A fake or compromised package.** `scan` is likely the first thing a new user runs.
- **Someone reading the output**, in a terminal, a CI log, a pasted issue or the saved inventory.
- **A reader of the open source code**, including a competitor.

## Threats and defenses

| # | Threat | Defense | Held by |
|---|---|---|---|
| 1 | A secret value reaches the screen, the JSON or the saved inventory. | Values are not stored in any structure `scan` builds. A value is read in memory for two checks only: whether a key starts with a live prefix (`sk_live_`), and whether an MCP config holds a secret in place of a variable reference. Output carries names, counts and the words live or test. | A test plants four secret values in the environment, a `.env`, an MCP config and login files, then fails if any appears in the text or JSON. |
| 2 | A repo makes `scan` run its code. | `scan` never starts a program, never runs git (it reads the git index itself), never loads a `policy.config` file, and parses JSON and text only. | A test fails the build if its source imports a network, process or `vm` module, calls `fetch`, `eval` or `spawn`, or uses a dynamic import. |
| 3 | `scan` sends data out. | It has no network code. `--write` writes `POLICY.md` and one file under your home folder, nothing else. | The same test. Telemetry is not built. |
| 4 | A repo points `scan` at another file. A `.env` that is a link to `~/.ssh/id_ed25519`, or a folder link out of the tree. | A `.env` that is a link is skipped. The folder walk does not follow links, skips dependency and build folders, stops at depth 3, 150 repos or 15 seconds, and reads no file over a size limit. | Tests for the link, and the limits in the code. |
| 5 | A name in a repo, config or login file carries terminal escape codes, to hide text or rewrite the screen. | Control and bidirectional characters in names become `?` in the text output. JSON escapes them. | A test with an escape sequence in an MCP server name. |
| 6 | A hostile name becomes a rule. An MCP server called `github\n- id: pwned` injected into `POLICY.md`. | A server name becomes a rule only when it is letters, digits, `_` and `-`. Every string in a written rule is quoted as JSON. The file is loaded and its tests run before it is written. | A test, and the load and test check in `--write`. |
| 7 | `--write` weakens a policy or breaks one. | It adds only `deny` and `require_approval` rules, plus one `auto_approve` on example env files. It refuses a file that is not a policyascode file, keeps your rules above its own, and writes nothing when the new file fails to load or any test fails. | Tests for the refusal and for a rule of yours that would hide one of ours. |
| 8 | The inventory file is read by someone else on the machine. | It is written under your home folder with mode 0600 in a folder with mode 0700, not in a repo, and not for `--repo-only`. | A test on Unix. |
| 9 | An agent reads the output and obeys text in it. | The output holds names, hosts and counts, never prose from a repo file. Its notes and fixes are fixed text. | Review. A repo named like an instruction is still possible; treat the output as data. |
| 10 | A fake or hijacked package. | The names are `policyascode` and `@policyascode/cli`. Each release is built in public CI with npm provenance, signed attestations and a software bill of materials. The package has no install script and no runtime dependency. | [Trust](trust.md#how-releases-are-built). A user can run `npm audit signatures`. |
| 11 | A false sense of safety: "scan wrote rules, so we are covered." | The output lists what it cannot see, the docs say the hook is not a sandbox, and `scan` marks tools that read POLICY.md only as advice. | [Onboarding with scan](guides/onboarding.md#what-scan-cannot-see). |

## What it cannot stop

- **A secret in a place it does not look.** A password manager, a note, a shell history.
- **A name that is itself a secret.** A variable called after a customer, or a private repo name. Names
  are shown, so run `scan` on your own machine, and read the output before you paste it anywhere.
- **A shell command the hook cannot read.** A binary copied or linked under another name, a script in a
  file, code built at run time. See [Trust](trust.md#enforced-and-advice).
- **An example env file that holds a real key.** `.env.example` is readable by agents on purpose, since
  they need it to set a project up. `scan` does not look inside example files.
- **A user who runs a fake package.** Check the name first.

## Rules for changing scan

A change to `scan` is a change to a security tool. Before it merges:

1. It adds no network call, no program start and no dynamic import. The test says so; do not edit the
   test to get past it.
2. It keeps the secret test passing and adds a case for any new place it reads.
3. A new family variable name appears only if the public docs already publish it. The test lists the
   allowed names, so a reader of the code learns nothing about who uses the family.
4. Anything that sends data off the machine, such as an upload to PromptReports, needs its own RFC and a
   security review first, an explicit flag, a printed list of the exact fields, and no value from any
   file.

## What is open and what is paid

`scan`, the rule catalog, the hook and the format are open source under Apache 2.0, and a competitor can
copy them. That is intended: the free CLI is how people find the family. What stays in the paid product
is what a file on a laptop cannot do: a named person approving a risky action, the signed record of each
decision, the gateway that holds each tool's credential and hands an agent a token for one call, the
30 day replay, and the coverage report across every seat. The open code names no hosted route that is
not in the public docs, and holds no key, endpoint or list that only customers have.
