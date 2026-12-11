/**
 * A small, conservative reader for shell command lines, used by the Claude Code hook to find
 * the commands inside one Bash or PowerShell tool call. It never runs anything.
 *
 * It splits a command line into simple commands at `&&`, `||`, `;`, `|`, `&` and newlines
 * outside quotes, reads the commands inside `$( )`, backticks and `( )`, and reads the script
 * given to `sh -c`, `bash -c` and `zsh -c`. Each simple command comes back as words with the
 * quotes removed, plus the files its output redirections write to.
 */

export interface SimpleCommand {
  /** The words of the command, quotes removed, leading VAR=value assignments dropped. */
  words: string[];
  /** The command as written, trimmed, assignments included. */
  text: string;
  /** Files that `>` and `>>` redirect output to. */
  writes: string[];
}

const MAX_DEPTH = 4;

/** Every simple command in a command line, nested ones included. */
export function simpleCommands(line: string, depth = 0): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  if (depth > MAX_DEPTH) return out;
  for (const seg of segments(line, depth, out)) {
    const cmd = readWords(seg, depth, out);
    if (cmd) out.push(cmd);
  }
  return out;
}

/** Split at control operators outside quotes. Nested scripts found on the way go into `nested`. */
function segments(line: string, depth: number, nested: SimpleCommand[]): string[] {
  const segs: string[] = [];
  let cur = '';
  let i = 0;
  const flush = () => {
    if (cur.trim()) segs.push(cur.trim());
    cur = '';
  };
  while (i < line.length) {
    const c = line[i]!;
    if (c === '\\' && i + 1 < line.length) {
      cur += c + line[i + 1];
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      const stop = end === -1 ? line.length : end + 1;
      cur += line.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '"') {
      const stop = endOfDouble(line, i, depth, nested);
      cur += line.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '`') {
      const end = line.indexOf('`', i + 1);
      const stop = end === -1 ? line.length : end + 1;
      nested.push(...simpleCommands(line.slice(i + 1, end === -1 ? line.length : end), depth + 1));
      cur += line.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '$' && line[i + 1] === '(') {
      const stop = closeParen(line, i + 1);
      nested.push(...simpleCommands(line.slice(i + 2, stop - 1), depth + 1));
      cur += line.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '(' && cur.trim() === '') {
      // A subshell or group at the start of a command: read what is inside as commands.
      const stop = closeParen(line, i);
      nested.push(...simpleCommands(line.slice(i + 1, stop - 1), depth + 1));
      i = stop;
      continue;
    }
    if (c === '{' && cur.trim() === '' && /\s/.test(line[i + 1] ?? '')) {
      i += 1; // a { ...; } group: its commands are split like any others
      continue;
    }
    if (c === '}' && cur.trim() === '') {
      i += 1;
      continue;
    }
    if (c === '\n' || c === ';') {
      flush();
      i += 1;
      continue;
    }
    if (c === '&' || c === '|') {
      // `>&2`, `2>&1` and `&>` are redirections, not control operators.
      const prev = cur.trimEnd().slice(-1);
      if (c === '&' && (line[i - 1] === '>' || line[i + 1] === '>' || prev === '>')) {
        cur += c;
        i += 1;
        continue;
      }
      flush();
      i += line[i + 1] === c ? 2 : 1;
      if (c === '|' && line[i] === '&') i += 1; // |&
      continue;
    }
    cur += c;
    i += 1;
  }
  flush();
  return segs;
}

function endOfDouble(line: string, start: number, depth: number, nested: SimpleCommand[]): number {
  let i = start + 1;
  while (i < line.length) {
    const c = line[i]!;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '"') return i + 1;
    if (c === '$' && line[i + 1] === '(') {
      const stop = closeParen(line, i + 1);
      nested.push(...simpleCommands(line.slice(i + 2, stop - 1), depth + 1));
      i = stop;
      continue;
    }
    if (c === '`') {
      const end = line.indexOf('`', i + 1);
      nested.push(...simpleCommands(line.slice(i + 1, end === -1 ? line.length : end), depth + 1));
      i = end === -1 ? line.length : end + 1;
      continue;
    }
    i += 1;
  }
  return line.length;
}

