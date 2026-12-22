import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { EmbeddingPort } from '@genai/port-embedding';
import { describe, expect, it, vi } from 'vitest';
import { heading, para, unitsOf, type Spec } from './parts.test-utils.js';
import {
  indexRecord,
  ingestListing,
  metadataHash,
  pushRecord,
  removeOwned,
  planRun,
  type DocumentRecords,
  type ListedDocument,
  type OwnedRecord,
  type RunCounts,
} from './document-records.js';

const listed = (id: string, sha256 = `sha-${id}`): ListedDocument => ({
  id,
  record: { path: `/docs/${id}.md` },
  metadata: { path: `/docs/${id}.md` },
  files: [{ name: `${id}.md`, sha256 }],
});

const owned = (id: string, over: Partial<OwnedRecord> = {}): OwnedRecord => ({
  number: id,
  id,
  metadataHash: metadataHash({ path: `/docs/${id}.md` }),
  files: [{ name: `${id}.md`, sha256: `sha-${id}` }],
  state: 'stored',
  missing: 0,
  change: 1,
  applied: 1,
  ...over,
});

const deletes = (plan: ReturnType<typeof planRun>) =>
  plan.writes.filter((w) => w.kind === 'delete').map((w) => ('id' in w ? w.id : ''));

describe('planRun', () => {
  it('a listed source deletes only after two complete listings', () => {
    const first = planRun([listed('a')], [owned('a'), owned('b')], {
      complete: true,
      deletes: 'listed',
    });
    expect(deletes(first)).toEqual([]);
    expect(first.writes).toContainEqual({ kind: 'missing', id: 'b' });
    const second = planRun([listed('a')], [owned('a'), owned('b', { missing: 1 })], {
      complete: true,
      deletes: 'listed',
    });
    expect(deletes(second)).toEqual(['b']);
    expect(second.process).toContain('b');
    expect(second.counts.deleted).toBe(1);
  });

  it('an unchanged record takes the earlier ids its listing now carries, without being processed', () => {
    const plan = planRun([{ ...listed('a'), earlierIds: ['377252'] }], [owned('a')], {
      complete: true,
      deletes: 'listed',
    });

    expect(plan.writes).toEqual([{ kind: 'seen', id: 'a', earlierIds: ['377252'] }]);
    expect(plan.process).toEqual([]);
    expect(plan.counts.unchanged).toBe(1);
  });

  it('an unchanged page its listing could not read is processed again, and counts as unchanged', () => {
    const files = [{ name: 'a.md' }];
    const plan = planRun([{ ...listed('a'), files, unread: true }], [owned('a', { files })], {
      complete: true,
      deletes: 'crawled',
    });
    expect(plan.writes).toEqual([{ kind: 'seen', id: 'a' }]);
    expect(plan.process).toEqual(['a']);
    expect(plan.counts).toMatchObject({ changed: 0, unchanged: 1 });
  });

  it('an incomplete listing deletes nothing', () => {
    const plan = planRun([listed('a')], [owned('a'), owned('b', { missing: 5 })], {
      complete: false,
      deletes: 'listed',
    });
    expect(deletes(plan)).toEqual([]);
    expect(plan.writes.some((w) => w.kind === 'missing')).toBe(false);
  });

  it('an empty listing deletes nothing', () => {
    for (const rule of ['listed', 'crawled'] as const) {
      const plan = planRun([], [owned('a', { missing: 1 }), owned('b', { missing: 4 })], {
        complete: true,
        deletes: rule,
      });
      expect(deletes(plan)).toEqual([]);
      expect(plan.writes).toEqual([]);
    }
  });

  it('deleting the last upload removes it at the next run', () => {
    const plan = planRun([], [owned('upload')], { complete: true, deletes: 'explicit' });
    expect(deletes(plan)).toEqual(['upload']);
  });

  it('a re-checked page that still answers is neither embedded nor rewritten', async () => {
    const calls: string[] = [];
    const record = {
      number: '9',
      dataset: 'digdir/site',
      id: 'p',
      record: { loc: 'https://www.example.no/p' },
      state: 'stored' as const,
      change: 4,
      gone: 0,
    };
    const records = {
      find: async () => record,
      held: async () => true,
      touch: async () => void calls.push('touch'),
      replace: async () => {
        calls.push('replace');
        return true;
      },
      fail: async () => undefined,
      writable: async () => true,
    } as unknown as DocumentRecords;
    const outcome = await indexRecord({
      records,
      listing: {
        deletes: 'crawled',
        load: async () => {
          calls.push('load');
          return {
            key: 'p',
            docNum: 'p',
            texts: ['# P\n\nInnhold.'],
            stored: () => ({ id: 'p', title: 'P' }),
            storedChunks: (chunks) => chunks.map((c) => ({ ...c })),
          };
        },
      },
      dataset: 'digdir/site',
      run: 'run-1',
      record: '9',
      generation: 'g-1',
      chunking: {
        strategy: { kind: 'header-based' },
        minimumLength: 1,
        maximumLength: 4000,
        metadataStyle: 'pr',
      },
      embedder: {
        info: () => ({ id: 'fake', dimensions: 3 }),
        embed: async () => {
          calls.push('embed');
          return { vectors: [] };
        },
      } as unknown as EmbeddingPort,
    });
    expect(outcome).toBe('checked');
    expect(calls).toEqual(['load', 'touch']);
  });

  it('an index job whose record changed while it ran fails, so its retry writes the newer change', async () => {
    const failed: string[] = [];
    const record = {
      number: '7',
      dataset: 'digdir/docs',
      id: 'a',
      record: { path: '/docs/a.md' },
      state: null,
      change: 3,
      gone: 0,
    };
    const records = {
      find: async () => record,
      replace: async () => false,
      fail: async (_r: unknown, reason: string) => void failed.push(reason),
      writable: async () => true,
    } as unknown as DocumentRecords;
    await expect(
      indexRecord({
        records,
        listing: {
          deletes: 'listed',
          load: async () => ({
            key: 'a',
            docNum: 'a',
            texts: ['# A\n\nInnhold.'],
            stored: () => ({ id: 'a', title: 'A' }),
            storedChunks: (chunks) => chunks.map((c) => ({ ...c })),
          }),
        },
        dataset: 'digdir/docs',
        run: 'run-1',
        record: '7',
        generation: 'g-1',
        chunking: {
          strategy: { kind: 'header-based' },
          minimumLength: 1,
          maximumLength: 4000,
          metadataStyle: 'pr',
        },
      }),
    ).rejects.toThrow('changed while its job ran');
    expect(failed).toEqual(['StaleRecord']);
  });

  it('an explicit delete removes at once', () => {
    const plan = planRun([listed('kept')], [owned('kept'), owned('upload')], {
      complete: true,
      deletes: 'explicit',
    });
    expect(deletes(plan)).toEqual(['upload']);
  });

  it('a crawled page is deleted after three complete crawls without it', () => {
    const missingTwice = planRun([listed('kept')], [owned('kept'), owned('page', { missing: 1 })], {
      complete: true,
      deletes: 'crawled',
    });
    expect(deletes(missingTwice)).toEqual([]);
    const third = planRun([listed('kept')], [owned('kept'), owned('page', { missing: 2 })], {
      complete: true,
      deletes: 'crawled',
    });
    expect(deletes(third)).toEqual(['page']);
  });

  it('a crawled page not written for 7 days is downloaded again, so a removed page is found', () => {
    const now = new Date('2026-11-10T12:00:00Z');
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
    const records = [
      owned('fresh', { appliedAt: daysAgo(6) }),
      owned('old', { appliedAt: daysAgo(8) }),
    ];
    const crawled = planRun([listed('fresh'), listed('old')], records, {
      complete: true,
      deletes: 'crawled',
      now,
    });
    expect(crawled.process).toEqual(['old']);
    expect(crawled.counts).toMatchObject({ unchanged: 2 });
    const folder = planRun([listed('fresh'), listed('old')], records, {
      complete: true,
      deletes: 'listed',
      now,
    });
    expect(folder.process).toEqual([]);
  });

  it('a run writes every document its generation does not hold', () => {
    const plan = planRun(
      [listed('held'), listed('behind'), listed('absent')],
      [owned('held'), owned('behind', { change: 7, applied: 3 }), owned('absent', { change: 4 })],
      { complete: true, deletes: 'listed' },
    );
    expect(plan.process).toEqual(['behind', 'absent']);
    expect(plan.counts).toEqual({ new: 0, changed: 0, deleted: 0, unchanged: 3, pending: 2 });
    expect(plan.sent).toBe(2);
  });

  it('counts new, changed and unchanged documents', () => {
    const plan = planRun(
      [listed('new'), listed('changed', 'sha-other'), listed('same')],
      [owned('changed'), owned('same')],
      { complete: true, deletes: 'listed' },
    );
    expect(plan.counts).toEqual({ new: 1, changed: 1, deleted: 0, unchanged: 1 });
    expect(plan.process).toEqual(['new', 'changed']);
  });

  it('an incomplete listing that does not ask for new only still writes changed records', () => {
    // As a Kudos or Stortinget listing that came back short: it writes what changed, deletes nothing.
    const plan = planRun(
      [listed('new'), listed('changed', 'sha-other')],
      [owned('changed'), owned('gone')],
      { complete: false, deletes: 'listed' },
    );
    expect(plan.counts).toEqual({ new: 1, changed: 1, deleted: 0, unchanged: 0 });
    expect(plan.writes.map((w) => w.kind)).toEqual(['new', 'changed']);
    expect(plan.process).toEqual(['new', 'changed']);
  });

  it('a listing that may write new records only keeps a changed record as seen and counts it as held', () => {
    const plan = planRun(
      [listed('new'), listed('changed', 'sha-other'), listed('same')],
      [owned('changed'), owned('same'), owned('gone', { missing: 1 })],
      { complete: false, deletes: 'listed', newOnly: true },
    );
    expect(plan.counts).toEqual({ new: 1, changed: 0, deleted: 0, unchanged: 1, held: 1 });
    expect(plan.writes).toEqual([
      expect.objectContaining({ kind: 'new' }),
      { kind: 'seen', id: 'changed' },
      { kind: 'seen', id: 'same' },
    ]);
    expect(plan.process).toEqual(['new']);
  });
});

