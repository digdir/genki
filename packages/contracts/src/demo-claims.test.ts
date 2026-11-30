import { describe, expect, it } from 'vitest';
import { claimProblem, claimsWithoutSource } from './demo-scenes.js';

describe('claims', () => {
  it('needs a source for every claim', () => {
    expect(claimProblem({ text: 'Svarer på ett sekund.' })).toBe('a claim needs a source');
    expect(claimProblem({ text: 'Svarer på ett sekund.', source: '  ' })).toBe(
      'a claim needs a source',
    );
    expect(
      claimProblem({ text: 'Svarer på ett sekund.', source: 'Målt 2026-11-20' }),
    ).toBeUndefined();
    expect(
      claimsWithoutSource([{ text: 'a', source: 'b' }, { text: 'c' }, { text: 'd', source: '' }]),
    ).toEqual([1, 2]);
    expect(claimsWithoutSource(undefined)).toEqual([]);
  });
});
