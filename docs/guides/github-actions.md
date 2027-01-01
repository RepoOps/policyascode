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

A pull request can hold code, and two kinds would run inside the CLI if you let it:

- A `policy.config.ts` (or `.mts`, `.js`, `.mjs`). With `--file POLICY.md` the CLI reads
  `POLICY.md` as Markdown and never loads a config. `--no-config` does the same and fails when
  there is no `POLICY.md`.
- A compiler target package. `applies_to` can name a `policyascode-target-<name>` package, and
  a pull request can commit one in `node_modules`. With `--no-target-packages`, `build` and
  `diff` fail on such a name and load nothing.

`npx` can also pick up a `policyascode` a pull request committed in `node_modules`. So the
workflow below installs a pinned version in the runner's temp folder, outside the checkout, and
runs that copy.

If you write the policy as code, run `policyascode build --file policy.config.ts` on your own
machine and commit the `POLICY.md` it writes; CI then checks that `POLICY.md`.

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

      - name: Install policyascode outside the checkout
        working-directory: ${{ runner.temp }}
        run: |
          npm install --prefix "$RUNNER_TEMP/pac" --ignore-scripts --no-audit --no-fund policyascode@0.10.0
          echo "POLICYASCODE=$RUNNER_TEMP/pac/node_modules/policyascode/dist/cli.js" >> "$GITHUB_ENV"

      - name: Validate POLICY.md
        run: node "$POLICYASCODE" validate --file POLICY.md

      - name: Run policy tests
        run: node "$POLICYASCODE" test --file POLICY.md

      - name: Check built files are current
        run: |
          node "$POLICYASCODE" build --file POLICY.md --no-target-packages
          git diff --exit-code
```

The last step rebuilds the target files and fails if that changed anything. The diff in the
log shows what is out of date. Run `npx policyascode build` and commit the result to fix it.

If you use a target package you trust, build with it in a job that runs only after merge.

A pull request can also change the workflow file itself, and GitHub then runs the changed one.
Keep the job at `contents: read`, give it no secrets, and do not use `pull_request_target` for
it.

## Folder files

In a repo with folder files, run `test` once per `POLICY.md`:

```yaml
      - name: Run policy tests in every folder
        run: |
          for f in $(git ls-files '*POLICY.md'); do
            node "$POLICYASCODE" test --cwd "$(dirname "$f")" --file POLICY.md
          done
```

See [Monorepos](monorepos.md).

## The commands here make no network calls

`validate`, `test`, `build` and `diff` send nothing anywhere; npm fetches the package in the
install step.
