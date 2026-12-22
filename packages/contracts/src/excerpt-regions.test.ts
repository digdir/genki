import { describe, expect, it } from 'vitest';
import {
  excerptRegions,
  regionsFrom,
  type PlacedPart,
  type PlacedParts,
} from './excerpt-regions.js';

const part = (
  text: string,
  start: number,
  regions: PlacedPart['regions'],
  kind = 'text',
): PlacedPart => ({ kind, text, start, regions });

const whole = (unit: number, box: [number, number, number, number], text: string, start: number) =>
  [{ unit, box, start, end: start + [...text].length }] as PlacedPart['regions'];

const heading = '2.2 Organisasjon';
const first = 'DFØ hadde 838 ansatte 🙂 i 2023.';
const second = 'De fordeler seg på tre byer.';
const text = [heading, first, second].join('\n\n');

const read = (parts: PlacedPart[], units?: PlacedParts['units']): PlacedParts => ({
  parts,
  units: units ?? [
    { unit: 5, kind: 'page' },
    { unit: 6, kind: 'page' },
  ],
});

describe('the boxes of a cited excerpt', () => {
  it('a cited excerpt of a PDF made from Docling parts carries the page and box of each part', () => {
    const regions = excerptRegions(
      text,
      read([
        part(heading, 100, whole(5, [0.1, 0.1, 0.5, 0.12], heading, 100)),
        part(first, 118, whole(5, [0.1, 0.2, 0.9, 0.3], first, 118)),
        part(second, 200, whole(6, [0.1, 0.1, 0.9, 0.2], second, 200)),
      ]),
      { page: 5, pageEnd: 6 },
    );
    expect(regions.map(({ page, box }) => [page, box])).toEqual([
      [5, [0.1, 0.1, 0.5, 0.12]],
      [5, [0.1, 0.2, 0.9, 0.3]],
      [6, [0.1, 0.1, 0.9, 0.2]],
    ]);
    const points = [...text];
    expect(regions.map(({ start, end }) => points.slice(start, end).join(''))).toEqual([
      heading,
      first,
      second,
    ]);
  });

  it('a part over a page break has a box and its own words on each page', () => {
    const regions = excerptRegions(
      first,
      read([
        part(first, 40, [
          { unit: 5, box: [0.1, 0.8, 0.9, 0.9], start: 40, end: 49 },
          { unit: 6, box: [0.1, 0.1, 0.9, 0.2], start: 50, end: 40 + [...first].length },
        ]),
      ]),
      { page: 5, pageEnd: 6 },
    );
    const points = [...first];
    expect(regions.map((r) => [r.page, points.slice(r.start, r.end).join('')])).toEqual([
      [5, 'DFØ hadde'],
      [6, '838 ansatte 🙂 i 2023.'],
    ]);
  });

  it('an excerpt made from pages carries no boxes', () => {
    expect(excerptRegions(text, { parts: [], units: [] }, { page: 5 })).toEqual([]);
  });

  it('a box as large as the whole page counts as no box', () => {
    const page = part(first, 0, whole(5, [0, 0, 1, 1], first, 0));
    expect(excerptRegions(first, read([page]), { page: 5 })).toEqual([]);
  });

  it('a part with no box, a box turned inside out, or in a unit that is no page gives none', () => {
    const parts = [
      part(heading, 0, [{ unit: 5, start: 0, end: 16 }]),
      part(first, 18, whole(5, [0.9, 0.2, 0.1, 0.3], first, 18)),
      part(second, 60, whole(7, [0.1, 0.1, 0.9, 0.2], second, 60)),
    ];
    const units = [
      { unit: 5, kind: 'page' },
      { unit: 7, kind: 'section' },
    ];
    expect(excerptRegions(text, read(parts, units), { page: 5, pageEnd: 7 })).toEqual([]);
  });

  it("a piece of a table takes the table's box only on the pages the piece is on", () => {
    const table = '| År | Ansatte |\n| --- | --- |\n| 2021 | 700 |\n| 2022 | 800 |\n| 2023 | 838 |';
    const piece = '| År | Ansatte |\n| --- | --- |\n| 2023 | 838 |';
    const regions = excerptRegions(
      piece,
      read([
        part(
          table,
          0,
          [
            { unit: 5, box: [0.1, 0.5, 0.9, 0.9], start: 0, end: table.length },
            { unit: 6, box: [0.1, 0.1, 0.9, 0.3], start: 0, end: table.length },
          ],
          'table',
        ),
      ]),
      { page: 6 },
    );
    expect(regions).toEqual([{ page: 6, box: [0.1, 0.1, 0.9, 0.3], start: 0, end: piece.length }]);
  });

  it('text cut at a limit keeps the box of the part it was cut in, and none after it', () => {
    const cut = `${heading}\n\n${first.slice(0, 13)}`;
    const regions = excerptRegions(
      cut,
      read([
        part(heading, 0, whole(5, [0.1, 0.1, 0.5, 0.12], heading, 0)),
        part(first, 18, whole(5, [0.1, 0.2, 0.9, 0.3], first, 18)),
        part(second, 60, whole(5, [0.1, 0.4, 0.9, 0.5], second, 60)),
      ]),
      { page: 5 },
    );
    expect(regions.map((r) => r.box[1])).toEqual([0.1, 0.2]);
    expect(regions[1]).toMatchObject({ start: 18, end: 31 });
  });

  it('a part never takes its place from inside another part’s text', () => {
    const long = 'Vedlegg 2 viser alle tall for året, og resten står i tabellen under.';
    const cut = `${long.slice(0, 40)}\n[truncated]`;
    const parts = [
      part(long, 0, whole(5, [0.1, 0.1, 0.9, 0.2], long, 0)),
      part('alle tall', 80, whole(5, [0.1, 0.5, 0.9, 0.6], 'alle tall', 80)),
    ];
    const regions = excerptRegions(cut, read(parts), { page: 5 });
    expect(regions).toEqual([
      { page: 5, box: [0.1, 0.1, 0.9, 0.2], start: 0, end: [...cut].length },
    ]);
  });

  it('a table without text takes no other table’s place', () => {
    const rows = '| År | Ansatte |\n| --- | --- |\n| 2023 | 838 |';
    const parts = [
      part('', 0, whole(5, [0.1, 0.1, 0.9, 0.2], '', 0), 'table'),
      part(`${rows}\n| 2024 | 850 |`, 2, whole(5, [0.1, 0.5, 0.9, 0.6], rows, 2), 'table'),
    ];
    expect(excerptRegions(rows, read(parts), { page: 5 }).map((r) => r.box[1])).toEqual([0.5]);
  });
});

describe('boxes read from the wire', () => {
  const good = { page: 5, box: [0.1, 0.2, 0.9, 0.3], start: 0, end: 4 };

  it('keeps a well-formed region and drops the rest', () => {
    expect(
      regionsFrom([
        good,
        { ...good, page: 0 },
        { ...good, box: [0.1, 0.2, 0.9] },
        { ...good, box: [0.1, 0.2, 1.9, 0.3] },
        { ...good, box: ['0', 0.2, 0.9, 0.3] },
        { ...good, end: -1 },
        null,
      ]),
    ).toEqual({ regions: [good] });
  });

  it('gives no field when there is nothing to draw', () => {
    expect(regionsFrom(undefined)).toEqual({});
    expect(regionsFrom([])).toEqual({});
    expect(regionsFrom('x')).toEqual({});
  });
});
