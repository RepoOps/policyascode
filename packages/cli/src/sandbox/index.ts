import { canonicalAction } from '../eval/index.js';
import { namedValues } from '../targets/permissions.js';
import type { MergedPolicy, MergedRule } from '../types.js';

/**
 * Claude Code sandbox settings from a policy (wp-201 21.2). Bash sandboxing limits, at the
 * operating system, where the shell commands Claude runs can write and which hosts they reach. A
 * script, a make target, an alias or a program a command starts is inside it, which the hook
 * cannot read. It is not a security boundary (Claude Code's own docs say so):
 *
 * - it covers the Bash, PowerShell and Monitor tools only. Read, Edit, Write, WebFetch, hooks and
 *   local MCP servers run outside it, and the hook and the permission entries cover those;
 * - Claude can ask to run a command outside it, unless `sandbox.allowUnsandboxedCommands` is false;
 * - it runs on macOS, Linux and WSL2, not on Windows itself.
 *
 * What a rule becomes, and only when the rule names the paths or hosts exactly:
 * - a `file.write` deny: `sandbox.filesystem.denyWrite`
 * - a `file.read` deny: `sandbox.filesystem.denyRead`
 * - a `web.fetch` deny on a host: `sandbox.network.deniedDomains`
 * - a `web.fetch` allow on a host: `sandbox.network.allowedDomains`
 * Everything else stays with the hook, the permission entries or advice, and is listed.
 */

export interface SandboxSettings {
  sandbox: {
    enabled: true;
    filesystem?: { denyWrite?: string[]; denyRead?: string[] };
    network?: { allowedDomains?: string[]; deniedDomains?: string[] };
  };
}

export interface Expressed {
  rule: string;
  key: 'filesystem.denyWrite' | 'filesystem.denyRead' | 'network.deniedDomains' | 'network.allowedDomains';
  values: string[];
}

export interface Left {
  rule: string;
  why: string;
}

export interface SandboxResult {
  settings: SandboxSettings;
  expressed: Expressed[];
  left: Left[];
}

/** A repository-relative folder or file the sandbox can name with no wildcard, or undefined. */
function sandboxPath(kind: 'eq' | 'prefix' | 'glob', value: string): string | undefined {
  let p = value.replace(/^\.\//, '');
  if (kind === 'prefix') {
    if (!p.endsWith('/')) return undefined;
    p = p.slice(0, -1);
  } else if (kind === 'glob') {
    if (!p.endsWith('/**')) return undefined;
    p = p.slice(0, -3);
  }
  // Absolute paths, drives, the home folder, parent folders and any wildcard are not named exactly.
  if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.startsWith('~') || p.split('/').includes('..') || /[*?[\]{}\\!#]/.test(p)) return undefined;
  return p;
}

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

function expressRule(rule: MergedRule): Expressed | Left | undefined {
  const action = canonicalAction(rule.match.action);
  if (action === 'file.write' || action === 'file.read') {
    if (rule.effect !== 'deny') return rule.effect === 'require_approval' ? { rule: rule.id, why: 'the sandbox cannot ask a person; the hook or a permission entry asks' } : undefined;
    const named = namedValues(rule, 'path');
    if (!named) return { rule: rule.id, why: 'the rule does not name its paths exactly (no condition, or one that is not an equality, a folder prefix or a folder glob)' };
    const paths: string[] = [];
    for (const n of named) {
      const p = sandboxPath(n.kind, n.value);
      if (p === undefined) return { rule: rule.id, why: `"${n.value}" is not a path the sandbox can name without a wildcard` };
      if (!paths.includes(p)) paths.push(p);
    }
    return { rule: rule.id, key: action === 'file.write' ? 'filesystem.denyWrite' : 'filesystem.denyRead', values: paths };
  }
  if (action === 'web.fetch') {
    if (rule.effect === 'require_approval') return { rule: rule.id, why: 'the sandbox cannot ask a person; the hook or a permission entry asks' };
    const named = namedValues(rule, 'host');
    if (!named || named.some((n) => n.kind !== 'eq' || !HOST.test(n.value))) return { rule: rule.id, why: 'the rule does not name exact hosts' };
    return { rule: rule.id, key: rule.effect === 'deny' ? 'network.deniedDomains' : 'network.allowedDomains', values: named.map((n) => n.value) };
  }
  if (rule.effect === 'auto_approve') return undefined;
  return { rule: rule.id, why: `the sandbox limits files and hosts, and ${rule.match.action} is neither` };
}

export function sandboxFor(policy: MergedPolicy): SandboxResult {
  const expressed: Expressed[] = [];
  const left: Left[] = [];
  for (const r of policy.rules) {
    const e = expressRule(r);
    if (!e) continue;
    if ('key' in e) expressed.push(e);
    else left.push(e);
  }
  const add = (key: Expressed['key']): string[] => [...new Set(expressed.filter((e) => e.key === key).flatMap((e) => e.values))];
  const denyWrite = add('filesystem.denyWrite');
  const denyRead = add('filesystem.denyRead');
  const allowedDomains = add('network.allowedDomains');
  const deniedDomains = add('network.deniedDomains');
  const settings: SandboxSettings = {
    sandbox: {
      enabled: true,
      ...(denyWrite.length || denyRead.length ? { filesystem: { ...(denyWrite.length ? { denyWrite } : {}), ...(denyRead.length ? { denyRead } : {}) } } : {}),
      ...(allowedDomains.length || deniedDomains.length ? { network: { ...(allowedDomains.length ? { allowedDomains } : {}), ...(deniedDomains.length ? { deniedDomains } : {}) } } : {}),
    },
  };
  return { settings, expressed, left };
}