describe('a pipeline taking over a copied dataset', () => {
  it('a pipeline that takes over a copied dataset processes each listed document as changed', () => {
    // Same metadata and files as the copy wrote: the pipeline still writes it again as its own.
    const plan = planRun([listed('kudos:a')], [owned('kudos:a', { copied: true })], {
      complete: true,
      deletes: 'listed',
    });
    expect(plan.writes.map((w) => w.kind)).toEqual(['changed']);
    expect(plan.counts).toEqual({ new: 0, changed: 1, deleted: 0, unchanged: 0 });
    expect(plan.process).toEqual(['kudos:a']);
  });

  it('a pipeline that takes over a copied dataset leaves the copied documents it does not list', () => {
    const copied = owned('kudos:old', { copied: true, missing: 5 });
    for (let run = 0; run < 3; run++) {
      const plan = planRun([listed('kudos:a')], [owned('kudos:a'), copied], {
        complete: true,
        deletes: 'listed',
      });
      expect(plan.writes.filter((w) => 'id' in w && w.id === 'kudos:old')).toEqual([]);
      expect(plan.counts.deleted).toBe(0);
    }
  });
});

describe('ingestListing', () => {
  it('an unchanged document is neither fetched nor written', async () => {
    const load = vi.fn();
    const apply = vi.fn<DocumentRecords['apply']>(async () => undefined);
    const records = {
      owned: async () => [owned('a')],
      apply,
      writable: async () => true,
    } as unknown as DocumentRecords;
    const counts = await ingestListing({
      records,
      listing: {
        deletes: 'listed',
        complete: () => true,
        documents: async function* () {
          yield listed('a');
        },
      },
      dataset: 'digdir/docs',
      pipeline: 'docs',
      generation: 'g-1',
      send: async () => undefined,
    });
    expect(load).not.toHaveBeenCalled();
    expect(counts).toEqual({ new: 0, changed: 0, deleted: 0, unchanged: 1 });
    const plan = apply.mock.calls[0]?.[0].plan;
    expect(plan?.process).toEqual([]);
    expect(plan?.writes).toEqual([{ kind: 'seen', id: 'a' }]);
  });
});

