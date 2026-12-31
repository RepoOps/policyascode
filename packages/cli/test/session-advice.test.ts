import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adviceOutput, adviseSession } from '../src/hook/advice.js';
import { runHook } from '../src/hook/claude-code.js';
import { cleanup, cli, tempDir } from './helpers.js';

// wp-201 33.11: advice for a person's own interactive sessions. A UserPromptSubmit hook reads the transcript, measures the context and the
// cost of each turn, and says when to compact or to start fresh from a handoff. It only advises: nothing changes, nothing is blocked.

interface T { ctx: number; out?: number; sidechain?: boolean }
/** A Claude Code transcript: one line per message, with the usage of each model response. `ctx` is the whole prompt of that turn. */
function transcript(turns: T[], model = 'claude-test'): string {
  const lines: string[] = [JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello' } })];
  turns.forEach((t, i) => {
    // one response written as two lines, as Claude Code does, with the same usage on both
    for (const block of [{ type: 'text', text: `turn ${i + 1}` }, { type: 'tool_use', id: `tu${i}`, name: 'Bash', input: { command: 'ls' } }]) {
      lines.push(JSON.stringify({ type: 'assistant', ...(t.sidechain ? { isSidechain: true } : {}), message: { id: `msg_${t.sidechain ? 's' : 'm'}${i}`, model, role: 'assistant', content: [block], usage: { input_tokens: 10, cache_read_input_tokens: Math.max(0, t.ctx - 110), cache_creation_input_tokens: 100, output_tokens: t.out ?? 50 } } }));
    }
  });
  return lines.join('\n') + '\n';
}

const POLICY = (ctx: string) => `---\npolicy: advice\nmodels:\n  schema: models/v1\n${ctx}default:\n  effect: auto_approve\n---\n\n# Advice\n`;

describe('session advice', () => {
  it('says nothing for a session well inside its limits, or with no turns', () => {
    expect(adviseSession(transcript([{ ctx: 20_000 }, { ctx: 30_000 }]))).toBeNull();
    expect(adviseSession('')).toBeNull();
    expect(adviseSession('not a transcript\n{"type":"user"}\n')).toBeNull();
  });

  it('warns when the context is near the limit', () => {
    // defaults: 200k window, limit at 60% = 120k, the warning at 80% of that = 96k
    const a = adviseSession(transcript([{ ctx: 50_000 }, { ctx: 100_000 }]));
    expect(a?.kind).toBe('near');
    expect(a?.message).toContain('close to the limit of 60%');
    expect(a?.message).toContain('Plan to compact');
    expect(a?.share).toBeCloseTo(0.5, 1);
  });

  it('says to compact at the limit', () => {
    const a = adviseSession(transcript([{ ctx: 60_000 }, { ctx: 125_000 }]));
    expect(a?.kind).toBe('compact');
    expect(a?.message).toContain('reached 63% of the 200000 token window, past the limit of 60%');
    expect(a?.message).toContain('Compact now (/compact)');
    expect(a?.message).toContain('This is advice only: nothing was changed');
  });

  it('says to start fresh from a handoff when far past the limit, and names the handoff file', () => {
    const a = adviseSession(transcript([{ ctx: 80_000 }, { ctx: 175_000 }]));
    expect(a?.kind).toBe('fresh');
    expect(a?.message).toContain('Start fresh from a handoff');
    expect(a?.message).toContain('Done, Remaining, Files and Decisions');
    expect(a?.message).toContain('.policyascode/handoff.md');
  });

  it('says to start fresh when a turn costs several times what it started at, and gives the cost so far when it has prices', () => {
    const prices = [{ model: 'claude-test', date: '2026-01-01', per_million: { new: 3, cached: 0.3, cache_written: 3.75, output: 15 } }];
    const turns = [{ ctx: 10_000 }, { ctx: 12_000 }, { ctx: 40_000 }, { ctx: 80_000 }, { ctx: 110_000, out: 4000 }];
    const a = adviseSession(transcript(turns), { prices, limits: { cost_per_turn_multiple: 2 }, date: '2026-12-30' });
    expect(a?.kind).toBe('fresh');
    expect(a?.message).toMatch(/a turn costs \$\d+\.\d{4}, [\d.]+ times the \$\d+\.\d{4} it started at/);
    expect(a?.message).toMatch(/The session has cost about \$\d+\.\d{2} so far\./);
    expect(a?.costUsd).toBeGreaterThan(0);
    // with no price it still advises on the window, and gives no cost
    expect(adviseSession(transcript([{ ctx: 125_000 }]))?.costUsd).toBeNull();
  });

  it('counts a response once even when its usage is on two lines, and leaves out a subagent\'s own context', () => {
    const t = transcript([{ ctx: 30_000 }, { ctx: 40_000 }]) + transcript([{ ctx: 190_000, sidechain: true }]).split('\n').slice(1).join('\n');
    const a = adviseSession(t);
    expect(a).toBeNull();
    expect(adviseSession(transcript([{ ctx: 125_000 }]))?.turns).toBe(1);
  });

  it('takes its limits from the models.context section of POLICY.md', () => {
    const dir = tempDir();
    try {
      writeFileSync(join(dir, 'POLICY.md'), POLICY('  context:\n    window_tokens: 50000\n    max_share: 0.5\n'));
      const f = join(dir, 't.jsonl');
      writeFileSync(f, transcript([{ ctx: 10_000 }, { ctx: 30_000 }]));
      const out = JSON.parse(adviceOutput({ transcript_path: f }, dir));
      expect(out.systemMessage).toContain('of the 50000 token window, past the limit of 50%');
      // a policy that cannot be read falls back to the defaults, which say nothing at 30k
      writeFileSync(join(dir, 'POLICY.md'), '---\n: : bad\n');
      expect(adviceOutput({ transcript_path: f }, dir)).toBe('');
    } finally { cleanup(dir); }
  });
});

describe('the UserPromptSubmit hook', () => {
  const setup = (turns: T[]) => {
    const dir = tempDir();
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'POLICY.md'), POLICY(''));
    const f = join(dir, 'session.jsonl');
    writeFileSync(f, transcript(turns));
    return { dir, f };
  };
  const snapshot = (dir: string) => readdirSync(dir, { recursive: true }).map(String).filter((p) => p !== '.git' && !p.startsWith('.git\\') && !p.startsWith('.git/')).sort().map((p) => { try { return `${p}:${readFileSync(join(dir, p), 'utf8').length}`; } catch { return p; } });

  it('prints the advice at the limit and changes nothing: no decision, no blocked prompt, no file written, the transcript as it was', () => {
    const { dir, f } = setup([{ ctx: 60_000 }, { ctx: 130_000 }]);
    try {
      const before = snapshot(dir);
      const text = readFileSync(f, 'utf8');
      const out = runHook(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', transcript_path: f, cwd: dir, prompt: 'go on' }), { cwd: dir });
      const o = JSON.parse(out);
      expect(Object.keys(o)).toEqual(['systemMessage']);
      expect(o.systemMessage).toContain('policyascode advice');
      expect(o.systemMessage).toContain('Compact now');
      expect(snapshot(dir)).toEqual(before);
      expect(readFileSync(f, 'utf8')).toBe(text);
    } finally { cleanup(dir); }
  });

  it('prints nothing when the session is fine, when the transcript is missing, a link or not .jsonl, and for other events', () => {
    const { dir, f } = setup([{ ctx: 20_000 }, { ctx: 30_000 }]);
    try {
      const ev = (extra: Record<string, unknown>) => runHook(JSON.stringify({ hook_event_name: 'UserPromptSubmit', cwd: dir, ...extra }), { cwd: dir });
      expect(ev({ transcript_path: f })).toBe('');
      expect(ev({ transcript_path: join(dir, 'nope.jsonl') })).toBe('');
      expect(ev({ transcript_path: join(dir, 'POLICY.md') })).toBe('');
      expect(ev({})).toBe('');
      const big = setup([{ ctx: 190_000 }]);
      try {
        expect(runHook(JSON.stringify({ hook_event_name: 'SessionStart', transcript_path: big.f, cwd: big.dir }), { cwd: big.dir })).toBe('');
        expect(runHook(JSON.stringify({ hook_event_name: 'UserPromptSubmit', transcript_path: big.f, cwd: big.dir }), { cwd: big.dir })).toContain('Start fresh from a handoff');
      } finally { cleanup(big.dir); }
    } finally { cleanup(dir); }
  });

  it('runs from the command line: the advice goes to stdout and the exit code is 0', async () => {
    const { dir, f } = setup([{ ctx: 60_000 }, { ctx: 175_000 }]);
    try {
      const input = JSON.stringify({ hook_event_name: 'UserPromptSubmit', transcript_path: f, cwd: dir });
      const { Readable } = await import('node:stream');
      const realStdin = Object.getOwnPropertyDescriptor(process, 'stdin');
      Object.defineProperty(process, 'stdin', { value: Readable.from([Buffer.from(input)]), configurable: true });
      try {
        const r = await cli(['hook', 'claude-code', '--cwd', dir]);
        expect(r.code).toBe(0);
        expect(JSON.parse(r.out).systemMessage).toContain('Start fresh from a handoff');
      } finally { if (realStdin) Object.defineProperty(process, 'stdin', realStdin); }
    } finally { cleanup(dir); }
  });
});
