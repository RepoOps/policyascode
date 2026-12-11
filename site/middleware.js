// Vercel Routing Middleware: content negotiation for agents. A request for a page that
// prefers text/markdown over text/html gets the page's Markdown copy (the page URL plus .md,
// or /index.md for the home page) with Vary: Accept. Every other request passes through
// untouched to the static files.

export const config = {
  // Page paths only: skip files with an extension, build assets and /.well-known/.
  matcher: ['/', '/((?!_astro/|\\.well-known/|.*\\.[A-Za-z0-9]+$).*)'],
};

/** The highest q value an Accept header gives any of `ranges`, or 0. */
function quality(accept, ranges) {
  let best = 0;
  for (const part of accept.split(',')) {
    const [range, ...params] = part.trim().toLowerCase().split(';');
    if (!ranges.includes(range.trim())) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    best = Math.max(best, q ? Number(q.slice(2)) || 0 : 1);
  }
  return best;
}

export function wantsMarkdown(accept) {
  if (!accept) return false;
  // Only an explicit Markdown type counts; text/* and */* keep the HTML page.
  const md = quality(accept, ['text/markdown', 'text/x-markdown']);
  return md > 0 && md >= quality(accept, ['text/html', 'application/xhtml+xml']);
}

export function markdownPath(pathname) {
  const p = pathname.replace(/\/+$/, '');
  return p === '' ? '/index.md' : `${p}.md`;
}

export default async function middleware(request) {
  try {
    return await negotiate(request);
  } catch {
    // Never break a page: on any error, serve the HTML as usual.
    return undefined;
  }
}

async function negotiate(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return;
  if (!wantsMarkdown(request.headers.get('accept'))) return;
  const url = new URL(request.url);
  const res = await fetch(new URL(markdownPath(url.pathname), url), { headers: { accept: 'text/markdown' } });
  if (!res.ok) return;
  const canonical = `https://policyascode.com${url.pathname === '/' ? '/' : url.pathname.replace(/\/+$/, '')}`;
  return new Response(request.method === 'HEAD' ? null : res.body, {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      Vary: 'Accept',
      Link: `<${canonical}>; rel="canonical", </llms.txt>; rel="describedby"; type="text/plain"`,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
