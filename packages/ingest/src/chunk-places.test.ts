import { describe, expect, it } from 'vitest';
import { knowledgeChunkId, placeChunks, placePartsChunks } from './chunk-places.js';
import { htmlParts } from './html-parts.js';
import { partsSectionChunks } from './parts-section.js';
import { textLayerParts } from './text-layer-parts.js';
import { chunkDocument, type ChunkDocumentConfig } from './chunk-document.js';
import { joinPages } from './converter.js';
import { chunkId } from './ids.js';
import { toIndexDocument } from './index-writer.js';

const chunking: ChunkDocumentConfig = {
  strategy: { kind: 'header-based', splitMaxLength: 400 },
  minimumLength: 10,
  maximumLength: 2000,
  metadataStyle: 'pr',
};

const sha = (c: string) => c.repeat(64);

const byPage: ChunkDocumentConfig = {
  strategy: { kind: 'page', splitMaxLength: 80 },
  minimumLength: 1,
  maximumLength: 4000,
  metadataStyle: 'pr',
};

/** A document as an index job prepares it: chunked from its joined pages, then placed. */
const prepared = (
  id: string,
  files: { name: string; sha256: string; pages: string[] }[],
  config: ChunkDocumentConfig = chunking,
) => {
  const texts = files.map((f) => joinPages(f.pages));
  const chunks = chunkDocument(id, texts, config);
  const doc = toIndexDocument(
    id,
    { id, title: 'Årsrapport' },
    chunks.map((c) => ({ ...c })),
    [],
  );
  return placeChunks(doc, { texts, files });
};

