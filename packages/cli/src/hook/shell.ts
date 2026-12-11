/**
 * A conservative, best-effort reader for shell command lines, used by the Claude Code hook to
 * find the commands inside one Bash, PowerShell or Monitor tool call. It never runs anything.
 *
 * It splits a command line into simple commands at `&&`, `||`, `;`, `|`, `&` and new lines
 * outside quotes; reads the commands inside `$( )`, backticks, `( )`, `sh -c`, `eval`,
 * `find -exec`, PowerShell `iex` and `Start-Process`; expands variables assigned earlier in
 * the same line; strips wrappers such as `env`, `sudo` and `timeout`; and lists the files a
 * command reads or writes when that is plain from its words (redirections, `tee`, `cp`,
 * `sed -i`, `cat` and the like). Code run by another interpreter (`python -c`, `node -e`) is
 * scanned for command text. What it cannot see: values only known at run time, scripts in
 * files, and programs that build commands from their input.
 */

export interface ShellOptions {
  /** PowerShell syntax: backtick escapes, backslash is a plain character. */
  powershell?: boolean;
  /** Compare program names without case (Windows and macOS). */
  caseInsensitive?: boolean;
}

export interface SimpleCommand {
  /** The words, quotes removed, leading assignments dropped, program name normalized. */
  words: string[];
  /** The words with leading wrappers (env, sudo, timeout, ...) removed. */
  core: string[];
  /** More spellings of the same command, such as npm with its global options removed. */
  alts: string[][];
  /** The command as written, trimmed. */
  text: string;
  /** Files the command writes: redirections, tee, cp, sed -i and the like. */
  writes: string[];
  /** Files the command reads: cat, head, input redirections and the like. */
  reads: string[];
  /** Found by scanning code another interpreter runs, not parsed as a command. */
  indirect?: boolean;
  /** For cd, pushd and Set-Location: the folder it moves to. */
  cd?: string;
}

const MAX_DEPTH = 5;

interface Ctx {
  ps: boolean;
  ci: boolean;
  vars: Map<string, string>;
  out: SimpleCommand[];
  depth: number;
}

export function defaultCaseInsensitive(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin';
}

