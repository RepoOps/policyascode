import { HOLD_LEGEND, holdsFor } from '../enforcement/index.js';
import { SECTION_TARGETS, TargetError } from '../targets/index.js';
import { built } from '../ui/screens.js';
import { UsageError, compileAll, fsContext, loadWithTargets, selectTargets, table, writeOutput, type CommandOptions } from './shared.js';

export async function buildCommand(opts: CommandOptions): Promise<number> {
  const loaded = await loadWithTargets(opts, false);
  if (!loaded) return 1;
  const { policy, extra } = loaded;
  const ctx = fsContext(opts.cwd, opts);
  let compiled;
  try {
    compiled = compileAll(policy, ctx, selectTargets(policy, ctx, opts.target, extra));
  } catch (e) {
    if (e instanceof UsageError || e instanceof TargetError) {
      opts.io.err(`error: ${e.message}`);
      return 1;
    }
    throw e;
  }

  const wrote: string[] = [];
  const notes: string[] = [];
  let same = 0;
  const { screen } = opts.io;
  const say = (l: string) => { if (!screen) opts.io.out(l); };
  const count = (changed: boolean, path: string) => (changed ? void wrote.push(path) : void same++);
  if (policy.generated) {
    const changed = writeOutput(opts.cwd, policy.generated);
    count(changed, policy.generated.path);
    say(`${changed ? 'wrote    ' : 'unchanged'} ${policy.generated.path} (from ${policy.source})`);
  }
  for (const c of compiled) {
    for (const f of c.files) {
      const changed = writeOutput(opts.cwd, f);
      if (!f.internal) count(changed, f.path);
      if (!f.internal) say(`${changed ? 'wrote    ' : 'unchanged'} ${f.path} (${c.target.name})`);
      for (const n of f.notes ?? []) {
        notes.push(n);
        say(`  note: ${n}`);
      }
    }
  }

  if (screen) {
    const agents = compiled.filter((c) => !SECTION_TARGETS.includes(c.target) && c.target.name !== 'json');
    screen.print(built({ targets: agents.map((c) => ({ name: c.target.name, holds: holdsFor(policy, c.target, ctx) })), wrote, unchanged: same, notes, rules: policy.rules.length }));
    return 0;
  }
  opts.io.out('');
  // A section target carries no agent rules, so it has no column in the table.
  const agentTargets = compiled.filter((c) => !SECTION_TARGETS.includes(c.target));
  if (agentTargets.length === 0) {
    // Only section targets were built: there is no agent rule table to show.
  } else if (policy.rules.length === 0) {
    opts.io.out('No rules yet. Prose was written to each target.');
  } else {
    const header = ['rule', ...agentTargets.map((c) => c.target.name)];
    const held = agentTargets.map((c) => holdsFor(policy, c.target, ctx));
    const rows = policy.rules.map((r) => [r.id, ...held.map((m) => m.get(r.id) ?? 'advice')]);
    for (const line of table([header, ...rows])) opts.io.out(line);
    opts.io.out('');
    opts.io.out(HOLD_LEGEND);
    const names = new Set(compiled.map((c) => c.target.name));
    const hooked = (name: string) => names.has(name) && compiled.find((c) => c.target.name === name)!.target.enforces(policy, ctx).length > 0;
    if (names.has('claude-code')) {
      opts.io.out('claude-code: a PreToolUse hook in .claude/settings.json checks each tool call against POLICY.md before it runs.');
    }
    if (hooked('codex')) {
      opts.io.out('codex: a PreToolUse hook in .codex/hooks.json checks shell commands, apply_patch edits and MCP calls. It can only deny, so require_approval rules deny and name the approvers.');
    }
    if (hooked('droid')) {
      opts.io.out('droid: a PreToolUse hook in .factory/hooks.json checks each tool call, and .factory/settings.json holds permission rules for shell command prefixes. The hook can only deny, so require_approval rules deny and name the approvers. Tested in a live Droid on Windows on 2026-12-31. With droid exec (1.44.1) the permission rule and the hook both refused a force push, a Task subagent was refused too, a require_approval rm -rf was denied, and an allowed file write worked. In an interactive session the permission rule blocked a force push, the hook denied rm -rf with no approval prompt first, and an allowed file write worked. MCP tools and other platforms are still untested.');
    }
    if (hooked('warp')) {
      opts.io.out('warp: a hook in .policyascode/warp/hooks.json checks shell commands, MCP calls, file reads and file edits inside a Warp factory run, once factory.yaml names that folder with strict: true. Nobody can answer in a run, so require_approval rules deny and name the approvers. It has not been run inside a Warp factory yet, and the Warp app on your machine runs no hooks: there every rule is advice.');
    }
    if (hooked('cursor')) {
      opts.io.out('cursor (experimental, --cursor-hook): hooks in .cursor/hooks.json check shell commands, MCP calls and file reads. They have not been run in Cursor itself yet. Edits by Cursor\'s file edit tool are not checked, and a hook that cannot run lets the call through.');
    } else if (names.has('cursor')) {
      opts.io.out('cursor: every rule reaches Cursor as text. To try the experimental Cursor hooks, build with --cursor-hook (see the Cursor guide).');
    }
  }
  opts.io.out(`Policy "${policy.policy}" ${policy.digest}`);
  return 0;
}
