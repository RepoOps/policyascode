import { getCollection, type CollectionEntry } from 'astro:content';

export type Doc = CollectionEntry<'docs'>;

export function docSlug(doc: Doc): string {
  return doc.id
    .replace(/\\/g, '/')
    .replace(/\.md$/i, '')
    .replace(/(^|\/)(index|readme)$/i, '')
    .toLowerCase();
}

export function docHref(doc: Doc): string {
  const slug = docSlug(doc);
  if (slug === 'spec') return '/spec';
  return slug ? `/docs/${slug}` : '/docs';
}

export function sectionId(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'docs';
}

const byOrder = (a: Doc, b: Doc) =>
  (a.data.order ?? 999) - (b.data.order ?? 999) || a.data.title.localeCompare(b.data.title);

export async function allDocs(): Promise<Doc[]> {
  const docs = await getCollection('docs');
  return docs.sort(byOrder);
}

export interface Section { name: string; id: string; docs: Doc[] }

// Group docs by their front matter `section`, sections ordered by the lowest
// `order` inside them. Docs with no section go in "More".
export async function docSections(): Promise<Section[]> {
  const docs = await allDocs();
  const map = new Map<string, Doc[]>();
  for (const d of docs) {
    if (docSlug(d) === '') continue;
    const name = d.data.section?.trim() || 'More';
    if (!map.has(name)) map.set(name, []);
    map.get(name)!.push(d);
  }
  return [...map.entries()]
    .map(([name, list]) => ({ name, id: sectionId(name), docs: list }))
    .sort((a, b) => (a.docs[0].data.order ?? 999) - (b.docs[0].data.order ?? 999) || a.name.localeCompare(b.name));
}