describe('ingestListing page by page (issue 569)', () => {
  // A collector the test can call, so it counts only records something still holds.
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;

  /** Lists `total` documents of about 7 KB in pages, counting the full records alive at once. */
  const listMany = async (seen: boolean) => {
    const total = 10_000;
    const pageSize = 50;
    const alive: WeakRef<object>[] = [];
    let mostAlive = 0;
    const count = async () => {
      // A WeakRef keeps its target until the microtask queue drains, so a macrotask comes first.
      await new Promise((resolve) => setImmediate(resolve));
      gc();
      const held = alive.filter((ref) => ref.deref() !== undefined).length;
      mostAlive = Math.max(mostAlive, held);
    };
    const written = new Set<string>();
    const sent: string[] = [];
    // A plain function, not a mock: a mock keeps every call's plan, and with it every record.
    const apply: DocumentRecords['apply'] = async ({ plan }, send) => {
      for (const write of plan.writes)
        if (write.kind === 'new' || write.kind === 'changed') written.add(write.listed.id);
      // The page being written is alive here, and nothing before it may be.
      await count();
      for (const id of plan.process) {
        sent.push(id);
        await send(id, { query: async () => ({ rows: [] }) });
      }
    };
    const ids = Array.from({ length: total }, (_, i) => `kudos:${i}`);
    // Seen records match what the source lists, and their generation lacks their change.
    const records = {
      owned: async () =>
        seen
          ? ids.map((id, i) => ({
              ...owned(id, { change: 1, applied: 0 }),
              metadataHash: metadataHash({ id }),
              files: [{ name: `${i}.pdf`, sha256: `sha-${i}` }],
            }))
          : [],
      apply,
    } as unknown as DocumentRecords;
    const counts = await ingestListing({
      records,
      listing: {
        deletes: 'listed',
        complete: () => true,
        documents: async function* () {
          for (let i = 0; i < total; i++) {
            if (i % pageSize === 0) await count();
            const id = `kudos:${i}`;
            // About 7 KB, as a KUDOS record with its files.
            const record = { id, text: `${i}:`.padEnd(7_000, 'x') };
            alive.push(new WeakRef(record));
            yield {
              id,
              record,
              metadata: { id },
              files: [{ name: `${i}.pdf`, sha256: `sha-${i}` }],
            };
          }
        },
      },
      dataset: 'digdir/kudos',
      pipeline: 'kudos',
      generation: 'g-1',
      send: async () => undefined,
    });
    await count();
    return { total, pageSize, mostAlive, counts, written, sent };
  };

  it('a listing of many documents holds only one page of full records at a time', async () => {
    const { total, pageSize, mostAlive, counts, written, sent } = await listMany(false);
    expect(mostAlive).toBeLessThanOrEqual(pageSize);
    expect(counts.new).toBe(total);
    expect(written.size).toBe(total);
    expect(sent).toHaveLength(total);
    expect(new Set(sent).size).toBe(total);
  });

  it('a listing of many seen documents keeps none of their full records', async () => {
    const { total, pageSize, mostAlive, counts, written, sent } = await listMany(true);
    expect(mostAlive).toBeLessThanOrEqual(pageSize);
    expect(counts.unchanged).toBe(total);
    expect(written.size).toBe(0);
    expect(new Set(sent).size).toBe(total);
  });

  it('new and changed records are sent with their page, seen, missing and deleted ones after the last page', async () => {
    const calls: { writes: string[]; process: string[] }[] = [];
    const apply: DocumentRecords['apply'] = async ({ plan }) => {
      calls.push({
        writes: plan.writes.map((w) => `${w.kind}:${'listed' in w ? w.listed.id : w.id}`),
        process: [...plan.process],
      });
    };
    const records = {
      owned: async () => [
        owned('same'),
        owned('changed'),
        owned('gone', { missing: 1 }),
        owned('away'),
      ],
      apply,
    } as unknown as DocumentRecords;
    const reported: RunCounts[] = [];
    const sent: (number | undefined)[] = [];
    await ingestListing({
      records,
      listing: {
        deletes: 'listed',
        complete: () => true,
        documents: async function* () {
          yield listed('same');
          yield listed('changed', 'sha-newer');
          yield listed('new');
        },
      },
      dataset: 'digdir/docs',
      pipeline: 'docs',
      generation: 'g-1',
      pageSize: 2,
      onPlan: async (plan) => {
        reported.push(plan.counts);
        sent.push(plan.sent);
      },
      send: async () => undefined,
    });
    expect(reported).toEqual([{ new: 1, changed: 1, deleted: 1, unchanged: 1 }]);
    // The whole run's jobs, though the last write sends only the deleted record's.
    expect(sent).toEqual([3]);
    expect(calls).toEqual([
      { writes: ['changed:changed'], process: ['changed'] },
      { writes: ['new:new'], process: ['new'] },
      { writes: ['seen:same', 'delete:gone', 'missing:away'], process: ['gone'] },
    ]);
  });

  it('an incomplete listing still writes its pages, and deletes and misses nothing at the end', async () => {
    const calls: string[][] = [];
    const apply: DocumentRecords['apply'] = async ({ plan }) => {
      calls.push(plan.writes.map((w) => `${w.kind}:${'listed' in w ? w.listed.id : w.id}`));
    };
    const records = {
      owned: async () => [owned('gone', { missing: 1 })],
      apply,
    } as unknown as DocumentRecords;
    await ingestListing({
      records,
      listing: {
        deletes: 'listed',
        complete: () => false,
        documents: async function* () {
          yield listed('new');
        },
      },
      dataset: 'digdir/docs',
      pipeline: 'docs',
      generation: 'g-1',
      send: async () => undefined,
    });
    expect(calls).toEqual([['new:new']]);
  });
  it('a retry after written pages still counts their documents to index', async () => {
    // The first delivery wrote both records and stopped before it reported its counts.
    const records = {
      owned: async () => [owned('a', { applied: 0 }), owned('b', { applied: 0 }), owned('c')],
      apply: async () => undefined,
    } as unknown as DocumentRecords;
    const counts = await ingestListing({
      records,
      listing: {
        deletes: 'listed',
        complete: () => true,
        documents: async function* () {
          yield listed('a');
          yield listed('b');
          yield listed('c');
        },
      },
      dataset: 'digdir/docs',
      pipeline: 'docs',
      generation: 'g-1',
      send: async () => undefined,
    });
    expect(counts).toEqual({ new: 0, changed: 0, deleted: 0, unchanged: 3, pending: 2 });
  });

  it('a run cancelled while it lists stops listing, even with nothing to write', async () => {
    let asked = 0;
    let read = 0;
    const apply = vi.fn<DocumentRecords['apply']>(async () => undefined);
    const records = {
      owned: async () => ['a', 'b', 'c', 'd'].map((id) => owned(id)),
      apply,
    } as unknown as DocumentRecords;
    await ingestListing({
      records,
      listing: {
        deletes: 'listed',
        complete: () => true,
        documents: async function* () {
          for (const id of ['a', 'b', 'c', 'd']) {
            read++;
            yield listed(id);
          }
        },
      },
      dataset: 'digdir/docs',
      pipeline: 'docs',
      generation: 'g-1',
      pageSize: 1,
      cancelled: async () => ++asked > 1,
      send: async () => undefined,
    });
    expect(read).toBe(2);
    expect(apply).not.toHaveBeenCalled();
  });

  it('a run cancelled while it lists writes no further page', async () => {
    const calls: string[][] = [];
    let cancel = false;
    const apply: DocumentRecords['apply'] = async ({ plan }) => {
      calls.push(plan.writes.map((w) => `${w.kind}:${'listed' in w ? w.listed.id : w.id}`));
      cancel = true;
    };
    const records = {
      owned: async () => [owned('gone', { missing: 1 })],
      apply,
    } as unknown as DocumentRecords;
    await ingestListing({
      records,
      listing: {
        deletes: 'listed',
        complete: () => true,
        documents: async function* () {
          yield listed('a');
          yield listed('b');
        },
      },
      dataset: 'digdir/docs',
      pipeline: 'docs',
      generation: 'g-1',
      pageSize: 1,
      cancelled: async () => cancel,
      send: async () => undefined,
    });
    expect(calls).toEqual([['new:a']]);
  });
});

