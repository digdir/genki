import { catalogueProblems } from '@genai/i18n';
import { describe, expect, it } from 'vitest';
import { en, nb } from './full';

describe('console catalogues', () => {
  it('has a complete English catalogue', () => {
    expect(catalogueProblems(nb, en)).toEqual([]);
  });

  it('conversion labels exist in bokmål and English', () => {
    const labels = (catalogue: { datasets: Record<string, unknown> }) =>
      Object.entries(catalogue.datasets).filter(([key]) => key.startsWith('conversion'));
    const norwegian = labels(nb);
    expect(norwegian.map(([key]) => key)).toEqual(
      expect.arrayContaining([
        'conversion',
        'conversionTextLayer',
        'conversionShort',
        'conversionFailed',
      ]),
    );
    expect(labels(en).map(([key]) => key)).toEqual(norwegian.map(([key]) => key));
    for (const [key, text] of [...norwegian, ...labels(en)])
      expect(JSON.stringify(text).length, key).toBeGreaterThan(2);
  });
});
