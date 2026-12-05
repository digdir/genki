import { describe, expect, it } from 'vitest';
import { figureFromRows, withStepFrame } from './useAssistant.js';

describe('step flow progress in the assistant', () => {
  it('a frame that counts through a list takes the place of the earlier one of its stage', () => {
    const frames = [
      { stage: 'documents', label: 'Fant 3 dokumenter', count: 3 },
      { stage: 'read', label: 'Leser dokument 1 av 3', item: 1, items: 3 },
      { stage: 'row', label: 'Sjekket 1 av 3 rader mot kildene', item: 1, items: 3 },
    ];

    const next = withStepFrame(frames, {
      stage: 'read',
      label: 'Leser dokument 2 av 3',
      item: 2,
      items: 3,
    });

    expect(next.map((f) => f.label)).toEqual([
      'Fant 3 dokumenter',
      'Leser dokument 2 av 3',
      'Sjekket 1 av 3 rader mot kildene',
    ]);
  });

  it('a frame without a count is added as a new step', () => {
    const frames = [{ stage: 'search', label: 'Søker i kildene' }];

    expect(withStepFrame(frames, { stage: 'search', label: 'Søker i kildene' })).toHaveLength(2);
  });

  it('the rows found so far make one figure in the order of the list, whatever order they came in', () => {
    const figure = figureFromRows(
      [
        { at: 2, document: 'Årsrapport 2', values: ['Mer deling', null] },
        { at: 0, document: 'Årsrapport 0', values: ['Færre skjema', '90'] },
      ],
      [
        { nb: 'Mål', en: 'Goal' },
        { nb: 'Resultat', en: 'Result' },
      ],
      3,
    );

    expect(figure?.origin).toBe('extracted');
    expect(figure?.table.columns.map((c) => c.label.en)).toEqual(['Document', 'Goal', 'Result']);
    expect(figure?.table.rows).toEqual([
      { document: 'Årsrapport 0', c0: 'Færre skjema', c1: '90' },
      { document: 'Årsrapport 2', c0: 'Mer deling', c1: null },
    ]);
    expect(figure?.source.cite.nb).toBe('Kilde: 2 av 3 dokumenter så langt.');
  });
});
