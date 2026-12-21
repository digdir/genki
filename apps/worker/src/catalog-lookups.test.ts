import { describe, expect, it } from 'vitest';
import type { DatasetConfig } from '@genai/port-knowledge';
import { catalogLookups } from './catalog-lookups.js';

const signal = new AbortController().signal;
const kudos: DatasetConfig = { id: 'digdir/kudos', filters: {}, options: {}, generation: 'g-1' };
const spec = { dataset: 'digdir/kudos', to: 'knowledge', generation: 'g-2' };

/** A catalog holding digdir/kudos, once digdir/kudos-old, whose opens fail with `failure` when given. */
const writers = (failure?: Error) => () => ({
  supports: (id: string) => id === kudos.id,
  has: (idOrAlias: string) => [kudos.id, 'digdir/kudos-old'].includes(idOrAlias),
  open: () => {
    if (failure) throw failure;
    return { dataset: kudos } as never;
  },
  openAt: () => {
    if (failure) throw failure;
    return { dataset: kudos } as never;
  },
});

describe('catalogLookups', () => {
  it("a switch's dataset that cannot be read for another reason fails with that reason, not as gone", () => {
    const starting = () => {
      throw new Error('the worker is still starting, so it cannot read the catalog yet');
    };
    expect(() => catalogLookups(starting).switched(spec, signal)).toThrow(/still starting/);
    expect(() => catalogLookups(starting).dataset(kudos.id, signal)).toThrow(/still starting/);
    const broken = catalogLookups(writers(new Error('the endpoint options do not parse')));
    expect(() => broken.switched(spec, signal)).toThrow(/do not parse/);
    expect(() => broken.dataset(kudos.id, signal)).toThrow(/do not parse/);
  });

  it('a switch or dataset the catalog does not hold is nothing', () => {
    const lookups = catalogLookups(writers());
    expect(lookups.switched({ ...spec, dataset: 'digdir/gone' }, signal)).toBeUndefined();
    expect(lookups.dataset('digdir/gone', signal)).toBeUndefined();
  });

  it('a switch that names its dataset by an alias from before a rename is not gone', () => {
    const named = catalogLookups(writers()).switched(
      { ...spec, dataset: 'digdir/kudos-old' },
      signal,
    );
    expect(named?.generation).toBe('g-2');
  });

  it("a switch's dataset is filling the switch's generation", () => {
    expect(catalogLookups(writers()).switched(spec, signal)?.generation).toBe('g-2');
    expect(catalogLookups(writers()).dataset(kudos.id, signal)?.generation).toBe('g-1');
  });
});
