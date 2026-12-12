/**
 * Guards for the steps that send a key: the key must be plain characters, the host must be
 * https, and the key never shows in a message, whatever the server or fetch put in it.
 */

/**
 * The key without spaces, line breaks or a byte order mark around it, or the reason it cannot be
 * used. fetch quotes the whole header in its error when a value holds a line break, so a bad
 * key is refused here, and the reason never quotes it.
 */
export function cleanKey(raw: string, name: string): { key: string } | { problem: string } {
  const key = raw.replace(/^[\s\uFEFF]+|[\s\uFEFF]+$/g, '');
  if (!key) return { problem: `${name} is empty.` };
  if (!/^[\x21-\x7e]+$/.test(key)) return { problem: `${name} holds a space, a line break or another character a key cannot have. Copy it again. It was not sent.` };
  return { key };
}

/**
 * The text with every copy of the key taken out, also one written with JSON or URL escapes. A
 * value under 8 characters is no working key, and taking it out would cut ordinary words.
 */
export function withoutKey(text: string, key: string): string {
  if (key.length < 8) return text;
  let out = text;
  for (const form of new Set([key, JSON.stringify(key).slice(1, -1), encodeURIComponent(key)])) if (form) out = out.split(form).join('[key removed]');
  return out;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Why a host setting cannot be used, or undefined when it can. Only https, or http on this machine. */
export function hostProblem(value: string, name: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `${name} is not a URL.`;
  }
  if (url.username || url.password) return `${name} must not hold a user name or a password.`;
  if (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return undefined;
  return `${name} must start with https://, because the key is sent there. Plain http works only for this machine (localhost).`;
}

/** fetch that fails on a redirect, so a key is never sent on to another address. */
export function noRedirects(f: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const res = await f(input, { ...init, redirect: 'manual' });
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw new Error(`the server answered with a redirect (${res.status || 'unknown'}), which is not followed because the key would go with it`);
    return res;
  };
}
