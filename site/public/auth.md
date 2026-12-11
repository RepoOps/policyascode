# auth.md for policyascode.com

Nothing on policyascode.com needs authentication. Every page, its Markdown copy, llms.txt,
the JSON Schema and the files under `/.well-known/` are public and served to anyone with a
plain GET. The site has no API, no sign-in, no accounts and no API keys, so there is
nothing for an agent to register for.

The policyascode CLI and its MCP server run on your own machine with no account:

- `npx policyascode` and its commands read local files and make no network calls.
- `npx -y policyascode mcp` serves the tool `policy_explain` and the resource
  `policy://current` over stdio to the MCP client that started it. It has no HTTP endpoint,
  so it needs no OAuth and no token.

This is why the site publishes no OAuth or OpenID metadata.

More for agents: [/AGENTS.md](https://policyascode.com/AGENTS.md) and
[/llms.txt](https://policyascode.com/llms.txt).