describe('pushRecord', () => {
  it('a push writes its document whatever a full run wrote after the push read the records', async () => {
    const apply = vi.fn<DocumentRecords['apply']>(async () => undefined);
    const records = {
      owned: async () => [owned('a', { change: 5 })],
      apply,
    } as unknown as DocumentRecords;
    const documents = async function* () {
      yield listed('a', 'sha-newer');
    };
    for (const listing of [
      { deletes: 'explicit' as const, complete: () => true, documents },
      { deletes: 'explicit' as const, complete: () => true, documents: async function* () {} },
    ])
      await pushRecord({
        records,
        listing,
        dataset: 'digdir/docs',
        pipeline: 'docs',
        generation: 'g-1',
        record: 'a',
        send: async () => undefined,
      });
    // A write with `read` gives way to a record changed since; a push's listing is the newest.
    const writes = apply.mock.calls.flatMap((call) => call[0].plan.writes);
    expect(writes.map((w) => w.kind)).toEqual(['changed', 'delete']);
    expect(writes.filter((w) => 'read' in w)).toEqual([]);
  });
});

describe('the index job', () => {
  it('a document with zero chunks is skipped as no_chunks, not stored', async () => {
    const results: unknown[] = [];
    const stored = vi.fn();
    const record = {
      number: '8',
      dataset: 'digdir/docs',
      id: 'a',
      record: { path: '/docs/a.md' },
      state: null,
      change: 1,
      gone: 0,
    };
    const records = {
      find: async () => record,
      replace: async (_r: unknown, _g: string, result: unknown) => {
        results.push(result);
        return true;
      },
      fail: async () => undefined,
      writable: async () => true,
      heldVectors: async () => new Map(),
    } as unknown as DocumentRecords;
    const outcome = await indexRecord({
      records,
      listing: {
        deletes: 'listed',
        load: async () => ({
          key: 'a',
          docNum: 'a',
          texts: ['# A\n\nKort.'],
          stored: () => ({ id: 'a', title: 'A' }),
          storedChunks: (chunks) => chunks.map((c) => ({ ...c })),
        }),
      },
      dataset: 'digdir/docs',
      run: 'run-1',
      record: '8',
      generation: 'g-1',
      // Every chunk is shorter than the minimum, so the chunking keeps none.
      chunking: {
        strategy: { kind: 'header-based' },
        minimumLength: 1000,
        maximumLength: 4000,
        metadataStyle: 'pr',
      },
      onStored: stored,
    });
    expect(outcome).toBe('skipped');
    expect(results).toEqual([{ skip: 'no_chunks' }]);
    expect(stored).not.toHaveBeenCalled();
  });

  it("a document's listed url is written when its stored fields have none", async () => {
    const written: { url?: string }[] = [];
    const record = {
      number: '5',
      dataset: 'digdir/kudos',
      id: 'kudos:a',
      record: { uuid: 'a' },
      state: null,
      change: 1,
      gone: 0,
    };
    const records = {
      find: async () => record,
      replace: async (_r: unknown, _g: string, result: { document?: { url?: string } }) => {
        if (result.document) written.push(result.document);
        return true;
      },
      fail: async () => undefined,
      writable: async () => true,
    } as unknown as DocumentRecords;

    await indexRecord({
      records,
      listing: {
        deletes: 'listed',
        load: async () => ({
          key: 'kudos:a',
          docNum: 'kudos:a',
          texts: ['# A\n\nInnhold.'],
          url: 'https://kudos.dfo.no/dokument/a',
          stored: () => ({ id: 'kudos:a', title: 'A', orgs_long: ['Etaten'] }),
          storedChunks: (chunks) => chunks.map((c) => ({ ...c })),
        }),
      },
      dataset: 'digdir/kudos',
      run: 'run-1',
      record: '5',
      generation: 'g-1',
      chunking: {
        strategy: { kind: 'header-based' },
        minimumLength: 1,
        maximumLength: 4000,
        metadataStyle: 'pr',
      },
    });

    expect(written.map((d) => d.url)).toEqual(['https://kudos.dfo.no/dokument/a']);
  });
  describe('stored vectors', () => {
    const record = {
      number: '5',
      dataset: 'digdir/kudos',
      id: 'kudos:a',
      record: { uuid: 'a' },
      state: null,
      change: 1,
      gone: 0,
    };
    type Written = { chunks: { text: string; position: number; vector?: number[] }[] };

    /** Indexes `text` once, with the vectors `held` as the generation's, and answers what it embedded and wrote. */
    const index = async (text: string, held: Map<string, number[]>) => {
      const embedded: string[] = [];
      const written: Written[] = [];
      const records = {
        find: async () => record,
        heldVectors: async () => held,
        replace: async (_r: unknown, _g: string, result: { document?: Written }) => {
          if (result.document) written.push(result.document);
          return true;
        },
        fail: async () => undefined,
        writable: async () => true,
      } as unknown as DocumentRecords;
      await indexRecord({
        records,
        listing: {
          deletes: 'listed',
          load: async () => ({
            key: 'kudos:a',
            docNum: 'kudos:a',
            texts: [text],
            stored: () => ({ id: 'kudos:a', title: 'A' }),
            storedChunks: (chunks) => chunks.map((c) => ({ ...c })),
          }),
        },
        dataset: 'digdir/kudos',
        run: 'run-1',
        record: '5',
        generation: 'g-1',
        chunking: {
          strategy: { kind: 'header-based' },
          minimumLength: 1,
          maximumLength: 4000,
          metadataStyle: 'pr',
        },
        embedder: {
          info: () => ({ id: 'fake', dimensions: 2 }),
          embed: async (inputs: string[]) => {
            embedded.push(...inputs);
            return { vectors: inputs.map((t) => [t.length, embedded.length]) };
          },
        } as unknown as EmbeddingPort,
      });
      const [doc] = written;
      if (!doc) throw new Error('nothing written');
      return { embedded, doc };
    };
    const vectorsOf = (doc: Written) =>
      new Map(doc.chunks.map((c) => [c.text, c.vector as number[]]));

    it('a re-indexed document embeds only the chunk texts its generation does not hold for it', async () => {
      const first = await index('# Innledning\n\nFørste del.\n\n# Drift\n\nAndre del.', new Map());
      const again = await index(
        '# Innledning\n\nFørste del.\n\n# Drift\n\nAndre del.\n\n# Annen rapportering\n\nEiendomsforvaltning.',
        vectorsOf(first.doc),
      );

      expect(again.embedded).toHaveLength(1);
      expect(again.embedded[0]).toContain('Eiendomsforvaltning.');
      for (const chunk of first.doc.chunks)
        expect(again.doc.chunks.find((c) => c.text === chunk.text)?.vector).toEqual(chunk.vector);
    });

    it('a held vector is reused when its chunk moved to another position', async () => {
      const first = await index('# Drift\n\nAndre del.', new Map());
      const again = await index(
        '# Innledning\n\nFørste del.\n\n# Drift\n\nAndre del.',
        vectorsOf(first.doc),
      );

      const [held] = first.doc.chunks;
      const moved = again.doc.chunks.find((c) => c.text === held?.text);
      expect(moved?.position).not.toBe(held?.position);
      expect(moved?.vector).toEqual(held?.vector);
      expect(again.embedded).toHaveLength(1);
    });
  });

  describe('step timing (issue 1376)', () => {
    /** Indexes one record on a clock that only the fakes move, and answers the ms told per step. */
    const timedSteps = async (copied: boolean) => {
      let clock = 0;
      const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
      const steps: Record<string, number> = {};
      try {
        const records = {
          find: async () => ({
            number: '6',
            dataset: 'digdir/docs',
            id: 'a',
            record: { path: '/docs/a.md' },
            state: null,
            change: 1,
            gone: 0,
          }),
          heldVectors: async () => {
            clock += 1;
            return new Map();
          },
          replace: async () => {
            clock += 300;
            return true;
          },
          fail: async () => undefined,
          writable: async () => true,
        } as unknown as DocumentRecords;
        await indexRecord({
          records,
          listing: {
            deletes: 'listed',
            load: async () => {
              clock += 40;
              return copied
                ? {
                    copied: {
                      id: 'a',
                      fields: {},
                      chunks: [{ id: 'c', position: 0, text: 'En kopiert bit.' }],
                      phrases: [],
                    },
                  }
                : {
                    key: 'a',
                    docNum: 'a',
                    texts: ['# A\n\nInnhold.'],
                    stored: () => ({ id: 'a', title: 'A' }),
                    storedChunks: (chunks) => chunks.map((c) => ({ ...c })),
                  };
            },
          },
          dataset: 'digdir/docs',
          run: 'run-1',
          record: '6',
          generation: 'g-1',
          chunking: {
            strategy: { kind: 'header-based' },
            minimumLength: 1,
            maximumLength: 4000,
            metadataStyle: 'pr',
          },
          embedder: {
            info: () => ({ id: 'fake', dimensions: 2 }),
            embed: async (inputs: string[]) => {
              clock += 200;
              return { vectors: inputs.map(() => [0.1, 0.2]) };
            },
          } as unknown as EmbeddingPort,
          onStep: (step, ms) => void (steps[step] = (steps[step] ?? 0) + ms),
        });
      } finally {
        now.mockRestore();
      }
      return steps;
    };

    it("a job's fetch, embed and store time reach onStep, the generation's write included", async () => {
      expect(await timedSteps(false)).toEqual({ fetch: 40, embed: 200, store: 301 });
    });

    it("a copied document's embed and store time reach onStep", async () => {
      expect(await timedSteps(true)).toEqual({ fetch: 40, embed: 200, store: 300 });
    });
  });
});

