import { describe, expect, it } from 'vitest';
import { leaveOutDocuments } from './leave-out.js';
import type { FilterValue, KnowledgePort, SearchRequest } from './port.js';
import { fixtureFilters, memoryEngine, openTarget, seedCorpus } from './testing/index.js';

const signal = new AbortController().signal;

const open = async (filters: Record<string, unknown> = fixtureFilters) => {
  const engine = memoryEngine();
  const dataset = { id: 'leave/out', filters: filters as typeof fixtureFilters };
  const writer = engine.writer.connect({ options: {}, timeoutMs: 1000 }, { signal });
  await seedCorpus(writer, { id: dataset.id, filters: {}, options: {} });
  return openTarget({ adapter: engine.adapter }, dataset);
};

const withIdField = { ...fixtureFilters, doc_num: 'multiselect' };

/** Records the filters each search, and each of many searches, asks the port for. */
const recording = (port: KnowledgePort) => {
  const asked: (Record<string, FilterValue> | undefined)[] = [];
  const askedMany: (Record<string, FilterValue> | undefined)[] = [];
  const recorded: KnowledgePort = {
    ...port,
    search: async (request: SearchRequest) => {
      asked.push(request.filters);
      return port.search(request);
    },
    searchMany: async (requests: SearchRequest[]) => {
      askedMany.push(...requests.map((r) => r.filters));
      return port.searchMany(requests);
    },
  };
  return { recorded, asked, askedMany };
};

const documentsOf = (hits: { document?: string }[]) => new Set(hits.map((h) => h.document));

describe('a knowledge port that leaves documents out', () => {
  it('leaves them out of search, many searches and facet counts through a not filter on the id field', async () => {
    const { recorded, asked, askedMany } = recording(await open(withIdField));
    const port = leaveOutDocuments(recorded, ['dok-1', 'dok-2']);

    const one = await port.search({ query: 'tilskudd', limit: 20 });
    const many = await port.searchMany([{ query: 'fristen' }, { query: 'tilskudd' }]);
    const counts = await port.facets(['kategori']);
    const all = await (await open(withIdField)).facets(['kategori']);

    expect(one.hits.length).toBeGreaterThan(0);
    expect(documentsOf(one.hits)).not.toContain('dok-1');
    expect(documentsOf(one.hits)).not.toContain('dok-2');
    expect(many.flatMap((r) => r.hits.map((h) => h.document))).not.toContain('dok-1');
    expect(asked[0]).toEqual({ doc_num: { not: ['dok-1', 'dok-2'] } });
    expect(askedMany).toEqual([
      { doc_num: { not: ['dok-1', 'dok-2'] } },
      { doc_num: { not: ['dok-1', 'dok-2'] } },
    ]);
    const total = (f: Record<string, { count: number }[]>) =>
      (f.kategori ?? []).reduce((n, v) => n + v.count, 0);
    expect(total(counts)).toBe(total(all) - 2);
  });

  it("keeps the caller's own filter on the id field and narrows it", async () => {
    const { recorded, asked } = recording(await open(withIdField));
    const port = leaveOutDocuments(recorded, ['dok-1']);
    const filters = { doc_num: ['dok-1', 'dok-4'], kategori: 'Veiledning' };

    const before = await recorded.search({ query: 'tilskudd', filters, limit: 20 });
    const result = await port.search({ query: 'tilskudd', filters, limit: 20 });

    expect(documentsOf(before.hits)).toEqual(new Set(['dok-1', 'dok-4']));
    expect(asked[1]).toEqual({
      kategori: 'Veiledning',
      doc_num: { all: [['dok-1', 'dok-4'], { not: ['dok-1'] }] },
    });
    expect(documentsOf(result.hits)).toEqual(new Set(['dok-4']));
  });

  it('still drops their hits when the dataset cannot filter on the document id', async () => {
    const { recorded, asked } = recording(await open());
    const port = leaveOutDocuments(recorded, ['dok-1']);

    const result = await port.search({ query: 'tilskudd rapportering', limit: 20 });

    expect(asked[0]).toBeUndefined();
    expect(result.hits.length).toBeGreaterThan(0);
    expect(documentsOf(result.hits)).not.toContain('dok-1');
  });

  it('refuses them through fetch, range and the document list', async () => {
    const plain = await open(withIdField);
    const port = leaveOutDocuments(plain, ['dok-1']);
    const theirs = (await plain.range('dok-1', 0, 1)).map((h) => h.id);
    const others = (await plain.range('dok-2', 0, 1)).map((h) => h.id);

    expect(await port.fetch(theirs)).toEqual([]);
    expect((await port.fetch(others)).map((h) => h.id)).toEqual(others);
    expect(await port.range('dok-1', 0, 1)).toEqual([]);
    const listed = await port.documents?.({ limit: 10 });
    expect(listed?.documents.map((d) => d.id)).not.toContain('dok-1');
    expect((await port.documents?.({ ids: ['dok-1'], limit: 10 }))?.documents).toEqual([]);
  });

  it('is the port itself when no document is left out', async () => {
    const plain = await open(withIdField);

    expect(leaveOutDocuments(plain, [])).toBe(plain);
  });
});
