import { describe, expect, it } from 'vitest';
import { cleanup, cli, tempDir } from './helpers.js';

describe('the paid step', () => {
  it('preview says it needs PromptReports, links to sign-up and exits 1', async () => {
    const r = await cli(['preview']);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toContain('needs a PromptReports account');
    expect(r.err).toContain('https://promptreports.ai/signin/');
    expect(r.err).toContain('https://promptreports.ai/pricing/');
  });

  it('mcp --connect says it needs PromptReports and exits 1 without starting a server', async () => {
    const r = await cli(['mcp', '--connect']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('needs a PromptReports account');
    expect(r.err).toContain('https://promptreports.ai/signin/');
  });

  it('--connect works only with mcp', async () => {
    const r = await cli(['build', '--connect']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('--connect works with mcp');
  });

  it('no other command mentions an account', async () => {
    const dir = tempDir();
    try {
      for (const args of [['init'], ['test'], ['build'], ['diff'], ['validate']]) {
        const r = await cli([...args, '--cwd', dir]);
        expect(`${r.out}\n${r.err}`).not.toMatch(/account|sign.?up|sign in/i);
      }
    } finally {
      cleanup(dir);
    }
  });

  it('help names the two steps that need an account', async () => {
    const r = await cli(['--help']);
    expect(r.out).toContain('preview');
    expect(r.out).toContain('Only preview, init --from-org and\nmcp --connect need a PromptReports account.');
  });
});
