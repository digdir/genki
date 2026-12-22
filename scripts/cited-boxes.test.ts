import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { doclingParts } from '../packages/ingest/src/docling-parts.ts';
import { boxScore, partInFrame, partRegions, pdfWords } from './cited-boxes.ts';
import { pageCases, pdfWith } from './cited-boxes.test-utils.ts';

// The conversions are Docling 2.146.0's own, of the PDFs `pdfWith` writes.
const converted = (name: string) =>
  doclingParts(
    JSON.parse(
      readFileSync(join(import.meta.dirname, 'fixtures', 'cited-boxes', `${name}.json`), 'utf8'),
    ),
  );

describe('a box lands on its paragraph', () => {
  for (const [name, page] of Object.entries(pageCases))
    it(`on a ${name} page`, async () => {
      const { units } = converted(name);
      const placed = partRegions(units.flatMap((u) => u.parts));
      expect(placed.map((p) => p.text).join(' ')).toContain('838 ansatte');
      const words = await pdfWords(pdfWith(page), [1]);
      for (const { text, regions } of placed) {
        expect(regions, text).toHaveLength(1);
        for (const region of regions) {
          const score = boxScore(region, text, words.get(1) ?? []);
          expect(score, text).toEqual({
            inside: score.wanted,
            wanted: score.wanted,
            matched: score.wanted,
            found: score.wanted,
          });
          expect(score.wanted).toBeGreaterThan(0);
        }
      }
    });
});

describe('a part’s frame', () => {
  it('holds the part’s own words, and does not with the page upside down', async () => {
    const { units } = converted('plain');
    const placed = partRegions(units.flatMap((u) => u.parts));
    const words = await pdfWords(pdfWith(pageCases.plain ?? {}), [1]);
    expect(placed.map((part) => partInFrame(part, words).same)).toEqual(placed.map(() => true));
    expect(placed.map((part) => partInFrame(part, words, true).same)).toEqual(
      placed.map(() => false),
    );
  });

  const framed = (kind: 'list_item' | 'text', text: string, ...inside: string[]) =>
    partInFrame(
      {
        kind,
        text,
        regions: [{ page: 1, box: [0, 0, 1, 0.5], start: 0, end: [...text].length }],
      },
      new Map([[1, inside.map((word) => ({ text: word, x: 0.5, y: 0.2 }))]]),
    );

  it('may hold the number of a list item, which its text lacks, and no other extra word', () => {
    expect(framed('list_item', 'Send søknaden', '2', 'a', 'Send', 'søknaden').same).toBe(true);
    expect(framed('text', 'Send søknaden', '2', 'Send', 'søknaden').same).toBe(false);
    expect(framed('list_item', 'Send søknaden', 'Digdir', 'Send', 'søknaden').same).toBe(false);
    expect(framed('list_item', 'Send søknaden', '2', 'Send').lost).toEqual(['søknaden']);
  });

  it('counts a word the PDF gives in two runs as the same word', () => {
    expect(framed('text', 'Årsrapport', 'Års', 'rapport').same).toBe(true);
  });
});