describe('chunks in the knowledge database', () => {
  it('two documents with the same text get different chunk ids', () => {
    const pages = ['# Mål\n\nDirektoratet skal digitalisere offentlig sektor.'];
    const a = prepared('kudos:a', [{ name: 'a.pdf', sha256: sha('a'), pages }]);
    const b = prepared('kudos:b', [{ name: 'b.pdf', sha256: sha('a'), pages }]);

    expect(a.chunks[0]?.text).toBe(b.chunks[0]?.text);
    expect(a.chunks[0]?.id).not.toBe(b.chunks[0]?.id);
  });

  it('a chunk across a page break records the pages it spans', () => {
    const doc = prepared('kudos:rapport', [
      {
        name: 'rapport.pdf',
        sha256: sha('b'),
        pages: [
          '# Innledning\n\nDette er side én om året som gikk.',
          '# Budsjett 2025\n\nBudsjettet økte med ti prosent.',
          'Fortsatt om budsjettet: midlene gikk til fellesløsninger.\n\n# Vedlegg\n\nTabeller og tall.',
        ],
      },
    ]);
    const byHeading = Object.fromEntries(doc.chunks.map((c) => [c.headingPath?.join(' / '), c]));

    expect(byHeading.Innledning).toMatchObject({ pageFrom: 1, pageTo: 1 });
    expect(byHeading['Budsjett 2025']).toMatchObject({ pageFrom: 2, pageTo: 3 });
    expect(byHeading.Vedlegg).toMatchObject({ pageFrom: 3, pageTo: 3 });
    for (const chunk of doc.chunks)
      expect(chunk).toMatchObject({ file: 'rapport.pdf', fileSha256: sha('b') });
  });

  it('a running header on every page does not move a chunk to an earlier page', () => {
    const header = 'Årsrapport 2025 Digdir';
    const doc = prepared('kudos:topptekst', [
      {
        name: 'rapport.pdf',
        sha256: sha('c'),
        pages: [
          `${header}\n\n# Innledning\n\nDette er side én om året som gikk.`,
          `${header}\n\nSide to fortsetter innledningen med mer tekst.`,
          `${header}\n\nSide tre avslutter innledningen.`,
          `${header}\n\n# Vedlegg\n\nTabeller og tall på side fire.`,
        ],
      },
    ]);
    const byHeading = Object.fromEntries(doc.chunks.map((c) => [c.headingPath?.join(' / '), c]));

    expect(byHeading.Innledning).toMatchObject({ pageFrom: 1, pageTo: 4 });
    expect(byHeading.Vedlegg).toMatchObject({ pageFrom: 4, pageTo: 4 });
  });

  it('chunk ids outside the knowledge database stay as they were', () => {
    const text = '# Mål\n\nDirektoratet skal digitalisere offentlig sektor.';
    const [chunk] = chunkDocument('4711', [text], chunking);

    expect(chunk?.chunk_id).toBe(chunkId('4711', 0, chunk?.content_markdown ?? ''));
  });

  it('every chunk carries its document, file and page, for a document with an attachment and a page split in two', () => {
    // A text-layer page: lines joined by single newlines, no blank line to split at.
    const long = [
      'Første setning om tildelingen.',
      'Andre setning om midlene.',
      'Tredje setning om rapporteringen for hele året som gikk.',
    ].join('\n');
    const doc = prepared(
      'kudos:4f1c',
      [
        {
          name: 'tildelingsbrev.pdf',
          sha256: sha('c'),
          pages: ['Kort side.', long],
        },
        { name: 'vedlegg.pdf', sha256: sha('d'), pages: ['Vedlegg om rapportering.'] },
      ],
      byPage,
    );

    expect(
      doc.chunks.map((c) => ({ file: c.file, sha: c.fileSha256, from: c.pageFrom, to: c.pageTo })),
    ).toEqual([
      { file: 'tildelingsbrev.pdf', sha: sha('c'), from: 1, to: 1 },
      { file: 'tildelingsbrev.pdf', sha: sha('c'), from: 2, to: 2 },
      { file: 'tildelingsbrev.pdf', sha: sha('c'), from: 2, to: 2 },
      { file: 'vedlegg.pdf', sha: sha('d'), from: 1, to: 1 },
    ]);
    expect(doc.id).toBe('kudos:4f1c');
    expect(new Set(doc.chunks.map((c) => c.id)).size).toBe(4);
  });

  it('every piece of a long page without blank lines stays on that page', () => {
    const table = Array.from({ length: 60 }, (_, i) => `| Post ${i} | ${i * 1000} kroner |`).join(
      '\n',
    );
    const doc = prepared(
      'kudos:9a2b',
      [{ name: 'regnskap.pdf', sha256: sha('e'), pages: ['Innledning.', table] }],
      { ...byPage, strategy: { kind: 'page', splitMaxLength: 400 } },
    );

    expect(doc.chunks.length).toBeGreaterThan(2);
    expect(doc.chunks.map((c) => c.pageFrom)).toEqual([1, ...doc.chunks.slice(1).map(() => 2)]);
  });

  it('a piece cut inside a line with runs of spaces stays on its page', () => {
    const line = Array.from({ length: 16 }, (_, i) => `ord${i}`).join('  ');
    const doc = prepared(
      'kudos:7c3d',
      [{ name: 'notat.pdf', sha256: sha('f'), pages: ['Kort side.', line] }],
      { ...byPage, strategy: { kind: 'page', splitMaxLength: 60 } },
    );

    expect(doc.chunks.map((c) => c.pageFrom)).toEqual([1, 2, 2]);
  });
});

