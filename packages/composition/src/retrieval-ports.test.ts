import type { Input } from '@genai/contracts';
import type { Emitted, Strategy } from '@genai/kernel';
import { describe, expect, it } from 'vitest';
import { openRetrievalPorts, usingRetrievalPorts, withFixedFilters } from './retrieval-ports.js';

const fixed = { field: 'product', 'selected-options': ['Maskinporten'] };
const config = { knowledge: { datasets: [{ dataset: 'd' }], filters: { fields: [fixed] } } };
const filterBy = (input: Input) =>
  (input.data as { overrides?: Record<string, { fields: unknown[] }> }).overrides?.[
    'retrieve-filter-by'
  ]?.fields;

describe('a variant fixed filter', () => {
  it('goes before the caller filters, keeps the other overrides, and adds nothing without a filter', () => {
    const caller = { field: 'language', 'selected-options': ['nb'] };
    const input: Input = {
      data: { query: 'q', overrides: { x: 1, 'retrieve-filter-by': { fields: [caller] } } },
    } as Input;

    const merged = withFixedFilters(input, config);

    expect(filterBy(merged)).toEqual([fixed, caller]);
    expect((merged.data as { overrides: { x: number } }).overrides.x).toBe(1);
    expect(filterBy(withFixedFilters({ data: { query: 'q' } } as Input, config))).toEqual([fixed]);
    expect(withFixedFilters(input, { knowledge: { datasets: [] } })).toBe(input);
  });

  it('is added once when a nested strategy is wrapped too', () => {
    const once = withFixedFilters({ data: { query: 'q' } } as Input, config);
    expect(withFixedFilters(once, config)).toBe(once);
  });

  it('reaches the wrapped strategy on run', async () => {
    const seen: Input[] = [];
    const strategy: Strategy<unknown> = {
      id: 's',
      version: '1',
      requires: { kernel: 1, ports: [], features: [] },
      run: async function* (_ctx, input) {
        seen.push(input);
        yield* [] as Emitted[];
      },
    };
    const wrapped = usingRetrievalPorts(strategy);

    for await (const _ of wrapped.run({} as never, { data: { query: 'q' } } as Input, config))
      void _;

    expect(filterBy(seen[0] as Input)).toEqual([fixed]);
    expect(wrapped.requires.ports).toEqual(['model', 'knowledge', 'rerank']);
  });

  it('reaches the searches of a step flow block, which pass no caller filters', async () => {
    const ctx = { use: async () => ({}) } as never;

    const ports = await openRetrievalPorts(ctx, config);
    const narrowed = await openRetrievalPorts(ctx, config, {
      overrides: {
        'retrieve-filter-by': { fields: [{ field: 'product', 'selected-options': ['ID-porten'] }] },
      },
    });

    expect(ports.filters).toEqual({ product: ['Maskinporten'] });
    expect(narrowed.filters).toEqual({ product: { all: [['Maskinporten'], ['ID-porten']] } });
  });
});

describe('the sources a service reads facts from', () => {
  it("are its own datasets, opened under the service's tenant, and no other", async () => {
    const opened: unknown[] = [];
    const ctx = {
      use: async (port: string, ref: unknown) => {
        opened.push({ port, ref });
        return { info: () => ({ id: 'x', residency: 'norway', filters: {}, profiles: [] }) };
      },
    } as never;

    const ports = await openRetrievalPorts(ctx, {
      model: { tenant: '991825827' },
      knowledge: {
        datasets: [{ dataset: 'kudos' }, { dataset: 'nettsider' }, { dataset: 'kudos' }],
      },
    } as never);

    expect(Object.keys(ports.sources)).toEqual(['kudos', 'nettsider']);
    expect(opened.filter((o) => (o as { port: string }).port === 'knowledge')).toEqual([
      { port: 'knowledge', ref: { kind: 'dataset', id: 'kudos', tenant: '991825827' } },
      { port: 'knowledge', ref: { kind: 'dataset', id: 'nettsider', tenant: '991825827' } },
    ]);
  });
});

describe('the dataset every untagged hit comes from', () => {
  const ctx = {
    use: async () => ({
      info: () => ({ id: 'x', residency: 'norway', filters: {}, profiles: [] }),
    }),
  } as never;

  it('names the dataset on the ports only when the service has exactly one', async () => {
    const one = await openRetrievalPorts(ctx, {
      model: { tenant: '991825827' },
      knowledge: { datasets: [{ dataset: 'kudos' }] },
    } as never);
    const two = await openRetrievalPorts(ctx, {
      model: { tenant: '991825827' },
      knowledge: { datasets: [{ dataset: 'kudos' }, { dataset: 'nettsider' }] },
    } as never);

    expect(one.dataset).toBe('kudos');
    expect(two.dataset).toBeUndefined();
  });
});