describe('chunks by section from conversion parts (issue 636)', () => {
  const record = {
    number: '7',
    dataset: 'digdir/kudos-seksjoner',
    id: 'kudos:s',
    record: { uuid: 's' },
    state: null,
    change: 1,
    gone: 0,
  };
  interface WrittenChunk {
    text: string;
    vector?: number[];
    contextLine?: string;
    headingPath?: string[];
    textStart?: number;
  }

  /** Indexes one PDF's parts with `kind`, as `title`, and answers what was embedded and written. */
  const index = async (
    specs: Spec[],
    options: {
      kind?: 'parts-section' | 'parts-unit' | 'page';
      title?: string;
      held?: Map<string, number[]>;
    } = {},
  ) => {
    const embedded: string[] = [];
    const written: { chunks: WrittenChunk[] }[] = [];
    const records = {
      find: async () => record,
      heldVectors: async () => options.held ?? new Map(),
      replace: async (
        _r: unknown,
        _g: string,
        result: { document?: { chunks: WrittenChunk[] } },
      ) => {
        if (result.document) written.push(result.document);
        return true;
      },
      fail: async () => undefined,
      writable: async () => true,
    } as unknown as DocumentRecords;
    const title = options.title ?? 'Årsrapport for Lånekassen';
    await indexRecord({
      records,
      listing: {
        deletes: 'listed',
        load: async () => ({
          key: 'kudos:s',
          docNum: 'kudos:s',
          texts: ['ikke lest'],
          files: [
            {
              name: 'rapport.pdf',
              sha256: 'a'.repeat(64),
              pages: ['ikke lest'],
              parts: { conversion: '9', derivation: 'docling-parts', units: unitsOf(specs) },
            },
          ],
          stored: () => ({ id: 'kudos:s', title }),
          storedChunks: (chunks) => chunks.map((c) => ({ ...c })),
        }),
      },
      dataset: 'digdir/kudos-seksjoner',
      run: 'run-1',
      record: '7',
      generation: 'g-1',
      chunking: {
        strategy: { kind: options.kind ?? 'parts-section', splitMaxLength: 4000 },
        minimumLength: 1,
        maximumLength: 4000,
        metadataStyle: 'pr',
      },
      embedder: {
        info: () => ({ id: 'fake', dimensions: 2 }),
        embed: async (inputs: string[]) => {
          embedded.push(...inputs);
          return { vectors: inputs.map((t) => [t.length, embedded.length]) };
        },
      } as unknown as EmbeddingPort,
    });
    const [doc] = written;
    if (!doc) throw new Error('nothing written');
    return { embedded, chunks: doc.chunks };
  };
  const report = [
    para('Forord.'),
    heading('Tilskudd', 1),
    heading('Fordeling', 2),
    para('Midlene gikk til elever.'),
  ];

  it('the context line is embedded and searched but not shown', async () => {
    const { embedded, chunks } = await index(report);

    expect(chunks.map((c) => [c.text, c.contextLine])).toEqual([
      ['Forord.', 'Årsrapport for Lånekassen'],
      [
        'Tilskudd\n\nFordeling\n\nMidlene gikk til elever.',
        'Årsrapport for Lånekassen > Tilskudd > Fordeling',
      ],
    ]);
    expect(embedded).toEqual([
      'Årsrapport for Lånekassen\n\nForord.',
      'Årsrapport for Lånekassen > Tilskudd > Fordeling\n\nTilskudd\n\nFordeling\n\nMidlene gikk til elever.',
    ]);
    expect(chunks[1]?.headingPath).toEqual(['Tilskudd', 'Fordeling']);
  });

  it('a chunk whose context line changed is embedded again', async () => {
    const first = await index(report);
    const held = new Map(
      first.chunks.map((c) => [`${c.contextLine}\n\n${c.text}`, c.vector as number[]]),
    );

    const same = await index(report, { held });
    const renamed = await index(report, { held, title: 'Årsmelding for Lånekassen' });

    expect(same.embedded).toEqual([]);
    expect(same.chunks.map((c) => c.vector)).toEqual(first.chunks.map((c) => c.vector));
    expect(renamed.embedded).toHaveLength(2);
    expect(renamed.embedded.every((t) => t.startsWith('Årsmelding for Lånekassen'))).toBe(true);
  });

  it('two chunks with the same text under different headings get their own vectors', async () => {
    // A part over the limit ends each section's first chunk, so the same paragraph follows alone.
    const long = Array.from({ length: 800 }, () => 'tekst').join(' ');
    const { chunks } = await index([
      heading('Drift', 1),
      para(long),
      para('Ingen avvik.'),
      heading('Investeringer', 1),
      para(long),
      para('Ingen avvik.'),
    ]);

    const same = chunks.filter((c) => c.text === 'Ingen avvik.');
    expect(same.map((c) => c.contextLine)).toEqual([
      'Årsrapport for Lånekassen > Drift',
      'Årsrapport for Lånekassen > Investeringer',
    ]);
    expect(same[0]?.vector).not.toEqual(same[1]?.vector);
  });

  it('a pipeline with the page or parts-unit strategy chunks as before', async () => {
    const { embedded, chunks } = await index(report, { kind: 'parts-unit' });

    expect(chunks.map((c) => c.text)).toEqual([
      'Forord.\n\nTilskudd\n\nFordeling\n\nMidlene gikk til elever.',
    ]);
    expect(chunks.every((c) => c.contextLine === undefined)).toBe(true);
    expect(embedded).toEqual(chunks.map((c) => c.text));

    const pages = await index(report, { kind: 'page' });

    expect(pages.chunks.map((c) => c.text)).toEqual(['ikke lest']);
    expect(pages.chunks.every((c) => c.contextLine === undefined)).toBe(true);
    expect(pages.embedded).toEqual(pages.chunks.map((c) => c.text));
  });
});

