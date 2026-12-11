# policyascode

**One POLICY.md for every AI agent.**

`AGENTS.md` and `CLAUDE.md` say how an agent should work; `POLICY.md` says what it may and
may not do, and who approves. policyascode compiles `POLICY.md` into those files and the
others your agents read, and `policyascode test` proves the rules do what you meant.

```sh
npx policyascode
```

That writes a starter `POLICY.md`. Then `npx policyascode test` and
`npx policyascode build`.

## A short POLICY.md

````md
---
policy: my-team
default:
  effect: require_approval
  approvers: [group:eng]
---

# Team policy

Never force push to main. Production deploys need two people.

```rules
- id: no-force-push-main
  match:
    action: git.push
    when: "args.force && args.branch == 'main'"
  effect: deny
- id: deploy-production
  match:
    action: code.deploy.*
    when: "args.environment == 'production'"
  effect: require_approval
  approvers: [group:release]
  required_approvals: 2
```

```tests
- action: git.push
  args: { force: true, branch: "main" }
  expect: deny
```
````

## Docs

- [Why one policy file](docs/why.md)
- [Quickstart](docs/quickstart.md)
- [Concepts](docs/concepts.md): what is enforced and what is advice
- [POLICY.md spec v0.1](docs/spec.md)
- [CLI reference](docs/cli.md)
- [Compilers](docs/compilers.md)
- [For tool builders](docs/for-tool-builders.md)
- Guides: [Claude Code](docs/guides/claude-code.md), [Codex](docs/guides/codex.md),
  [Cursor](docs/guides/cursor.md), [Copilot](docs/guides/copilot.md),
  [GitHub Actions](docs/guides/github-actions.md), [Monorepos](docs/guides/monorepos.md)
- [Trust](docs/trust.md): what the CLI reads and sends (nothing), and how releases are built
- [Examples](examples/): solo, startup team, platform team, regulated team, support agent

## License

See [Licenses](docs/trust.md#licenses) for the code and docs licenses.

Made by [PromptReports](https://promptreports.ai).
