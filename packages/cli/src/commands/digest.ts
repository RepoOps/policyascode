import { loadOrReport, type CommandOptions } from './shared.js';

export interface DigestOptions extends CommandOptions {
  json?: boolean;
}

/**
 * Print the digest of the merged policy: the `sha256:<hex>` the claude-code hook reports with each
 * refusal, the policyascode block of CLAUDE.md and AGENTS.md shows, and `build` prints on its last
 * line. A pipeline that publishes the policy sends this value with it, so a refusal that names the
 * digest can be tied to the version it came from. Reads POLICY.md and its extends chain and
 * nothing else. It sends nothing.
 */
export async function digestCommand(opts: DigestOptions): Promise<number> {
  const policy = await loadOrReport(opts, true);
  if (!policy) return 1;
  if (opts.json) {
    opts.io.out(
      JSON.stringify(
        { policy: policy.policy, source: policy.source, spec: policy.spec, digest: policy.digest, packs: (policy.packs ?? []).map((p) => ({ name: p.name, major: p.major, digest: p.digest })) },
        null,
        2,
      ),
    );
    return 0;
  }
  opts.io.out(policy.digest);
  return 0;
}
