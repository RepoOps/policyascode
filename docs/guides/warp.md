---
title: Warp
description: Check POLICY.md inside a Warp factory run, start a factory definition from your policy, and send a plan task to a factory and record its cost.
order: 10
section: Guides
---

PolicyasCode adds three things to a [Warp factory](https://docs.warp.dev/factories/): your rules
checked before a tool call, a factory definition started from `POLICY.md`, and the result and cost
of a run in your own factory record. It does not replace the factory. Your plan stays in Markdown
and Warp runs the work.

**None of this has been run in Warp yet.** It is built from Warp's documentation and the
[Open Factory Spec](https://github.com/warpdotdev/open-factory-spec), read on 2027-01-02, and tested
with stand-in events and answers. It needs a version of PolicyasCode after 0.10.0.

## Check the rules in a factory run

```sh
npx policyascode build --target warp
```

| File | What it holds |
|---|---|
| `.policyascode/warp/hooks.json` | `beforeShellExecution`, `beforeMCPExecution` and `preToolUse` entries that run `policyascode hook warp`, in the [Cursor hook format a factory reads](https://docs.warp.dev/factories/agent-hooks/) |
| `.policyascode/warp/rules.md` | The lines for `factory.yaml`, and the rules as text |

Commit the folder, then add the lines from `rules.md` at the top level of `factory.yaml`:

```yaml
hooks:
  - format: cursor
    repository:
      owner: YOUR_ORGANIZATION
      name: YOUR_REPOSITORY
    path: .policyascode/warp
    strict: true
    onAsk: deny
```

Keep `strict: true`. Warp documents that a strict source denies the call when the hook crashes, times
out or prints nothing, and that without it the call goes through. Do not point a factory at
`.cursor/hooks.json`: `hook cursor` prints nothing when no rule stops a call, so a strict source
would deny every call.

### What it answers

| Policy | Answer |
|---|---|
| A `deny` rule matches | `deny`, with the rule and the reason |
| A `require_approval` rule matches | `deny`, naming the approvers. Nobody can answer inside a run |
| No rule stops the call | `allow`. Warp documents that a hook's `allow` does not pass its own permissions or denylists |
| The event or the policy cannot be read | `deny` |

### What it cannot see

- The Warp app on your machine runs no hooks. There, every rule is advice.
- Warp's web tools, subagent calls and other tools with no POLICY.md action are not checked.
- Warp names an MCP server by an id. The call is checked against every server your rules name, and the
  strictest answer wins, so a rule for `send_message` on one server also stops a tool of that name on another.
- Every worker needs the Warp Agent harness. Warp does not run these hooks for another harness.
- The runner needs Node 20 or later and the npm registry, because the hook runs through `npx`. Set
  another command with `--hook-command warp=<command>`.
- Shell commands are read best effort, as for [every hook](../compilers.md#enforced-and-advice).

## Start a factory definition

```sh
npx policyascode build --target ofs
```

It needs a git remote called `origin`, for the owner and name of the repository.

| Folder | Form |
|---|---|
| `.policyascode/ofs/` | Open Factory Spec 0.2.0 |
| `.policyascode/ofs-warp/` | The same factory as Warp's service takes it: `schemaVersion: v1alpha1`, with roles and code hosts in capital letters |

Each holds a `factory.yaml` and two workers, a foreman and a builder. The blueprint takes one plan
task, builds it and reports. When a rule needs approval, the build stage has a gate that stops for a
person. Copy the folder to the root of your factory definition and change it there: `build` never
writes over a `factory.yaml` of yours.

`POLICY.md` and the plan stay the source. The models, roles and work sections have no place in the
spec, so they are left out.

## Read a factory you have

`policyascode plan build` reads `factory.yaml`, `factory/factory.yaml` or `.warp/factory.yaml` and
proposes a plan task for each thing it lacks: a worker or a prompt file the blueprint names and that
is not there, no gate for a person, no hook source, or one that is not strict. It changes nothing in
the file.

## Send a task, record the result

```sh
policyascode work warp send --task "wp-1 1.1" --factory <uid>        # shows the text, sends nothing
policyascode work warp send --task "wp-1 1.1" --factory <uid> --go
policyascode work warp sync                                          # result and cost into the record
```

`--go` needs your own Warp API key in `WARP_API_KEY`. It goes to `app.warp.dev` only, and is never
stored or printed. The run is charged to your Warp account. Set a spending limit in Warp: the time
limit in the prompt is an instruction, not a stop.

`send` takes one Agent task that [`work`](../cli.md#work) would take, and checks that the factory
holds the repository. The task's text leaves your machine, so read the dry run first. A task marked
`(private)` is refused. A request is never sent twice. When Warp's answer is lost, the task stays claimed and
the message says to look in Warp.

`sync` writes one line for each ended run to `openspec/factory/runs.jsonl`: the state, the pull
request, the model, and the dollars Warp reports for the run and the runs it started. If a run
reports no dollars, the cost is marked as an estimate. A run with an open pull request is read again
on the next `sync`, so the record learns that it merged.
