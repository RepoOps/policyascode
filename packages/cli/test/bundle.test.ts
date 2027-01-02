import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Run after the build (npm test builds first). scripts/bundle.mjs writes bundle.meta.json, the
// esbuild metafile: which source files went into which file in dist.
const ROOT = join(import.meta.dirname, '..');

/**
 * Code that can reach the network: the fetch global (not a .fetch property, a fetch: key or the
 * word in a string), the node network modules, and the browser network classes.
 */
const NETWORK = /(?<![\w$.])fetch(?=[(),;}\]])|globalThis\.fetch|node:(?:https?|http2|net|tls|dgram)\b|(?:from|require\()\s*["'](?:https?|http2|net|tls|dgram|undici)["']|XMLHttpRequest|WebSocket|EventSource\(/g;

/** The only source files allowed in an output file that reaches the network. */
const ALLOWED = [
  /^src\/say\//,
  /^src\/commands\/say\.ts$/,
  /^src\/connect\//,
  /^src\/commands\/init-org\.ts$/,
  /^src\/update\//,
  /^src\/commands\/update\.ts$/,
  // plan layout --serve only listens, on 127.0.0.1; it makes no request out. The page it serves calls its own address with fetch.
  /^src\/plan\/page\/editor(-page)?\.ts$/,
  // sources: the website reader requests only the pages of a website the person turned on, and refuses private addresses. Loaded on its own.
  /^src\/sources\/web-real\.ts$/,
  // plan build: the error tracker connector reads Sentry with fetch, only when the factory section lists `errors`. It is loaded on its own.
  /^src\/plan\/build\/connectors\/errors\.ts$/,
  // work warp: sends a task the person named to their own Warp factory, with their key, and reads its runs. Only app.warp.dev. Loaded on its own.
  /^src\/(work\/warp|commands\/work-warp)\.ts$/,
  // work handoffs: claims one task of a PromptReports workflow and reports its result, only after a person turned it on. Loaded on its own.
  /^src\/(work\/hand-offs|commands\/work-handoffs)\.ts$/,
  /node_modules\/@modelcontextprotocol\/sdk\/dist\/esm\/(client\/|shared\/|experimental\/tasks\/client\.js$)/,
  /node_modules\/(eventsource-parser|pkce-challenge|content-type)\//,
  /node_modules\/@modelcontextprotocol\/sdk\/dist\/esm\/server\/auth\/errors\.js$/,
];

interface Meta {
  outputs: Record<string, { inputs: Record<string, unknown> }>;
}

describe('the bundle', () => {
  const meta = JSON.parse(readFileSync(join(ROOT, 'bundle.meta.json'), 'utf8')) as Meta;
  const files = Object.entries(meta.outputs)
    .filter(([out]) => out.endsWith('.js'))
    .map(([out, v]) => {
      const text = readFileSync(join(ROOT, out), 'utf8');
      return { out, inputs: Object.keys(v.inputs).map((i) => i.replace(/\\/g, '/')), hits: [...new Set(text.match(NETWORK) ?? [])] };
    });

  it('has the files the check looks at', () => {
    const names = files.map((f) => f.out);
    expect(names).toContain('dist/cli.js');
    expect(names).toContain('dist/index.js');
    expect(names.some((n) => n.startsWith('dist/chunks/'))).toBe(true);
  });

  it('reaches the network only from say, update --check and the connect code', () => {
    const wrong = files
      .filter((f) => f.hits.length)
      .map((f) => ({ out: f.out, hits: f.hits, others: f.inputs.filter((i) => !ALLOWED.some((a) => a.test(i))) }))
      .filter((f) => f.others.length || f.out === 'dist/cli.js' || f.out === 'dist/index.js' || !f.out.startsWith('dist/chunks/'));
    expect(wrong).toEqual([]);
  });

  it('finds the network calls that are there, so the check is not empty', () => {
    // say and init --from-org call fetch through the connect guards.
    const guard = files.find((f) => f.inputs.includes('src/connect/safe.ts'));
    const mcp = files.find((f) => f.inputs.some((i) => i.endsWith('@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js')));
    expect(guard?.hits).toContain('fetch');
    expect(mcp?.hits).toContain('fetch');
  });
});
