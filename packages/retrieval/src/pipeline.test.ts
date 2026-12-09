import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { envSecrets, type PortContext } from '@genai/kernel';
import {
  KnowledgeError,
  KnowledgeRouter,
  knowledgeCapabilities,
  type FilterValue,
  type Hit,
  type KnowledgeAdapter,
  type KnowledgeCapability,
  type SearchRequest,
} from '@genai/port-knowledge';
import { memoryEngine, openTarget, seedCorpus } from '@genai/port-knowledge/testing';
import {
  RerankRouter,
  type Ranked,
  type RerankAdapter,
  type RerankRequest,
} from '@genai/port-rerank';
import { FacetCache, retrieve } from './pipeline.js';

const ctx: PortContext = {
  tenant: '991825827',
  principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: '991825827' },
  task: 't1',
  signal: new AbortController().signal,
  meter: async () => undefined,
};

interface Doc {
  document: string;
  position: number;
  text: string;
  title: string;
  metadata?: string;
  headingPath?: string[];
  digest?: string;
  report?: { own: boolean; date: string; pages: number };
}

const corpus: Record<string, Doc> = {
  c1: {
    document: 'd1',
    position: 0,
    title: 'Årsrapport 2022 Digdir',
    text: 'Digdir hadde 326 årsverk i 2022.',
    metadata: '{"Header 1" "Ansatte"}',
    digest: 'sha-1',
  },
  c2: {
    document: 'd1',
    position: 1,
    title: 'Årsrapport 2022 Digdir',
    text: 'Budsjettet var stort.',
    digest: 'sha-1',
  },
  c3: {
    document: 'd2',
    position: 0,
    title: 'Årsrapport 2022 Digdir (kopi)',
    text: 'Digdir hadde 326 årsverk.',
    digest: 'sha-1',
  },
  c4: { document: 'd3', position: 0, title: 'Tildelingsbrev 2023', text: 'Tildelingen for 2023.' },
  c5: {
    document: 'd5',
    position: 0,
    title: 'Evaluering av veiledningstjenesten (2019)',
    text: ' ',
  },
  c6: {
    document: 'kudos:51fe0107',
    position: 17,
    title: 'Årsrapport Helsedirektoratet 2023',
    text: 'For kvinner utgjorde gjennomsnittslønnen kr. 826 000.',
    digest: 'sha-own',
    report: { own: true, date: '2024-04-15', pages: 151 },
  },
  c7: {
    document: 'kudos:fdfac1a8',
    position: 17,
    title: 'Årsrapport Helsedirektoratet 2023 (HOD)',
    text: 'For kvinner utgjorde gjennomsnittslønnen kr. 826 000.',
    digest: 'sha-hod',
    report: { own: false, date: '2024-01-01', pages: 151 },
  },
  c8: {
    document: 'kudos:a2a2fe02',
    position: 17,
    title: 'Årsrapport Helsedirektoratet 2023',
    text: 'For kvinner utgjorde gjennomsnittslønnen kr. 826 000.',
    digest: 'sha-own',
    report: { own: false, date: '2023-01-01', pages: 151 },
  },
  c9: {
    document: 'kudos:51fe0107',
    position: 1,
    title: 'Årsrapport Helsedirektoratet 2023',
    text: 'Forord: direktoratet la frem sin årsrapport for 2023 med mange nye tall.',
    digest: 'sha-own',
    report: { own: true, date: '2024-04-15', pages: 151 },
  },
  c10: {
    document: 'kudos:51fe0107',
    position: 40,
    title: 'Årsrapport Helsedirektoratet 2023',
    text: 'Lønnsforskjellen mellom kvinner og menn ble mindre.',
    headingPath: ['Del III Årets aktiviteter', 'Likestilling'],
    // A section chunk's metadata names no headers: its heading path is the one to send.
    metadata: '{"Header 1" "Gammel overskrift"}',
  },
};

type Script = (request: SearchRequest) => string[];

interface StubOptions {
  profiles?: string[];
  capabilities?: KnowledgeCapability[];
  refuse?: (request: SearchRequest) => boolean;
  fail?: (request: SearchRequest) => string | undefined;
  down?: Error;
}

