import { describe, expect, it } from 'vitest';
import { maxLeftOut, type Ref } from '@genai/contracts';
import type { InvocationContext, Strategy, UseOptions } from '@genai/kernel';
import { leftOutOf, withLeftOutDocuments } from './left-out.js';

type Search = { dataset: string; filters: string; hits: string[] };

const fakeContext = (state: Map<string, unknown>, searches: Search[]) =>
  ({
    state: {
      get: async (_scope: string, key: string) =>
        state.has(key) ? { v: 1, value: state.get(key) } : undefined,
      put: async (_scope: string, key: string, value: unknown) => {
        state.set(key, value);
        return 1;
      },
      checkpoint: async () => undefined,
    },
    use: async (_port: string, ref: Ref) => ({
      info: () => ({
        id: ref.id,
        residency: 'norway',
        profiles: [],
        filters: { doc_num: 'multiselect' },
      }),
      search: async (request: { filters?: Record<string, unknown> }) => {
        const hits = [
          { id: 'a-0', document: 'a', score: 1, text: '', fields: {} },
          { id: 'b-0', document: 'b', score: 1, text: '', fields: {} },
        ];
        searches.push({
          dataset: ref.id,
          filters: JSON.stringify(request.filters ?? {}),
          hits: hits.map((h) => h.document),
        });
        return { hits };
      },
      searchMany: async () => [],
      fetch: async () => [],
      range: async () => [],
      facets: async () => ({}),
    }),
  }) as unknown as InvocationContext;

/** Searches each dataset once and reports the documents it got, on a run and on a resume. */
const searching = (datasets: string[], seen: string[][]): Strategy => {
  const search = async (ctx: InvocationContext) => {
    for (const id of datasets) {
      const port = await ctx.use<{ search(r: unknown): Promise<{ hits: { document: string }[] }> }>(
        'knowledge',
        { kind: 'dataset', id },
      );
      seen.push((await port.search({ query: 'mål' })).hits.map((h) => h.document));
    }
  };
  return {
    id: 'searching',
    version: '1',
    requires: { kernel: 1, ports: ['knowledge'], features: [] },
    run: async function* (ctx) {
      await search(ctx);
      yield* [];
    },
    resume: async function* (ctx) {
      await search(ctx);
      yield* [];
    },
  };
};

const drain = async (events: AsyncIterable<unknown>) => {
  for await (const _ of events) void _;
};

