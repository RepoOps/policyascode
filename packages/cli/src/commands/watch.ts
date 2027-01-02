import { watch, type FSWatcher } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { buildCommand } from './build.js';
import { esc } from '../ui/terminal.js';
import { loadSource, resolveSource, type CommandOptions } from './shared.js';

export interface WatchOptions {
  /** Stop watching when this aborts. The CLI aborts on Ctrl+C. */
  signal?: AbortSignal;
  /** Wait this long after the last change before a build. Default 150 ms. */
  debounceMs?: number;
}

/**
 * Build, then build again each time the policy source, a file in its extends chain or a local
 * file a policy.config imports changes.
 * Runs offline: it reads and writes local files only. A build that fails prints its errors and
 * watching goes on, so the next save can fix them.
 */
export async function watchCommand(given: CommandOptions, wopts: WatchOptions = {}): Promise<number> {
  const io = given.io;
  // A watch that starts on a config keeps building from it: the POLICY.md the first build
  // writes must not turn later builds into reads of that POLICY.md.
  let opts = given;
  try {
    const first = resolveSource(given.cwd, given.file, given.noConfig);
    if (first.config && !given.file) opts = { ...given, file: first.config };
  } catch {
    // buildCommand prints the error
  }
  const { screen } = io;
  /** One build. At a terminal it is one line: the time, and how many files were written or the first thing that is wrong. */
  const build = async (): Promise<void> => {
    if (!screen) return void (await buildCommand(opts));
    let wrote = 0;
    const wrong: string[] = [];
    const code = await buildCommand({ ...opts, io: { out: (l) => void (/^wrote /.test(l) && wrote++), err: (l) => void wrong.push(l) } });
    const at = new Date().toLocaleTimeString('en-US', { hour12: false });
    screen.print(`  {d|${at}}  ${code === 0 ? `{g|✓} built, ${wrote} file${wrote === 1 ? '' : 's'} written` : `{r|✗} ${esc((wrong[0] ?? 'the build failed').replace(/^error: /, ''))}`}`);
  };
  const delay = wopts.debounceMs ?? 150;
  const watchers = new Map<string, FSWatcher>();
  let files = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let running = Promise.resolve();
  let pending = false;

  /** The files whose change means a rebuild: the source, its chain, but never a file build writes. */
  const collect = async (): Promise<Set<string>> => {
    const out = new Set<string>();
    let generated: string | undefined;
    try {
      const src = resolveSource(opts.cwd, opts.file, opts.noConfig);
      if (src.config) {
        out.add(resolve(opts.cwd, src.config));
        generated = resolve(opts.cwd, src.entry);
      } else {
        out.add(resolve(opts.cwd, src.entry));
      }
      const policy = await loadSource(opts.cwd, opts.file, opts.noConfig);
      for (const f of policy.chain) out.add(resolve(opts.cwd, f.replace(/ \(as .*\)$/, '')));
      // The local files a config imports: a change to ./rules.ts changes the policy too.
      for (const f of policy.configFiles ?? []) out.add(f);
    } catch {
      if (out.size === 0) out.add(resolve(opts.cwd, opts.file ?? 'POLICY.md'));
    }
    if (generated) out.delete(generated);
    return out;
  };

  const key = (p: string) => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p);

  const rewatch = async () => {
    files = await collect();
    const dirs = new Set([...files].map((f) => dirname(f)));
    for (const [d, w] of watchers) {
      if (!dirs.has(d)) {
        w.close();
        watchers.delete(d);
      }
    }
    for (const d of dirs) {
      if (watchers.has(d)) continue;
      try {
        // Watch the folder, not the file: editors often save by writing a new file and renaming it.
        const w = watch(d, (_event, name) => {
          if (!name) return schedule();
          const full = key(resolve(d, String(name)));
          if ([...files].some((f) => key(f) === full)) schedule();
        });
        w.on('error', () => {});
        watchers.set(d, w);
      } catch {
        // the folder does not exist yet
      }
    }
  };

  const rebuild = async () => {
    if (!screen) {
      io.out('');
      io.out(`[${new Date().toLocaleTimeString()}] change seen, building`);
    }
    await build();
    await rewatch();
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (pending) return;
      pending = true;
      running = running.then(async () => {
        pending = false;
        await rebuild();
      });
    }, delay);
  };

  await build();
  await rewatch();
  const shown = [...files].map((f) => relative(opts.cwd, f).replace(/\\/g, '/') || f);
  if (screen) screen.print(`  {c|◐} Watching ${esc(shown.join(', '))}   {d|Ctrl+C stops}`);
  else {
    io.out('');
    io.out(`watching ${shown.join(', ')}. Press Ctrl+C to stop.`);
  }

  await new Promise<void>((done) => {
    if (wopts.signal?.aborted) return done();
    wopts.signal?.addEventListener('abort', () => done(), { once: true });
  });
  if (timer) clearTimeout(timer);
  for (const w of watchers.values()) w.close();
  await running;
  return 0;
}