describe('chunks placed from parts', () => {
  /** A document's chunks from one file's parts, placed as an index job places them. */
  const placed = (units: ReturnType<typeof textLayerParts>) => {
    const parts = partsSectionChunks(units, { splitMaxLength: 4000 });
    const doc = toIndexDocument(
      'veileder',
      { id: 'veileder', title: 'Veileder' },
      parts.map((chunk, position) => ({
        chunk_id: `c${position}`,
        chunk_index: position,
        content_markdown: chunk.text,
      })),
      [],
    );
    const file = {
      name: 'veileder',
      sha256: sha('a'),
      pages: [],
      parts: { conversion: '7', derivation: 'test', units },
    };
    return placePartsChunks(
      doc,
      [file],
      parts.map((chunk) => ({ file: 0, chunk })),
    ).chunks;
  };

  const elementIds = (html: string, splitMaxLength = 4000) => {
    const units = htmlParts(html);
    const parts = partsSectionChunks(units, { splitMaxLength });
    const doc = toIndexDocument(
      'side',
      { id: 'side', title: 'Side' },
      parts.map((chunk, position) => ({
        chunk_id: `c${position}`,
        chunk_index: position,
        content_markdown: chunk.text,
      })),
      [],
    );
    const file = {
      name: 'side.html',
      pages: [],
      parts: { conversion: '7', derivation: 'html-parts', units },
    };
    return placePartsChunks(
      doc,
      [file],
      parts.map((chunk) => ({ file: 0, chunk })),
    ).chunks.map((c) => [c.text.slice(0, 12), c.metadata?.element_id]);
  };

  it("a chunk keeps the id its first part's selector starts from", () => {
    expect(
      elementIds(
        '<html><body><main><div id="art_26"><h2>Article 26</h2><p>Deployers shall take measures.</p></div></main></body></html>',
      ),
    ).toEqual([['Article 26\n\n', 'art_26']]);
  });

  it("a chunk that starts mid-section keeps the id of its section's heading", () => {
    const long = (n: number) => `Paragraph ${n} ${'tekst '.repeat(30)}`;
    const ids = elementIds(
      `<html><body><main><h2 id="art_3">Article 3</h2><p>${long(1)}</p><p>${long(2)}</p><p>${long(3)}</p></main></body></html>`,
      250,
    );
    expect(ids.length).toBeGreaterThan(1);
    expect(ids.slice(1).map(([text]) => text)).toContain('Paragraph 2 ');
    expect(ids.map(([, id]) => id)).toEqual(ids.map(() => 'art_3'));
  });

  it("a chunk with no id around its first part or on its section's heading keeps none", () => {
    const ids = elementIds(
      '<html><body><main><h2>Ansvar</h2><p>Om ansvar.</p></main></body></html>',
    );
    expect(ids).toEqual([['Ansvar\n\nOm a', undefined]]);
  });

  it("a chunk takes its section heading's id only when that id is the heading's own", () => {
    const long = (n: number) => `Paragraph ${n} ${'tekst '.repeat(30)}`;
    const ids = elementIds(
      `<html><body><main><div id="intro"><h2>Ansvar</h2></div><p>${long(1)}</p><p>${long(2)}</p><p>${long(3)}</p></main></body></html>`,
      250,
    );
    expect(ids.length).toBeGreaterThan(1);
    expect(ids[0]?.[1]).toBe('intro');
    expect(ids.slice(1).map(([, id]) => id)).toEqual(ids.slice(1).map(() => undefined));
  });

  it('a chunk keeps its id raw, not CSS-escaped', () => {
    expect(
      elementIds(
        '<html><body><main><section id="1. ledd/a"><h2>Ledd</h2><p>Tekst.</p></section></main></body></html>',
      ),
    ).toEqual([['Ledd\n\nTekst.', '1. ledd/a']]);
  });

  it('a section unit gives a chunk no page, for Word and HTML; only a page unit does', () => {
    // A web page's units are sections, as a Word file's are (both from sectionUnits).
    const sections = htmlParts(
      '<main><h2>Ansvar</h2><p>Om ansvar.</p><h2>Personvern</h2><p>Om personvern.</p></main>',
    );
    const fromSections = placed(sections);
    expect(fromSections.map((c) => [c.text, c.pageFrom, c.pageTo, c.headingPath])).toEqual([
      ['Ansvar\n\nOm ansvar.', undefined, undefined, ['Ansvar']],
      ['Personvern\n\nOm personvern.', undefined, undefined, ['Personvern']],
    ]);
    // The chunk id still names its unit, as before.
    expect(fromSections[1]?.id).toBe(knowledgeChunkId('veileder', sha('a'), 2, 1));

    const fromPages = placed(textLayerParts(['Første side.', 'Andre side.']));
    expect(fromPages.map((c) => [c.pageFrom, c.pageTo])).toEqual([[1, 2]]);
  });
});
