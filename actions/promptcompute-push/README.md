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
| `policy-md` | no | `all` | The `POLICY.md` files your agents' PolicyasCode hooks read. Their digests go with the version, so PromptCompute ties a refusal a hook reports to the version it came from. `all` finds every `POLICY.md` in the checkout, outside `node_modules` and `.git`, and leaves out one with an error with a warning. `none` sends none. Anything else is a list of paths, one per line, and an error in one of those stops the push. Needs CLI 0.10.0. |
| `validate-only` | no | `false` | `true` checks the file against your action types and publishes nothing. Use it on pull requests. |
| `cli-version` | no | `0.10.0` | The `promptcompute` CLI version from npm. It is pinned, so a new CLI release reaches your workflow only when you raise this. |

`push` validates first and publishes nothing when a check fails. Problems print as `file:line:column code message`, so the pull request shows each one on its line. Pin the action to a commit SHA instead of `@main` if your organization requires it.