const knowledgeStub = (script: Script, options: StubOptions = {}) => {
  const batches: SearchRequest[][] = [];
  const fetched: string[][] = [];
  const ranges: string[] = [];
  const facetCalls: string[][] = [];
  const toHit = (id: string, score: number): Hit => {
    const d = corpus[id] as Doc;
    return {
      id,
      score,
      text: d.text,
      title: d.title,
      document: d.document,
      position: d.position,
      fields: {
        ...(d.metadata ? { metadata: d.metadata } : {}),
        ...(d.headingPath ? { headingPath: d.headingPath } : {}),
        docs: {
          orgs_long: ['Digitaliseringsdirektoratet'],
          orgs_short: ['Digdir'],
          ...(d.digest ? { file_sha256: [d.digest] } : {}),
          ...(d.report
            ? {
                report: {
                  key: 'årsrapport|983544622|2023|årsrapport helsedirektoratet 2023',
                  own: d.report.own,
                  pages: d.report.pages,
                },
                publish_date: d.report.date,
              }
            : {}),
        },
      },
    };
  };
  const adapter: KnowledgeAdapter = {
    engine: 'stub',
    endpointOptions: z.strictObject({}),
    datasetOptions: z.strictObject({}),
    ...(options.capabilities ? { capabilities: () => options.capabilities ?? [] } : {}),
    connect: () => ({
      profiles: () => options.profiles ?? ['phrase', 'metadata', 'content', 'doc-title'],
      search: async (_d, requests) => {
        batches.push(requests);
        if (options.down) throw options.down;
        if (requests.some((r) => options.refuse?.(r)))
          throw new KnowledgeError('unsupported', 'engine cannot run this search');
        return requests.map((r) => {
          const warning = options.fail?.(r);
          if (warning !== undefined) return { hits: [], warning };
          return {
            hits: script(r).map((id, i) =>
              r.profile === 'doc-title'
                ? { id, score: 100 - i, text: id, document: id, fields: {} }
                : toHit(id, 1 - i * 0.1),
            ),
          };
        });
      },
      fetch: async (_d, ids) => {
        fetched.push(ids);
        return ids.filter((id) => id in corpus).map((id) => toHit(id, 0));
      },
      range: async (_d, document, from, to) => {
        ranges.push(`${document}:${from}-${to}`);
        return Object.keys(corpus)
          .filter((id) => corpus[id]?.document === document)
          .map((id) => toHit(id, 0));
      },
      facets: async (_d, fields) => {
        facetCalls.push(fields);
        return {
          orgs_long: [{ value: 'Digitaliseringsdirektoratet', count: 9 }],
          orgs_short: [{ value: 'Digdir', count: 9 }],
        };
      },
    }),
  };
  const port = new KnowledgeRouter({
    catalog: {
      endpoints: {
        main: {
          engine: 'stub',
          baseURL: 'https://search.example',
          auth: { kind: 'api-key', secret: 'secret://env/k' },
        },
      },
      datasets: [
        {
          id: 'digdir/kudos',
          endpoint: 'main',
          residency: 'norway',
          filters: {
            orgs_long: 'multiselect',
            orgs_short: 'multiselect',
            title: 'text',
            type: 'multiselect',
            owner_orgnr: 'multiselect',
          },
        },
      ],
    },
    adapters: [adapter],
    secrets: envSecrets({ K: 'k' }),
  }).open({ kind: 'dataset', id: 'digdir/kudos' }, ctx);
  return { port, batches, fetched, ranges, facetCalls };
};

const rerankStub = (
  rank: (r: RerankRequest) => Ranked[] | Promise<Ranked[]>,
  onFailure: 'degrade' | 'fail' = 'degrade',
) => {
  const requests: RerankRequest[] = [];
  const warnings: string[] = [];
  const adapter: RerankAdapter = {
    engine: 'stub',
    endpointOptions: z.strictObject({}),
    rerankerOptions: z.strictObject({}),
    connect: () => ({
      rerank: async (_r, request) => {
        requests.push(request);
        return rank(request);
      },
    }),
  };
  const port = new RerankRouter({
    catalog: {
      endpoints: {
        omrangering: {
          engine: 'stub',
          baseURL: 'https://rerank.example',
          auth: { kind: 'api-key', secret: 'secret://env/k' },
        },
      },
      rerankers: [{ id: 'omrangering', endpoint: 'omrangering', residency: 'norway', onFailure }],
    },
    adapters: [adapter],
    secrets: envSecrets({ K: 'k' }),
    onWarning: (m) => warnings.push(m),
  }).open({ kind: 'dataset', id: 'omrangering' }, ctx);
  return { port, requests, warnings };
};

const at = <T>(items: readonly T[] | undefined, i: number): T => {
  const item = items?.[i];
  if (item === undefined) throw new Error(`missing item ${i}`);
  return item;
};

const filtersOf = (r: SearchRequest): Record<string, FilterValue> => r.filters ?? {};

