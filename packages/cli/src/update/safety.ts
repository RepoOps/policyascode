/**
 * The two checks `update` makes before it installs anything: the version carries npm provenance that names this
 * project's repository, and a release tag for that version exists on the commit the provenance names. Both go through
 * the fetch function the caller passes, so a test uses fixtures. Neither runs unless `update` is run without --check.
 */
import { DEFAULT_REGISTRY, DEFAULT_TIMEOUT_MS, PACKAGE_NAME } from './index.js';

export const DEFAULT_REPOSITORY = 'RepoOps/policyascode';
export const GITHUB_API = 'https://api.github.com';

export interface ReleaseCheckOptions {
  version: string;
  fetch?: typeof fetch;
  registry?: string;
  githubApi?: string;
  packageName?: string;
  /** `owner/name` of the repository the release must come from. */
  repository?: string;
  timeoutMs?: number;
}

export interface ReleaseCheck {
  /** True only when provenance and the tag both hold. */
  ok: boolean;
  /** Plain sentences, one per thing that failed. Empty when ok. */
  problems: string[];
  /** What the provenance says, when it was read. */
  provenance?: { repository: string; workflow: string; commit: string | undefined };
  /** The commit the release tag points at, when the tag exists. */
  tagCommit?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function trimSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}

class Unreachable extends Error {}
class NotFound extends Error {}

async function getJson(doFetch: typeof fetch, url: string, timeoutMs: number, accept?: string): Promise<unknown> {
  let res: Response;
  try {
    res = await doFetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'policyascode-update', ...(accept ? { accept } : {}) } });
  } catch (e) {
    const err = e as { name?: string; cause?: { code?: string } };
    throw new Unreachable(err.name === 'TimeoutError' || err.name === 'AbortError' ? 'the request timed out' : err.cause?.code ? `network error ${err.cause.code}` : 'the request failed');
  }
  if (res.status === 404) throw new NotFound();
  if (!res.ok) throw new Unreachable(`the server answered ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new Unreachable('the server sent an answer that is not JSON');
  }
}

/** The provenance statement of a version from the registry's attestations answer, or undefined when it holds none. */
function provenanceStatement(answer: unknown): Record<string, unknown> | undefined {
  const list = isObj(answer) && Array.isArray(answer.attestations) ? answer.attestations : [];
  for (const a of list) {
    if (!isObj(a) || typeof a.predicateType !== 'string' || !a.predicateType.startsWith('https://slsa.dev/provenance')) continue;
    const payload = isObj(a.bundle) && isObj(a.bundle.dsseEnvelope) ? a.bundle.dsseEnvelope.payload : undefined;
    if (typeof payload !== 'string') continue;
    try {
      const statement = JSON.parse(Buffer.from(payload, 'base64').toString('utf8')) as unknown;
      if (isObj(statement)) return statement;
    } catch {
      // A payload that does not decode is no provenance.
    }
  }
  return undefined;
}

/**
 * Check a version before it is installed. This reads the attestation the registry holds and checks what it says: that
 * it is about this package at this version, that the workflow that built it ran in the project's repository, and that
 * the version has a `v<version>` tag on the same commit. It does not check the Sigstore signature itself; `npm audit
 * signatures` does that, and the registry only accepts provenance it has verified.
 */
export async function verifyRelease(opts: ReleaseCheckOptions): Promise<ReleaseCheck> {
  const doFetch = opts.fetch ?? fetch;
  const registry = trimSlashes(opts.registry ?? DEFAULT_REGISTRY);
  const api = trimSlashes(opts.githubApi ?? GITHUB_API);
  const name = opts.packageName ?? PACKAGE_NAME;
  const repository = opts.repository ?? DEFAULT_REPOSITORY;
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const problems: string[] = [];
  const out: ReleaseCheck = { ok: false, problems };

  try {
    const answer = await getJson(doFetch, `${registry}/-/npm/v1/attestations/${encodeURIComponent(`${name}@${opts.version}`)}`, timeout);
    const statement = provenanceStatement(answer);
    if (!statement) {
      problems.push(`${name}@${opts.version} has no npm provenance, so nothing shows which repository and workflow built it`);
    } else {
      const subjects = Array.isArray(statement.subject) ? statement.subject : [];
      const expectedSubject = `pkg:npm/${name}@${opts.version}`;
      if (!subjects.some((s) => isObj(s) && s.name === expectedSubject)) {
        problems.push(`the provenance is not about ${expectedSubject}`);
      }
      const predicate = isObj(statement.predicate) ? statement.predicate : {};
      const build = isObj(predicate.buildDefinition) ? predicate.buildDefinition : {};
      const params = isObj(build.externalParameters) ? build.externalParameters : {};
      const workflow = isObj(params.workflow) ? params.workflow : {};
      const from = typeof workflow.repository === 'string' ? workflow.repository : '';
      const deps = Array.isArray(build.resolvedDependencies) ? build.resolvedDependencies : [];
      const first = deps.find((d) => isObj(d) && isObj(d.digest) && typeof d.digest.gitCommit === 'string');
      const commit = isObj(first) && isObj(first.digest) ? (first.digest.gitCommit as string) : undefined;
      out.provenance = { repository: from, workflow: typeof workflow.path === 'string' ? workflow.path : '', commit };
      if (from.replace(/\.git$/, '').toLowerCase() !== `https://github.com/${repository}`.toLowerCase()) {
        problems.push(`the provenance says it was built from ${from || 'an unknown repository'}, not https://github.com/${repository}`);
      }
    }
  } catch (e) {
    problems.push(e instanceof NotFound ? `${name}@${opts.version} has no npm provenance, so nothing shows which repository and workflow built it` : `could not read the provenance: ${(e as Error).message}`);
  }

  const tag = `v${opts.version}`;
  try {
    const answer = await getJson(doFetch, `${api}/repos/${repository}/commits/refs/tags/${encodeURIComponent(tag)}`, timeout, 'application/vnd.github+json');
    const sha = isObj(answer) && typeof answer.sha === 'string' ? answer.sha : undefined;
    if (!sha) problems.push(`GitHub did not name the commit of the tag ${tag}`);
    else {
      out.tagCommit = sha;
      const built = out.provenance?.commit;
      if (built && built.toLowerCase() !== sha.toLowerCase()) problems.push(`the tag ${tag} points at ${sha.slice(0, 7)}, but the provenance says the package was built from ${built.slice(0, 7)}`);
    }
  } catch (e) {
    problems.push(e instanceof NotFound ? `the repository ${repository} has no release tag ${tag}` : `could not read the release tag ${tag}: ${(e as Error).message}`);
  }

  out.ok = problems.length === 0;
  return out;
}
