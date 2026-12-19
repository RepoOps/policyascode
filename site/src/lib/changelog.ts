// The release list on /docs and the version labels, read from CHANGELOG.md and the CLI's package.json at
// build time, so the page cannot fall behind a release. Each release shows its opening paragraph when it
// has one, else the first sentence of its first entry.
import raw from '../../../CHANGELOG.md?raw';
import cli from '../../../packages/cli/package.json';

export const CLI_VERSION: string = cli.version;
/** The POLICY.md format version the docs describe. It is not the CLI version. */
export const SPEC_VERSION = '0.2';

export interface Release {
  version: string;
  date: string;
  summary: string;
}

const plain = (s: string) =>
  s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

function clip(s: string, max = 340): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return (end > 120 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '...').trim();
}

/** PURE: the releases in a changelog, newest first. Unreleased is left out. */
export function parseReleases(md: string, max = 8): Release[] {
  const out: Release[] = [];
  for (const part of md.split(/\n(?=## \[)/)) {
    const head = /^## \[(\d+\.\d+\.\d+)\]\s*-\s*(\d{4}-\d{2}-\d{2})/.exec(part);
    if (!head) continue;
    const body = part.slice(head[0].length).split('\n');
    // The first entry under "### Added" says what the release is for; a release with none opens with its intro.
    const bulletAfter = (from: number) => {
      const first = body.findIndex((l, k) => k > from && l.startsWith('- '));
      if (first < 0) return '';
      const lines = [body[first]!.slice(2)];
      for (let j = first + 1; j < body.length && /^\s+\S/.test(body[j]!); j++) lines.push(body[j]!.trim());
      const t = plain(lines.join(' '));
      const dot = t.search(/\.\s/);
      return dot > 40 ? t.slice(0, dot + 1) : t;
    };
    const added = body.findIndex((l) => /^### Added/.test(l));
    let text = added >= 0 ? bulletAfter(added) : '';
    if (!text) {
      const intro: string[] = [];
      let i = 0;
      while (i < body.length && !body[i]!.startsWith('### ')) {
        if (body[i]!.trim()) intro.push(body[i]!.trim());
        else if (intro.length) break;
        i++;
      }
      text = plain(intro.join(' ')) || bulletAfter(-1);
    }
    out.push({ version: head[1]!, date: head[2]!, summary: clip(text) });
    if (out.length >= max) break;
  }
  return out;
}

export const releases = (max = 8) => parseReleases(raw, max);
