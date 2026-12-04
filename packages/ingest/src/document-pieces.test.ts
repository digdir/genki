import { describe, expect, it } from 'vitest';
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
