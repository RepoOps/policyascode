import { isIP } from './address.js';
import { hasSecret } from '../redact.js';

// What is never listed, never added and never read, whatever a file or a person says.

const SECRET_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.password-store', '.gcloud', 'keychains']);
const SECRET_FILE = [
  /^\.env(\.|$)/i,
  /\.env$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|kdb|ppk|asc|gpg|der|cer|crt|ovpn)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^\.(npmrc|netrc|pypirc|git-credentials|htpasswd)$/i,
  /secret|password|passwd|credential|private[-_]?key|api[-_]?key|token|keyring|wallet/i,
];

/** True when one part of a path names a secret, a key or a password store. */
export function secretName(name: string): boolean {
  return SECRET_DIRS.has(name.toLowerCase()) || SECRET_FILE.some((re) => re.test(name));
}

/** True when any part of a relative path names a secret. */
export const secretPath = (rel: string): boolean => rel.split(/[\\/]+/).some((p) => p !== '' && p !== '.' && p !== '..' && secretName(p));

const LOCAL_NAME = /(^|\.)(localhost|local|internal|localdomain|home|lan|intranet|corp|home\.arpa)$/i;

export type UrlCheck = { url: string } | { problem: string };

/**
 * A web address a person may add: http or https, the standard port, a public host name, no user name, no password. The query and the
 * fragment are dropped, so no token is kept. The address a name resolves to is checked again when the page is read.
 */
export function publicUrl(raw: string): UrlCheck {
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { problem: 'not a web address' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { problem: 'only http and https addresses are read' };
  if (u.username || u.password) return { problem: 'an address with a user name or password is not kept' };
  if (u.port) return { problem: 'only the standard web port is read' };
  const host = u.hostname.replace(/\.$/, '');
  if (isIP(host)) return { problem: 'name a website by its domain, not by an IP address' };
  if (!host.includes('.') || LOCAL_NAME.test(host)) return { problem: 'that address is on this machine or a private network' };
  const url = `${u.protocol}//${host}${u.pathname === '/' ? '' : u.pathname}`;
  if (hasSecret(url)) return { problem: 'the address holds what looks like a secret' };
  return { url };
}
