import { describe, expect, it } from 'vitest';
import { unknownFields, type KnownFields } from './unknown-fields.js';

const known: KnownFields = {
  id: true,
  usage: { prompt_tokens: true },
  data: [{ index: true, embedding: true }],
};

describe('unknown fields of a provider answer', () => {
  it('counts each field the adapter does not know, at any depth', () => {
    const answer = {
      id: 'a',
      extra: 1,
      usage: { prompt_tokens: 2, cost: 3 },
      data: [
        { index: 0, embedding: [1], norm: 1 },
        { index: 1, embedding: [2] },
      ],
    };
    expect(unknownFields(answer, known)).toBe(3);
  });

  it('counts an unknown field once, whatever it holds', () => {
    expect(unknownFields({ extra: { a: 1, b: [1, 2] } }, known)).toBe(1);
  });

  it('counts a field that is null, and leaves out one that is undefined', () => {
    expect(unknownFields({ id: 'a', extra: null, other: undefined }, known)).toBe(1);
  });

  it('counts nothing inside a known field that takes any value', () => {
    expect(unknownFields({ id: { anything: 1 } }, known)).toBe(0);
  });

  it('counts nothing where a list or an object was expected and something else came', () => {
    expect(unknownFields({ usage: null, data: 'x' }, known)).toBe(0);
  });
});
