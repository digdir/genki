import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { doclingParts } from '../packages/ingest/src/docling-parts.ts';
import { boxScore, partRegions, pdfWords } from './cited-boxes.ts';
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
