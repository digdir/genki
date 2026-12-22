import { describe, expect, it, vi } from 'vitest';
import {
  baseConfig,
  call,
  chunk,
  readSignal,
  result,
  retrieval,
  run,
} from './harness.test-utils.js';
import { placeExcerpts } from './place-excerpts.js';
import type { Chunk, PartsAround } from './workspace.js';

const pdf = 'https://kudos.dfo.no/dokument/d1/filer/f1.pdf';
const box = (top: number): [number, number, number, number] => [0.1, top, 0.9, top + 0.1];
const placed = (seq: number, text: string, start: number, unit: number, top: number) => ({
  seq,
  text,
  start,
  regions: [{ unit, box: box(top), start, end: start + text.length }],
});

const hit = 'Første funn om fartøy.';
const own: PartsAround = {
  parts: [placed(9, hit, 40, 5, 0.3)],
  units: [{ unit: 5, label: '7', kind: 'page' }],
  cut: false,
};
const wide: PartsAround = {
  parts: [
    { ...placed(8, 'Funn', 34, 5, 0.1), kind: 'table' },
    placed(9, hit, 40, 5, 0.3),
    placed(12, 'Tredje funn.', 64, 6, 0.2),
  ],
  units: [
    { unit: 5, label: '7', kind: 'page' },
    { unit: 6, label: '8', kind: 'page' },
  ],
  cut: false,
};

const first = chunk(1, { page: 5, content: hit, fileUrl: pdf } as Partial<Chunk>);

const answered = async (...tools: (() => ReturnType<typeof call>)[]) => {
  const asked: unknown[] = [];
  const fake = retrieval(
    {
      readParts: async (chunkId, read, n) => {
        asked.push([chunkId, read, n]);
        return n === 0 ? own : wide;
      },
    },
    new Map([['c1', first]]),
  );
  const out = await run({
    retrieval: fake.impl,
    config: { ...baseConfig, strategy: { ...baseConfig.strategy, sources: 'read' } },
    scripts: {
      primary: {
        loop: [
          () => result('', [call('search', { queries: ['funn'] })]),
          () =>
            result(
              '',
              tools.map((tool) => tool()),
            ),
          () => result('Ferdig.'),
        ],
        read: [() => readSignal('support-found')],
      },
    },
  });
  return { asked, source: out.sources.find((s) => s.chunkId === 'c1') };
};

describe("the agent loop's boxes", () => {
  it('a cited excerpt carries the boxes of its own parts, read when the answer is made', async () => {
    const { asked, source } = await answered(() => call('read_chunks', { chunk_ids: ['c1'] }));
    expect(asked).toEqual([['c1', 'neighbours', 0]]);
    expect(source?.regions).toEqual([{ page: 5, box: box(0.3), start: 0, end: hit.length }]);
  });

  it('an excerpt read around a hit takes its boxes from the parts it read', async () => {
    const { asked, source } = await answered(() =>
      call('read_chunks', { around: { chunk_id: 'c1', read: 'units', n: 1 } }),
    );
    expect(asked).toEqual([['c1', 'units', 1]]);
    expect(source?.regions?.map((r) => [r.page, source.text?.slice(r.start, r.end)])).toEqual([
      [5, 'Funn'],
      [5, hit],
      [6, 'Tredje funn.'],
    ]);
  });

  it('an excerpt read again on its own after a read around it has only its own boxes', async () => {
    const { source } = await answered(
      () => call('read_chunks', { around: { chunk_id: 'c1', read: 'units', n: 1 } }),
      () => call('read_chunks', { chunk_ids: ['c1'], max_content_length: 12 }),
    );
    expect(source?.text).toBe('Første funn \n[truncated]');
    expect(source?.regions?.map((r) => r.box)).toEqual([box(0.3)]);
  });
});

describe('placing excerpts', () => {
  const record = { chunkId: 'c1', text: hit, page: 5, fileUrl: pdf };
  const { signal } = new AbortController();

  it('asks nothing for an excerpt without a page or a PDF, or one that has its boxes', async () => {
    const readParts = async () => {
      throw new Error('asked');
    };
    const has = { ...record, regions: [{ page: 5, box: box(0.5), start: 0, end: 4 }] };
    const records = [{ ...record, page: undefined }, { chunkId: 'c2', text: hit, page: 5 }, has];
    expect(await placeExcerpts(records as (typeof record)[], { readParts, signal })).toEqual(
      records,
    );
  });

  it('leaves the answer as it is when the parts cannot be read, or not in time', async () => {
    const failing = async () => Promise.reject(new Error('down'));
    expect(await placeExcerpts([record], { readParts: failing, signal })).toEqual([record]);
    const never = () => new Promise<PartsAround>(() => {});
    expect(await placeExcerpts([record], { readParts: never, signal, timeoutMs: 5 })).toEqual([
      record,
    ]);
  });

  it('the answer waits at most 3 seconds for its boxes', async () => {
    vi.useFakeTimers();
    try {
      let given = false;
      const never = () => new Promise<PartsAround>(() => {});
      void placeExcerpts([record], { readParts: never, signal }).then(() => (given = true));
      await vi.advanceTimersByTimeAsync(2999);
      expect(given).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(given).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the order of the records when some boxes come later than others', async () => {
    const readParts = async (id: string) => {
      if (id === 'c1') await new Promise((done) => setTimeout(done, 5));
      return own;
    };
    const out = await placeExcerpts([record, { ...record, chunkId: 'c2' }], { readParts, signal });
    expect(out.map((r) => [r.chunkId, 'regions' in r])).toEqual([
      ['c1', true],
      ['c2', true],
    ]);
  });

  it('stops with the run when it is cancelled', async () => {
    const stopped = AbortSignal.abort(new Error('cancelled'));
    await expect(
      placeExcerpts([record], { readParts: async () => own, signal: stopped }),
    ).rejects.toThrow('cancelled');
  });
});
