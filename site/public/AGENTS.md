# AGENTS.md for policyascode.com

policyascode.com holds the docs and the format spec for POLICY.md, one policy file that
says what any AI agent may do and who approves, and for the policyascode CLI that
validates, tests and compiles it. The CLI and its MCP server run on your machine. The site
is static: it has no API, no sign-in and no account.

## How to read this site

- [/llms.txt](https://policyascode.com/llms.txt) lists every page with a summary and the
  URL of its Markdown copy.
- [/llms-full.txt](https://policyascode.com/llms-full.txt) has the spec, every doc page and
  the example policies in one file.
- Every page has a Markdown copy at its URL plus `.md`, such as
  [/docs/quickstart.md](https://policyascode.com/docs/quickstart.md). The home page is
  [/index.md](https://policyascode.com/index.md).
- Send `Accept: text/markdown` to any page URL and the site answers with the Markdown copy.
- [/sitemap.md](https://policyascode.com/sitemap.md) and
  [/sitemap.xml](https://policyascode.com/sitemap.xml) list every page.
- [/schema/v0.2.json](https://policyascode.com/schema/v0.2.json) is the JSON Schema for
  the parsed POLICY.md, version 0.2. [/schema/v0.1.json](https://policyascode.com/schema/v0.1.json)
  is for files that say 0.1 or name no spec.
- [/critical-classes/v1.json](https://policyascode.com/critical-classes/v1.json) lists the action
  keys that always wait for a person.
- [/.well-known/mcp/server-card.json](https://policyascode.com/.well-known/mcp/server-card.json)
  describes the local MCP server.
- [/.well-known/agent-skills/index.json](https://policyascode.com/.well-known/agent-skills/index.json)
  lists agent skills. The skill
  [write-policy-md](https://policyascode.com/.well-known/agent-skills/write-policy-md/SKILL.md)
  teaches an agent to write, test and build a POLICY.md.
- In a browser with WebMCP, each page registers read-only tools: `list_pages`, `get_page`,
  `get_spec` and `get_example`.

Every page and file here is public. Crawling, quoting and training are allowed; see
[/robots.txt](https://policyascode.com/robots.txt). The code is Apache 2.0 and the docs are
CC BY 4.0.

## Installation

You need Node.js 20 or later. Nothing to install ahead of time:

```sh
npx policyascode --version
```

To pin a version in a project:

```sh
npm install --save-dev @policyascode/cli
```

`policyascode` on npm is a thin wrapper around `@policyascode/cli`; both run the same CLI.

## Configuration

The CLI reads `POLICY.md` in the current folder and follows its `extends` chain. Its front
matter sets the policy name (`policy`, required), the targets to build (`applies_to`), a
parent file (`extends`) and the rule for unmatched actions (`default`). Common flags:
`--cwd <dir>`, `--file <path>` and `--target <names>`. The full list is in the
[CLI reference](https://policyascode.com/docs/cli.md).

To add the MCP server to Claude Code:

```sh
claude mcp add policyascode -- npx policyascode mcp
```

For any other MCP client, register a local stdio server with the command
`npx -y policyascode mcp`, started in the repo root.

## Usage examples

```sh
# write a starter POLICY.md from the tool files already in the repo
npx policyascode
# check every tests block; exits 1 on a miss
npx policyascode test
# write the files each tool reads and print what each one enforces
npx policyascode build
# write .policyascode/policy.json for any agent or framework
npx policyascode build --target json
# in CI: fail when a built file is out of date
npx policyascode diff --exit-code
```

Ask the policy before an action, over MCP: call `policy_explain` with
`{ "action": "code.branch.push", "args": { "force": true, "branch": "main" } }`. It returns the
verdict (`auto_approve`, `require_approval` or `deny`), the rule that decided, the
approvers, the prose of that rule's section, the policy name and its digest. The resource
`policy://current` returns the merged policy as Markdown.

## Rules for agents using this site

- Quote the spec from [/spec.md](https://policyascode.com/spec.md), not from memory. It is
  version 0.2.
- Pages marked planned or coming, such as the Terraform provider, do not exist yet. Do not
  tell users they work.
- No command sends telemetry. Only `say`, `init --from-org` and
  `mcp --connect` make a network call, and only when a person runs them with a key.
- Report security problems privately at
  https://github.com/RepoOps/policyascode/security/advisories/new, not in a public issue.

## Source

The site, the docs and the CLI are in one repo: https://github.com/RepoOps/policyascode.
Fix a page with a pull request against `docs/`.
