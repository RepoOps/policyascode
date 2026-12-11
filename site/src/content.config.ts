import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';
import { pathToFileURL } from 'node:url';
import { docsDir } from './lib/docs-dir.mjs';

const docs = defineCollection({
  loader: glob({ pattern: '**/*.md', base: pathToFileURL(docsDir + '/') }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    order: z.number().optional(),
    section: z.string().optional(),
  }),
});

export const collections = { docs };