describe('retrieval pipeline', () => {
  it('runs every strategy for every query in one batch, ranking by the organisation and year it detects', async () => {
    const k = knowledgeStub((r) =>
      r.profile === 'content' ? ['c1', 'c4'] : r.profile === 'phrase' ? ['c4'] : [],
    );

    const result = await retrieve({
      knowledge: k.port,
      queries: ['Hvor mange årsverk hadde Digdir i 2022?', 'årsverk Digdir'],
      facetCache: new FacetCache(),
    });

    expect(k.batches).toHaveLength(1);
    expect(k.batches[0]?.map((r) => `${r.profile}:${r.query}`)).toEqual([
      'phrase:Hvor mange årsverk hadde Digdir i 2022?',
      'phrase:årsverk Digdir',
      'metadata:Hvor mange årsverk hadde Digdir i 2022?',
      'metadata:årsverk Digdir',
      'content:Hvor mange årsverk hadde Digdir i 2022?',
      'content:årsverk Digdir',
    ]);
    expect(k.batches[0]?.every((r) => r.filters === undefined)).toBe(true);
    expect(k.batches[0]?.every((r) => r.limit === 30)).toBe(true);
    expect(k.facetCalls).toEqual([['orgs_long', 'orgs_short']]);
    expect(result.trace.expansion.hitsPerStrategy).toEqual({ phrase: 1, metadata: 0, content: 2 });
    expect(result.chunks.map((c) => c.id)).toEqual(['c4', 'c1']);
    expect(result.chunks[0]?.retrievalPrior).toBeCloseTo(2 + 0.07 + 0.4 + 0.43, 10);
    expect(result.chunks[1]?.retrievalPrior).toBeCloseTo(
      1 + 0.1 + 0.06 + 0.15 + 0.4 + 0.2 + 0.45 + 0.35,
      10,
    );
  });

  it('sends only the explicit filter when the query also names an organisation and a year', async () => {
    const k = knowledgeStub(() => ['c4']);

    const result = await retrieve({
      knowledge: k.port,
      queries: ['Tildelingsbrev 2023 Digdir'],
      filters: { orgs_short: ['NAV'] },
      facetCache: new FacetCache(),
      config: { strategies: [{ name: 'content', profiles: ['content'] }] },
    });

    expect(k.batches).toHaveLength(1);
    expect(filtersOf(at(at(k.batches, 0), 0))).toEqual({ orgs_short: ['NAV'] });
    expect(result.trace.expansion.autoFilterFallback).toBe(false);
    expect(result.chunks.map((c) => c.id)).toEqual(['c4']);
  });

  it('without an agent, a rule filter that finds nothing is retried with only the explicit filter', async () => {
    const k = knowledgeStub((r) => ('type' in filtersOf(r) ? [] : ['c4']));

    const result = await retrieve({
      knowledge: k.port,
      queries: ['tildelingsbrev'],
      filters: { orgs_short: ['NAV'] },
      facetCache: new FacetCache(),
      config: {
        strategies: [{ name: 'content', profiles: ['content'] }],
        autoFilter: {
          rules: [
            {
              type: 'shape-pattern',
              field: 'type',
              patterns: [{ value: 'Tildelingsbrev', regex: '(?i)tildelingsbrev' }],
            },
          ],
        },
      },
    });

    expect(filtersOf(at(at(k.batches, 0), 0))).toEqual({
      orgs_short: ['NAV'],
      type: ['Tildelingsbrev'],
    });
    expect(filtersOf(at(at(k.batches, 1), 0))).toEqual({ orgs_short: ['NAV'] });
    expect(result.trace.expansion.autoFilterFallback).toBe(true);
    expect(result.chunks.map((c) => c.id)).toEqual(['c4']);
  });

  it("keeps the model's owner_orgnr filter when the auto-filter finds nothing", async () => {
    const k = knowledgeStub((r) => ('type' in filtersOf(r) ? [] : ['c4']));

    const result = await retrieve({
      knowledge: k.port,
      queries: ['tildelingsbrev'],
      filters: { owner_orgnr: ['991825827'] },
      facetCache: new FacetCache(),
      config: {
        strategies: [{ name: 'content', profiles: ['content'] }],
        autoFilter: {
          rules: [
            {
              type: 'shape-pattern',
              field: 'type',
              patterns: [{ value: 'Tildelingsbrev', regex: '(?i)tildelingsbrev' }],
            },
          ],
        },
      },
    });

    expect(result.trace.expansion.autoFilterFallback).toBe(true);
    expect(k.batches.flat().map(filtersOf)).toEqual([
      { owner_orgnr: ['991825827'], type: ['Tildelingsbrev'] },
      { owner_orgnr: ['991825827'] },
    ]);
  });

  it('caches facet values per dataset for the configured time', async () => {
    const k = knowledgeStub(() => ['c4']);
    const cache = new FacetCache();
    let clock = 0;
    const run = () =>
      retrieve({ knowledge: k.port, queries: ['Digdir'], facetCache: cache, now: () => clock });

    await run();
    clock = 299_999;
    await run();
    clock = 300_000;
    await run();

    expect(k.facetCalls).toHaveLength(2);
  });

  it('suppresses a second registration of one file only when content is fetched', async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile === 'content' ? ['c1', 'c3', 'c2'] : [];
    const full = await retrieve({
      knowledge: knowledgeStub(script).port,
      queries: ['x'],
      config: { autoFilter: { enabled: false } },
    });
    const metadataOnly = await retrieve({
      knowledge: knowledgeStub(script).port,
      queries: ['x'],
      config: { autoFilter: { enabled: false }, metadataOnly: true },
    });

    expect(full.chunks.map((c) => c.id).sort()).toEqual(['c1', 'c2']);
    expect(full.trace.expansion.droppedAsDuplicateFile).toBe(1);
    expect(metadataOnly.chunks.map((c) => c.id).sort()).toEqual(['c1', 'c2', 'c3']);
    expect(metadataOnly.chunks.every((c) => c.text === undefined)).toBe(true);
  });

  it("returns a page of a report KUDOS holds twice once, from the agency's own record", async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile === 'content' ? ['c7', 'c4', 'c6'] : [];

    const result = await retrieve({
      knowledge: knowledgeStub(script).port,
      queries: ['gjennomsnittslønn kvinner Helsedirektoratet 2023'],
      config: { autoFilter: { enabled: false }, queryAwareBoost: false },
    });

    expect(result.chunks.map((c) => c.id)).toEqual(['c6', 'c4']);
    expect(result.chunks[0]?.copies).toEqual([{ id: 'c7', document: 'kudos:fdfac1a8' }]);
    expect(result.trace.expansion.droppedAsReportCopy).toBe(1);
  });

  it("keeps the agency's own record when a copy of the same file ranks above it", async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile === 'content' ? ['c8', 'c6'] : [];

    const result = await retrieve({
      knowledge: knowledgeStub(script).port,
      queries: ['gjennomsnittslønn kvinner Helsedirektoratet 2023'],
      config: { autoFilter: { enabled: false }, queryAwareBoost: false },
    });

    expect(result.chunks.map((c) => c.id)).toEqual(['c6']);
    expect(result.chunks[0]?.copies).toEqual([{ id: 'c8', document: 'kudos:a2a2fe02' }]);
  });

  it('a per-strategy rerank fills its final cap after collapsing records of one report', async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile === 'content' ? ['c7', 'c4'] : r.profile === 'phrase' ? ['c6'] : [];
    const rr = rerankStub((r) => r.documents.map((_, i) => ({ index: i, score: 1, rank: 1 })));

    const result = await retrieve({
      knowledge: knowledgeStub(script).port,
      rerank: rr.port,
      queries: ['gjennomsnittslønn kvinner Helsedirektoratet 2023'],
      config: {
        autoFilter: { enabled: false },
        rerank: { enabled: true, perStrategy: true, finalCap: 2 },
      },
    });

    expect(result.chunks.map((c) => c.id).sort()).toEqual(['c4', 'c6']);
  });

  it('the user-intent union returns a page of one report once', async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile !== 'content' ? [] : r.query === 'intent' ? ['c6'] : ['c7'];

    const result = await retrieve({
      knowledge: knowledgeStub(script).port,
      queries: ['gjennomsnittslønn'],
      userIntent: 'intent',
      config: { autoFilter: { enabled: false }, userIntentUnion: { enabled: true } },
    });

    expect(result.chunks.map((c) => c.id)).toEqual(['c6']);
  });

  it("the per-document cap never brings back a copy's page in place of the agency's own record", async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile === 'content' ? ['c9', 'c7', 'c6'] : [];

    const result = await retrieve({
      knowledge: knowledgeStub(script).port,
      queries: ['gjennomsnittslønn kvinner Helsedirektoratet 2023'],
      config: { autoFilter: { enabled: false }, queryAwareBoost: false, maxPerDocument: 1 },
    });

    expect(result.chunks.map((c) => c.id)).toEqual(['c9']);
  });

  it('the user-intent union compares the pages of one report by their text when hits carry none', async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile !== 'content' ? [] : r.query === 'intent' ? ['c6'] : ['c7'];

    const result = await retrieve({
      knowledge: knowledgeStub(script).port,
      queries: ['gjennomsnittslønn'],
      userIntent: 'intent',
      config: {
        autoFilter: { enabled: false },
        metadataOnly: true,
        userIntentUnion: { enabled: true },
      },
    });

    expect(result.chunks.map((c) => c.id)).toEqual(['c6']);
  });

  it('the user-intent union compares pages by their text after a per-strategy rerank of hits that carry none', async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.query === 'intent'
        ? r.profile === 'content'
          ? ['c6']
          : []
        : r.profile === 'phrase'
          ? ['c7']
          : ['c1'];
    const rr = rerankStub((r) => r.documents.map((_, i) => ({ index: i, score: 1, rank: 1 })));

    const result = await retrieve({
      knowledge: knowledgeStub(script).port,
      rerank: rr.port,
      queries: ['gjennomsnittslønn'],
      userIntent: 'intent',
      config: {
        autoFilter: { enabled: false },
        metadataOnly: true,
        retrieveTopK: 1,
        rerank: { enabled: true, perStrategy: true },
        userIntentUnion: { enabled: true },
      },
    });

    expect(result.chunks.map((c) => c.id)).not.toContain('c7');
    expect(result.trace.union?.droppedAsReportCopy).toBe(1);
  });

  it('the trace counts the records of one report the user-intent union leaves out', async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile !== 'content' ? [] : r.query === 'intent' ? ['c6'] : ['c7'];

    const result = await retrieve({
      knowledge: knowledgeStub(script).port,
      queries: ['gjennomsnittslønn'],
      userIntent: 'intent',
      config: { autoFilter: { enabled: false }, userIntentUnion: { enabled: true } },
    });

    expect(result.trace.union?.droppedAsReportCopy).toBe(1);
  });

  it('collapses records of one report that meet only after a per-strategy rerank', async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile === 'content' ? ['c7'] : r.profile === 'phrase' ? ['c6'] : [];
    const rr = rerankStub((r) => r.documents.map((_, i) => ({ index: i, score: 1, rank: 1 })));

    const result = await retrieve({
      knowledge: knowledgeStub(script).port,
      rerank: rr.port,
      queries: ['gjennomsnittslønn kvinner Helsedirektoratet 2023'],
      config: { autoFilter: { enabled: false }, rerank: { enabled: true, perStrategy: true } },
    });

    expect(result.chunks.map((c) => c.id)).toEqual(['c6']);
    expect(result.trace.expansion.droppedAsReportCopy).toBe(1);
  });

  it('fetches at most retrieve-top-k chunks and caps chunks per document', async () => {
    const k = knowledgeStub((r) => (r.profile === 'content' ? ['c1', 'c2', 'c4'] : []));

    const result = await retrieve({
      knowledge: k.port,
      queries: ['x'],
      config: {
        autoFilter: { enabled: false },
        retrieveTopK: 2,
        maxPerDocument: 1,
        duplicateFiles: 'never',
      },
    });

    expect(k.fetched).toEqual([['c1', 'c2']]);
    expect(result.chunks.map((c) => c.id)).toEqual(['c1']);
    expect(result.trace.expansion).toMatchObject({
      effectiveMaxPerDocument: 1,
      droppedByDiversity: 1,
    });
  });

  it('reranks the top candidates with title, headers and the best window, and attaches snippets', async () => {
    const k = knowledgeStub((r) => (r.profile === 'content' ? ['c1', 'c4', 'c2'] : []));
    const rr = rerankStub((r) =>
      r.documents.map((_, i) => ({ index: i, score: i, rank: r.documents.length - i })),
    );

    const result = await retrieve({
      knowledge: k.port,
      rerank: rr.port,
      queries: ['årsverk'],
      config: {
        autoFilter: { enabled: false },
        duplicateFiles: 'never',
        rerank: { enabled: true, candidateK: 2 },
        metadataOnly: true,
      },
    });

    expect(rr.requests[0]?.query).toBe('årsverk');
    expect(rr.requests[0]?.documents[0]).toBe(
      'Title: Årsrapport 2022 Digdir\n\n### AnsatteDigdir hadde 326 årsverk i 2022.',
    );
    expect(result.chunks.map((c) => [c.id, c.rerankScore])).toEqual([
      ['c4', 1],
      ['c1', 0],
      ['c2', undefined],
    ]);
    expect(result.chunks[1]?.snippet).toBe('Digdir hadde 326 årsverk i 2022.');
    expect(result.chunks[2]?.snippet).toBeUndefined();
    expect(result.chunks[0]?.text).toBeUndefined();
    expect(result.trace.expansion.rerank).toMatchObject({ status: 'reranked', candidates: 2 });
  });

  it('the text sent to the reranker carries the chunk\'s heading path when it has one', async () => {
    const k = knowledgeStub((r) => (r.profile === 'content' ? ['c10', 'c4'] : []));
    const rr = rerankStub((r) => r.documents.map((_, i) => ({ index: i, score: i, rank: i + 1 })));

    await retrieve({
      knowledge: k.port,
      rerank: rr.port,
      queries: ['likestilling'],
      config: {
        autoFilter: { enabled: false },
        duplicateFiles: 'never',
        rerank: { enabled: true, windowing: false, maxChunkLength: 4500 },
      },
    });

    expect(rr.requests[0]?.documents).toEqual([
      'Title: Årsrapport Helsedirektoratet 2023\n\nDel III Årets aktiviteter > Likestilling\n\nLønnsforskjellen mellom kvinner og menn ble mindre.',
      'Title: Tildelingsbrev 2023\n\nTildelingen for 2023.',
    ]);
  });

  it('keeps retrieval order when the reranker fails in degrade mode, and warns once per tenant', async () => {
    const k = knowledgeStub((r) => (r.profile === 'content' ? ['c1', 'c4'] : []));
    const rr = rerankStub(() => Promise.reject(new Error('connection refused')));
    const run = () =>
      retrieve({
        knowledge: k.port,
        rerank: rr.port,
        queries: ['x'],
        config: { autoFilter: { enabled: false }, rerank: { enabled: true } },
      });

    const first = await run();
    await run();

    expect(first.chunks.map((c) => c.id)).toEqual(['c1', 'c4']);
    expect(first.chunks.every((c) => c.snippet === undefined && c.rerankScore === undefined)).toBe(
      true,
    );
    expect(first.trace.expansion.rerank).toMatchObject({
      status: 'degraded',
      error: 'connection refused',
    });
    expect(rr.warnings).toHaveLength(1);
  });

  it('fails retrieval when the reranker fails in fail mode', async () => {
    const k = knowledgeStub((r) => (r.profile === 'content' ? ['c1'] : []));
    const rr = rerankStub(() => Promise.reject(new Error('down')), 'fail');

    await expect(
      retrieve({
        knowledge: k.port,
        rerank: rr.port,
        queries: ['x'],
        config: { autoFilter: { enabled: false }, rerank: { enabled: true } },
      }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('keeps order with snippets when no reranker is configured or it answers with nothing', async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile === 'content' ? ['c1', 'c4'] : [];
    const config = { autoFilter: { enabled: false }, rerank: { enabled: true } };
    const unconfigured = await retrieve({
      knowledge: knowledgeStub(script).port,
      queries: ['årsverk'],
      config,
    });
    const empty = await retrieve({
      knowledge: knowledgeStub(script).port,
      rerank: rerankStub(() => []).port,
      queries: ['årsverk'],
      config,
    });

    for (const result of [unconfigured, empty]) {
      expect(result.chunks.map((c) => c.id)).toEqual(['c1', 'c4']);
      expect(result.chunks[0]?.snippet).toBe('Digdir hadde 326 årsverk i 2022.');
    }
    expect(empty.trace.expansion.rerank.status).toBe('empty');
  });

  it('a service without a reranker runs retrieval with rerank off', async () => {
    const script: (r: SearchRequest) => string[] = (r) =>
      r.profile === 'content' ? ['c1', 'c4'] : r.profile === 'phrase' ? ['c4'] : [];
    for (const rerank of [{ enabled: true }, { enabled: true, perStrategy: true }]) {
      const result = await retrieve({
        knowledge: knowledgeStub(script).port,
        queries: ['årsverk'],
        config: { autoFilter: { enabled: false }, rerank },
      });

      expect(result.trace.expansion.rerank.status).toBe('off');
      expect(result.chunks.every((c) => c.rerankScore === undefined)).toBe(true);
    }
  });

  it('adds a doc-title strategy that fans out to the first chunks of the best documents', async () => {
    const k = knowledgeStub((r) => (r.profile === 'doc-title' ? ['d3', 'd1'] : []));

    const result = await retrieve({
      knowledge: k.port,
      queries: ['tildelingsbrev'],
      config: {
        autoFilter: { enabled: false },
        docTitle: { profiles: ['doc-title'], fanout: 2 },
        duplicateFiles: 'never',
      },
    });

    expect(k.ranges).toEqual(['d3:0-1', 'd1:0-1']);
    expect(result.trace.expansion.hitsPerStrategy['doc-title']).toBe(3);
    expect(result.trace.expansion.merged.map((m) => m.id)).toEqual(['c4', 'c1', 'c2']);
  });

  it('runs a second pass for a distinct user intent and merges with the configured union', async () => {
    const k = knowledgeStub((r) =>
      r.profile !== 'content' ? [] : r.query === 'intent' ? ['c4'] : ['c1', 'c4'],
    );
    const config = { autoFilter: { enabled: false }, userIntentUnion: { enabled: true, cap: 1 } };

    const result = await retrieve({
      knowledge: k.port,
      queries: ['a', 'b'],
      userIntent: ' intent ',
      config,
    });
    const same = await retrieve({
      knowledge: k.port,
      queries: ['intent'],
      userIntent: 'intent',
      config,
    });

    expect(result.chunks.map((c) => c.id)).toEqual(['c4', 'c1']);
    expect(result.trace.union).toEqual({ mode: 'cap', cap: 1, rrfK: 60, droppedAsReportCopy: 0 });
    expect(result.trace.intent?.queries).toEqual(['intent']);
    expect(same.trace.intent).toBeUndefined();
  });

  it('continues without auto-filters when facets fail', async () => {
    const k = knowledgeStub(() => ['c4']);
    vi.spyOn(k.port, 'facets').mockRejectedValue(new Error('facets down'));

    const result = await retrieve({
      knowledge: k.port,
      queries: ['Digdir'],
      facetCache: new FacetCache(),
    });

    expect(result.trace.expansion.autoFilterError).toBe('facets down');
    expect(result.chunks.map((c) => c.id)).toEqual(['c4']);
  });
  describe('a timed-out metadata leg', () => {
    const timeout = 'reading digdir/kudos was stopped by its statement timeout';
    const question = 'Hvor mange årsverk og stillinger hadde Digdir i 2022?';
    const searched = (k: ReturnType<typeof knowledgeStub>) =>
      k.batches.map((b) => b.map((r) => `${r.profile}:${r.query}`));

    it('tries a timed-out metadata leg once more with only the detected organisation and year, and merges its hits', async () => {
      const k = knowledgeStub(
        (r) => (r.profile === 'metadata' && r.query === 'Digdir 2022' ? ['c1'] : []),
        { fail: (r) => (r.profile === 'metadata' && r.query === question ? timeout : undefined) },
      );

      const result = await retrieve({
        knowledge: k.port,
        queries: [question],
        facetCache: new FacetCache(),
      });

      expect(searched(k)).toEqual([
        [`phrase:${question}`, `metadata:${question}`, `content:${question}`],
        ['metadata:Digdir 2022'],
      ]);
      expect(result.trace.expansion.hitsPerStrategy).toMatchObject({ metadata: 1 });
      expect(result.chunks.map((c) => c.id)).toContain('c1');
      expect(
        result.trace.expansion.warnings.filter((w) => w.startsWith('metadata search:')),
      ).toEqual([]);
    });

    it('does not retry a timed-out metadata leg when no organisation or year was detected', async () => {
      const k = knowledgeStub(() => [], {
        fail: (r) => (r.profile === 'metadata' ? timeout : undefined),
      });

      const result = await retrieve({
        knowledge: k.port,
        queries: ['andel digitale konsultasjoner hos fastlegen'],
        facetCache: new FacetCache(),
      });

      expect(k.batches).toHaveLength(1);
      expect(result.trace.expansion.warnings).toContain(`metadata search: ${timeout}`);
    });

    it('tries a timed-out metadata leg only once', async () => {
      const k = knowledgeStub(() => ['c4'], {
        fail: (r) => (r.profile === 'metadata' ? timeout : undefined),
      });

      const result = await retrieve({
        knowledge: k.port,
        queries: [question],
        facetCache: new FacetCache(),
      });

      expect(searched(k)).toEqual([
        [`phrase:${question}`, `metadata:${question}`, `content:${question}`],
        ['metadata:Digdir 2022'],
      ]);
      expect(result.trace.expansion.warnings).toContain(`metadata search: ${timeout}`);
    });

    it('retries each timed-out metadata leg with the organisation and year of its own query', async () => {
      const k = knowledgeStub(() => [], {
        fail: (r) => (r.profile === 'metadata' ? timeout : undefined),
      });

      await retrieve({
        knowledge: k.port,
        queries: ['Digdir årsverk og stillinger 2022', 'Digdir lønn og stillinger 2023'],
        facetCache: new FacetCache(),
      });

      expect(searched(k)[1]).toEqual(['metadata:Digdir 2022', 'metadata:Digdir 2023']);
    });

    it('sends one retry for timed-out metadata legs that name the same organisation and year', async () => {
      const k = knowledgeStub(
        (r) => (r.profile === 'metadata' && r.query === 'Digdir 2022' ? ['c1'] : []),
        {
          fail: (r) =>
            r.profile === 'metadata' && r.query !== 'Digdir 2022' ? timeout : undefined,
        },
      );

      const result = await retrieve({
        knowledge: k.port,
        queries: ['Digdir årsverk og stillinger 2022', 'Digdir lønn og stillinger 2022'],
        facetCache: new FacetCache(),
      });

      expect(searched(k)[1]).toEqual(['metadata:Digdir 2022']);
      expect(
        result.trace.expansion.warnings.filter((w) => w.startsWith('metadata search:')),
      ).toEqual([]);
    });

    it('keeps the other legs and the first warning when the metadata retry throws', async () => {
      const k = knowledgeStub(() => ['c4'], {
        fail: (r) => (r.profile === 'metadata' ? timeout : undefined),
      });
      const searchMany = k.port.searchMany.bind(k.port);
      vi.spyOn(k.port, 'searchMany').mockImplementation(async (requests) =>
        requests.every((r) => r.query === 'Digdir 2022')
          ? Promise.reject(new KnowledgeError('timeout', timeout))
          : searchMany(requests),
      );

      const result = await retrieve({
        knowledge: k.port,
        queries: [question],
        facetCache: new FacetCache(),
      });

      expect(result.chunks.map((c) => c.id)).toEqual(['c4']);
      expect(result.trace.expansion.warnings).toContain(`metadata search: ${timeout}`);
    });

    it('does not retry a content leg that timed out', async () => {
      const k = knowledgeStub(() => ['c4'], {
        fail: (r) => (r.profile === 'content' ? timeout : undefined),
      });

      const result = await retrieve({
        knowledge: k.port,
        queries: [question],
        facetCache: new FacetCache(),
      });

      expect(k.batches).toHaveLength(1);
      expect(result.trace.expansion.warnings).toContain(`content search: ${timeout}`);
    });
  });

  describe('engine capabilities', () => {
    const allCapabilities = [...knowledgeCapabilities];
    const numericQueries = ['Hvor mange årsverk hadde Digdir i 2022?', 'årsverk Digdir'];
    const numericScript: Script = (r) =>
      r.profile === 'content' ? ['c1', 'c4'] : r.profile === 'phrase' ? ['c4'] : [];

    it('strategies whose profile the dataset lacks are skipped with a notice', async () => {
      const k = knowledgeStub((r) => (r.profile === 'content' ? ['c4'] : []), {
        profiles: ['content'],
      });

      const result = await retrieve({
        knowledge: k.port,
        queries: ['x'],
        config: {
          autoFilter: { enabled: false },
          enrichment: [{ type: 'verified-phrases', profiles: ['verified'] }],
        },
      });

      expect(k.batches[0]?.map((r) => r.profile)).toEqual(['content']);
      expect(result.trace.expansion.hitsPerStrategy).toEqual({ content: 1 });
      expect(result.trace.expansion.warnings).toEqual([
        'skipped phrase search: dataset lacks profile phrase',
        'skipped metadata search: dataset lacks profile metadata',
        'skipped verified-phrases search: dataset lacks profile verified',
      ]);
      expect(result.chunks.map((c) => c.id)).toEqual(['c4']);
    });

    it('names the strategy whose search failed in its warning', async () => {
      const k = knowledgeStub((r) => (r.profile === 'metadata' ? ['c4'] : []), {
        fail: (r) =>
          r.profile === 'content'
            ? 'canceling statement due to statement timeout'
            : r.profile === 'doc-title'
              ? 'the query is too long'
              : undefined,
      });

      const result = await retrieve({
        knowledge: k.port,
        queries: ['x', 'y'],
        config: {
          autoFilter: { enabled: false },
          docTitle: { profiles: ['doc-title'], fanout: 2 },
        },
      });

      expect(result.trace.expansion.warnings).toEqual([
        'content search: canceling statement due to statement timeout',
        'content search: canceling statement due to statement timeout',
        'doc-title search: the query is too long',
        'doc-title search: the query is too long',
      ]);
      expect(result.chunks.map((c) => c.id)).toEqual(['c4']);
    });

    it('keeps the detected organisations when every strategy search fails', async () => {
      const k = knowledgeStub(numericScript, {
        down: new Error('timeout exceeded when trying to connect'),
      });

      const search = retrieve({
        knowledge: k.port,
        queries: numericQueries,
        facetCache: new FacetCache(),
        detectionUse: 'hint',
      });

      await expect(search).rejects.toThrow('timeout exceeded when trying to connect');
      await expect(search).rejects.toMatchObject({
        detections: expect.arrayContaining([expect.objectContaining({ field: 'orgs_short' })]),
      });
    });

    it('searches the first dataset profile with a notice when no configured profile exists', async () => {
      const k = knowledgeStub(() => ['c4'], { profiles: ['default'] });

      const result = await retrieve({
        knowledge: k.port,
        queries: ['x'],
        config: { autoFilter: { enabled: false } },
      });

      expect(k.batches[0]?.map((r) => r.profile)).toEqual(['default']);
      expect(result.trace.expansion.warnings).toContain(
        'no configured profile on dataset, searching default',
      );
      expect(result.chunks.map((c) => c.id)).toEqual(['c4']);
    });

    it('leaves out hits without text and says which document and why', async () => {
      const k = knowledgeStub((r) => (r.profile === 'content' ? ['c4', 'c5'] : []));

      const result = await retrieve({
        knowledge: k.port,
        queries: ['x'],
        config: { autoFilter: { enabled: false } },
      });

      expect(result.chunks.map((c) => c.id)).toEqual(['c4']);
      expect(result.trace.expansion.skipped).toEqual([
        { document: 'Evaluering av veiledningstjenesten (2019)', reason: 'no_text' },
      ]);
    });

    it('organisation detection is skipped without the facets capability', async () => {
      const k = knowledgeStub(numericScript, {
        capabilities: allCapabilities.filter((c) => c !== 'facets'),
      });

      const result = await retrieve({
        knowledge: k.port,
        queries: numericQueries,
        facetCache: new FacetCache(),
      });

      expect(k.facetCalls).toEqual([]);
      expect(result.trace.expansion.detections?.map((d) => d.kind)).toEqual(['year']);
      expect(result.trace.expansion.autoFilterError).toBeUndefined();
      expect(result.trace.expansion.warnings).toEqual([
        'skipped org auto-filter: engine lacks facets',
      ]);
      expect(result.chunks.map((c) => c.id)).toEqual(['c4', 'c1']);
    });

    it('offers an agent no hint on a field the engine cannot filter on', async () => {
      const k = knowledgeStub(numericScript, {
        capabilities: allCapabilities.filter((c) => c !== 'filter.text'),
      });

      const result = await retrieve({
        knowledge: k.port,
        queries: numericQueries,
        facetCache: new FacetCache(),
        detectionUse: 'hint',
      });

      expect(result.trace.expansion.detections?.map((d) => d.field)).toEqual(['orgs_short']);
      expect(result.trace.expansion.warnings).toEqual([
        'skipped auto-filter on title: engine lacks filter.text',
      ]);
    });

    it('skips org auto-filter fields the dataset does not declare, without a notice', async () => {
      const k = knowledgeStub(() => ['c4']);

      const result = await retrieve({
        knowledge: k.port,
        queries: ['Digdir'],
        facetCache: new FacetCache(),
        config: { autoFilter: { orgFields: ['orgs_short', 'departments'] } },
      });

      expect(k.facetCalls).toEqual([['orgs_short']]);
      expect(result.trace.expansion.warnings).toEqual([]);
    });

    it('notes an org auto-filter field the dataset declares as something other than multiselect', async () => {
      const k = knowledgeStub(() => ['c4']);

      const result = await retrieve({
        knowledge: k.port,
        queries: ['Digdir'],
        facetCache: new FacetCache(),
        config: { autoFilter: { orgFields: ['orgs_short', 'title'] } },
      });

      expect(result.trace.expansion.warnings).toContain(
        'skipped org auto-filter on title: dataset lacks a multiselect field',
      );
    });

    it('the doc-title fan-out is skipped without range', async () => {
      const k = knowledgeStub(
        (r) => (r.profile === 'doc-title' ? ['d3'] : r.profile === 'content' ? ['c1'] : []),
        { capabilities: allCapabilities.filter((c) => c !== 'range') },
      );

      const result = await retrieve({
        knowledge: k.port,
        queries: ['tildelingsbrev'],
        config: {
          autoFilter: { enabled: false },
          docTitle: { profiles: ['doc-title'], fanout: 2 },
        },
      });

      expect(k.ranges).toEqual([]);
      expect(k.batches.flat().some((r) => r.profile === 'doc-title')).toBe(false);
      expect(result.trace.expansion.hitsPerStrategy['doc-title']).toBeUndefined();
      expect(result.trace.expansion.warnings).toEqual([
        'skipped doc-title fan-out: engine lacks range',
      ]);
      expect(result.chunks.map((c) => c.id)).toEqual(['c1']);
    });

    it('uses search hits with a notice when the engine lacks fetch', async () => {
      const k = knowledgeStub((r) => (r.profile === 'content' ? ['c1', 'c4'] : []), {
        capabilities: allCapabilities.filter((c) => c !== 'fetch'),
      });

      const result = await retrieve({
        knowledge: k.port,
        queries: ['x'],
        config: { autoFilter: { enabled: false } },
      });

      expect(k.fetched).toEqual([]);
      expect(result.chunks.map((c) => c.id).sort()).toEqual(['c1', 'c4']);
      expect(result.chunks.find((c) => c.id === 'c1')?.text).toBe(
        'Digdir hadde 326 årsverk i 2022.',
      );
      expect(result.trace.expansion.warnings).toEqual([
        'skipped fetch: engine lacks fetch, using search hits',
      ]);
    });

    it('an unsupported error from the engine becomes a notice, not a failed run', async () => {
      const k = knowledgeStub((r) => (r.profile === 'content' ? ['c4'] : []), {
        refuse: (r) => r.profile === 'phrase',
      });

      const result = await retrieve({
        knowledge: k.port,
        queries: ['x'],
        config: { autoFilter: { enabled: false } },
      });

      expect(result.chunks.map((c) => c.id)).toEqual(['c4']);
      expect(result.trace.expansion.hitsPerStrategy).toEqual({
        phrase: 0,
        metadata: 0,
        content: 1,
      });
      expect(result.trace.expansion.warnings).toEqual([
        'skipped phrase search: engine cannot run this search',
      ]);
    });

    it('turns unsupported fetch, range and facets calls into notices', async () => {
      const k = knowledgeStub((r) => (r.profile === 'doc-title' ? ['d3'] : ['c1']));
      const refuse = (what: string) => async () => {
        throw new KnowledgeError('unsupported', `no ${what}`);
      };
      vi.spyOn(k.port, 'fetch').mockImplementation(refuse('fetch'));
      vi.spyOn(k.port, 'range').mockImplementation(refuse('range'));
      vi.spyOn(k.port, 'facets').mockImplementation(refuse('facets'));

      const result = await retrieve({
        knowledge: k.port,
        queries: ['Digdir'],
        facetCache: new FacetCache(),
        config: { docTitle: { profiles: ['doc-title'] } },
      });

      expect(result.chunks.map((c) => c.id)).toEqual(['c1']);
      expect(result.trace.expansion.autoFilterError).toBeUndefined();
      expect(result.trace.expansion.warnings).toEqual([
        'skipped org auto-filter: no facets',
        'skipped doc-title fan-out: no range',
        'skipped fetch: no fetch, using search hits',
      ]);
    });

    it('a dataset with every capability retrieves exactly as before', async () => {
      const run = async (options: StubOptions) => {
        const k = knowledgeStub(numericScript, options);
        const result = await retrieve({
          knowledge: k.port,
          queries: numericQueries,
          facetCache: new FacetCache(),
          config: { docTitle: { profiles: ['doc-title'] } },
        });
        return { k, result };
      };

      const legacy = await run({});
      const full = await run({ capabilities: allCapabilities });

      expect(full.k.batches).toEqual(legacy.k.batches);
      expect(full.k.fetched).toEqual(legacy.k.fetched);
      expect(full.k.facetCalls).toEqual([['orgs_long', 'orgs_short']]);
      expect(full.result).toEqual(legacy.result);
      expect(full.result.trace.expansion.warnings).toEqual([]);
      expect(full.result.chunks.map((c) => c.id)).toEqual(['c4', 'c1']);
    });

    it('retrieves from a text-only memory engine with notices for what it lacks', async () => {
      const engine = memoryEngine({ capabilities: ['search.text', 'filter.select'] });
      const dataset = { id: 'kapabiliteter', filters: { virksomheter: 'multiselect' as const } };
      const writer = engine.writer.connect(
        { options: {}, timeoutMs: 1000 },
        {
          signal: new AbortController().signal,
        },
      );
      await seedCorpus(writer, { id: dataset.id, filters: dataset.filters, options: {} });
      const port = openTarget({ adapter: engine.adapter }, dataset);

      const result = await retrieve({
        knowledge: port,
        queries: ['skyplattform'],
        facetCache: new FacetCache(),
        config: {
          autoFilter: { orgFields: ['virksomheter'] },
          docTitle: { profiles: ['doc-title'] },
        },
      });

      expect(result.chunks.map((c) => c.id)).toEqual(['dok-1-2']);
      expect(result.trace.expansion.warnings).toEqual([
        'skipped org auto-filter: engine lacks facets',
        'skipped doc-title fan-out: engine lacks range',
        'skipped fetch: engine lacks fetch, using search hits',
      ]);
    });
  });
});