/** Index just past the `)` that closes the `(` at `open`, skipping quotes. */
function closeParen(line: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < line.length) {
    const c = line[i]!;
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = line.indexOf("'", i + 1);
      i = end === -1 ? line.length : end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') j += line[j] === '\\' ? 2 : 1;
      i = j + 1;
      continue;
    }
    if (c === '(') depth += 1;
    if (c === ')') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return line.length + 1;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh'];

/** Words of one simple command, quotes removed, with its output redirections. */
function readWords(seg: string, depth: number, nested: SimpleCommand[]): SimpleCommand | undefined {
  const raw = splitWords(seg);
  const words: string[] = [];
  const writes: string[] = [];
  for (let k = 0; k < raw.length; k++) {
    const w = raw[k]!;
    // Redirections: >file, > file, >>file, 1>file, &>file, but not >&2 or 2>&1.
    const m = /^(\d*|&)(>>?|>\|)(.*)$/.exec(w.raw);
    if (m && !w.quotedStart) {
      let target = m[3]!;
      let targetWord = target ? unquote(target) : undefined;
      if (!target) {
        const next = raw[k + 1];
        if (next) {
          targetWord = next.value;
          target = next.raw;
          k += 1;
        }
      }
      if (targetWord && !target.startsWith('&') && targetWord !== '/dev/null' && targetWord.toLowerCase() !== '$null' && targetWord.toLowerCase() !== 'nul') {
        writes.push(targetWord);
      }
      continue;
    }
    if (/^\d*</.test(w.raw) && !w.quotedStart) {
      if (/^\d*<$/.test(w.raw)) k += 1;
      continue;
    }
    words.push(w.value);
  }
  while (words.length && ASSIGNMENT.test(words[0]!)) words.shift();
  if (words.length === 0 && writes.length === 0) return undefined;
  // sh -c '...' and friends: read the script as commands too.
  const base = (words[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
  if (SHELLS.includes(base)) {
    const c = words.findIndex((x, idx) => idx > 0 && /^-[a-z]*c[a-z]*$/.test(x));
    if (c !== -1 && words[c + 1] !== undefined) nested.push(...simpleCommands(words[c + 1]!, depth + 1));
  }
  return { words, text: seg, writes };
}

interface Word {
  raw: string;
  value: string;
  quotedStart: boolean;
}

function splitWords(seg: string): Word[] {
  const out: Word[] = [];
  let raw = '';
  let value = '';
  let started = false;
  let quotedStart = false;
  let i = 0;
  const flush = () => {
    if (started) out.push({ raw, value, quotedStart });
    raw = '';
    value = '';
    started = false;
    quotedStart = false;
  };
  while (i < seg.length) {
    const c = seg[i]!;
    if (/\s/.test(c)) {
      flush();
      i += 1;
      continue;
    }
    if (!started) quotedStart = c === "'" || c === '"';
    started = true;
    if (c === '\\' && i + 1 < seg.length) {
      raw += c + seg[i + 1];
      value += seg[i + 1];
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = seg.indexOf("'", i + 1);
      const stop = end === -1 ? seg.length : end;
      raw += seg.slice(i, stop + 1);
      value += seg.slice(i + 1, stop);
      i = stop + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let v = '';
      while (j < seg.length && seg[j] !== '"') {
        if (seg[j] === '\\' && j + 1 < seg.length && '"\\$`'.includes(seg[j + 1]!)) {
          v += seg[j + 1];
          j += 2;
        } else {
          v += seg[j];
          j += 1;
        }
      }
      raw += seg.slice(i, j + 1);
      value += v;
      i = j + 1;
      continue;
    }
    raw += c;
    value += c;
    i += 1;
  }
  flush();
  return out;
}

function unquote(s: string): string {
  return splitWords(s).map((w) => w.value).join(' ');
}

export interface GitPush {
  force: boolean;
  remote?: string;
  /** One entry per refspec; empty when the command names none. */
  branches: Array<{ branch: string; force: boolean }>;
}

/** Git options that take a value as the next word. */
const GIT_VALUE_OPTIONS = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix'];
const PUSH_VALUE_OPTIONS = ['--repo', '--receive-pack', '--exec', '-o', '--push-option', '--signed'];

/** Read a `git push` command, or undefined when the words are not one. */
export function gitPush(words: string[]): GitPush | undefined {
  if (words.length === 0) return undefined;
  const exe = words[0]!.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
  if (exe !== 'git') return undefined;
  let i = 1;
  while (i < words.length && words[i]!.startsWith('-')) {
    const w = words[i]!;
    if (GIT_VALUE_OPTIONS.includes(w)) i += 2;
    else i += 1;
  }
  if (words[i] !== 'push') return undefined;
  let force = false;
  const positional: string[] = [];
  let endOfOptions = false;
  for (let k = i + 1; k < words.length; k++) {
    const w = words[k]!;
    if (!endOfOptions && w === '--') {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && w.startsWith('--')) {
      const name = w.split('=')[0]!;
      if (name === '--force' || name === '--force-with-lease' || name === '--mirror') force = true;
      if (PUSH_VALUE_OPTIONS.includes(name) && !w.includes('=')) k += 1;
      continue;
    }
    if (!endOfOptions && w.startsWith('-') && w.length > 1) {
      if (w === '-o') {
        k += 1;
        continue;
      }
      if (/^-[A-Za-z]+$/.test(w) && w.includes('f')) force = true;
      continue;
    }
    positional.push(w);
  }
  const [remote, ...refspecs] = positional;
  const branches = refspecs.map((spec) => {
    const plus = spec.startsWith('+');
    const s = plus ? spec.slice(1) : spec;
    const dst = s.includes(':') ? s.slice(s.lastIndexOf(':') + 1) : s;
    return { branch: dst.replace(/^refs\/heads\//, ''), force: plus };
  });
  return { force, ...(remote !== undefined ? { remote } : {}), branches };
}

const PLAIN_WRAPPERS = ['time', 'nohup', 'builtin', 'noglob'];

/**
 * The words with leading wrappers removed: timeout, time, nice, nohup, stdbuf, command,
 * builtin, noglob, and xargs with no flags. Claude Code strips the same wrappers before it
 * matches Bash permission rules, so the hook checks the wrapped command too.
 */
export function stripWrappers(words: string[]): string[] {
  const w = [...words];
  for (let guard = 0; guard < 8 && w.length > 1; guard++) {
    const head = w[0]!;
    if (PLAIN_WRAPPERS.includes(head)) {
      w.shift();
    } else if (head === 'command') {
      if (/^-[vV]$/.test(w[1]!)) break;
      w.shift();
      while (w[0]?.startsWith('-')) w.shift();
    } else if (head === 'nice') {
      w.shift();
      if (w[0] === '-n' || w[0] === '--adjustment') w.splice(0, 2);
      else while (w[0]?.startsWith('-')) w.shift();
    } else if (head === 'timeout') {
      w.shift();
      while (w[0]?.startsWith('-')) {
        const opt = w.shift()!;
        if ((opt === '-s' || opt === '-k' || opt === '--signal' || opt === '--kill-after') && w.length) w.shift();
      }
      w.shift(); // the duration
    } else if (head === 'stdbuf') {
      w.shift();
      while (w[0]?.startsWith('-')) {
        const opt = w.shift()!;
        if (/^-[ioe]$/.test(opt) && w.length) w.shift();
      }
    } else if (head === 'xargs' && !w[1]!.startsWith('-')) {
      w.shift();
    } else {
      break;
    }
  }
  return w;
}
