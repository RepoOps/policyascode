# promptcompute policies push

A GitHub Action that checks an approval policy file and publishes it to PromptCompute as a new version, with the commit SHA as the version note. It runs the `promptcompute` CLI from npm (`policies validate` on a pull request, `policies push` on merge). PromptCompute is the hosted approvals service in the PromptReports seat; the action itself is Apache 2.0, like the rest of this repository.

The file is PromptCompute's approval YAML, one file per environment. Its grammar is in the PromptCompute docs under "Policies as code".

```yaml
name: Policies
on:
  pull_request:
    paths: ["policies/**"]
  push:
    branches: [main]
    paths: ["policies/**"]

jobs:
  production:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: RepoOps/policyascode/actions/promptcompute-push@main
        with:
          file: policies/production.yaml
          api-key: ${{ secrets.PROMPTCOMPUTE_PRODUCTION_KEY }}
          validate-only: ${{ github.event_name == 'pull_request' }}
```

| Input | Required | Default | What it does |
|---|---|---|---|
| `file` | yes | | The policy file for the API key's environment, such as `policies/production.yaml`. |
| `api-key` | yes | | A PromptCompute API key with `policies:write`. Keep it in a repository secret. |
| `api-url` | no | `https://api.promptcompute.ai` | The API base URL. |
| `note` | no | the commit SHA | The version note. |
| `validate-only` | no | `false` | `true` checks the file against your action types and publishes nothing. Use it on pull requests. |
| `cli-version` | no | `0.10.0` | The `promptcompute` CLI version from npm. It is pinned, so a new CLI release reaches your workflow only when you raise this. |

`push` validates first and publishes nothing when a check fails. Problems print as `file:line:column code message`, so the pull request shows each one on its line. Pin the action to a commit SHA instead of `@main` if your organization requires it.

## When a person has to publish

An API key publishes only changes that make the policy stricter. For any other change, and for a first production policy that approves anything on its own:

- On a pull request (`validate-only: true`) the check passes, with a warning on the file that says a person has to publish it and links to the page.
- On the push after the merge the step fails with exit code 3 and the same text. Open the link, paste the merged file, press Publish, then run the job again. A file that matches the live policy passes.

This needs `cli-version` 0.10.0 or later. An older version prints the message and fails with code 1 in both cases.
