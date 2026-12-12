/**
 * Finds text that looks like a secret: API keys and tokens, passwords on a command line,
 * passwords in URLs, secret-named variable assignments and private key headers. learn and init
 * use it so nothing they copy from local logs or personal settings into output or POLICY.md
 * carries a credential. A false positive only leaves an example or an entry out.
 */

/** Each kind of secret, with a pattern for the secret part. Every pattern is global. */
export const SECRET_PATTERNS: ReadonlyArray<{ kind: string; re: RegExp }> = [
  // OpenAI and Anthropic keys: sk-..., sk-proj-..., sk-ant-...
  { kind: 'API key', re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{12,}/g },
  // GitHub tokens: ghp_ (personal), gho_ (OAuth), ghu_, ghs_, ghr_, and fine-grained github_pat_.
  { kind: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{8,}/g },
  { kind: 'GitHub token', re: /\bgithub_pat_[A-Za-z0-9_]{8,}/g },
  { kind: 'npm token', re: /\bnpm_[A-Za-z0-9]{12,}/g },
  { kind: 'Slack token', re: /\bxox[abpr]-[A-Za-z0-9-]{8,}/g },
  { kind: 'AWS access key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi },
  // mysql -pSECRET (the password written right after -p) for the MySQL and MariaDB programs.
  { kind: 'password', re: /\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mariadb|mariadb-dump)\b[^\n|;&]*?\s-p(?!\s)[^\s'"]+/g },
  { kind: 'password', re: /--password(?:=|\s+)(?!-)[^\s'"]+/g },
  // scheme://user:password@host
  { kind: 'password in a URL', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/@'"]+@/gi },
  { kind: 'npm auth token', re: /_authToken\b[^\s'"]*/g },
  // NAME_TOKEN=, API_KEY=, AWS_SECRET_ACCESS_KEY=, client_secret=, PASSWORD= with a value.
  { kind: 'secret assignment', re: /\b(?:[A-Za-z0-9]+_)*(?:TOKEN|KEY|PASSWORD|PASSWD|[A-Za-z0-9]*SECRET[A-Za-z0-9]*)(?:_[A-Za-z0-9]+)*=(?=[^\s'"])[^\s'"]*/gi },
  { kind: 'private key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
];

/** The kind of the first secret found in the text, or undefined when there is none. */
export function findSecret(text: string): string | undefined {
  for (const { kind, re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(text)) {
      re.lastIndex = 0;
      return kind;
    }
  }
  return undefined;
}

export function hasSecret(text: string): boolean {
  return findSecret(text) !== undefined;
}

/** True when any string anywhere in the value holds a secret. */
export function valueHasSecret(v: unknown): boolean {
  if (typeof v === 'string') return hasSecret(v);
  if (Array.isArray(v)) return v.some(valueHasSecret);
  if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => hasSecret(k) || valueHasSecret(x));
  return false;
}

/** The text with every secret replaced by [redacted]. */
export function redact(text: string): string {
  let out = text;
  for (const { re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '[redacted]');
  }
  return out;
}
