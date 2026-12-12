/**
 * Finds text that looks like a secret: API keys and tokens, passwords on a command line,
 * passwords in URLs, secret-named variable assignments and private key headers. learn and init
 * use it so nothing they copy from local logs or personal settings into output or POLICY.md
 * carries a credential. A false positive only leaves an example or an entry out.
 */

/** A value after a flag or a header name: quoted text, or everything up to a space or a quote. */
const VALUE = String.raw`(?:'[^']+'|"[^"]+"|[^\s'"]+)`;
/** Words that name a secret in a flag, a header or a variable. */
const SECRET_WORD = String.raw`(?:api[-_]?key|apikey|access[-_]?key|private[-_]?key|secret[-_]?key|token|password|passwd|passphrase|secret|credentials?|otp|pat)`;

/** Each kind of secret, with a pattern for the secret part. Every pattern is global. */
export const SECRET_PATTERNS: ReadonlyArray<{ kind: string; re: RegExp }> = [
  // OpenAI and Anthropic keys: sk-..., sk-proj-..., sk-ant-...
  { kind: 'API key', re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{12,}/g },
  // Stripe: sk_live_, rk_live_, pk_test_, whsec_. Google: AIza.
  { kind: 'API key', re: /\b(?:[srp]k_(?:live|test)_|whsec_)[A-Za-z0-9]{6,}/g },
  { kind: 'API key', re: /\bAIza[A-Za-z0-9_-]{10,}/g },
  // PromptCompute and PromptReports keys.
  { kind: 'API key', re: /\bpc_(?:live|test)_[A-Za-z0-9_-]{6,}/g },
  // GitHub tokens: ghp_ (personal), gho_ (OAuth), ghu_, ghs_, ghr_, and fine-grained github_pat_.
  { kind: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{8,}/g },
  { kind: 'GitHub token', re: /\bgithub_pat_[A-Za-z0-9_]{8,}/g },
  { kind: 'GitLab token', re: /\bgl[a-z]{2,6}-[A-Za-z0-9_-]{10,}/g },
  { kind: 'npm token', re: /\bnpm_[A-Za-z0-9]{12,}/g },
  { kind: 'Slack token', re: /\bxox[a-z]-[A-Za-z0-9-]{8,}/g },
  { kind: 'webhook URL', re: /\bhooks\.slack\.com\/[^\s'"]+/gi },
  { kind: 'webhook URL', re: /\bdiscord(?:app)?\.com\/api\/webhooks\/[^\s'"]+/gi },
  { kind: 'AWS access key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'JSON web token', re: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?/g },
  { kind: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi },
  { kind: 'authorization header', re: /\bAuthorization:\s*[^'"\r\n]+/gi },
  // X-Api-Key: value, Private-Token: value.
  { kind: 'secret header', re: new RegExp(String.raw`\b(?:[a-z0-9]+-)*${SECRET_WORD}:\s*[^\s'"]+`, 'gi') },
  // mysql -pSECRET (the password written right after -p) for the MySQL and MariaDB programs.
  { kind: 'password', re: /\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mariadb|mariadb-dump)\b[^\n|;&]*?\s-p(?!\s)[^\s]+/g },
  // sshpass -p X, redis-cli -a X, docker login -p X, curl -u user:pass.
  { kind: 'password', re: new RegExp(String.raw`\bsshpass\s+-p\s*${VALUE}`, 'g') },
  { kind: 'password', re: new RegExp(String.raw`\bredis-cli\b[^\n|;&]*?\s-a\s*${VALUE}`, 'g') },
  { kind: 'password', re: new RegExp(String.raw`\b(?:docker|podman|helm|glab|az|oc|vault)\b[^\n|;&]*?\blogin\b[^\n|;&]*?\s-[pt]\s*${VALUE}`, 'g') },
  { kind: 'password', re: /(?:\s-u\s*|--(?:proxy-)?user[= ]\s*)['"]?[^\s:'"]*:[^\s'"]+/g },
  // --token X, --api-key=X, --password 'X', --otp=X and flags that end in those words.
  { kind: 'secret flag', re: new RegExp(String.raw`--(?:[a-z0-9]+-)*${SECRET_WORD}(?:=|\s+)(?!-)${VALUE}`, 'gi') },
  // scheme://user:password@host, and scheme://:password@host.
  { kind: 'password in a URL', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]*:[^\s/@'"]+@/gi },
  { kind: 'npm auth token', re: /_authToken\b[^\s'"]*/g },
  // NAME_TOKEN=, API_KEY=, PGPASSWORD=, client_secret='x', $env:API_TOKEN = 'x'.
  { kind: 'secret assignment', re: new RegExp(String.raw`(?:\$env:)?\b(?:[A-Za-z0-9]+_)*(?:TOKEN|KEY|[A-Za-z0-9]*PASSWORD|[A-Za-z0-9]*PASSWD|PASS|PWD|[A-Za-z0-9]*SECRET[A-Za-z0-9]*)(?:_[A-Za-z0-9]+)*\s?=\s?(?=[^\s=])${VALUE}`, 'gi') },
  { kind: 'private key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g },
];

/**
 * True for a word that looks random, such as an access token with no known shape: a run of 12
 * or more letters and digits that mixes both, or 32 or more hex digits.
 */
export function looksLikeValue(word: string): boolean {
  return (word.match(/[A-Za-z0-9]{12,}/g) ?? []).some((run) => (run.match(/[0-9]/g) ?? []).length >= 2 && (run.match(/[A-Za-z]/g) ?? []).length >= 2);
}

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
