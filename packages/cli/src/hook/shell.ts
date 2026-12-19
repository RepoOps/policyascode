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
  /** The home folder, for ~ and $HOME. */
  home?: string;
  /** The working folder, for $PWD, $(pwd) and `pwd`. */
  pwd?: string;
}

export interface Copy {
  sources: string[];
  dest: string;
  /** -t DIR: every source lands inside dest. */
  intoDir?: boolean;
  /** -T: dest is replaced by the source itself, never a folder to copy into. */
  noTargetDir?: boolean;
}

/** What a git command can change, for the hook to check with git itself. */
export type GitCheck =
  /** Working tree files under `paths` (all when absent) end up as in `ref`, or as in the index. */
  | { kind: 'diff'; ref?: string; paths?: string[]; refOrPath?: boolean }
  /** The changes of these commits are applied (cherry-pick) or undone (revert). */
  | { kind: 'commits'; commits: string[] }
  /** A stash is applied. */
  | { kind: 'stash'; stash?: string }
  /** The tree is merged with or rebased onto `ref` (or the upstream). */
  | { kind: 'merge'; ref?: string }
  /** Untracked files are deleted. */
  | { kind: 'clean' };

export interface GitTouch {
  /** Paths a git command writes: checkout or restore of files, rm, mv, stash push, apply. */
  paths: string[];
  /** What git would change, checked against the protected files by running git. */
  check?: GitCheck;
  /** Patch files whose targets the command writes. */
  patches?: string[];
  /** The paths are deleted or moved away (git rm, git mv). */
  remove?: boolean;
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
  /** Files or folders the command deletes or moves away: rm, mv sources, Remove-Item, git rm. */
  removes: string[];
  /** cp, mv, rsync and the like: what lands where. Resolved against the disk by the hook. */
  copies: Copy[];
  /** Found by scanning code another interpreter runs, not parsed as a command. */
  indirect?: boolean;
  /** For cd, pushd and Set-Location: the folder it moves to. */
  cd?: string;
  /** For git commands that change files in the working tree. */
  git?: GitTouch;
  /** `policyascode build` or `diff`-free rebuild: it rewrites the hook entry. */
  policyBuild?: boolean;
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
  if (opts.home !== undefined && !ctx.vars.has('HOME')) ctx.vars.set('HOME', opts.home);
  if (opts.pwd !== undefined && !ctx.vars.has('PWD')) ctx.vars.set('PWD', opts.pwd);
  // Line continuations.
  let src = ctx.ps ? line.replace(/`\r?\n/g, ' ') : line.replace(/\\\r?\n/g, ' ');
  if (!ctx.ps) {
    // Function bodies run when the function is called: read them as a group of commands.
    src = src.replace(/(^|[;&|\n]\s*)(?:function\s+)?[A-Za-z_][\w-]*\s*\(\s*\)\s*\{/g, '$1{ ').replace(/(^|[;&|\n]\s*)function\s+[A-Za-z_][\w-]*\s*\{/g, '$1{ ');
    heredocsToInterpreters(src, ctx);
  }
  for (const seg of segments(src, ctx)) {
    const cmd = readSegment(seg, ctx);
    if (cmd) ctx.out.push(cmd);
  }
  return ctx.out;
}

function nested(script: string, ctx: Ctx, ps = ctx.ps): void {
  ctx.out.push(...simpleCommands(script, { powershell: ps, caseInsensitive: ctx.ci }, ctx.depth + 1, new Map(ctx.vars)));
}

/** A here-document fed to python, node and the like: scan its body for command text. */
function heredocsToInterpreters(src: string, ctx: Ctx): void {
  const lines = src.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^(.*?)<<-?\s*(['"]?)([A-Za-z_][\w]*)\2/.exec(lines[i]!);
    if (!m) continue;
    const end = lines.findIndex((l, j) => j > i && l.trim() === m[3]);
    const body = lines.slice(i + 1, end === -1 ? undefined : end).join('\n');
    const head = m[1]!.split(/[;&|]/).pop()!.trim().split(/\s+/);
    const prog = programName(head[0] ?? '', ctx.ci).toLowerCase().replace(/[0-9.]+$/, '');
    if (INTERPRETERS.includes(prog)) scanCode(body, ctx);
  }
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
  return fromWords(cmdWords, seg, ctx, writes.map((w) => expandPath(w, ctx)), reads.map((r) => expandPath(r, ctx)));
}

/** ~, $HOME, $PWD, $(pwd) and `pwd` in a path, where the line or the session says what they are. */
function expandPath(p: string, ctx: Ctx): string {
  let out = p;
  const home = ctx.vars.get('HOME');
  const pwd = ctx.vars.get('PWD');
  if (home !== undefined && (out === '~' || out.startsWith('~/') || out.startsWith('~\\'))) out = home + out.slice(1);
  if (pwd !== undefined) out = out.replace(/\$\(pwd\)|`pwd`|\$\{PWD\}|\$PWD\b/g, pwd);
  if (home !== undefined) out = out.replace(/\$\{HOME\}|\$HOME\b/g, home);
  if (ctx.ps) {
    if (home !== undefined) out = out.replace(/\$(env:)?(HOME|USERPROFILE)\b/gi, home);
    if (pwd !== undefined) out = out.replace(/\$PWD\b/gi, pwd);
  }
  return out;
}

/** Build a simple command from words, and queue any command it runs. */
function fromWords(words: string[], text: string, ctx: Ctx, writes: string[] = [], reads: string[] = []): SimpleCommand {
  // env -S 'cmd args': env splits the string and runs it.
  if (programName(words[0] ?? '', ctx.ci) === 'env') {
    const k = words.findIndex((w) => w === '-S' || w === '--split-string' || w.startsWith('--split-string='));
    if (k !== -1) {
      const str = words[k]!.includes('=') ? words[k]!.split(/=(.*)/s)[1]! : words[k + 1];
      if (str) nested(str, ctx, false);
    }
  }
  const core = stripWrappers(words, ctx.ci);
  const cmd: SimpleCommand = { words, core, alts: [], text, writes: [...writes], reads: [...reads], removes: [], copies: [] };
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
  const expand = (list: string[]) => list.map((x) => expandPath(x, ctx));

  // PowerShell script blocks: { ... } passed to Invoke-Command, ForEach-Object and the like.
  if (ctx.ps) {
    const open = args.indexOf('{');
    const close = args.lastIndexOf('}');
    if (open !== -1) nested(args.slice(open + 1, close > open ? close : undefined).join(' '), ctx, true);
    const enc = args.findIndex((a) => /^-(e|ec|enc|encodedcommand)$/i.test(a));
    if ((lc === 'pwsh' || lc === 'powershell') && enc !== -1 && args[enc + 1]) nested(decodeUtf16(args[enc + 1]!), ctx, true);
  }
  if ((lc === 'pwsh' || lc === 'powershell') && !ctx.ps) {
    const enc = args.findIndex((a) => /^-(e|ec|enc|encodedcommand)$/i.test(a));
    if (enc !== -1 && args[enc + 1]) nested(decodeUtf16(args[enc + 1]!), ctx, true);
  }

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
  if (prog === 'tee') cmd.writes.push(...expand(nonOptions(args)));
  if (['cp', 'mv', 'install', 'ln', 'rsync', 'scp'].includes(prog)) {
    const valued = ['-t', '--target-directory', '-S', '--suffix', '-m', '--mode', '-o', '--owner', '-g', '--group', '-e', '--rsh', '--exclude', '--include', '--filter', '-f'];
    const files = expand(nonOptions(args, valued));
    const t = args.findIndex((a) => a === '-t' || a.startsWith('--target-directory'));
    const noTargetDir = args.some((a) => a === '-T' || a === '--no-target-directory');
    if (t !== -1) {
      const dir = expandPath(args[t]!.includes('=') ? args[t]!.split('=')[1]! : args[t + 1] ?? '', ctx);
      cmd.copies.push({ sources: files.filter((f) => f !== dir), dest: dir, intoDir: true });
    } else if (files.length >= 2) {
      cmd.copies.push({ sources: files.slice(0, -1), dest: files[files.length - 1]!, ...(noTargetDir ? { noTargetDir: true } : {}) });
    }
    if (prog === 'mv') cmd.removes.push(...(t !== -1 ? files : files.slice(0, -1)));
  }
  if (['rm', 'rmdir', 'unlink', 'shred'].includes(prog)) cmd.removes.push(...expand(nonOptions(args)));
  if (['touch', 'truncate', 'mkdir', 'chmod', 'chown'].includes(prog)) {
    let files = nonOptions(args, ['-s', '--size', '-r', '--reference', '-m', '--mode']);
    if (prog === 'chmod' || prog === 'chown') files = files.slice(1);
    cmd.writes.push(...expand(files));
  }
  if ((prog === 'sed' || prog === 'perl') && args.some((a) => /^-i/.test(a) || a.startsWith('--in-place') || /^-[a-z]*i/.test(a))) {
    const hasScriptOption = args.some((a) => a === '-e' || a === '-f' || a.startsWith('--expression') || a.startsWith('--file'));
    const files = nonOptions(args, ['-e', '-f', '--expression', '--file', '-l']);
    cmd.writes.push(...expand(hasScriptOption ? files : files.slice(1)));
  }
  if (prog === 'dd') for (const a of args) if (a.startsWith('of=')) cmd.writes.push(expandPath(a.slice(3), ctx));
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
    const removeLike = ['remove-item', 'ri', 'del', 'erase'].includes(lc);
    if (copyLike) {
      const src: string[] = [];
      const loose: string[] = [];
      let to: string | undefined;
      for (let i = 0; i < args.length; i++) {
        const x = args[i]!;
        if (/^-destination$/i.test(x)) to = args[++i];
        else if (/^-(path|literalpath)$/i.test(x)) src.push(args[++i] ?? '');
        else if (/^-(filter|include|exclude)$/i.test(x)) i += 1;
        else if (!x.startsWith('-')) loose.push(x);
      }
      if (to === undefined) to = loose.pop();
      const sources = expand([...src, ...loose]);
      if (to !== undefined && sources.length) cmd.copies.push({ sources, dest: expandPath(to, ctx) });
    } else {
      (removeLike ? cmd.removes : cmd.writes).push(...expand([...named, ...pos.slice(0, 1)]));
    }
    if (lc === 'move-item' || lc === 'mi' || lc === 'move') cmd.removes.push(...expand(pos.slice(0, -1)));
  }
  if (prog === 'cp' || prog === 'install' || prog === 'ln' || prog === 'rsync' || prog === 'scp') {
    for (const c of cmd.copies) cmd.reads.push(...c.sources);
  }
  if (['grep', 'egrep', 'fgrep', 'rg', 'ag', 'awk', 'gawk', 'sed'].includes(prog) && !(prog === 'sed' && args.some((a) => /^-[a-z]*i/.test(a) || a.startsWith('--in-place')))) {
    const hasScript = args.some((a) => a === '-e' || a === '-f' || a.startsWith('--regexp') || a.startsWith('--file') || a.startsWith('--expression'));
    const files = nonOptions(args, ['-e', '-f', '--regexp', '--file', '--expression', '-m', '-A', '-B', '-C', '-g', '--glob', '-t', '--type', '-F', '-v', '--include', '--exclude']);
    cmd.reads.push(...expand(hasScript ? files : files.slice(1)));
  }
  if (prog === 'curl' || prog === 'wget') {
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if ((prog === 'curl' && (a === '-o' || a === '--output')) || (prog === 'wget' && (a === '-O' || a === '--output-document'))) cmd.writes.push(expandPath(args[i + 1] ?? '', ctx));
      else if (a.startsWith('--output=') || a.startsWith('--output-document=')) cmd.writes.push(expandPath(a.split(/=(.*)/s)[1]!, ctx));
      else if (prog === 'curl' && /^-[A-Za-z]*o$/.test(a) && a.length > 2) cmd.writes.push(expandPath(args[i + 1] ?? '', ctx));
    }
  }
  if (prog === 'git') {
    const touch = gitTouches(args);
    if (touch) cmd.git = { ...touch, paths: expand(touch.paths), ...(touch.patches ? { patches: expand(touch.patches) } : {}) };
  }
  if (isPolicyascodeBuild(core, ctx.ci)) cmd.policyBuild = true;
  if (READERS.includes(lc)) {
    const valued = prog === 'head' || prog === 'tail' ? ['-n', '-c'] : lc === 'get-content' || lc === 'gc' ? ['-totalcount', '-tail', '-head', '-encoding'] : [];
    cmd.reads.push(...expand(nonOptions(args, valued).filter((a) => !/^\d+$/.test(a))));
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
  // Infrastructure, cloud and deploy CLIs take options before the subcommand: kubectl -n prod delete,
  // terraform -chdir=infra apply, aws --profile prod iam. A rule names the command without them.
  const globals = CLI_GLOBAL_OPTIONS[lc];
  if (globals) {
    const rest = dropLeadingOptions(args, globals);
    if (rest.length !== args.length) cmd.alts.push([prog, ...rest]);
  }
  // cargo +nightly publish: the toolchain word comes before the subcommand.
  if ((lc === 'cargo' || lc === 'rustup') && args[0]?.startsWith('+')) cmd.alts.push([prog, ...args.slice(1)]);
  // python -m twine upload runs twine: name it as a program, so a rule on twine upload sees it.
  if ((lc === 'python' || lc === 'python3' || lc === 'py' || lc === 'pipx') && args.length >= 2) {
    const m = lc === 'pipx' ? (args[0] === 'run' ? 1 : -1) : args.findIndex((a) => a === '-m');
    const mod = m >= 0 ? args[lc === 'pipx' ? m : m + 1] : undefined;
    if (mod && /^[A-Za-z0-9_.-]+$/.test(mod)) cmd.alts.push([mod, ...args.slice((lc === 'pipx' ? m : m + 1) + 1)]);
  }
  if (prog === 'cd' || prog === 'pushd' || lc === 'set-location' || lc === 'sl' || lc === 'chdir') {
    const target = nonOptions(args, ['-path', '-literalpath'])[0] ?? args.find((a, i) => /^-(path|literalpath)$/i.test(args[i - 1] ?? ''));
    if (target) cmd.cd = target;
  }
  return cmd;
}

/** Code for another interpreter: look for command text in it, at every word boundary. */
function scanCode(raw: string, ctx: Ctx): void {
  // 'npm ' + 'publish' is npm publish.
  const code = raw.replace(/(['"])\s*\+\s*\1/g, '');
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

/** Options that take a value, before the subcommand, for CLIs that act on infrastructure, clouds and deploys. A `--name=value` option is one word and needs no entry. */
const CLI_GLOBAL_OPTIONS: Record<string, string[]> = {
  terraform: [],
  tofu: [],
  kubectl: ['-n', '--namespace', '--context', '--kubeconfig', '-s', '--server', '--cluster', '--user', '--as', '--as-group', '--token', '--certificate-authority', '--client-certificate', '--client-key', '--request-timeout', '-v', '--v', '--cache-dir', '--profile'],
  helm: ['-n', '--namespace', '--kube-context', '--kubeconfig', '--kube-apiserver', '--kube-as-user', '--kube-token', '--kube-ca-file', '--registry-config', '--repository-cache', '--repository-config', '--burst-limit'],
  aws: ['--profile', '--region', '--endpoint-url', '--output', '--query', '--color', '--ca-bundle', '--cli-read-timeout', '--cli-connect-timeout'],
  gcloud: ['--project', '--account', '--format', '--impersonate-service-account', '--configuration', '--billing-project', '--verbosity'],
  az: ['--subscription', '--output', '-o', '--query'],
  docker: ['-H', '--host', '--context', '-c', '--config', '-l', '--log-level', '--tlscacert', '--tlscert', '--tlskey'],
  podman: ['--connection', '-c', '--url', '--root', '--runroot', '--log-level'],
  vercel: ['--scope', '-S', '--token', '-t', '--cwd', '-A', '--local-config', '-Q', '--global-config'],
  netlify: ['--auth', '--site', '-s', '--filter'],
  fly: ['-a', '--app', '-c', '--config', '-t', '--access-token', '-o', '--org'],
  flyctl: ['-a', '--app', '-c', '--config', '-t', '--access-token', '-o', '--org'],
  heroku: ['-a', '--app', '-r', '--remote'],
  pulumi: ['--cwd', '-C', '--stack', '-s', '--color'],
  supabase: ['--workdir'],
  stripe: ['--api-key', '--project-name', '-p', '--config', '--color', '--log-level', '--device-name'],
  wrangler: ['-c', '--config', '-e', '--env', '--cwd'],
  gh: ['-R', '--repo', '--hostname'],
  glab: ['-R', '--repo'],
};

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

function decodeUtf16(b64: string): string {
  try {
    return Buffer.from(b64, 'base64').toString('utf16le');
  } catch {
    return '';
  }
}

/** `policyascode build`, however it is started: it rewrites the hook entry. */
function isPolicyascodeBuild(core: string[], ci: boolean): boolean {
  let i = 0;
  const name = (w: string | undefined) => (w === undefined ? '' : programName(w, ci).toLowerCase());
  if (name(core[0]) === 'node') i = 1;
  const w = core[i] ?? '';
  const isCli = /(^|[\\/])(policyascode|@policyascode[\\/]cli)(@[^\s\\/]*)?$/i.test(w) || /(policyascode|cli)[\\/]dist[\\/]cli\.js$/i.test(w) || name(w) === 'policyascode';
  if (!isCli) return false;
  return core.slice(i + 1).some((a) => a === 'build');
}

const GIT_PATH_VALUED = ['-s', '--source', '-m', '--message', '-b', '-B', '--conflict', '--pathspec-from-file', '--orphan'];

/** The files a git command changes in the working tree, or that it may change any file. */
export function gitTouches(args: string[]): GitTouch | undefined {
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-')) i += GIT_VALUE_OPTIONS.includes(args[i]!) ? 2 : 1;
  const sub = args[i];
  const rest = args.slice(i + 1);
  const dash = rest.indexOf('--');
  const plain = (list: string[]) => {
    const out: string[] = [];
    for (let k = 0; k < list.length; k++) {
      const a = list[k]!;
      if (a.startsWith('-')) {
        if (GIT_PATH_VALUED.includes(a)) k += 1;
        continue;
      }
      out.push(a);
    }
    return out;
  };
  const optionValue = (names: string[]) => {
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k]!;
      for (const n of names) {
        if (a === n) return rest[k + 1];
        if (a.startsWith(n + '=')) return a.slice(n.length + 1);
      }
    }
    return undefined;
  };
  switch (sub) {
    case 'checkout': {
      if (dash !== -1) {
        const before = plain(rest.slice(0, dash));
        const paths = rest.slice(dash + 1);
        return { paths, check: { kind: 'diff', ...(before[0] ? { ref: before[0] } : {}), paths } };
      }
      const pos = plain(rest);
      // A branch switch; -b with no start point changes no file.
      if (rest.some((a) => a === '-b' || a === '-B' || a === '--orphan') && pos.length === 0) return undefined;
      if (pos.length === 0) return undefined;
      // Without `--`, the first word is a commit if it names one and a path otherwise; the
      // hook asks git which.
      return { paths: pos.slice(1), check: { kind: 'diff', ref: pos[0]!, refOrPath: true, ...(pos.length > 1 ? { paths: pos.slice(1) } : {}) } };
    }
    case 'restore': {
      const paths = dash !== -1 ? rest.slice(dash + 1) : plain(rest);
      const ref = optionValue(['--source', '-s']);
      return { paths, check: { kind: 'diff', ...(ref ? { ref } : {}), paths } };
    }
    case 'rm':
    case 'mv':
      return { paths: dash !== -1 ? [...plain(rest.slice(0, dash)), ...rest.slice(dash + 1)] : plain(rest), remove: true };
    case 'switch': {
      const pos = plain(rest.filter((a) => a !== '-c' && a !== '-C' && a !== '--create'));
      if (rest.some((a) => a === '-c' || a === '-C' || a === '--create') && pos.length <= 1) return undefined;
      return { paths: [], check: { kind: 'diff', ref: pos[pos.length - 1] ?? 'HEAD' } };
    }
    case 'reset': {
      const pos = plain(rest.slice(0, dash === -1 ? undefined : dash));
      if (rest.includes('--hard') || rest.includes('--merge') || rest.includes('--keep')) return { paths: [], check: { kind: 'diff', ref: pos[0] ?? 'HEAD' } };
      return undefined; // --soft and --mixed leave the working tree alone
    }
    case 'stash': {
      const action = rest[0] && !rest[0].startsWith('-') ? rest[0] : 'push';
      const tail = rest[0] === action ? rest.slice(1) : rest;
      if (action === 'pop' || action === 'apply') {
        const ref = plain(tail)[0];
        return { paths: [], check: { kind: 'stash', ...(ref ? { stash: ref } : {}) } };
      }
      if (action !== 'push' && action !== 'save') return undefined;
      const d = tail.indexOf('--');
      const paths = action === 'push' ? (d !== -1 ? tail.slice(d + 1) : plain(tail)) : [];
      return { paths, check: { kind: 'diff', ref: 'HEAD', ...(paths.length ? { paths } : {}) } };
    }
    case 'clean':
      return { paths: [], check: { kind: 'clean' } };
    case 'apply':
    case 'am':
      return { paths: [], patches: plain(rest) };
    case 'merge':
    case 'rebase':
    case 'pull': {
      const pos = plain(rest);
      const ref = sub === 'pull' ? (pos.length >= 2 ? `${pos[0]}/${pos[1]}` : undefined) : pos[pos.length - 1];
      return { paths: [], check: { kind: 'merge', ...(ref ? { ref } : {}) } };
    }
    case 'cherry-pick':
    case 'revert':
      return { paths: [], check: { kind: 'commits', commits: plain(rest).length ? plain(rest) : ['HEAD'] } };
    default:
      return undefined;
  }
}

export { expandBraces };
