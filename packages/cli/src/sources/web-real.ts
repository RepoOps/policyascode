import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { isIP, publicAddress } from './address.js';
import { AGENT, type WebProvider, type WebResponse } from './web.js';

// The real request of the website reader, and the only file of it that reaches the network. The name is resolved inside the
// connection and every address is checked there, so a name cannot answer with a public address to a check and a private one to the
// connection.

const MAX_BODY = 1024 * 1024;
const TIMEOUT = 15_000;

export type Resolve = (host: string, done: (err: Error | null, addresses: { address: string; family: number }[]) => void) => void;

const resolveAll: Resolve = (host, done) => dnsLookup(host, { all: true }, (err, list) => done(err, list ?? []));

export const vetted = (resolve: Resolve): LookupFunction => (host, options, callback) => {
  resolve(host, (err, list) => {
    const bad = list.find((a) => !publicAddress(a.address));
    const fail = err ?? (bad || !list.length ? new Error(`${host} resolves to an address on this machine or a private network`) : null);
    if (fail) return callback(fail, '', 4);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, l: typeof list) => void)(null, list);
    const first = list[0] as { address: string; family: number };
    callback(null, first.address, first.family);
  });
};

export function realWeb(resolve: Resolve = resolveAll): WebProvider {
  return {
    get: (url) =>
      new Promise<WebResponse | null>((done) => {
        let u: URL;
        try { u = new URL(url); } catch { return done(null); }
        const send = u.protocol === 'https:' ? httpsRequest : u.protocol === 'http:' ? httpRequest : null;
        if (!send || u.port || u.username || u.password || isIP(u.hostname)) return done(null);
        const req = send(u, { lookup: vetted(resolve), agent: false, headers: { 'user-agent': AGENT, accept: 'text/html,text/plain' } }, (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          const finish = () => {
            clearTimeout(timer);
            done({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), ...(res.headers.location ? { location: res.headers.location } : {}), body: Buffer.concat(chunks).toString('utf8') });
          };
          res.on('data', (c: Buffer) => {
            if (size >= MAX_BODY) return;
            chunks.push(c.subarray(0, MAX_BODY - size));
            size += c.length;
            if (size >= MAX_BODY) { finish(); req.destroy(); }
          });
          res.on('end', finish);
        });
        const timer = setTimeout(() => req.destroy(), TIMEOUT);
        req.on('error', () => { clearTimeout(timer); done(null); });
        req.on('close', () => { clearTimeout(timer); done(null); });
        req.end();
      }),
  };
}