/** Every simple command in a command line, nested ones included. */
export function simpleCommands(line: string, opts: ShellOptions = {}, depth = 0, vars?: Map<string, string>): SimpleCommand[] {
  const ctx: Ctx = {
    ps: Boolean(opts.powershell),
    ci: opts.caseInsensitive ?? (Boolean(opts.powershell) || defaultCaseInsensitive()),
    vars: vars ?? new Map(),
    out: [],
    depth,
  };
  if (depth > MAX_DEPTH) return ctx.out;
  // Line continuations.
  const src = ctx.ps ? line.replace(/`\r?\n/g, ' ') : line.replace(/\\\r?\n/g, ' ');
  for (const seg of segments(src, ctx)) {
    const cmd = readSegment(seg, ctx);
    if (cmd) ctx.out.push(cmd);
  }
  return ctx.out;
}

function nested(script: string, ctx: Ctx, ps = ctx.ps): void {
  ctx.out.push(...simpleCommands(script, { powershell: ps, caseInsensitive: ctx.ci }, ctx.depth + 1, new Map(ctx.vars)));
}

// ---------------------------------------------------------------------------------------------
// Splitting into segments

function segments(line: string, ctx: Ctx): string[] {
  const segs: string[] = [];
  let cur = '';
  let i = 0;
  const flush = () => {
    if (cur.trim()) segs.push(cur.trim());
    cur = '';
  };
  const esc = ctx.ps ? '`' : '\\';
  while (i < line.length) {
    const c = line[i]!;
    if (c === esc && i + 1 < line.length) {
      cur += c + line[i + 1];
      i += 2;
      continue;
    }
    if (c === "'") {
      const stop = endOfSingle(line, i, ctx);
      cur += line.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '"') {
      const stop = endOfDouble(line, i, ctx);
      cur += line.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '`' && !ctx.ps) {
      const end = line.indexOf('`', i + 1);
      const stop = end === -1 ? line.length : end + 1;
      nested(line.slice(i + 1, end === -1 ? line.length : end), ctx);
      cur += line.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '$' && line[i + 1] === '(') {
      const stop = closeParen(line, i + 1, ctx);
      nested(line.slice(i + 2, stop - 1), ctx);
      cur += line.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === '(' && cur.trim() === '') {
      const stop = closeParen(line, i, ctx);
      nested(line.slice(i + 1, stop - 1), ctx);
      i = stop;
      continue;
    }
    if ((c === '{' && cur.trim() === '' && /\s/.test(line[i + 1] ?? '')) || (c === '}' && cur.trim() === '')) {
      i += 1;
      continue;
    }
    if (c === '\n' || c === '\r' || c === ';') {
      flush();
      i += 1;
      continue;
    }
    if (c === '&' || c === '|') {
      const prev = line[i - 1];
      // >&2, 2>&1, &> and >| are redirections, not control operators.
      if ((c === '&' && (prev === '>' || line[i + 1] === '>' || prev === '<')) || (c === '|' && prev === '>')) {
        cur += c;
        i += 1;
        continue;
      }
      // PowerShell's call operator: & 'C:\path\git.exe' push
      if (ctx.ps && c === '&' && cur.trim() === '' && line[i + 1] !== '&') {
        i += 1;
        continue;
      }
      flush();
      i += line[i + 1] === c ? 2 : 1;
      if (c === '|' && line[i] === '&') i += 1;
      continue;
    }
    cur += c;
    i += 1;
  }
  flush();
  return segs;
}

function endOfSingle(line: string, start: number, ctx: Ctx): number {
  let i = start + 1;
  while (i < line.length) {
    if (line[i] === "'") {
      if (ctx.ps && line[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return line.length;
}

function endOfDouble(line: string, start: number, ctx: Ctx): number {
  const esc = ctx.ps ? '`' : '\\';
  let i = start + 1;
  while (i < line.length) {
    const c = line[i]!;
    if (c === esc) {
      i += 2;
      continue;
    }
    if (c === '"') return i + 1;
    if (c === '$' && line[i + 1] === '(') {
      const stop = closeParen(line, i + 1, ctx);
      nested(line.slice(i + 2, stop - 1), ctx);
      i = stop;
      continue;
    }
    if (c === '`' && !ctx.ps) {
      const end = line.indexOf('`', i + 1);
      nested(line.slice(i + 1, end === -1 ? line.length : end), ctx);
      i = end === -1 ? line.length : end + 1;
      continue;
    }
    i += 1;
  }
  return line.length;
}

/** Index just past the `)` that closes the `(` at `open`, skipping quotes. */
function closeParen(line: string, open: number, ctx: Ctx): number {
  const esc = ctx.ps ? '`' : '\\';
  let depth = 0;
  let i = open;
  while (i < line.length) {
    const c = line[i]!;
    if (c === esc) {
      i += 2;
      continue;
    }
    if (c === "'") {
      i = endOfSingle(line, i, ctx);
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') j += line[j] === esc ? 2 : 1;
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

// ---------------------------------------------------------------------------------------------
// Words

interface Word {
  raw: string;
  value: string;
  quotedStart: boolean;
}

const VAR = /^[A-Za-z_][A-Za-z0-9_]*/;

function splitWords(seg: string, ctx: Ctx): Word[] {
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
  const esc = ctx.ps ? '`' : '\\';
  // $NAME or ${NAME}: the value when the line assigned it earlier, else the text as written.
  const variable = (at: number): [string, number] | undefined => {
    if (ctx.ps) return undefined;
    if (seg[at + 1] === '{') {
      const end = seg.indexOf('}', at + 2);
      if (end === -1) return undefined;
      const name = seg.slice(at + 2, end);
      return ctx.vars.has(name) ? [ctx.vars.get(name)!, end + 1] : undefined;
    }
    const m = VAR.exec(seg.slice(at + 1));
    if (!m) return undefined;
    return ctx.vars.has(m[0]) ? [ctx.vars.get(m[0])!, at + 1 + m[0].length] : undefined;
  };
  while (i < seg.length) {
    const c = seg[i]!;
    if (/\s/.test(c)) {
      flush();
      i += 1;
      continue;
    }
    if (!started) quotedStart = c === "'" || c === '"' || (c === '$' && seg[i + 1] === "'");
    started = true;
    if (c === esc && i + 1 < seg.length) {
      raw += c + seg[i + 1];
      value += seg[i + 1];
      i += 2;
      continue;
    }
    if (!ctx.ps && c === '$' && seg[i + 1] === "'") {
      // ANSI-C quoting: $'main' is main.
      let j = i + 2;
      let v = '';
      while (j < seg.length && seg[j] !== "'") {
        if (seg[j] === '\\' && j + 1 < seg.length) {
          const n = seg[j + 1]!;
          v += n === 'n' ? '\n' : n === 't' ? '\t' : n;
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
    if (c === '$') {
      const v = variable(i);
      if (v) {
        raw += seg.slice(i, v[1]);
        value += v[0];
        i = v[1];
        continue;
      }
    }
    if (c === "'") {
      const stop = endOfSingle(seg, i, ctx);
      raw += seg.slice(i, stop);
      const inner = seg.slice(i + 1, stop - (seg[stop - 1] === "'" && stop - 1 > i ? 1 : 0));
      value += ctx.ps ? inner.replace(/''/g, "'") : inner;
      i = stop;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let v = '';
      while (j < seg.length && seg[j] !== '"') {
        if (seg[j] === esc && j + 1 < seg.length && (ctx.ps || '"\\$`'.includes(seg[j + 1]!))) {
          v += seg[j + 1];
          j += 2;
        } else if (seg[j] === '$') {
          const r = variable(j);
          if (r) {
            v += r[0];
            j = r[1];
          } else {
            v += seg[j];
            j += 1;
          }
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

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const NULL_FILES = ['/dev/null', '$null', 'nul', '/dev/stdout', '/dev/stderr'];

/** Program name without folder or extension, and lower case where names ignore case. */
export function programName(word: string, ci: boolean): string {
  const base = word.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|com|ps1)$/i, '');
  return ci ? base.toLowerCase() : base;
}

function readSegment(seg: string, ctx: Ctx): SimpleCommand | undefined {
  const raw = splitWords(seg, ctx);
  const words: string[] = [];
  const writes: string[] = [];
  const reads: string[] = [];
  for (let k = 0; k < raw.length; k++) {
    const w = raw[k]!;
    if (!w.quotedStart) {
      // Output: >file, > file, >>file, 1>file, &>file, >|file; not >&2 or 2>&1.
      const out = /^(\d*|&)(>\||>>|>)(.*)$/s.exec(w.raw);
      if (out) {
        let target = out[3] ? splitWords(out[3], ctx)[0]?.value : undefined;
        let targetRaw = out[3] ?? '';
        if (!out[3] && raw[k + 1]) {
          target = raw[k + 1]!.value;
          targetRaw = raw[k + 1]!.raw;
          k += 1;
        }
        if (target && !targetRaw.startsWith('&') && !NULL_FILES.includes(target.toLowerCase())) writes.push(target);
        continue;
      }
      // Here-documents and here-strings carry text, not a file name.
      if (/^\d*<<<?/.test(w.raw)) {
        if (/^\d*<<<?-?$/.test(w.raw)) k += 1;
        continue;
      }
      const inp = /^\d*<(.*)$/s.exec(w.raw);
      if (inp) {
        const target = inp[1] ? splitWords(inp[1], ctx)[0]?.value : raw[++k]?.value;
        if (target && !target.startsWith('&')) reads.push(target);
        continue;
      }
    }
    words.push(w.value);
  }
  // Leading assignments: remember them for later commands in the same line.
  let lead = 0;
  while (lead < words.length && ASSIGNMENT.test(words[lead]!)) lead += 1;
  if (lead === words.length) {
    for (const a of words) {
      const m = ASSIGNMENT.exec(a)!;
      ctx.vars.set(m[1]!, m[2]!);
    }
    if (writes.length === 0 && reads.length === 0) return undefined;
  }
  const cmdWords = words.slice(lead);
  if (cmdWords.length) cmdWords[0] = programName(cmdWords[0]!, ctx.ci);
  return fromWords(cmdWords, seg, ctx, writes, reads);
}

/** Build a simple command from words, and queue any command it runs. */
function fromWords(words: string[], text: string, ctx: Ctx, writes: string[] = [], reads: string[] = []): SimpleCommand {
  const core = stripWrappers(words, ctx.ci);
  const cmd: SimpleCommand = { words, core, alts: [], text, writes: [...writes], reads: [...reads] };
  const prog = core[0] ?? '';
  const args = core.slice(1);
  const nonOptions = (list: string[], valued: string[] = []) => {
    const out: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const a = list[i]!;
      if (a === '--') {
        out.push(...list.slice(i + 1));
        break;
      }
      if (a.startsWith('-') && a.length > 1) {
        if (valued.includes(a)) i += 1;
        continue;
      }
      out.push(a);
    }
    return out;
  };
  const lc = prog.toLowerCase();

  // Commands that run a script given as text.
  if (SHELLS.includes(prog)) {
    const c = args.findIndex((x) => /^-[a-z]*c[a-z]*$/.test(x));
    if (c !== -1 && args[c + 1] !== undefined) nested(args[c + 1]!, ctx, false);
  } else if (lc === 'pwsh' || lc === 'powershell') {
    const c = args.findIndex((x) => /^-(c|command)$/i.test(x));
    if (c !== -1 && args[c + 1] !== undefined) nested(args.slice(c + 1).join(' '), ctx, true);
  } else if (lc === 'cmd') {
    const c = args.findIndex((x) => /^\/[ck]$/i.test(x));
    if (c !== -1 && args[c + 1] !== undefined) nested(args.slice(c + 1).join(' '), ctx, false);
  } else if (prog === 'eval') {
    nested(args.join(' '), ctx, false);
  } else if (lc === 'iex' || lc === 'invoke-expression') {
    const v = args.filter((a) => !/^-command$/i.test(a));
    nested(v.join(' '), ctx, true);
  } else if (lc === 'start-process' || lc === 'saps' || lc === 'start') {
    let file: string | undefined;
    const rest: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (/^-(filepath|f)$/i.test(a)) file = args[++i];
      else if (/^-(argumentlist|args)$/i.test(a)) rest.push(...(args[++i] ?? '').split(/[\s,]+/).filter(Boolean));
      else if (/^-/.test(a)) i += /^-(workingdirectory|verb|windowstyle|redirectstandard\w+)$/i.test(a) ? 1 : 0;
      else if (!file) file = a;
      else rest.push(...a.split(/[\s,]+/).filter(Boolean));
    }
    if (file) ctx.out.push(fromWords([programName(file, ctx.ci), ...rest], `${file} ${rest.join(' ')}`, ctx));
  } else if (prog === 'find') {
    for (let i = 0; i < args.length; i++) {
      if (/^-(exec|execdir|ok|okdir)$/.test(args[i]!)) {
        const end = args.findIndex((a, j) => j > i && (a === ';' || a === '\\;' || a === '+'));
        const inner = args.slice(i + 1, end === -1 ? undefined : end);
        if (inner.length) ctx.out.push(fromWords([programName(inner[0]!, ctx.ci), ...inner.slice(1)], inner.join(' '), ctx));
        i = end === -1 ? args.length : end;
      }
    }
  } else if (INTERPRETERS.includes(lc.replace(/[0-9.]+$/, ''))) {
    const c = args.findIndex((x) => /^-(c|e|p|r|-eval|-print)$/.test(x));
    if (c !== -1 && args[c + 1] !== undefined) scanCode(args[c + 1]!, ctx);
  } else if (lc === 'npx' && args[0] === '-c' && args[1] !== undefined) {
    nested(args[1], ctx, false);
  }

  // Files a command plainly writes or reads.
  if (prog === 'tee') cmd.writes.push(...nonOptions(args));
  if (prog === 'cp' || prog === 'mv' || prog === 'install' || prog === 'ln') {
    const t = args.findIndex((a) => a === '-t' || a.startsWith('--target-directory'));
    if (t !== -1) cmd.writes.push(args[t]!.includes('=') ? args[t]!.split('=')[1]! : args[t + 1] ?? '');
    else {
      const files = nonOptions(args, ['-S', '--suffix', '-m', '--mode', '-o', '--owner', '-g', '--group']);
      if (files.length >= 2) cmd.writes.push(files[files.length - 1]!);
    }
    if (prog === 'mv') cmd.writes.push(...nonOptions(args).slice(0, -1));
  }
  if (['rm', 'rmdir', 'touch', 'truncate', 'mkdir', 'unlink', 'shred', 'chmod', 'chown'].includes(prog)) {
    let files = nonOptions(args, ['-s', '--size', '-r', '--reference', '-m', '--mode']);
    if (prog === 'chmod' || prog === 'chown') files = files.slice(1);
    cmd.writes.push(...files);
  }
  if ((prog === 'sed' || prog === 'perl') && args.some((a) => /^-i/.test(a) || a.startsWith('--in-place') || /^-[a-z]*i/.test(a))) {
    const hasScriptOption = args.some((a) => a === '-e' || a === '-f' || a.startsWith('--expression') || a.startsWith('--file'));
    const files = nonOptions(args, ['-e', '-f', '--expression', '--file', '-l']);
    cmd.writes.push(...(hasScriptOption ? files : files.slice(1)));
  }
  if (prog === 'dd') for (const a of args) if (a.startsWith('of=')) cmd.writes.push(a.slice(3));
  if (['set-content', 'add-content', 'out-file', 'new-item', 'remove-item', 'copy-item', 'move-item', 'clear-content', 'sc', 'ac', 'ni', 'ri', 'del', 'erase', 'cpi', 'copy', 'mi', 'move'].includes(lc)) {
    const named: string[] = [];
    const pos: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (/^-(path|literalpath|filepath|destination)$/i.test(a)) named.push(args[++i] ?? '');
      else if (/^-(value|encoding|itemtype|name)$/i.test(a)) i += 1;
      else if (!a.startsWith('-')) pos.push(a);
    }
    const copyLike = ['copy-item', 'cpi', 'copy', 'move-item', 'mi', 'move'].includes(lc);
    cmd.writes.push(...named, ...(copyLike ? pos.slice(-1) : pos.slice(0, 1)));
  }
  if (READERS.includes(lc)) {
    const valued = prog === 'head' || prog === 'tail' ? ['-n', '-c'] : lc === 'get-content' || lc === 'gc' ? ['-totalcount', '-tail', '-head', '-encoding'] : [];
    cmd.reads.push(...nonOptions(args, valued).filter((a) => !/^\d+$/.test(a)));
  }

  // Other spellings: package managers and git with their global options removed.
  if (lc === 'npm' || lc === 'pnpm' || lc === 'yarn') {
    const rest = dropLeadingOptions(args, ['--prefix', '-C', '--dir', '-w', '--workspace', '--filter', '--registry', '--userconfig', '--cache', '--loglevel', '--cwd']);
    if (rest.length !== args.length) cmd.alts.push([prog, ...rest]);
  }
  if (prog === 'git') {
    const rest = dropLeadingOptions(args, GIT_VALUE_OPTIONS);
    if (rest.length !== args.length) cmd.alts.push([prog, ...rest]);
  }
  if (prog === 'cd' || prog === 'pushd' || lc === 'set-location' || lc === 'sl' || lc === 'chdir') {
    const target = nonOptions(args, ['-path', '-literalpath'])[0] ?? args.find((a, i) => /^-(path|literalpath)$/i.test(args[i - 1] ?? ''));
    if (target) cmd.cd = target;
  }
  return cmd;
}

/** Code for another interpreter: look for command text in it, at every word boundary. */
function scanCode(code: string, ctx: Ctx): void {
  let n = 0;
  for (let i = 0; i < code.length && n < 200; i++) {
    if (i > 0 && !/[\s'"`(;&|{[,=]/.test(code[i - 1]!)) continue;
    if (!/[A-Za-z./\\]/.test(code[i]!)) continue;
    n += 1;
    const first = simpleCommands(code.slice(i), { powershell: false, caseInsensitive: ctx.ci }, ctx.depth + 1)[0];
    if (first && first.words.length >= 2) {
      first.indirect = true;
      ctx.out.push(first);
    }
  }
}

function dropLeadingOptions(args: string[], valued: string[]): string[] {
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-')) {
    i += valued.includes(args[i]!) ? 2 : 1;
  }
  return args.slice(i);
}

const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'];
const INTERPRETERS = ['python', 'py', 'node', 'nodejs', 'deno', 'bun', 'perl', 'ruby', 'php', 'osascript', 'lua'];
const READERS = ['cat', 'head', 'tail', 'less', 'more', 'bat', 'nl', 'od', 'xxd', 'strings', 'source', '.', 'type', 'get-content', 'gc', 'base64', 'sort', 'uniq', 'wc', 'diff', 'cmp', 'md5sum', 'sha256sum'];

const PLAIN_WRAPPERS = ['nohup', 'builtin', 'noglob', 'exec', 'doas', 'command'];

/**
 * The words with leading wrappers removed: env (with its options and assignments), sudo, doas,
 * exec, timeout, time, nice, nohup, stdbuf, command, builtin, noglob, npx, and xargs. Claude
 * Code strips some of the same wrappers before it matches Bash permission rules.
 */
export function stripWrappers(words: string[], ci = false): string[] {
  const w = [...words];
  const name = (s: string) => programName(s, ci);
  for (let guard = 0; guard < 12 && w.length > 1; guard++) {
    const head = name(w[0]!);
    if (head === 'command' && /^-[vV]$/.test(w[1]!)) break;
    if (PLAIN_WRAPPERS.includes(head)) {
      w.shift();
      while (w.length > 1 && w[0]!.startsWith('-')) {
        const opt = w.shift()!;
        if ((head === 'doas' && opt === '-u') || (head === 'exec' && opt === '-a')) w.shift();
      }
    } else if (head === 'sudo') {
      w.shift();
      while (w.length > 1 && w[0]!.startsWith('-')) {
        const opt = w.shift()!;
        if (/^-[ugChpDrtTU]$/.test(opt) || /^--(user|group|chdir|host|prompt|role|type|close-from|other-user)$/.test(opt)) w.shift();
      }
    } else if (head === 'env') {
      w.shift();
      while (w.length > 1 && (w[0]!.startsWith('-') || ASSIGNMENT.test(w[0]!))) {
        const opt = w.shift()!;
        if (opt === '-u' || opt === '-C' || opt === '-S' || opt === '--unset' || opt === '--chdir') w.shift();
      }
    } else if (head === 'time') {
      w.shift();
      while (w.length > 1 && w[0]!.startsWith('-')) {
        const opt = w.shift()!;
        if (opt === '-o' || opt === '-f') w.shift();
      }
    } else if (head === 'nice') {
      w.shift();
      if (w[0] === '-n' || w[0] === '--adjustment') w.splice(0, 2);
      else while (w.length > 1 && w[0]!.startsWith('-')) w.shift();
    } else if (head === 'timeout') {
      w.shift();
      while (w.length > 1 && w[0]!.startsWith('-')) {
        const opt = w.shift()!;
        if ((opt === '-s' || opt === '-k' || opt === '--signal' || opt === '--kill-after') && w.length) w.shift();
      }
      w.shift(); // the duration
    } else if (head === 'stdbuf') {
      w.shift();
      while (w.length > 1 && w[0]!.startsWith('-')) {
        const opt = w.shift()!;
        if (/^-[ioe]$/.test(opt) && w.length) w.shift();
      }
    } else if (head === 'xargs') {
      w.shift();
      while (w.length > 1 && w[0]!.startsWith('-')) {
        const opt = w.shift()!;
        if (/^-[IdEsLnPa]$/.test(opt)) w.shift();
      }
    } else if (head === 'npx' || head === 'bunx' || head === 'pnpx') {
      w.shift();
      while (w.length > 1 && w[0]!.startsWith('-')) {
        const opt = w.shift()!;
        if (opt === '-p' || opt === '--package') w.shift();
      }
    } else {
      break;
    }
    if (w.length) w[0] = name(w[0]!);
  }
  return w;
}

// ---------------------------------------------------------------------------------------------
// git push

export interface PushTarget {
  /** The branch the ref lands on; undefined when the reader cannot tell. */
  branch?: string;
  force: boolean;
  /** True when the branch cannot be known from the command: --all, a wildcard, a variable. */
  uncertain?: boolean;
  /** True when the ref is the current branch (no refspec, HEAD or @). */
  current?: boolean;
}

export interface GitPush {
  force: boolean;
  remote?: string;
  /** One entry per ref pushed. Empty for a push of tags only. */
  targets: PushTarget[];
  /** The folder from `git -C <dir>`, if any. */
  dir?: string;
}

/** Git options that take a value as the next word. */
const GIT_VALUE_OPTIONS = ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix'];
const PUSH_VALUE_OPTIONS = ['--receive-pack', '--exec', '-o', '--push-option'];

/** Read a `git push` command from its core words, or undefined when it is not one. */
export function gitPush(words: string[], ci = false): GitPush | undefined {
  if (words.length === 0 || programName(words[0]!, ci) !== 'git') return undefined;
  let i = 1;
  let dir: string | undefined;
  const aliases = new Map<string, string>();
  while (i < words.length && words[i]!.startsWith('-')) {
    const w = words[i]!;
    if (w === '-C') dir = words[i + 1];
    if (w === '-c') {
      const m = /^alias\.([^=]+)=(.*)$/s.exec(words[i + 1] ?? '');
      if (m) aliases.set(m[1]!, m[2]!.replace(/^!\s*git\s+/, ''));
    }
    i += GIT_VALUE_OPTIONS.includes(w) ? 2 : 1;
  }
  let rest = words.slice(i + 1);
  const sub = words[i];
  if (sub === undefined) return undefined;
  if (sub !== 'push') {
    const a = aliases.get(sub);
    if (!a || !/^push(\s|$)/.test(a)) return undefined;
    rest = [...a.split(/\s+/).slice(1).filter(Boolean), ...rest];
  }
  let force = false;
  let all = false;
  let tagsOnly = false;
  let remote: string | undefined;
  const positional: string[] = [];
  let endOfOptions = false;
  for (let k = 0; k < rest.length; k++) {
    const w = rest[k]!;
    if (!endOfOptions && w === '--') {
      endOfOptions = true;
      continue;
    }
    if (!endOfOptions && w.startsWith('--')) {
      const [name, value] = w.split(/=(.*)/s);
      if (name === '--force' || name === '--force-with-lease' || name === '--mirror') force = true;
      if (name === '--all' || name === '--mirror' || name === '--branches') all = true;
      if (name === '--tags') tagsOnly = true;
      if (name === '--repo') remote = value ?? rest[++k];
      else if (PUSH_VALUE_OPTIONS.includes(name!) && value === undefined) k += 1;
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
  if (remote === undefined && positional.length) remote = positional.shift();
  const refspecs = positional.flatMap(expandBraces);
  const targets: PushTarget[] = [];
  if (all) targets.push({ force, uncertain: true });
  for (const spec of refspecs) {
    const plus = spec.startsWith('+');
    const s = plus ? spec.slice(1) : spec;
    const dst = s.includes(':') ? s.slice(s.lastIndexOf(':') + 1) : s;
    const f = force || plus;
    if (dst.startsWith('refs/tags/')) continue;
    if (dst === '' || dst === 'HEAD' || dst === '@') targets.push({ force: f, current: true });
    else if (/[*?$`]/.test(dst) || dst.includes('{')) targets.push({ force: f, uncertain: true });
    else targets.push({ force: f, branch: dst.replace(/^refs\/heads\//, '') });
  }
  if (refspecs.length === 0 && !all && !tagsOnly) targets.push({ force, current: true });
  return { force, ...(remote !== undefined ? { remote } : {}), targets, ...(dir !== undefined ? { dir } : {}) };
}

/** a{b,c}d becomes abd and acd. One level, which is what a refspec needs. */
function expandBraces(word: string): string[] {
  const m = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s.exec(word);
  if (!m) return [word];
  return m[2]!.split(',').flatMap((part) => expandBraces(m[1] + part + m[3]));
}
