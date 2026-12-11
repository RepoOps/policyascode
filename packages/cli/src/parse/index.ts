import { readFileSync } from 'node:fs';
import { LineCounter, parseDocument, isMap, isSeq, isScalar, isPair, Scalar } from 'yaml';
import type { Node as YamlNode, Document } from 'yaml';
import type {
  Diagnostic,
  FrontMatter,
  Loc,
  ParsedPolicy,
  ParsedRule,
  ParsedTest,
  Section,
} from '../types.js';

export const IMPORT_MARKER = /<!--\s*policyascode:imported-from\s+(.+?)\s*-->/;

interface YamlBlock {
  kind: 'rules' | 'tests';
  /** 1-based line of the first content line. */
  startLine: number;
  text: string;
  sectionIndex: number;
}

/** Parse POLICY.md text. Never throws on bad input; problems land in `diagnostics`. */
export function parsePolicy(source: string, file = 'POLICY.md'): ParsedPolicy {
  const text = source.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const diagnostics: Diagnostic[] = [];

  let frontMatter: FrontMatter = {};
  let frontMatterKeyLocs: Record<string, Loc> = {};
  let bodyStart = 0;

  if (lines[0] !== undefined && /^---\s*$/.test(lines[0])) {
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
      if (/^(---|\.\.\.)\s*$/.test(lines[i]!)) {
        end = i;
        break;
      }
    }
    if (end === -1) {
      diagnostics.push(diag(file, 1, 1, 'error', 'front-matter/unclosed', 'front matter starts with --- but has no closing --- line'));
    } else {
      const fmText = lines.slice(1, end).join('\n');
      const parsed = parseYaml(fmText, file, 2, diagnostics);
      if (parsed) {
        const value = parsed.doc.toJS() as unknown;
        if (value === null || value === undefined) {
          frontMatter = {};
        } else if (typeof value !== 'object' || Array.isArray(value)) {
          diagnostics.push(diag(file, 2, 1, 'error', 'front-matter/not-a-map', 'front matter must be a YAML map of keys and values'));
        } else {
          frontMatter = value as FrontMatter;
          frontMatterKeyLocs = keyLocations(parsed.doc.contents, parsed.toLoc);
        }
      }
      bodyStart = end + 1;
    }
  }

  const sections: Section[] = [];
  const blocks: YamlBlock[] = [];
  let current: { heading: string | null; level: number; line: number; prose: string[]; importedFrom?: string } = {
    heading: null,
    level: 0,
    line: bodyStart + 1,
    prose: [],
  };
  let importScope: { level: number; path: string } | undefined;

  const flush = () => {
    const prose = trimBlank(current.prose).join('\n');
    if (current.heading !== null || prose.length > 0 || blocks.some((b) => b.sectionIndex === sections.length)) {
      const section: Section = { heading: current.heading, level: current.level, prose, line: current.line };
      if (current.importedFrom) section.importedFrom = current.importedFrom;
      sections.push(section);
    } else {
      // Empty leading section: re-point any blocks (none) and drop it.
    }
  };

  let i = bodyStart;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^(\s{0,3})(`{3,}|~{3,})\s*([^\s`]*)?.*$/.exec(line);
    if (fence) {
      const marker = fence[2]!;
      const info = (fence[3] ?? '').toLowerCase();
      // Find the closing fence.
      let close = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const m = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(lines[j]!);
        if (m && m[1]![0] === marker[0] && m[1]!.length >= marker.length) {
          close = j;
          break;
        }
      }
      if (info === 'rules' || info === 'tests') {
        if (close === -1) {
          diagnostics.push(diag(file, i + 1, 1, 'error', 'block/unclosed', `the ${info} block opened here has no closing fence`));
          close = lines.length;
        }
        blocks.push({
          kind: info,
          startLine: i + 2,
          text: lines.slice(i + 1, close).join('\n'),
          sectionIndex: sections.length,
        });
        i = close + 1;
        continue;
      }
      const end = close === -1 ? lines.length - 1 : close;
      for (let j = i; j <= end; j++) current.prose.push(lines[j]!);
      i = end + 1;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const before = sections.length;
      flush();
      // A leading empty section is dropped; blocks never point at it because none were seen.
      void before;
      const level = heading[1]!.length;
      if (importScope && level <= importScope.level) importScope = undefined;
      current = { heading: heading[2]!, level, line: i + 1, prose: [] };
      if (importScope) current.importedFrom = importScope.path;
      i++;
      continue;
    }

    const imported = IMPORT_MARKER.exec(line);
    if (imported && line.trim().startsWith('<!--')) {
      current.importedFrom = imported[1]!;
      importScope = { level: current.level, path: imported[1]! };
      i++;
      continue;
    }

    current.prose.push(line);
    i++;
  }
  flush();

  // Sections may have been dropped (empty leading section), so recompute block section indexes
  // by line: a block belongs to the last section that starts before it.
  const sectionFor = (line: number): number => {
    let idx = 0;
    for (let s = 0; s < sections.length; s++) if (sections[s]!.line <= line) idx = s;
    return idx;
  };

  const rules: ParsedRule[] = [];
  const tests: ParsedTest[] = [];
  for (const block of blocks) {
    const sectionIndex = sectionFor(block.startLine - 1);
    const parsed = parseYaml(block.text, file, block.startLine, diagnostics);
    if (!parsed) continue;
    const root = parsed.doc.contents;
    const blockLoc = { file, line: block.startLine - 1, column: 1 };
    if (root === null || root === undefined) continue;
    if (!isSeq(root)) {
      diagnostics.push({
        ...(nodeLoc(root as YamlNode, parsed.toLoc) ?? blockLoc),
        severity: 'error',
        code: `${block.kind}/not-a-list`,
        message: `a ${block.kind} block must be a YAML list (each item starts with "- ")`,
      });
      continue;
    }
    for (const item of root.items) {
      const loc = nodeLoc(item as YamlNode, parsed.toLoc) ?? blockLoc;
      const body = (item && typeof (item as YamlNode).toJSON === 'function' ? (item as YamlNode).toJSON() : item) as unknown;
      const keyLocs = isMap(item) ? keyLocations(item, parsed.toLoc) : {};
      if (block.kind === 'rules') {
        const rule: ParsedRule = { body: body as ParsedRule['body'], loc, keyLocs, sectionIndex };
        if (isMap(item)) {
          const match = item.get('match', true);
          if (isMap(match)) {
            Object.assign(rule.keyLocs, prefixKeys('match.', keyLocations(match, parsed.toLoc)));
            const when = match.get('when', true);
            if (isScalar(when)) {
              const start = nodeLoc(when, parsed.toLoc);
              if (start) {
                const quoted = when.type === Scalar.QUOTE_DOUBLE || when.type === Scalar.QUOTE_SINGLE;
                const block = when.type === Scalar.BLOCK_FOLDED || when.type === Scalar.BLOCK_LITERAL;
                rule.whenLoc = block ? start : { ...start, column: start.column + (quoted ? 1 : 0) };
              }
            }
          }
        }
        rules.push(rule);
      } else {
        tests.push({ body: body as ParsedTest['body'], loc, keyLocs, sectionIndex });
      }
    }
  }

  return { file, source: text, frontMatter, frontMatterKeyLocs, sections, rules, tests, diagnostics };
}

