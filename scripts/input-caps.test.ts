import { describe, expect, it } from 'vitest';
import { bytesAround, entriesAround } from '../test/input-caps.ts';

describe('inputs around a cap', () => {
  it('builds bytes exactly at the cap and one byte past it, both with the given start', () => {
    const { atCap, pastCap } = bytesAround(12, '%PDF-');

    expect(atCap.byteLength).toBe(12);
    expect(pastCap.byteLength).toBe(13);
    for (const bytes of [atCap, pastCap])
      expect(new TextDecoder().decode(bytes)).toMatch(/^%PDF-x+$/);
  });

  it('counts the start in bytes, not characters', () => {
    const { atCap } = bytesAround(4, 'æø');

    expect(new TextDecoder().decode(atCap)).toBe('æø');
  });

  it('refuses a start longer than the cap, which could not be at it', () => {
    expect(() => bytesAround(4, '%PDF-')).toThrow('longer than the cap');
  });

  it('builds exactly as many entries as the cap and one more, each by its index', () => {
    const { atCap, pastCap } = entriesAround(2, (i) => `side-${i}`);

    expect(atCap).toEqual(['side-0', 'side-1']);
    expect(pastCap).toEqual(['side-0', 'side-1', 'side-2']);
  });
});