describe('the heading split for files without parts (issue 1275)', () => {
  const record = {
    number: '8',
    dataset: 'digdir/innspill',
    id: 'upload:innspill',
    record: { id: 'innspill' },
    state: null,
    change: 1,
    gone: 0,
  };
  interface WrittenChunk {
    text: string;
    file?: string;
    pageFrom?: number;
    conversion?: string;
    headingPath?: string[];
    contextLine?: string;
    position: number;
    id: string;
  }
  const pdf = {
    name: 'vedlegg.pdf',
    sha256: 'b'.repeat(64),
    pages: [],
    parts: {
      conversion: '11',
      derivation: 'docling-parts',
      units: unitsOf([heading('Tilskudd', 1), para('Midlene gikk til elever.')]),
    },
  };
  const word =
    'Svar fra Lånekassen\n\n# Bakgrunn\n\nVi har lest strategien.\n\n# Innspill\n\nMer om KI.';
  const wordFile = { name: 'svar.docx', sha256: 'c'.repeat(64), pages: [word] };

  /** Indexes one document of `texts` and `files`, and answers its written chunks and counts. */
  const index = async (
    texts: string[],
    files: { name: string; sha256: string; pages: string[]; parts?: typeof pdf.parts }[],
    fallback: boolean,
    maximumLength = 4000,
    reads?: { converter: string; derivation: string; version: number }[],
  ) => {
    const written: { chunks: WrittenChunk[] }[] = [];
    const stored: { chunks: number; parts?: string[]; fellBack?: number }[] = [];
    const records = {
      find: async () => record,
      heldVectors: async () => new Map(),
      replace: async (
        _r: unknown,
        _g: string,
        result: { document?: { chunks: WrittenChunk[] } },
      ) => {
        if (result.document) written.push(result.document);
        return true;
      },
      fail: async () => undefined,
      writable: async () => true,
    } as unknown as DocumentRecords;
    await indexRecord({
      records,
      listing: {
        deletes: 'listed',
        load: async () => ({
          key: 'upload:innspill',
          docNum: 'upload:innspill',
          texts,
          files,
          stored: () => ({ id: 'upload:innspill', title: 'Innspill til KI-strategien' }),
          storedChunks: (chunks) => chunks.map((c) => ({ ...c })),
        }),
      },
      dataset: 'digdir/innspill',
      run: 'run-1',
      record: '8',
      generation: 'g-1',
      chunking: {
        strategy: { kind: 'parts-section', splitMaxLength: 4000 },
        minimumLength: 1,
        maximumLength,
        metadataStyle: 'pr',
        ...(fallback ? { fallback: 'header-based' as const } : {}),
        ...(reads ? { reads } : {}),
      },
      onStored: (chunks, parts, fellBack) =>
        stored.push({ chunks, ...(parts ? { parts } : {}), ...(fellBack ? { fellBack } : {}) }),
    });
    return { chunks: written[0]?.chunks ?? [], stored };
  };

  it('a file with no parts is chunked with the heading split, not refused', async () => {
    const { chunks } = await index([word], [wordFile], true);

    expect(chunks.map((c) => [c.text, c.file, c.pageFrom])).toEqual([
      ['Svar fra Lånekassen', 'svar.docx', 1],
      ['Vi har lest strategien.', 'svar.docx', 1],
      ['Mer om KI.', 'svar.docx', 1],
    ]);
    expect(chunks.map((c) => c.headingPath)).toEqual([undefined, ['Bakgrunn'], ['Innspill']]);
    // Today's heading split exactly: no context line, no conversion.
    expect(chunks.every((c) => c.contextLine === undefined && c.conversion === undefined)).toBe(
      true,
    );
  });

  it('a Markdown file in a parts-section pipeline is chunked with the heading split', async () => {
    // A Markdown or HTML document names no converted file: its text is read as it is.
    const { chunks } = await index(['# Innspill\n\nKI i skolen.'], [], true);

    expect(chunks.map((c) => [c.text, c.file, c.headingPath])).toEqual([
      ['KI i skolen.', 'text-1', ['Innspill']],
    ]);
  });

  /** A recipe kept since markdown-parts: it names the derivation among those it reads (issue 1524). */
  const withMarkdownParts = [
    { converter: 'docling', derivation: 'docling-parts', version: 3 },
    { converter: 'markdown', derivation: 'markdown-parts', version: 1 },
  ];
  const row = [
    '**Tilskudd til skolen**',
    '',
    '# Ordningen',
    '',
    'Midlene går til elever.',
    '',
    'Søknad',
    '------',
    '',
    'Slik søker du.',
  ].join('\n');

  it('a Parquet row is cut by its markdown headings with the heading path kept', async () => {
    const { chunks, stored } = await index([row], [], true, 4000, withMarkdownParts);

    expect(chunks.map((c) => [c.text, c.headingPath, c.contextLine])).toEqual([
      ['**Tilskudd til skolen**', undefined, 'Innspill til KI-strategien'],
      [
        'Ordningen\n\nMidlene går til elever.',
        ['Ordningen'],
        'Innspill til KI-strategien > Ordningen',
      ],
      [
        'Søknad\n\nSlik søker du.',
        ['Ordningen', 'Søknad'],
        'Innspill til KI-strategien > Ordningen > Søknad',
      ],
    ]);
    expect(chunks.map((c) => c.file)).toEqual(['text-1', 'text-1', 'text-1']);
    expect(stored).toEqual([{ chunks: 3, parts: ['markdown-parts'] }]);
  });

  it('a Parquet row with no heading is one chunk of markdown parts under no heading path', async () => {
    const { chunks, stored } = await index(
      ['**Tilskudd til skolen**\n\nMidlene går til elever.'],
      [],
      true,
      4000,
      withMarkdownParts,
    );

    expect(chunks.map((c) => [c.text, c.headingPath])).toEqual([
      ['**Tilskudd til skolen**\n\nMidlene går til elever.', undefined],
    ]);
    expect(stored).toEqual([{ chunks: 1, parts: ['markdown-parts'] }]);
  });

  it('a chunk of markdown parts is no longer than the split length or the length filter', async () => {
    const paragraph = 'Midlene går til elever i hele landet.\n'.repeat(300);
    const table = [
      '| Fylke | Sum |',
      '| --- | --- |',
      ...Array.from({ length: 1000 }, (_, i) => `| Fylke ${i} | ${i} |`),
    ].join('\n');
    const line = 'ø'.repeat(9000);
    const text = `# Ordningen\n\n${paragraph}\n${table}\n\n${line}`;

    for (const maximumLength of [4000, 1500]) {
      const { chunks } = await index([text], [], true, maximumLength, withMarkdownParts);

      expect(chunks.length).toBeGreaterThan(1);
      expect(Math.max(...chunks.map((c) => c.text.length))).toBeLessThanOrEqual(maximumLength);
      expect(chunks.every((c) => c.headingPath?.join() === 'Ordningen')).toBe(true);
      // Nothing is lost: every line is in a chunk.
      expect(chunks.map((c) => c.text.replace(/\n/g, '')).join('')).toBe(
        text.replace('# ', '').replace(/\n/g, ''),
      );
    }
  });

  it('an .md file in a new dataset is cut by section from markdown-parts', async () => {
    const { chunks } = await index(
      ['# Innspill\n\nKI i skolen.\n\n## Personvern\n\n```\n# ikke en overskrift\n```'],
      [],
      true,
      4000,
      withMarkdownParts,
    );

    expect(chunks.map((c) => [c.text, c.headingPath])).toEqual([
      ['Innspill\n\nKI i skolen.', ['Innspill']],
      ['Personvern\n\n```\n# ikke en overskrift\n```', ['Innspill', 'Personvern']],
    ]);
  });

  it('a generation kept before markdown-parts keeps the heading split', async () => {
    const before = [{ converter: 'docling', derivation: 'docling-parts', version: 3 }];
    const { chunks, stored } = await index([row], [], true, 4000, before);

    expect(chunks.map((c) => [c.text, c.headingPath, c.contextLine])).toEqual([
      ['**Tilskudd til skolen**', undefined, undefined],
      ['Midlene går til elever.\n\nSøknad\n------\n\nSlik søker du.', ['Ordningen'], undefined],
    ]);
    expect(stored).toEqual([{ chunks: 2, parts: [], fellBack: 1 }]);
  });

  it('a file read without parts keeps the heading split, also where the recipe reads markdown-parts', async () => {
    const { chunks } = await index([word], [wordFile], true, 4000, withMarkdownParts);

    expect(chunks.map((c) => [c.text, c.headingPath])).toEqual([
      ['Svar fra Lånekassen', undefined],
      ['Vi har lest strategien.', ['Bakgrunn']],
      ['Mer om KI.', ['Innspill']],
    ]);
  });

  it('a document with a PDF and a Word file gets parts chunks for the PDF and heading chunks for the Word file', async () => {
    const { chunks, stored } = await index(
      ['Tilskudd\n\nMidlene gikk til elever.', word],
      [pdf, wordFile],
      true,
    );

    expect(chunks.map((c) => [c.text, c.file, c.conversion])).toEqual([
      ['Tilskudd\n\nMidlene gikk til elever.', 'vedlegg.pdf', '11'],
      ['Svar fra Lånekassen', 'svar.docx', undefined],
      ['Vi har lest strategien.', 'svar.docx', undefined],
      ['Mer om KI.', 'svar.docx', undefined],
    ]);
    expect(chunks[0]?.contextLine).toBe('Innspill til KI-strategien > Tilskudd');
    expect(chunks.map((c) => c.position)).toEqual([0, 1, 2, 3]);
    expect(new Set(chunks.map((c) => c.id)).size).toBe(4);
    expect(stored).toEqual([{ chunks: 4, parts: ['docling-parts'], fellBack: 1 }]);
  });

  it('a section longer than the maximum length is split, not dropped', async () => {
    const long = Array.from({ length: 60 }, (_, i) => `Avsnitt ${i} om tilskudd til skolene.`);
    const text = `# Bakgrunn\n\n${long.join('\n\n')}`;
    const { chunks } = await index([text], [{ ...wordFile, pages: [text] }], true, 1000);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.text.length <= 1000)).toBe(true);
    expect(chunks.map((c) => c.text).join('\n\n')).toContain('Avsnitt 59 om tilskudd');
  });

  it('a fallback chunk is placed in its own file, not in an earlier file with the same first line', async () => {
    const first = { name: 'sammendrag.docx', sha256: 'd'.repeat(64), pages: ['Sammendrag'] };
    const second = {
      name: 'rapport.docx',
      sha256: 'e'.repeat(64),
      pages: ['Sammendrag\n\nMidlene gikk til elever.'],
    };
    const { chunks } = await index(
      [
        'Tilskudd\n\nMidlene gikk til elever.',
        'Sammendrag',
        'Sammendrag\n\nMidlene gikk til elever.',
      ],
      [pdf, first, second],
      true,
    );

    expect(chunks.map((c) => [c.text, c.file])).toEqual([
      ['Tilskudd\n\nMidlene gikk til elever.', 'vedlegg.pdf'],
      ['Sammendrag', 'sammendrag.docx'],
      ['Sammendrag\n\nMidlene gikk til elever.', 'rapport.docx'],
    ]);
  });

  it('a fallback chunk that matches no line of its text stays in its own file', async () => {
    const odd = { name: 'notat.docx', sha256: 'f'.repeat(64), pages: ['---'] };
    const { chunks } = await index(
      ['Tilskudd\n\nMidlene gikk til elever.', '---'],
      [pdf, odd],
      true,
    );

    expect(chunks.map((c) => c.file)).toEqual(['vedlegg.pdf', 'notat.docx']);
  });

  it('a file with parts past the document texts is still chunked', async () => {
    const { chunks } = await index([word], [wordFile, pdf], true);

    expect(chunks.map((c) => c.file)).toContain('vedlegg.pdf');
  });

  it('a generation whose recipe names no fallback keeps refusing a file without parts', async () => {
    await expect(index([word], [wordFile], false)).rejects.toThrow(
      'a parts chunking read a file with no stored parts',
    );
  });
});

