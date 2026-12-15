/**
 * Refusals that Claude Code's own permission entries make, found in the session transcript.
 *
 * A call refused by a `Read(...)` or `Edit(...)` entry in permissions.deny starts no hook, so the
 * PreToolUse hook never sees it (checked with Claude Code 2.1.321). The refusal is in the
 * transcript: the tool call, and a tool_result error with PERMISSION_REFUSAL as its text. At the
 * end of a turn (Stop) and of a session (SessionEnd) `hook claude-code` reads the transcript,
 * pairs each such result with its call, checks the call against POLICY.md as the PreToolUse
 * hook would, and reports each call a deny rule matches. A refusal no deny rule explains, such
 * as one from an entry someone wrote by hand, is left out.
 *
 * Each refusal goes out with the call's tool_use_id as its id, so one that is reported twice
 * (at Stop and again at SessionEnd) is recorded once. A refusal by the PreToolUse hook has
 * another text ("PreToolUse:<tool> hook error: ...") and was reported when it happened.
 *
 * It reads nothing unless reporting is on, reads at most MAX_TRANSCRIPT_BYTES from the end of
 * the file, only a regular file (not a link), and never prints what the transcript holds.
 */
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { check, type HookInput, type HookOptions } from './core.js';
import { reportConfig, reportRefusals, TRANSCRIPT_TIMEOUT_MS, type Refusal } from './report.js';

/** The tool_result text Claude Code 2.1.321 writes when a Read or Edit permission entry refuses a call. */
export const PERMISSION_REFUSAL = 'File is in a directory that is denied by your permission settings.';

/** The most of the transcript read, from its end. */
export const MAX_TRANSCRIPT_BYTES = 20 * 1024 * 1024;

/** The file tools a Read or Edit entry refuses. */
const FILE_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** One call a permission entry refused, as the transcript records it. */
export interface RefusedCall {
  id: string;
  tool_name: string;
  tool_input: Record<string, unknown>;
  /** The result line's timestamp, when it has one. */
  timestamp?: string;
}

/**
 * The end of the transcript as text: at most `max` bytes, starting at a whole line. Undefined
 * when the path is not a regular .jsonl file (a link, a folder, a device) or cannot be read.
 */
export function readTranscriptTail(path: string, max = MAX_TRANSCRIPT_BYTES): string | undefined {
  if (!/\.jsonl$/i.test(path)) return undefined;
  let fd: number | undefined;
  try {
    const l = lstatSync(path);
    if (!l.isFile() || l.isSymbolicLink()) return undefined;
    fd = openSync(path, 'r');
    const st = fstatSync(fd);
    if (!st.isFile()) return undefined;
    // One byte more than the cap, so a cut that lands at a line start keeps that line.
    const start = Math.max(0, st.size - max - 1);
    const buf = Buffer.alloc(st.size - start);
    let got = 0;
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, start + got);
      if (n === 0) break;
      got += n;
    }
    let text = buf.subarray(0, got).toString('utf8');
    // Drop the piece before the first line break: part of a line, or the extra byte alone.
    if (start > 0) {
      const nl = text.indexOf('\n');
      text = nl < 0 ? '' : text.slice(nl + 1);
    }
    return text;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('');
  return '';
}

/** True when a tool_result is Claude Code's refusal by a permission entry, and nothing else. */
export function isPermissionRefusal(content: unknown): boolean {
  const t = resultText(content).trim();
  return t === PERMISSION_REFUSAL || t === `<tool_use_error>${PERMISSION_REFUSAL}</tool_use_error>`;
}

/**
 * The file tool calls a permission entry refused, from transcript lines. With `promptId`, only
 * those whose result belongs to that prompt (the turn a Stop hook ends). Lines that are not JSON
 * are skipped. Each call appears once.
 */
