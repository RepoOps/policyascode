# RFC 0000: Title

- Status: draft
- Author: your GitHub handle
- Spec version it changes: 0.1
- Pull request: (link after you open it)

## Summary

One paragraph: what changes.

## Problem

What can people not do today, or what goes wrong? Give a real case.

## Proposal

Describe the change. Show a `POLICY.md` before and after:

````md
```rules
- id: example
  match:
    action: example.action
  effect: require_approval
  approvers: [group:example]
```
````

## How tools read it

What does a reader of `POLICY.md` have to do differently? Cover the CLI, each compiler
target, and tools that read the file themselves.

## Older files

What happens to a file written for the current version? What does a tool that does not
know this change do with a file that uses it?

## Enforced or advice

For each target, will the new part be enforced or advice?

## Other options

What else did you consider, and why not that?

## Open questions

What is still undecided?