export function parsePolicyFile(path: string, displayName = path): ParsedPolicy {
  return parsePolicy(readFileSync(path, 'utf8'), displayName);
}

interface ParsedYaml {
  doc: Document.Parsed;
  toLoc: (offset: number) => Loc;
}

function parseYaml(text: string, file: string, firstLine: number, diagnostics: Diagnostic[]): ParsedYaml | undefined {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, uniqueKeys: true });
  const toLoc = (offset: number): Loc => {
    const pos = lineCounter.linePos(offset);
    return { file, line: firstLine + pos.line - 1, column: pos.col };
  };
  if (doc.errors.length > 0) {
    for (const err of doc.errors) {
      const loc = toLoc(err.pos[0]);
      const message = err.message.split('\n')[0]!.replace(/ at line \d+, column \d+:?$/, '');
      diagnostics.push({ ...loc, severity: 'error', code: 'yaml/syntax', message });
    }
    return undefined;
  }
  return { doc, toLoc };
}

function nodeLoc(node: unknown, toLoc: (offset: number) => Loc): Loc | undefined {
  const range = (node as { range?: [number, number, number] } | null)?.range;
  if (!range) return undefined;
  return toLoc(range[0]);
}

function keyLocations(node: unknown, toLoc: (offset: number) => Loc): Record<string, Loc> {
  const out: Record<string, Loc> = {};
  if (!isMap(node)) return out;
  for (const pair of node.items) {
    if (!isPair(pair)) continue;
    const key = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
    const loc = nodeLoc(pair.key, toLoc);
    if (loc) out[key] = loc;
    const valueLoc = nodeLoc(pair.value, toLoc);
    if (valueLoc) out[`${key}#value`] = valueLoc;
  }
  return out;
}

function prefixKeys(prefix: string, locs: Record<string, Loc>): Record<string, Loc> {
  const out: Record<string, Loc> = {};
  for (const [k, v] of Object.entries(locs)) out[prefix + k] = v;
  return out;
}

function trimBlank(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === '') start++;
  while (end > start && lines[end - 1]!.trim() === '') end--;
  return lines.slice(start, end);
}

function diag(file: string, line: number, column: number, severity: 'error' | 'warning', code: string, message: string): Diagnostic {
  return { file, line, column, severity, code, message };
}