export function refusedCalls(text: string, o: { promptId?: string } = {}): RefusedCall[] {
  const uses = new Map<string, { name: string; input: Record<string, unknown> }>();
  const results: Array<{ id: string; timestamp?: string }> = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let j: { type?: unknown; message?: { content?: unknown }; promptId?: unknown; timestamp?: unknown };
    try {
      j = JSON.parse(line) as typeof j;
    } catch {
      continue;
    }
    if (!j || typeof j !== 'object') continue;
    const content = j.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content as Array<Record<string, unknown>>) {
      if (!c || typeof c !== 'object') continue;
      if (j.type === 'assistant' && c.type === 'tool_use' && typeof c.id === 'string' && typeof c.name === 'string') {
        const input = c.input && typeof c.input === 'object' && !Array.isArray(c.input) ? (c.input as Record<string, unknown>) : {};
        uses.set(c.id, { name: c.name, input });
      }
      if (j.type === 'user' && c.type === 'tool_result' && c.is_error === true && typeof c.tool_use_id === 'string' && isPermissionRefusal(c.content)) {
        if (o.promptId !== undefined && j.promptId !== o.promptId) continue;
        if (seen.has(c.tool_use_id)) continue;
        seen.add(c.tool_use_id);
        results.push({ id: c.tool_use_id, ...(typeof j.timestamp === 'string' ? { timestamp: j.timestamp } : {}) });
      }
    }
  }
  const out: RefusedCall[] = [];
  for (const r of results) {
    const use = uses.get(r.id);
    if (!use || !FILE_TOOLS.has(use.name)) continue;
    out.push({ id: r.id, tool_name: use.name, tool_input: use.input, ...(r.timestamp ? { timestamp: r.timestamp } : {}) });
  }
  return out;
}

/**
 * The refusal to report for one refused call: the deny rule the PreToolUse hook would have
 * applied to it. Undefined when no deny rule matches.
 */
export function refusalFor(call: RefusedCall, cwd: string | undefined, opts: HookOptions, sessionId?: string): Refusal | undefined {
  let v;
  try {
    v = check({ hook_event_name: 'PreToolUse', tool_name: call.tool_name, tool_input: call.tool_input, ...(cwd ? { cwd } : {}) }, opts);
  } catch {
    return undefined;
  }
  if (!v || v.effect !== 'deny' || !v.rule || !v.action || !v.digest) return undefined;
  return { action: v.action, rule: v.rule, digest: v.digest, callId: call.id, ...(sessionId ? { sessionId } : {}), ...(call.timestamp ? { occurredAt: call.timestamp } : {}) };
}

/** True for the hook events whose input names the transcript this module reads. */
export function isTranscriptEvent(input: HookInput): boolean {
  return input.hook_event_name === 'Stop' || input.hook_event_name === 'SessionEnd';
}

/**
 * Report the permission entry refusals in a Stop or SessionEnd hook's transcript. Stop reports
 * the turn that just ended; SessionEnd reports the whole transcript (the last
 * MAX_TRANSCRIPT_BYTES of it). Does nothing, and reads nothing, while reporting is off. Never
 * throws; returns a sentence for stderr when a report did not land.
 */
export async function reportTranscriptRefusals(
  input: HookInput,
  opts: HookOptions,
  o: { env: Record<string, string | undefined>; fetch?: typeof fetch; userAgent: string; maxBytes?: number; timeoutMs?: number; home?: string },
): Promise<{ reported: number; problem?: string }> {
  try {
    if (reportConfig(o.env, o.home) === undefined) return { reported: 0 };
    const path = typeof input.transcript_path === 'string' ? input.transcript_path : undefined;
    if (!path) return { reported: 0 };
    const text = readTranscriptTail(path, o.maxBytes);
    if (text === undefined) return { reported: 0 };
    const promptId = input.hook_event_name === 'Stop' && typeof input.prompt_id === 'string' ? input.prompt_id : undefined;
    const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : undefined;
    const sessionId = typeof input.session_id === 'string' ? input.session_id : undefined;
    const refusals = refusedCalls(text, promptId !== undefined ? { promptId } : {})
      .map((c) => refusalFor(c, cwd, opts, sessionId))
      .filter((r): r is Refusal => r !== undefined);
    if (refusals.length === 0) return { reported: 0 };
    const sent = await reportRefusals(refusals, 'claude_code', { env: o.env, userAgent: o.userAgent, timeoutMs: o.timeoutMs ?? TRANSCRIPT_TIMEOUT_MS, ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.home ? { home: o.home } : {}) });
    return sent.sent ? { reported: refusals.length } : { reported: 0, ...(sent.problem ? { problem: sent.problem } : {}) };
  } catch {
    // The message could quote the transcript; say only that it failed.
    return { reported: 0, problem: 'policyascode: the refusals in the transcript could not be reported.' };
  }
}
