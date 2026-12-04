import { describe, expect, it } from 'vitest';
import type { ConversionUnit } from '@genai/port-knowledge';
import { documentPiecesOf } from './document-pieces.js';

describe('cutting a document read by its text layer (#1309 Q7)', () => {
  it('a text-layer page is never joined with the next, so text on page 2 is cited as page 2', () => {
    const pieces = documentPiecesOf([
      { text: 'Innledning om året', page: 1 },
      { text: 'Budsjettet for 2027 er 14 millioner kroner', page: 2 },
    ]);

    expect(pieces).toEqual([
      { text: 'Innledning om året', page: 1 },
      { text: 'Budsjettet for 2027 er 14 millioner kroner', page: 2 },
    ]);
  });

  it('a text-layer page longer than a piece is sliced, every slice citing its page', () => {
    const long = 'Driftsresultatet var 42 millioner kroner i året. '.repeat(170).trim();

    const pieces = documentPiecesOf([{ text: long, page: 3 }], { label: 'arsrapport.pdf' });

    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(piece.page).toBe(3);
    expect(pieces.every((p) => p.text.startsWith('arsrapport.pdf\n\n'))).toBe(true);
  });
});

describe('cutting a document whose parts hold no body text (#1309)', () => {
  const page: ConversionUnit = {
    unit: 1,
    kind: 'page',
    label: null,
    width: 600,
    height: 800,
    textStart: 0,
    textEnd: 15,
    unitTo: 1,
    seqFrom: 0,
    seqTo: 0,
    parts: [
      {
        seq: 0,
        kind: 'page_header',
        layer: 'furniture',
        level: null,
        headingPath: [],
        text: 'Årsrapport 2026',
        start: 0,
        end: 15,
        regions: [{ unit: 1, start: 0, end: 15 }],
        native: '#/texts/0',
      },
    ],
  };
  const furnitureOnly = [page];

  it('parts with only running headers fall back to the pages the reading gave', () => {
    const pieces = documentPiecesOf([{ text: 'Årsrapport 2026', page: 1 }], {
      units: furnitureOnly,
    });

    expect(pieces).toEqual([{ text: 'Årsrapport 2026', page: 1 }]);
  });

  it('units with no parts fall back to the pages the reading gave', () => {
    const pieces = documentPiecesOf([{ text: 'Fristen er 1. mars.', page: 1 }], {
      units: [{ ...page, parts: [] }],
      label: 'a.pdf',
    });

    expect(pieces).toEqual([{ text: 'a.pdf\n\nFristen er 1. mars.', page: 1 }]);
  });
});