describe('left-out documents', () => {
  it('leaves the documents a question names out of every dataset search, also after the run resumes', async () => {
    const state = new Map<string, unknown>();
    const searches: Search[] = [];
    const seen: string[][] = [];
    const strategy = withLeftOutDocuments(() => undefined, searching(['digdir/kudos'], seen));
    const input = { parts: [], data: { leftOut: { documents: ['a'] } } };

    await drain(strategy.run(fakeContext(state, searches), input, {}));
    await drain(
      (strategy.resume as NonNullable<Strategy['resume']>)(
        fakeContext(state, searches),
        {},
        { parts: [] },
        {},
      ),
    );

    expect(state.get('left-out-documents')).toEqual({ documents: ['a'] });
    expect(seen).toEqual([['b'], ['b']]);
    expect(searches.map((s) => s.filters)).toEqual([
      JSON.stringify({ doc_num: { not: ['a'] } }),
      JSON.stringify({ doc_num: { not: ['a'] } }),
    ]);
  });

  it('leaves them out of the dataset the question names only', async () => {
    const seen: string[][] = [];
    const searches: Search[] = [];
    const strategy = withLeftOutDocuments(
      (dataset) => (dataset === 'kudos' ? 'digdir/kudos' : dataset),
      searching(['digdir/kudos', 'digdir/other'], seen),
    );
    const input = { parts: [], data: { leftOut: { documents: ['a'], dataset: 'kudos' } } };

    await drain(strategy.run(fakeContext(new Map(), searches), input, {}));

    expect(seen).toEqual([['b'], ['a', 'b']]);
    expect(searches[1]?.filters).toBe('{}');
  });

  it('searches as before when the question leaves nothing out', async () => {
    const state = new Map<string, unknown>();
    const seen: string[][] = [];
    const strategy = withLeftOutDocuments(() => undefined, searching(['digdir/kudos'], seen));

    await drain(strategy.run(fakeContext(state, []), { parts: [], data: {} }, {}));

    expect(seen).toEqual([['a', 'b']]);
    expect(state.size).toBe(0);
  });

  it('reads a left-out list with the limits /v1 keeps: trimmed ids, each once, and nothing for an empty list', () => {
    const of = (leftOut: unknown) => leftOutOf({ parts: [], data: { leftOut } });

    expect(of({ documents: ['a'] })).toEqual({ documents: ['a'] });
    expect(of({ documents: [' a', 'a ', 'b'], dataset: 'kudos' })).toEqual({
      documents: ['a', 'b'],
      dataset: 'kudos',
    });
    expect(of({ documents: [] })).toBeUndefined();
    expect(of(undefined)).toBeUndefined();
  });

  it(`refuses a left-out list past the limits, whichever path brings it: over ${maxLeftOut} ids, a blank id or one that is not text`, () => {
    const of = (leftOut: unknown) => () => leftOutOf({ parts: [], data: { leftOut } });
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `d${i}`);

    for (const bad of [
      { documents: ids(maxLeftOut + 1) },
      { documents: ['  '] },
      { documents: ['a', ''] },
      { documents: [7] },
      { documents: ['a'], dataset: 7 },
      ['a'],
    ])
      expect(of(bad), JSON.stringify(bad).slice(0, 40)).toThrow(/at most 500 document ids/);
  });

  it('fails the run before any search when its left-out list is past the limits', async () => {
    const seen: string[][] = [];
    const strategy = withLeftOutDocuments(() => undefined, searching(['digdir/kudos'], seen));
    const input = { parts: [], data: { leftOut: { documents: ['  '] } } };

    await expect(drain(strategy.run(fakeContext(new Map(), []), input, {}))).rejects.toThrow(
      /at most 500 document ids/,
    );
    expect(seen).toEqual([]);
  });

  it('passes a guard and the service residency a strategy opens a port with on to the run, with a left-out list, also after it resumes', async () => {
    const options: { port: string; options: UseOptions | undefined }[] = [];
    const asked: UseOptions = { guards: [{ holdsStream: true }], serviceResidency: 'norway' };
    const opening = async (ctx: InvocationContext) => {
      await ctx.use('model', { kind: 'model', id: 'm' }, asked);
      await ctx.use('knowledge', { kind: 'dataset', id: 'digdir/kudos' }, asked);
    };
    const inner: Strategy = {
      id: 'opening',
      version: '1',
      requires: { kernel: 1, ports: ['model', 'knowledge'], features: [] },
      run: async function* (ctx) {
        await opening(ctx);
        yield* [];
      },
      resume: async function* (ctx) {
        await opening(ctx);
        yield* [];
      },
    };
    const state = new Map<string, unknown>();
    const base = fakeContext(state, []);
    const ctx = {
      ...base,
      use: async (port: string, ref: Ref, given?: UseOptions) => {
        options.push({ port, options: given });
        return base.use(port, ref);
      },
    } as InvocationContext;
    const strategy = withLeftOutDocuments(() => undefined, inner);

    await drain(strategy.run(ctx, { parts: [], data: { leftOut: { documents: ['a'] } } }, {}));
    await drain((strategy.resume as NonNullable<Strategy['resume']>)(ctx, {}, { parts: [] }, {}));

    expect(options).toEqual([
      { port: 'model', options: asked },
      { port: 'knowledge', options: asked },
      { port: 'model', options: asked },
      { port: 'knowledge', options: asked },
    ]);
  });
});
