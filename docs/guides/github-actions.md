---
title: GitHub Actions
description: Run policyascode test in CI, and fail the build when the committed target files no longer match POLICY.md.
order: 5
section: Guides
---

Two checks belong in CI:

1. `policyascode test`, so a policy change that breaks an expectation fails the pull
   request.
2. A check that the committed target files (`CLAUDE.md`, `AGENTS.md` and the rest) match
   `POLICY.md`, so nobody edits a managed block by hand or forgets to run `build`.

Pass `--file POLICY.md` to every command in CI. A `policy.config.ts` (or `.mts`, `.js`,
`.mjs`) is code, and loading it runs it with the job's permissions. With `--file POLICY.md`
the CLI reads `POLICY.md` as Markdown and never loads a config, so a pull request that adds
a `policy.config.mjs` cannot run code in your CI. `--no-config` does the same and fails when
there is no `POLICY.md`. If you write the policy as code, run
`policyascode build --file policy.config.ts` on your own machine and commit the `POLICY.md`
it writes; CI then checks that `POLICY.md`.

## Workflow

Save this as `.github/workflows/policy.yml`:

```yaml
name: policy

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  policy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Validate POLICY.md
        run: npx --yes policyascode validate --file POLICY.md

      - name: Run policy tests
        run: npx --yes policyascode test --file POLICY.md

      - name: Check built files are current
        run: |
          npx --yes policyascode build --file POLICY.md
          git diff --exit-code
```

The last step rebuilds the target files and fails if that changed anything. The diff in the
log shows what is out of date. Run `npx policyascode build` and commit the result to fix it.

To pin the CLI version, add `@policyascode/cli` to `devDependencies`, run `npm ci`, and
call `npx policyascode` without `--yes`.

## Folder files

In a repo with folder files, run `test` once per `POLICY.md`:

```yaml
      - name: Run policy tests in every folder
        run: |
          for f in $(git ls-files '*POLICY.md'); do
            npx --yes policyascode test --cwd "$(dirname "$f")" --file POLICY.md
          done
```

See [Monorepos](monorepos.md).

## The commands here make no network calls

`validate`, `test`, `build` and `diff` send nothing anywhere; `npx` fetches the package from npm. The job
above needs only `contents: read`.
