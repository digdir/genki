import { codePointSlice, conversionText } from '@genai/port-knowledge';
import { describe, expect, it } from 'vitest';
import { partsSectionChunks } from './parts-section.js';
import { heading, para, unitsOf, type Spec } from './parts.test-utils.js';

const chunk = (specs: Spec[], splitMaxLength = 4000) => {
  const units = unitsOf(specs);
  return { units, chunks: partsSectionChunks(units, { splitMaxLength }) };
};

const words = (n: number, word: string) => Array.from({ length: n }, () => word).join(' ');

const table = (rows: number, page = 1): Spec => ({
  kind: 'table',
  text: [
    '| Etat | Tildeling |',
    '| --- | --- |',
    ...Array.from({ length: rows }, (_, i) => `| Etat nummer ${i + 1} | ${1000 + i} kroner |`),
  ].join('\n'),
  pages: [page],
});

describe('parts-section', () => {
  it('a chunk starts at each heading of level 1 to 3', () => {
    const { chunks } = chunk([
      heading('Innledning', 1),
      para('Om rapporten.'),
      heading('Bakgrunn', 2),
      para('Om bakgrunnen.'),
      heading('Detaljer', 3),
      para('Om detaljene.'),
    ]);
    expect(chunks.map((c) => c.text)).toEqual([
      'Innledning\n\nOm rapporten.',
      'Bakgrunn\n\nOm bakgrunnen.',
      'Detaljer\n\nOm detaljene.',
    ]);
  });

  it("a heading of level 4 or deeper stays inside its section's chunk", () => {
    const { chunks } = chunk([
      heading('Funn', 2),
      para('Første funn.'),
      heading('Underpunkt', 4),
      para('Et underpunkt.'),
      heading('Enda dypere', 5),
      para('Dypest.'),
    ]);
    expect(chunks.length).toBe(1);
    expect(chunks[0]?.text).toContain('Underpunkt\n\nEt underpunkt.\n\nEnda dypere');
  });

  it('a heading with no level counts as level 1', () => {
    const { chunks } = chunk([
      heading('Innledning', 2),
      para('Tekst.'),
      heading('Uten nivå', null),
      para('Mer tekst.'),
    ]);
    expect(chunks.map((c) => c.text)).toEqual(['Innledning\n\nTekst.', 'Uten nivå\n\nMer tekst.']);
  });

  it('a heading with nothing after it yet stays in the chunk of what follows', () => {
    const { chunks } = chunk([
      { kind: 'title', text: 'Årsrapport 2025', level: 1 },
      heading('Del 1', 1),
      heading('Innledning', 2),
      para('Første avsnitt.'),
    ]);
    expect(chunks.map((c) => c.text)).toEqual([
      'Årsrapport 2025\n\nDel 1\n\nInnledning\n\nFørste avsnitt.',
    ]);
    expect(chunks[0]?.headingPath).toEqual(['Del 1', 'Innledning']);
  });

  it('parts before the first heading are a chunk', () => {
    const { chunks } = chunk([
      para('Forord uten overskrift.'),
      heading('Innledning', 1),
      para('Tekst.'),
    ]);
    expect(chunks.map((c) => [c.text, c.headingPath])).toEqual([
      ['Forord uten overskrift.', []],
      ['Innledning\n\nTekst.', ['Innledning']],
    ]);
  });

  it('a section over the limit continues in a new chunk with the same heading path', () => {
    const { chunks } = chunk(
      [
        heading('Kapittel', 1),
        heading('Avsnitt', 2),
        para(words(30, 'alfa')),
        para(words(30, 'beta')),
      ],
      200,
    );
    expect(chunks.length).toBe(2);
    expect(chunks[0]?.text.startsWith('Kapittel\n\nAvsnitt\n\nalfa')).toBe(true);
    expect(chunks[1]?.text).toBe(words(30, 'beta'));
    expect(chunks.map((c) => c.headingPath)).toEqual([
      ['Kapittel', 'Avsnitt'],
      ['Kapittel', 'Avsnitt'],
    ]);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(200);
  });

  it("every piece of a section carries the section's heading path, its own heading included", () => {
    const { chunks } = chunk(
      [
        heading('Kapittel', 1),
        heading('Avsnitt', 2),
        para(words(36, 'alfa')),
        heading('Underpunkt', 4),
        para(words(30, 'beta')),
      ],
      200,
    );
    expect(chunks.length).toBe(2);
    expect(chunks[1]?.text.startsWith('Underpunkt')).toBe(true);
    expect(chunks.every((c) => c.headingPath.join('/') === 'Kapittel/Avsnitt')).toBe(true);
    expect(chunks.every((c) => c.contextLine)).toBe(true);
  });

  it('each piece of a cut section has the pages of its own parts', () => {
    const { chunks } = chunk(
      [
        heading('Kapittel', 1, 1),
        para(words(30, 'alfa'), 1),
        para(words(30, 'beta'), 2),
        para(words(30, 'gamma'), 3),
      ],
      200,
    );
    expect(chunks.map((c) => [c.pageFrom, c.pageTo])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });

  it('a table keeps its caption', () => {
    const { chunks } = chunk(
      [
        heading('Tall', 1),
        para(words(25, 'tekst')),
        { kind: 'caption', text: 'Tabell 1: Tildelinger' },
        table(2),
        { kind: 'caption', text: 'Kilde: Digdir' },
        para('Etter tabellen.'),
        table(1),
        { kind: 'caption', text: 'Tabell 2: Etter' },
      ],
      250,
    );
    const withTable = chunks.find((c) => c.text.includes('Etat nummer 1'));
    expect(withTable?.text.startsWith('Tabell 1: Tildelinger\n\n| Etat')).toBe(true);
    expect(withTable?.text).toContain('kroner |\n\nKilde: Digdir');
    expect(chunks.at(-1)?.text.endsWith('kroner |\n\nTabell 2: Etter')).toBe(true);
  });

  it('a caption after a table over the limit counts against the limit of the last piece', () => {
    const caption = words(40, 'kilde');
    const { chunks } = chunk(
      [heading('Tall', 1), table(40), { kind: 'caption', text: caption }],
      400,
    );
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(400);
    expect(chunks.at(-1)?.text.endsWith(`kroner |\n\n${caption}`)).toBe(true);
    const rows = chunks.flatMap((c) => c.text.split('\n').filter((l) => l.includes('Etat nummer')));
    expect(rows).toEqual(
      Array.from({ length: 40 }, (_, i) => `| Etat nummer ${i + 1} | ${1000 + i} kroner |`),
    );
  });

  it('a table that fits only without its caption after it is cut so the caption fits', () => {
    const caption = 'Kilde: Digdir';
    const { chunks } = chunk(
      [heading('Tall', 2), table(5), { kind: 'caption', text: caption }],
      200,
    );
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(200);
    expect(chunks.filter((c) => c.text.includes('Etat nummer')).length).toBe(2);
    expect(chunks.at(-1)?.text.endsWith(`kroner |\n\n${caption}`)).toBe(true);
  });

  it('a heading is a chunk alone when what follows does not fit with it, as in the research build', () => {
    const { chunks } = chunk([heading('Tall', 1), table(40)], 400);
    expect(chunks[0]?.text).toBe('Tall');
    expect(chunks[1]?.text.startsWith('| Etat | Tildeling |')).toBe(true);
    expect(chunks[1]?.headingPath).toEqual(['Tall']);
  });

  it('a document index counts as a table', () => {
    const index = { ...table(20), kind: 'document_index' as const };
    const { chunks } = chunk([heading('Innhold', 1), index], 300);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks.slice(2))
      expect(c.text.startsWith('| Etat | Tildeling |\n| --- | --- |\n')).toBe(true);
  });

  it('a table over the limit is cut between rows and each piece repeats its header row', () => {
    const { chunks } = chunk([heading('Tall', 1), table(40)], 400);
    const pieces = chunks.filter((c) => c.text.includes('Etat nummer'));
    expect(pieces.length).toBeGreaterThan(2);
    for (const piece of pieces) {
      expect(piece.text.startsWith('| Etat | Tildeling |\n| --- | --- |\n')).toBe(true);
      expect(piece.text.length).toBeLessThanOrEqual(400);
      for (const line of piece.text.split('\n')) expect(line).toMatch(/^\|.*\|$/);
    }
    const rows = pieces.flatMap((p) => p.text.split('\n').slice(2));
    expect(rows).toEqual(
      Array.from({ length: 40 }, (_, i) => `| Etat nummer ${i + 1} | ${1000 + i} kroner |`),
    );
  });

  it('a piece of a cut table records the span of its own rows, without the repeated header', () => {
    const { units, chunks } = chunk([heading('Tall', 1), table(40)], 400);
    const text = conversionText(units.flatMap((u) => u.parts));
    const pieces = chunks.filter((c) => c.text.includes('Etat nummer'));
    const header = '| Etat | Tildeling |\n| --- | --- |\n';
    const [first, ...rest] = pieces;
    if (!first) throw new Error('no piece of the table');
    expect(codePointSlice(text, first.textStart, first.textEnd)).toBe(first.text);
    for (const piece of rest) {
      expect(codePointSlice(text, piece.textStart, piece.textEnd)).toBe(
        piece.text.slice(header.length),
      );
      expect(piece.seqFrom).toBe(1);
      expect(piece.seqTo).toBe(1);
    }
    // Each piece starts on the row after the last row of the one before.
    rest.forEach((b, i) => expect(b.textStart).toBe((pieces[i]?.textEnd ?? -1) + 1));
  });

  it('a part over the limit that is not a table is a chunk of its own and is not dropped', () => {
    const long = words(100, 'langt');
    const { chunks } = chunk(
      [heading('Kapittel', 1), para('Kort.'), para(long), para('Etter.')],
      200,
    );
    expect(chunks.map((c) => c.text)).toEqual(['Kapittel\n\nKort.', long, 'Etter.']);
  });

  it("a chunk's text is its span of the conversion's text, apart from a repeated table header", () => {
    const { units, chunks } = chunk(
      [
        para('Forord med 𝔘𝔫𝔦𝔠𝔬𝔡𝔢 utenfor BMP.'),
        { kind: 'page_header', text: 'Årsrapport', layer: 'furniture' },
        heading('Kapittel 𝔄', 1),
        para(words(30, 'ære')),
        { kind: 'caption', text: 'Tabell 𝔅' },
        table(30, 2),
        heading('Neste', 2, 3),
        para(words(50, 'øl'), 3),
      ],
      300,
    );
    const text = conversionText(units.flatMap((u) => u.parts));
    const header = '| Etat | Tildeling |\n| --- | --- |\n';
    for (const c of chunks) {
      const span = codePointSlice(text, c.textStart, c.textEnd);
      expect(
        span === c.text || (c.text.startsWith(header) && span === c.text.slice(header.length)),
      ).toBe(true);
    }
    expect(chunks.some((c) => c.text.includes('Årsrapport'))).toBe(false);
  });
});
