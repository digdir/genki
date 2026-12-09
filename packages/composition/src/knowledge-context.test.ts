import { envSecrets, type PortContext } from '@genai/kernel';
import {
  memoryEngine,
  partsCases,
  partsDocuments,
  partsFiles,
  seedCorpus,
} from '@genai/port-knowledge/testing';
import { createAgentRetrieval } from '@genai/retrieval';
import { describe, expect, it } from 'vitest';
import {
  ContextualKnowledgeRouter,
  generationReadsOf,
  portContexts,
  withGenerationRead,
} from './knowledge-context.js';

const signal = new AbortController().signal;
const context: PortContext = {
  tenant: '991825827',
  principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: '991825827' },
  task: 't1',
  signal,
  meter: async () => undefined,
};

describe('knowledge opened by the runtime', () => {
  it('gives the agent the read around a hit through the router every run opens datasets with', async () => {
    const engine = memoryEngine();
    const writer = engine.writer.connect({ options: {}, timeoutMs: 1000 }, { signal });
    const [report, attachment] = partsFiles;
    const ids: [string, string] = [
      engine.conversions.store(report),
      engine.conversions.store(attachment),
    ];
    await seedCorpus(writer, { id: 'digdir/havn', filters: {}, options: {} }, partsDocuments(ids));
    const tenants: (string | undefined)[] = [];
    const adapter = {
      ...engine.adapter,
      connect: (...args: Parameters<typeof engine.adapter.connect>) => {
        const connection = engine.adapter.connect(...args);
        const parts = connection.parts?.bind(connection);
        if (!parts) throw new Error('the memory engine reads parts');
        return {
          ...connection,
          parts: (...read: Parameters<typeof parts>) => {
            tenants.push(portContexts.getStore()?.tenant);
            return parts(...read);
          },
        };
      },
    };
    const router = new ContextualKnowledgeRouter({
      catalog: {
        endpoints: { main: { engine: engine.adapter.engine, options: {} } },
        datasets: [
          { id: 'digdir/havn', endpoint: 'main', residency: 'norway', filters: {}, options: {} },
        ],
      },
      adapters: [adapter],
      secrets: envSecrets({}),
    });

    const knowledge = router.open({ kind: 'dataset', id: 'digdir/havn' }, context);
    const read = await createAgentRetrieval({ knowledge }).readParts?.(
      'havn-rapport-5',
      'units',
      1,
      20_000,
      signal,
    );

    expect(read?.parts.map((p) => p.seq)).toEqual([...partsCases.units.seqs]);
    expect(tenants).toEqual(['991825827']);
  });
});

describe('the generation a run reads', () => {
  const read: { dataset: string; generation?: string; dimensions?: number }[] = [];
  const engine = memoryEngine();
  const adapter = {
    ...engine.adapter,
    connect: (...args: Parameters<typeof engine.adapter.connect>) => {
      const connection = engine.adapter.connect(...args);
      return {
        ...connection,
        search: (...searched: Parameters<typeof connection.search>) => {
          const [dataset] = searched;
          read.push({
            dataset: dataset.id,
            ...(dataset.generation ? { generation: dataset.generation } : {}),
            ...(dataset.embedding ? { dimensions: dataset.embedding.dimensions } : {}),
          });
          return connection.search(...searched);
        },
      };
    },
  };
  const router = () =>
    new ContextualKnowledgeRouter({
      catalog: {
        endpoints: { main: { engine: engine.adapter.engine, options: {} } },
        datasets: [
          {
            id: 'digdir/kudos',
            aliases: ['public-sector-knowledge/kudos'],
            endpoint: 'main',
            residency: 'norway',
            filters: {},
            options: {},
            generation: 'g-active',
            embedding: { model: 'large', dimensions: 3072 },
          },
          {
            id: 'digdir/havn',
            endpoint: 'main',
            residency: 'norway',
            filters: {},
            options: {},
            generation: 'g-havn',
          },
        ],
      },
      adapters: [adapter],
      secrets: envSecrets({}),
    });
  const candidate = {
    dataset: 'digdir/kudos',
    generation: 'g-candidate',
    embedding: { model: 'small', dimensions: 1536 },
  };

  it('a service run outside an eval run reads the active generation', async () => {
    read.length = 0;
    await router()
      .open({ kind: 'dataset', id: 'public-sector-knowledge/kudos' }, context)
      .search({ query: 'tildeling' });

    expect(read).toEqual([{ dataset: 'digdir/kudos', generation: 'g-active', dimensions: 3072 }]);
  });

  it('a run granted a generation reads it, embedded as that generation is, under any of its names', async () => {
    read.length = 0;
    const granted = { ...context, principal: withGenerationRead(context.principal, candidate) };
    const knowledge = router();
    await knowledge
      .open({ kind: 'dataset', id: 'public-sector-knowledge/kudos' }, granted)
      .search({ query: 'tildeling' });
    await knowledge.open({ kind: 'dataset', id: 'digdir/havn' }, granted).search({ query: 'havn' });

    expect(read).toEqual([
      { dataset: 'digdir/kudos', generation: 'g-candidate', dimensions: 1536 },
      { dataset: 'digdir/havn', generation: 'g-havn' },
    ]);
  });

  it('reads the grant back from the principal, and only a grant the platform wrote', () => {
    const granted = withGenerationRead(context.principal, candidate);

    expect(generationReadsOf(granted)).toEqual([candidate]);
    expect(
      generationReadsOf({ ...context.principal, scopes: ['grant:read-generation:not-json'] }),
    ).toEqual([]);
    expect(generationReadsOf(context.principal)).toEqual([]);
  });
});
