import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The rule field table on the format spec page comes from the JSON Schema at build time
// (wp-201 13.2), so the page cannot drift from what the CLI checks. docs/spec.md keeps a
// written table under "Rule fields" so the file reads well on GitHub; the site puts this
// one in its place. Each row opens the field in the schema, each cell has a tooltip, and
// the columns sort (page rules, 2026-12-10).

const SCHEMA_REL = 'packages/cli/policy.schema.json';
const schemaFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..', SCHEMA_REL);
const BLOB = `https://github.com/RepoOps/policyascode/blob/main/${SCHEMA_REL}`;
const HEADING = 'Rule fields';

/** A string with `code` spans, as phrasing nodes. */
function phrasing(s) {
  return s.split(/(`[^`]+`)/).filter(Boolean).map((p) => (p.startsWith('`') ? { type: 'inlineCode', value: p.slice(1, -1) } : { type: 'text', value: p }));
}

const or = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);
const code = (x) => `\`${x}\``;

/** The Values column: what the field holds, in a few words, from the schema. */
function values(schema, node) {
  const defs = schema.$defs;
  if (node.$ref) {
    const def = defs[node.$ref.split('/').pop()];
    return values(schema, { ...def, ...node, $ref: undefined });
  }
  if (node.enum) return or(node.enum.map(code));
  if (node.title) return node.title.replace(/(\S*[:<*]\S*)/g, (m) => code(m));
  if (node.type === 'integer') return node.minimum === undefined ? 'integer' : node.maximum === undefined ? `integer, ${node.minimum} or more` : `integer, ${node.minimum} to ${node.maximum}`;
  if (node.type === 'array') {
    const item = node.items ?? {};
    if (item.type === 'object' && item.properties) return `list of ${code(`{ ${Object.keys(item.properties).join(', ')} }`)}`;
    return `list of ${values(schema, item)}`;
  }
  if (node.type === 'string') return 'text';
  if (node.type === 'object') return 'map';
  return '';
}

/** A node with its $ref filled in; the node's own keys win. */
function resolve(schema, node) {
  if (!node.$ref) return node;
  const { $ref, ...rest } = node;
  return { ...resolve(schema, schema.$defs[$ref.split('/').pop()]), ...rest };
}

/** The fields of a rule, in the schema's order, with what the table shows for each. */
export function ruleFields(schema) {
  const rule = schema.$defs.rule;
  const shared = schema.$defs.ruleFields;
  const conditional = shared.if?.properties?.effect?.const;
  const requiredWhen = new Set(conditional ? shared.then?.required ?? [] : []);
  const rows = [];
  for (const [name, own] of Object.entries(rule.properties)) {
    const node = resolve(schema, own === true ? shared.properties[name] : own);
    // Fields the CLI adds to .policyascode/policy.json are not written by people.
    if (/^Set in \.policyascode\/policy\.json/.test(node.description ?? '')) continue;
    const required = rule.required.includes(name) ? 'Required.' : requiredWhen.has(name) ? `Required when ${code('effect')} is ${code(conditional)}.` : '';
    if (node.type === 'object' && node.properties) {
      for (const [sub, subNode] of Object.entries(node.properties)) {
        const subRequired = node.required?.includes(sub) ? 'Required.' : '';
        const n = resolve(schema, subNode);
        if (!n.description) throw new Error(`${SCHEMA_REL}: rule field "${name}.${sub}" has no description`);
        rows.push({ field: `${name}.${sub}`, key: sub, values: values(schema, n), meaning: [subRequired, n.description].filter(Boolean).join(' ') });
      }
      continue;
    }
    if (!node.description) throw new Error(`${SCHEMA_REL}: rule field "${name}" has no description`);
    rows.push({ field: name, key: name, values: values(schema, node), meaning: [required, node.description].filter(Boolean).join(' ') });
  }
  return rows;
}

/** The line of a field's entry in the schema file, for the row's link. */
function lineOf(text, key, after) {
  const from = text.indexOf(after);
  const at = text.indexOf(`"${key}":`, from < 0 ? 0 : from);
  return at < 0 ? 1 : text.slice(0, at).split('\n').length;
}

function cell(children, title) {
  return { type: 'tableCell', children, data: { hProperties: { title } } };
}

export function fieldTable(schemaText) {
  const schema = JSON.parse(schemaText);
  const heads = ['Field', 'Values', 'Meaning'];
  const head = { type: 'tableRow', children: heads.map((h) => cell([{ type: 'text', value: h }], `Sort by ${h}`)) };
  const rows = ruleFields(schema).map((r) => {
    const anchor = r.field.startsWith('match.') || r.field === 'id' ? '"rule": {' : '"ruleFields": {';
    const href = `${BLOB}#L${lineOf(schemaText, r.key, anchor)}`;
    const plain = (s) => s.replace(/`/g, '');
    return {
      type: 'tableRow',
      data: { hProperties: { dataHref: href, title: `Opens ${r.field} in policy.schema.json` } },
      children: [
        cell([{ type: 'inlineCode', value: r.field }], `Rule field ${r.field}`),
        cell(phrasing(r.values), `What ${r.field} holds: ${plain(r.values)}`),
        cell(r.field === 'match.when' ? [...phrasing(r.meaning), { type: 'text', value: ' See ' }, { type: 'link', url: '#when-expressions', children: [{ type: 'text', value: 'When expressions' }] }, { type: 'text', value: '.' }] : phrasing(r.meaning), plain(r.meaning)),
      ],
    };
  });
  return { type: 'table', align: [null, null, null], children: [head, ...rows], data: { hProperties: { dataSortable: true } } };
}

export default function remarkSchemaTables() {
  return (tree, file) => {
    const p = (file?.path ?? '').replace(/\\/g, '/');
    if (!p.endsWith('/docs/spec.md') || p.includes('/fixtures/')) return;
    const kids = tree.children;
    const at = kids.findIndex((n) => n.type === 'heading' && n.children.map((c) => c.value ?? '').join('') === HEADING);
    if (at < 0) throw new Error(`docs/spec.md: no "${HEADING}" heading for the generated field table`);
    let t = at + 1;
    while (t < kids.length && kids[t].type !== 'table' && kids[t].type !== 'heading') t++;
    if (kids[t]?.type !== 'table') throw new Error(`docs/spec.md: no table under "${HEADING}" to replace`);
    kids[t] = fieldTable(readFileSync(schemaFile, 'utf8'));
  };
}
