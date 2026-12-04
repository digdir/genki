import { describe, expect, it } from 'vitest';
import {
  FIGURES_MIME,
  figureOf,
  maxCellCites,
  maxCiteLength,
  figuresOf,
  figuresPart,
  maxFigureRows,
  maxFiguresPerAnswer,
  type Figure,
} from './figures.js';

const figure: Figure = {
  title: { nb: 'Virksomheter', en: 'Units' },
  table: {
    columns: [
      { key: 'name', label: { nb: 'Navn', en: 'Name' } },
      { key: 'amount', label: { nb: 'Beløp', en: 'Amount' }, numeric: true },
    ],
    rows: [{ name: 'A', amount: 12 }],
  },
  tree: { root: 'R', items: ['A'] },
  chart: { bars: [{ label: 'A', value: 12 }], note: { nb: 'Kroner', en: 'Kroner' } },
  source: {
    cite: { nb: 'Kilde: X.', en: 'Source: X.' },
    credit: { nb: 'NLOD', en: 'NLOD' },
    url: 'https://data.brreg.no',
  },
};

describe('figures', () => {
  it('reads a figure back as it was written', () => {
    expect(figuresOf([figuresPart([figure])])).toEqual([figure]);
  });

  it('refuses a figure without a title, a table column or a cite line', () => {
    expect(figureOf({ ...figure, title: 'x' })).toBeUndefined();
    expect(figureOf({ ...figure, table: { columns: [], rows: [] } })).toBeUndefined();
    expect(figureOf({ ...figure, source: { credit: figure.source.credit } })).toBeUndefined();
  });

  it('keeps only the cells of the declared columns, and a cell that is not text or a number as empty', () => {
    const read = figureOf({
      ...figure,
      table: { ...figure.table, rows: [{ name: { html: '<b>' }, amount: 3, extra: 'x' }] },
    });

    expect(read?.table.rows).toEqual([{ name: null, amount: 3 }]);
  });

  it('drops a source link that is not http or https', () => {
    const read = figureOf({ ...figure, source: { ...figure.source, url: 'javascript:alert(1)' } });

    expect(read?.source).not.toHaveProperty('url');
  });

  it('caps the rows of a figure and the figures of an answer', () => {
    const rows = Array.from({ length: maxFigureRows + 1 }, (_, i) => ({ name: `${i}`, amount: i }));
    const many = Array.from({ length: maxFiguresPerAnswer + 1 }, () => ({
      ...figure,
      table: { ...figure.table, rows },
    }));
    const read = figuresOf([
      { mime: FIGURES_MIME, body: { kind: 'json', json: { figures: many } } },
    ]);

    expect(read).toHaveLength(maxFiguresPerAnswer);
    expect(read[0]?.table.rows).toHaveLength(maxFigureRows);
  });

  it('reads an extracted figure with its cell sources back as it was written', () => {
    const extracted: Figure = {
      ...figure,
      origin: 'extracted',
      table: { ...figure.table, cites: { '0': { name: ['c1', 'c2'], amount: ['c3'] } } },
    };

    expect(figuresOf([figuresPart([extracted])])).toEqual([extracted]);
  });

  it('reads a figure written before origin and cell sources as it was, without them', () => {
    const read = figureOf(JSON.parse(JSON.stringify(figure)));

    expect(read).toEqual(figure);
    expect(read).not.toHaveProperty('origin');
    expect(read?.table).not.toHaveProperty('cites');
  });

  it('drops an unknown origin', () => {
    expect(figureOf({ ...figure, origin: 'model' })).not.toHaveProperty('origin');
  });

  it('keeps only cell sources of a row and column the table has, as text ids within bounds', () => {
    const long = 'x'.repeat(maxCiteLength + 1);
    const many = Array.from({ length: maxCellCites + 2 }, (_, i) => `c${i}`);
    const read = figureOf({
      ...figure,
      table: {
        ...figure.table,
        cites: {
          '0': { name: ['c1', 7, '', long, { id: 'c2' }], amount: many, extra: ['c9'] },
          '1': { name: ['c1'] },
          '-1': { name: ['c1'] },
          '01': { name: ['c1'] },
          x: { name: ['c1'] },
        },
      },
    });

    expect(read?.table.cites).toEqual({
      '0': { name: ['c1'], amount: many.slice(0, maxCellCites) },
    });
  });

  it('drops cell sources that leave nothing', () => {
    const read = figureOf({ ...figure, table: { ...figure.table, cites: { '0': { name: [] } } } });

    expect(read?.table).not.toHaveProperty('cites');
  });
});