describe('the change brake', () => {
  const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `d-${from + i}`);

  /** Runs a listing against the owned records with the brake on, and says what it wrote. */
  const braked = async (
    documents: ListedDocument[],
    records: OwnedRecord[],
    options: { first?: boolean; complete?: boolean } = {},
  ) => {
    const written: string[] = [];
    const stopped: RunCounts[] = [];
    let applies = 0;
    const counts = await ingestListing({
      records: {
        owned: async () => records,
        apply: async ({ plan }: { plan: { writes: { kind: string }[] } }) => {
          applies += 1;
          written.push(...plan.writes.map((w) => w.kind));
        },
      } as unknown as DocumentRecords,
      listing: {
        deletes: 'explicit',
        complete: () => options.complete ?? true,
        documents: async function* () {
          yield* documents;
        },
      },
      dataset: 'digdir/kudos',
      pipeline: 'kudos',
      generation: 'g-1',
      pageSize: 10,
      brake: {
        first: options.first ?? false,
        stop: async (found) => void stopped.push(found),
      },
      send: async () => undefined,
    });
    return { written, stopped, applies, counts };
  };
  const changed = (id: string) => listed(id, 'sha-new');

  it('a run that would change more than 5 % and more than 50 documents writes nothing and gives its whole count', async () => {
    const run = await braked(
      [...ids(60).map(changed), ...ids(40, 60).map((id) => listed(id))],
      ids(110).map((id) => owned(id)),
    );
    expect(run.applies).toBe(0);
    expect(run.stopped).toEqual([{ new: 0, changed: 60, deleted: 10, unchanged: 40 }]);
  });

  it('a run that changes exactly 50 documents, or exactly 5 %, goes on', async () => {
    const fifty = await braked(
      ids(50).map(changed),
      ids(50).map((id) => owned(id)),
    );
    expect(fifty.stopped).toEqual([]);
    expect(fifty.written.filter((k) => k === 'changed')).toHaveLength(50);
    const share = await braked(
      [...ids(60).map(changed), ...ids(1140, 60).map((id) => listed(id))],
      ids(1200).map((id) => owned(id)),
    );
    expect(share.stopped).toEqual([]);
    expect(share.written.filter((k) => k === 'changed')).toHaveLength(60);
  });

  it('new, changed and deleted documents count together, and a deleted record is not one the pipeline owns', async () => {
    const run = await braked(
      [...ids(17).map(changed), ...ids(17, 1000).map((id) => listed(id))],
      [
        ...ids(34).map((id) => owned(id)),
        ...ids(5000, 5000).map((id) => owned(id, { state: 'deleted' })),
      ],
    );
    expect(run.stopped).toEqual([{ new: 17, changed: 17, deleted: 17, unchanged: 0 }]);
  });

  it("a pipeline's first run is exempt for new documents, not for takeovers", async () => {
    const fresh = await braked(
      ids(200).map((id) => listed(id)),
      [],
      { first: true },
    );
    expect(fresh.stopped).toEqual([]);
    expect(fresh.counts.new).toBe(200);
    // With nothing to take over, each page is written as it is listed.
    expect(fresh.applies).toBe(20);
    const takeover = await braked(
      ids(200).map((id) => listed(id)),
      ids(60).map((id) => owned(id, { copied: true })),
      { first: true },
    );
    expect(takeover.applies).toBe(0);
    expect(takeover.stopped).toEqual([{ new: 140, changed: 60, deleted: 0, unchanged: 0 }]);
  });

  it("a pipeline's first run is not exempt for documents of its own it changes or deletes", async () => {
    // Its earlier runs stored them and then failed, so none has succeeded yet.
    const change = await braked(
      [...ids(100).map(changed), ...ids(500, 100).map((id) => listed(id))],
      ids(100).map((id) => owned(id)),
      { first: true },
    );
    expect(change.applies).toBe(0);
    expect(change.stopped).toEqual([{ new: 500, changed: 100, deleted: 0, unchanged: 0 }]);
    const gone = await braked(
      [],
      ids(60).map((id) => owned(id)),
      { first: true },
    );
    expect(gone.applies).toBe(0);
    expect(gone.stopped).toEqual([{ new: 0, changed: 0, deleted: 60, unchanged: 0 }]);
    // With 50 or fewer it cannot be stopped, so each page is written as it is listed.
    const few = await braked(
      ids(200).map((id) => listed(id)),
      ids(50).map((id) => owned(id)),
      { first: true },
    );
    expect(few.stopped).toEqual([]);
    expect(few.applies).toBeGreaterThan(10);
  });

  it('copied records a pipeline has not taken over do not raise its limit', async () => {
    const run = await braked(
      [],
      [
        ...ids(100).map((id) => owned(id)),
        ...ids(10_000, 100).map((id) => owned(id, { copied: true })),
      ],
    );
    expect(run.applies).toBe(0);
    expect(run.stopped).toEqual([{ new: 0, changed: 0, deleted: 100, unchanged: 0 }]);
  });

  it('a removal deletes only the documents no other pipeline owns, in pages', async () => {
    const applied: { kind: string; id: string }[][] = [];
    const sent: string[] = [];
    const counts = await removeOwned({
      records: {
        owned: async () => [
          ...ids(3).map((id) => owned(id)),
          owned('shared', { shared: true }),
          owned('copied', { copied: true }),
        ],
        apply: async ({
          plan,
        }: {
          plan: { writes: { kind: string; id: string }[]; process: string[] };
        }) => {
          applied.push(plan.writes);
          sent.push(...plan.process);
        },
      } as unknown as DocumentRecords,
      dataset: 'digdir/kudos',
      pipeline: 'kudos',
      generation: 'g-1',
      pageSize: 2,
      send: async () => undefined,
    });
    expect(applied.map((page) => page.map((w) => `${w.kind} ${w.id}`))).toEqual([
      ['delete d-0', 'delete d-1'],
      ['delete d-2', 'release shared'],
    ]);
    expect(sent).toEqual(['d-0', 'd-1', 'd-2']);
    expect(counts).toEqual({ new: 0, changed: 0, deleted: 3, unchanged: 0 });
  });
});
