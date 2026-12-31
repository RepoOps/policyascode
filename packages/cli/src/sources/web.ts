import { redact } from '../redact.js';
import { publicUrl } from './safe.js';

// The website reader: the pages of a website the person named, and no other site's. It obeys robots.txt, follows no redirect off the
// host, and stops at a page limit. What it reads is data: nothing in a page is ever run or obeyed. The request itself is made by a
// provider (web-real.ts), which also refuses a name that resolves to this machine or a private network.

export interface WebResponse {
  status: number;
  type: string;
  location?: string;
  body: string;
}

/** One request with no redirect followed. Null when the server gave no answer or the address was refused. */
export interface WebProvider {
  get(url: string): Promise<WebResponse | null>;
}

export const PAGE_LIMIT = 50;
export const AGENT = 'policyascode';
const MAX_HOPS = 5;
const PAGE_TEXT = 4000;

interface Rule { allow: boolean; path: string }

/** The rules of robots.txt for this agent, else for every agent. Pure. */
export function robotsRules(text: string): Rule[] {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let group: (typeof groups)[number] | null = null;
  let naming = false;
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z-]+)\s*:\s*(.*?)\s*$/.exec(raw.replace(/#.*$/, ''));
    if (!m) continue;
    const key = (m[1] as string).toLowerCase();
    const value = m[2] as string;
    if (key === 'user-agent') {
      if (!group || !naming) { group = { agents: [], rules: [] }; groups.push(group); }
      group.agents.push(value.toLowerCase());
      naming = true;
    } else {
      naming = false;
      if (group && (key === 'allow' || key === 'disallow') && value) group.rules.push({ allow: key === 'allow', path: value });
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && AGENT.includes(a) && a !== ''));
  return (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
}

/** `*` matches anything and `$` ends the path. Matched without a regular expression, so a hostile file cannot stall the read. */
function matches(rule: string, path: string): boolean {
  const end = rule.endsWith('$');
  const parts = (end ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(parts[0] as string)) return false;
  let at = (parts[0] as string).length;
  if (parts.length === 1) return !end || at === path.length;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i] as string;
    if (end && i === parts.length - 1) return path.length - part.length >= at && path.endsWith(part);
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return true;
}

/** The longest rule that matches decides; allow wins a tie. */
export function allowed(rules: readonly Rule[], path: string): boolean {
  let best: Rule | null = null;
  for (const r of rules) if (matches(r.path, path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  return best?.allow ?? true;
}

/** An address on the same host, without its query or fragment, or null. */
function sameSite(link: string, from: URL, host: string): URL | null {
  let u: URL;
  try { u = new URL(link, from); } catch { return null; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.hostname !== host || u.port || u.username || u.password) return null;
  u.hash = '';
  u.search = '';
  return u;
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/** The words of a page: no script, style or tag. */
export function pageText(html: string): { title: string; text: string; links: string[] } {
  const links = [...html.matchAll(/<a\s[^<>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => m[1] ?? m[2] ?? '').filter(Boolean);
  const plain = (s: string) => s.replace(/<[^<>]*>/g, ' ').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e] ?? e).replace(/\s+/g, ' ').trim();
  // cut by position, not by a lazy pattern, so an unclosed tag costs one pass
  let body = html;
  for (const tag of ['script', 'style', 'noscript', 'template']) {
    const parts = body.split(new RegExp(`<${tag}\\b`, 'i'));
    body = (parts.shift() as string) + parts.map((p) => {
      const close = p.search(new RegExp(`</${tag}\\s*>`, 'i'));
      return close < 0 ? '' : p.slice(close + tag.length + 3);
    }).join(' ');
  }
  const title = /<title[^<>]*>([^<]*)/i.exec(body)?.[1] ?? '';
  return { title: plain(title).slice(0, 160), text: plain(body), links };
}

export interface Page { url: string; title: string; text: string }
export interface Crawl {
  pages: Page[];
  /** Addresses of the site that a page links to and that answered "not found". */
  broken?: string[];
  /** Why nothing, or less than the whole site, was read. */
  notes: string[];
}

/** The pages of one website, breadth first from the address the person gave. */
export async function crawl(start: string, web: WebProvider, limit = PAGE_LIMIT): Promise<Crawl> {
  const checked = publicUrl(start);
  if ('problem' in checked) return { pages: [], notes: [`${start}: ${checked.problem}`] };
  const first = new URL(checked.url);
  const host = first.hostname;
  const none = (why: string): Crawl => ({ pages: [], notes: [`${host} ${why}`] });

  /** Follows redirects that stay on the host. */
  const fetchOn = async (u: URL, may: (u: URL) => boolean): Promise<{ res: WebResponse; url: URL } | null> => {
    let url = u;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      if (!may(url)) return null;
      const res = await web.get(url.href);
      if (!res) return null;
      if (res.status < 300 || res.status >= 400 || !res.location) return { res, url };
      const next = sameSite(res.location, url, host);
      if (!next) return null;
      url = next;
    }
    return null;
  };

  const robots = await fetchOn(new URL('/robots.txt', first), () => true);
  if (!robots || robots.res.status >= 500) return none('did not answer for robots.txt, so none of its pages was read.');
  const rules = robots.res.status === 200 ? robotsRules(robots.res.body.slice(0, 500_000)) : [];
  const may = (u: URL) => allowed(rules, u.pathname);

  const pages: Page[] = [];
  const broken: string[] = [];
  const queue: URL[] = [first];
  const seen = new Set<string>([first.href]);
  let asked = 0;
  let blocked = 0;
  while (queue.length && asked < limit) {
    const u = queue.shift() as URL;
    if (!may(u)) { blocked++; continue; }
    asked++;
    const got = await fetchOn(u, may);
    if (got && (got.res.status === 404 || got.res.status === 410)) broken.push(u.href);
    if (!got || got.res.status !== 200 || !/^text\/(html|plain)/i.test(got.res.type)) continue;
    seen.add(got.url.href);
    if (pages.some((p) => p.url === got.url.href)) continue;
    const t = pageText(got.res.body);
    pages.push({ url: got.url.href, title: redact(t.title), text: redact(t.text).slice(0, PAGE_TEXT) });
    for (const l of t.links) {
      const next = sameSite(l, got.url, host);
      if (next && !seen.has(next.href) && !/\.(png|jpe?g|gif|svg|webp|pdf|zip|css|js|mp4|woff2?|ico|xml)$/i.test(next.pathname)) {
        seen.add(next.href);
        queue.push(next);
      }
    }
  }
  const notes: string[] = [];
  if (!pages.length) notes.push(blocked ? `${host}: robots.txt asks that its pages not be read.` : `${host} did not answer.`);
  else {
    if (blocked) notes.push(`${host}: robots.txt kept ${blocked} address${blocked === 1 ? '' : 'es'} from being read.`);
    if (queue.length) notes.push(`${host}: stopped at ${limit} pages.`);
  }
  return { pages, broken, notes };
}
