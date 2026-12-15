import { InMemoryKnowledgeOrphans } from '@genai/composition';
import { describe, expect, it } from 'vitest';
import { bootPlatform, digdir, principals, readJson } from './testkit.js';

const finding = {
  dataset: `${digdir}/gammel`,
  generations: ['g-20261120-cccccc'],
  documents: 2,
  chunks: 4,
  lastChange: '2026-11-20T08:30:00.000Z',
  checkedAt: '2026-12-01T01:00:00.000Z',
};

describe('GET /operator/knowledge/orphans', () => {
  it('only operators see knowledge data without a catalog entry', async () => {
    const knowledgeOrphans = new InMemoryKnowledgeOrphans();
    await knowledgeOrphans.replace([finding]);
    const { send } = await bootPlatform({ people: principals, knowledgeOrphans });

    const seen = await send('/operator/knowledge/orphans', 'operator');
    expect(seen.status).toBe(200);
    expect(await readJson(seen)).toEqual({ data: [finding] });
    expect((await send('/operator/knowledge/orphans', 'kari')).status).toBe(403);
    expect((await send('/operator/knowledge/orphans', 'nobody')).status).toBe(401);
  });
});
