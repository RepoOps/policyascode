// The site publishes an MCP server card for this server at
// https://policyascode.com/.well-known/mcp/server-card.json. Its source is
// site/src/agent/mcp-server-card.json. This test fails when the card and the server drift.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPolicyServer } from '../src/mcp/server.js';
import { FIXTURES } from './helpers.js';

const card = JSON.parse(readFileSync(join(import.meta.dirname, '../../../site/src/agent/mcp-server-card.json'), 'utf8'));

describe('MCP server card on the site', () => {
  it('lists the same tools, resources and capabilities as the server', async () => {
    const server = createPolicyServer({ cwd: join(FIXTURES, 'golden-repo'), version: 'test' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(b);
    try {
      expect(card.serverInfo.name).toBe(client.getServerVersion()?.name);
      expect(card.capabilities).toEqual(client.getServerCapabilities());
      expect(card.tools).toEqual((await client.listTools()).tools);
      expect(card.resources).toEqual((await client.listResources()).resources);
    } finally {
      await client.close();
    }
  });

  it('runs the published package with the mcp command', () => {
    const wrapper = JSON.parse(readFileSync(join(import.meta.dirname, '../../policyascode/package.json'), 'utf8'));
    expect(card.packages[0].identifier).toBe(wrapper.name);
    expect(card.transport.args).toEqual(['-y', wrapper.name, 'mcp']);
  });
});
