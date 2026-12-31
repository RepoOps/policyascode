import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { readFactory } from './factory.js';
import { guardLayout } from './guard.js';
import { LAYOUT_PATH, layoutText, parseLayout, readLayout } from './layout.js';
import { diffText } from './layoutops.js';
import { REGISTRY } from './registry.js';
import { readSettings } from './source.js';
import { editorPage } from './editor-page.js';
import type { Layout } from './types.js';

// The layout editor behind `plan layout --serve`. A file opened from disk cannot write itself, so the editor runs from the
// command: a small page on this machine only. It binds to 127.0.0.1, makes no request out, answers only a request that
// carries this run's token and names this address, and writes one file, the layout file.

const MAX_BODY = 1024 * 1024;

export interface Editor {
  /** The address to open, with the token in it. */
  url: string;
  host: string;
  port: number;
  token: string;
  close(): Promise<void>;
}

export interface EditorOptions {
  root: string;
  /** 0 picks a free port. */
  port?: number;
}

const send = (res: ServerResponse, code: number, type: string, body: string): void => {
  res.writeHead(code, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'" });
  res.end(body);
};
const json = (res: ServerResponse, code: number, v: unknown): void => send(res, code, 'application/json', JSON.stringify(v));

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { parts.length = 0; resolve(null); return; }
      parts.push(c);
    });
    req.on('end', () => resolve(size > MAX_BODY ? null : Buffer.concat(parts).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}

/** What the page needs to draw the editor: the layout, and what each built in panel is. */
function state(root: string): { layout: Layout; source: string; errors: string[]; registry: unknown[] } {
  const r = readLayout(root);
  return {
    layout: r.layout,
    source: r.source,
    errors: r.errors,
    registry: REGISTRY.map((d) => ({ id: d.id, title: d.title, arrived: d.arrived, aliases: d.aliases, options: d.options, needs: d.needs, defaults: d.defaults })),
  };
}

/** The layout in a request body after the same checks the file gets, or the reasons it is refused. */
function check(root: string, body: string): { layout: Layout | null; errors: string[] } {
  const r = parseLayout(body);
  if (!r.layout) return { layout: null, errors: r.errors };
  const refused = guardLayout(r.layout, { factory: readFactory(root), settings: readSettings(root) });
  return refused.length ? { layout: null, errors: refused } : { layout: r.layout, errors: [] };
}

function current(root: string): string {
  const p = join(root, LAYOUT_PATH);
  return existsSync(p) ? readFileSync(p, 'utf8') : layoutText(readLayout(root).layout);
}

/** Starts the editor on 127.0.0.1. Resolves when it is listening. */
export async function startEditor(o: EditorOptions): Promise<Editor> {
  const token = randomBytes(18).toString('hex');
  let port = 0;
  const hostOk = (h: string | undefined): boolean => h === `127.0.0.1:${port}` || h === `localhost:${port}`;

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        if (!hostOk(req.headers.host)) return json(res, 403, { error: 'this address is not the one the editor serves' });
        const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
        if (req.method === 'GET' && url.pathname === '/') {
          if (url.searchParams.get('t') !== token) return json(res, 403, { error: 'open the address the command printed, with its token' });
          return send(res, 200, 'text/html', editorPage(token, LAYOUT_PATH));
        }
        if (req.headers['x-editor-token'] !== token) return json(res, 403, { error: 'missing or wrong token' });
        if (req.method === 'GET' && url.pathname === '/state') return json(res, 200, state(o.root));
        if (req.method === 'POST' && (url.pathname === '/diff' || url.pathname === '/save')) {
          if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: 'send application/json' });
          const body = await readBody(req);
          if (body === null) return json(res, 413, { error: 'the request is too large' });
          const r = check(o.root, body);
          if (!r.layout) return json(res, 400, { errors: r.errors });
          const after = layoutText(r.layout);
          const diff = diffText(current(o.root), after, LAYOUT_PATH);
          if (url.pathname === '/diff') return json(res, 200, { diff, errors: [] });
          const path = join(o.root, LAYOUT_PATH);
          if (existsSync(path) && lstatSync(path).isSymbolicLink()) return json(res, 400, { errors: [`${LAYOUT_PATH} is a link; not writing through it`] });
          mkdirSync(dirname(path), { recursive: true });
          if (diff) writeFileSync(path, after);
          return json(res, 200, { saved: Boolean(diff), diff, errors: [] });
        }
        return json(res, 404, { error: 'not found' });
      } catch (e) {
        return json(res, 500, { error: (e as Error).message });
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port ?? 0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/?t=${token}`,
    host: '127.0.0.1',
    port,
    token,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
