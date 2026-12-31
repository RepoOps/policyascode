import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GitProvider, Places } from '../src/sources/places.js';
import { tempDir } from './helpers.js';

export function put(base: string, rel: string, text = 'x\n'): void {
  mkdirSync(dirname(join(base, rel)), { recursive: true });
  writeFileSync(join(base, rel), text);
}

/** A git that answers from a table by folder name, so no test starts a process. */
export const fakeGit = (remotes: Record<string, string> = {}, ignored: string[] = []): GitProvider => ({
  remote: (dir) => remotes[dir.split(/[\\/]/).pop() as string] ?? null,
  ignored: (_dir, paths) => new Set(paths.filter((p) => ignored.includes(p))),
});

/** A made up user with a booking app, a meal planner beside it and a few folders, every name invented. */
export function workspace(): { home: string; root: string; places: Places } {
  const home = join(realpathSync(tempDir()), 'home');
  const root = join(home, 'Code', 'bookly');
  mkdirSync(join(root, '.git'), { recursive: true });
  put(root, 'README.md', '# Bookly\n\n## Roadmap\n\n- Export the calendar by 2027-01-20\n');
  put(root, 'docs/notes.md', '- [ ] Fix the hour change\n');
  put(root, 'package.json', '{"name":"bookly","homepage":"https://bookly.example"}\n');
  put(root, '.env', 'API_KEY=SENTINEL-ENV\n');
  put(root, 'secrets.json', '{"k":"SENTINEL-FILE"}\n');
  put(root, 'docs/server.pem', 'SENTINEL-PEM\n');
  mkdirSync(join(home, 'Code', 'trailmix', '.git'), { recursive: true });
  put(home, 'Code/trailmix/README.md', '# TrailMix\n\n- [ ] Test payments before release\n');
  put(home, 'Documents/pantry-notes/ideas.md', '- [ ] Decide whether Pantry is worth building\n');
  put(home, 'Documents/invoices/jan.csv', 'vendor,usd\nHost,12\n');
  put(home, 'Documents/studio-strategy.md', '# Bets\n\nSmall salons first.\n');
  put(home, 'Documents/passwords/list.md', 'SENTINEL-PASS\n');
  put(home, 'Downloads/client-feedback.csv', 'request,product\nExport to calendar,Bookly\n');
  put(home, 'Downloads/ignored-feedback.csv', 'SENTINEL-IGNORED\n');
  put(home, 'Design/bookly-screens/calendar.png', 'png');
  mkdirSync(join(home, '.claude', 'projects'), { recursive: true });
  mkdirSync(join(home, '.ssh'), { recursive: true });
  put(home, '.ssh/id_ed25519', 'SENTINEL-KEY');
  const places: Places = { root, home, git: fakeGit({ bookly: 'rivera/bookly', trailmix: 'rivera/trailmix' }, ['ignored-feedback.csv']) };
  return { home, root, places };
}
