import { hasSecret, looksLikeValue } from '../redact.js';

/**
 * The start of a shell command that names what runs: the program, and for programs such as git
 * and npm the subcommand. learn and init use only this part of a command they read from a log
 * or from personal settings, because anything after it can be a password, a token or a path.
 */

/** Programs whose first argument says what they do: "git push", "npm publish". */
const TWO_WORD = new Set(['git', 'npm', 'pnpm', 'yarn', 'bun', 'docker', 'podman', 'kubectl', 'terraform', 'tofu', 'gh', 'glab', 'aws', 'gcloud', 'az', 'cargo', 'pip', 'helm', 'vercel', 'railway', 'supabase', 'heroku', 'fly', 'flyctl']);

/** Programs that run whatever they are given. A rule for the program would cover everything it can do. */
const RUNNERS = new Set([
  'node', 'nodejs', 'deno', 'tsx', 'ts-node', 'python', 'python2', 'python3', 'py', 'ruby', 'perl', 'php', 'java', 'dotnet', 'rscript', 'lua',
  'bash', 'sh', 'zsh', 'fish', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd', 'npx', 'bunx', 'uvx', 'uv', 'pipx',
  'sudo', 'doas', 'env', 'xargs', 'nohup', 'time', 'timeout', 'watch', 'nice', 'exec', 'eval', 'source', 'ssh', 'osascript', 'start', 'start-process', 'invoke-expression', 'iex',
]);
/** The same for the second word: "npm run x", "docker exec x". */
const RUNNER_WORDS = new Set(['run', 'run-script', 'exec', 'x', 'dlx', 'start', 'compose', 'shell']);

/** A program name: letters, "-", "_" and ".", with at most two digits at the end. Not a path, a value or an assignment. */
const PROGRAM = /^[A-Za-z][A-Za-z._-]{0,30}[0-9]{0,2}$/;
const SUBCOMMAND = /^[a-z][a-z-]{0,23}$/;

/** The program, and its subcommand when the program has them, or '' when the first word is not plainly a program name. */
export function commandPrefix(command: string): string {
  const [program, next] = command.trim().split(/\s+/);
  if (!program || !PROGRAM.test(program) || looksLikeValue(program) || hasSecret(program)) return '';
  if (TWO_WORD.has(program) && next && SUBCOMMAND.test(next) && !looksLikeValue(next)) return `${program} ${next}`;
  return program;
}

/** True for a prefix such as "node" or "npm run" that can run anything. */
export function runsAnything(prefix: string): boolean {
  const [program, next] = prefix.split(' ');
  return RUNNERS.has(program!.toLowerCase().replace(/\.(exe|cmd|bat)$/, '')) || (next !== undefined && RUNNER_WORDS.has(next));
}

/** True when the prefix names one kind of action ("npm publish"), not a whole program ("mysql"). */
export function namesOneAction(prefix: string): boolean {
  return prefix.includes(' ');
}

/**
 * True when a command is only a program, a subcommand and plain flags ("git push --force",
 * "rm -rf"), so it can hold no value.
 */
export function holdsNoValue(command: string): boolean {
  const prefix = commandPrefix(command);
  if (!prefix) return false;
  const all = command.trim();
  if (!all.startsWith(prefix)) return false;
  const rest = all.slice(prefix.length).trim().split(/\s+/).filter(Boolean);
  return rest.every((w) => /^-[A-Za-z]{1,3}$/.test(w) || /^--[a-z]+(-[a-z]+)*$/.test(w)) && !hasSecret(all);
}
