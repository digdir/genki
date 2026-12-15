import { describe, expect, it } from 'vitest';
import { en, nb } from './index.js';

const retiredNb = /arbeidsmåt|oppskrift/iu;
const retiredEn = /ways? of working|(?<![\p{L}])recipes?(?![\p{L}])/iu;

const strings = (node: unknown, path: string[] = []): [string, string][] =>
  typeof node === 'string'
    ? [[path.join('.'), node]]
    : node && typeof node === 'object'
      ? Object.entries(node).flatMap(([key, value]) => strings(value, [...path, key]))
      : [];

const offenders = (catalogue: object, retired: RegExp) =>
  strings(catalogue)
    .filter(([, text]) => retired.test(text.replace(/\{[^{}]*\}/gu, '')))
    .map(([key, text]) => `${key}: ${text}`);

describe('API message naming', () => {
  it('names how a service answers only teknikk in bokmål messages, never arbeidsmåte or oppskrift', () => {
    expect(offenders(nb, retiredNb)).toEqual([]);
  });

  it('names how a service answers only technique in English messages, never way of working or recipe', () => {
    expect(offenders(en, retiredEn)).toEqual([]);
  });

  it('fails when a retired word comes back in any form', () => {
    expect(offenders({ a: 'Oppskriftene', b: 'arbeidsmåten' }, retiredNb)).toHaveLength(2);
    expect(offenders({ a: 'Recipes', b: 'way of working' }, retiredEn)).toHaveLength(2);
  });
});
