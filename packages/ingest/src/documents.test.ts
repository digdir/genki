import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { InMemoryBlobStore } from '@genai/port-blob';
import { keptPageConverter } from './kept-page.test-utils.js';
import { memoryEngine, openTarget } from '@genai/port-knowledge/testing';
import {
  ConversionPending,
  NoTextLayerError,
  convertibleExtensions,
  folderSource,
  htmlToMarkdown,
  kudosSource,
  htmlToPage,
  runIndexIngest,
  runIngest,
  skipReasonFor,
  uploadDocumentId,
  uploadSource,
  websiteSkipReasonFor,
  websiteSource,
  type DocumentConverter,
  type IndexSink,
  type IngestSource,
  onePage,
} from './index.js';

const encoder = new TextEncoder();
const digdirPage = () => readFile(join(import.meta.dirname, 'fixtures', 'digdir-page.txt'));

const chunking = {
  strategy: { kind: 'header-based' as const },
  minimumLength: 1,
  maximumLength: 4000,
  metadataStyle: 'pr' as const,
};

const collections = { docs: 'd', chunks: 'c', phrases: 'p' };

const recordingSink = () => {
  const docs: Record<string, unknown>[] = [];
  const chunks: string[] = [];
  const sink: IndexSink = {
    ensureCollections: async () => {},
    storeDocument: async (_names, _docNum, doc, stored) => {
      docs.push(doc);
      chunks.push(...stored.map((c) => String(c.content_markdown)));
    },
  };
  return { sink, docs, chunks };
};

const ingest = async (source: IngestSource) => {
  const recorded = recordingSink();
  const result = await runIngest({ source, chunking, collections, sink: recorded.sink });
  return { ...recorded, result };
};

const fakeConverter = (
  failures: Record<string, Error> = {},
): DocumentConverter & {
  seen: string[];
} => {
  const seen: string[] = [];
  return {
    seen,
    extensions: ['.pdf', '.docx'],
    convert: async (file) => {
      seen.push(file.name);
      const failure = Object.entries(failures).find(([name]) => file.name.endsWith(name));
      if (failure) throw failure[1];
      return onePage(`# ${file.name}\n\n${new TextDecoder().decode(file.bytes)}`);
    },
  };
};

const boilerplate = [
  'informasjonskapsler',
  'Godta alle',
  'Hopp til hovedinnhold',
  'Hovedmeny',
  'Tjenester og verktøy',
  'Forsiden',
  'Del siden',
  'Facebook',
  'Relatert innhold',
  'postboks',
  'Personvernerklæring',
  'dataLayer',
];

describe('web content', () => {
  it('keeps only the main article, collapses whitespace and titles the page from its heading', async () => {
    const page = htmlToPage((await digdirPage()).toString('utf8'));

    expect(page.title).toBe('Tildelingsbrev og årsrapporter');
    expect(page.markdown).toBe(
      [
        '# Tildelingsbrev og årsrapporter',
        '',
        'Her finner du tildelingsbrev og årsrapporter for Digitaliseringsdirektoratet.',
        '',
        '## Tildelingsbrev 2025',
        '',
        'Departementet stiller midler til disposisjon for direktoratet. Brevet beskriver mål og styringsparametere.',
      ].join('\n'),
    );
  });

  it('falls back to the title tag, and to the body when the page has no main element', () => {
    const page = htmlToPage(
      '<html><head><title>Om oss</title></head><body><nav>Meny</nav><header>Logo</header><p>Vi er   et direktorat.</p><footer>Kontakt</footer></body></html>',
    );

    expect(page).toEqual({ title: 'Om oss', markdown: 'Vi er et direktorat.' });
  });

  it('takes the main region from role=main and drops hidden and consent elements inside it', () => {
    expect(
      htmlToMarkdown(
        '<div role="main"><div data-x="1" class="consent-dialog"><p>Samtykke</p></div><p hidden>Skjult</p><p>Innhold</p></div><p>Utenfor</p>',
      ),
    ).toBe('Innhold');
  });

  it("a heading's text in angle brackets is kept", () => {
    expect(
      htmlToMarkdown(
        '<h4>&lt;Lag et kort sammendrag av de viktigste sidene ved saken.&gt;</h4><h3>Skriv &amp;lt;navn&amp;gt;</h3><p>&lt;Tekst&gt;</p>',
      ),
    ).toBe(
      '#### <Lag et kort sammendrag av de viktigste sidene ved saken.>\n\n### Skriv &lt;navn&gt;\n\n<Tekst>',
    );
  });

  it('a tag inside a heading is still removed', () => {
    expect(htmlToMarkdown('<h2>Om <a href="/x"><strong>oss</strong></a> &amp; dem</h2>')).toBe(
      '## Om oss & dem',
    );
    expect(htmlToMarkdown('<h2><p>Om</p> <div>oss</div></h2><p>x</p>')).toBe('## Om oss\n\nx');
  });

  it('a line-break entity in a heading keeps the heading on one line', () => {
    expect(htmlToMarkdown('<h2>Linje&#10;to&#x0A;tre&#13;fire</h2><p>x</p>')).toBe(
      '## Linje to tre fire\n\nx',
    );
  });

  it("a web page's table is stored as a Markdown table", () => {
    expect(
      htmlToMarkdown(
        '<main><p>Satser</p><table><tbody><tr><td>År</td><td>Sats</td></tr><tr><td>2025</td><td>1 &amp; 2</td></tr><tr><td>2026</td><td><a href="/s">3</a></td></tr></tbody></table><p>Slutt</p></main>',
      ),
    ).toBe('Satser\n\n| År | Sats |\n| --- | --- |\n| 2025 | 1 & 2 |\n| 2026 | 3 |\n\nSlutt');
  });

  it("a table's th row is its header row", () => {
    expect(
      htmlToMarkdown(
        '<table><thead><tr><th>Etat</th><th>Beløp</th></tr></thead><tbody><tr><td>Digdir</td><td>10</td></tr></tbody></table>',
      ),
    ).toBe('| Etat | Beløp |\n| --- | --- |\n| Digdir | 10 |');
  });

  it('a table without th cells takes its first row as the header', () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td>Mål</td><td>Frist</td></tr><tr><td>A</td><td>B</td></tr></table>',
      ),
    ).toBe('| Mål | Frist |\n| --- | --- |\n| A | B |');
  });

  it('a cell with several paragraphs stays one cell', () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td>Tiltak</td><td>Merknad</td></tr><tr><td><p>Første</p><p>Andre &lt;x&gt;</p></td><td>Linje<br />to</td></tr></table>',
      ),
    ).toBe('| Tiltak | Merknad |\n| --- | --- |\n| Første<br>Andre <x> | Linje<br>to |');
  });

  it('a list in a cell keeps each item on its own line with its dash', () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td>Krav</td></tr><tr><td><p>Disse:</p><ul><li>én</li><li>to</li></ul></td></tr></table>',
      ),
    ).toBe('| Krav |\n| --- |\n| Disse:<br>- én<br>- to |');
  });

  it('a pipe in a cell is escaped', () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td>a|b</td><td>c\\d</td></tr><tr><td>1</td><td>2</td></tr></table>',
      ),
    ).toBe('| a\\|b | c\\\\d |\n| --- | --- |\n| 1 | 2 |');
  });

  it("a merged cell's text appears once", () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td colspan="2">Kommunens KOSTRA</td><td>Sum</td></tr><tr><td rowspan="2">Oslo</td><td>a</td><td>1</td></tr><tr><td>b</td><td>2</td></tr></table>',
      ),
    ).toBe('| Kommunens KOSTRA | | Sum |\n| --- | --- | --- |\n| Oslo | a | 1 |\n| | b | 2 |');
  });

  it("a table's caption stays above it as text", () => {
    expect(
      htmlToMarkdown(
        '<table><caption>Tabell 1 | Midler</caption><tr><td>a</td><td>b</td></tr></table>',
      ),
    ).toBe('Tabell 1 | Midler\n\n| a | b |\n| --- | --- |');
  });

  it('a table inside a cell loses no text', () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td>Ytre</td><td><table><tr><td>Indre 1</td><td>Indre 2</td></tr></table></td></tr></table><table><tr><td>Neste</td><td>tabell</td></tr></table>',
      ),
    ).toBe('Ytre Indre 1 Indre 2\n\n| Neste | tabell |\n| --- | --- |');
  });

  it('a table with one cell keeps its paragraphs as text', () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td><p>Faktaboks</p><p>Mer tekst.</p><ul><li>punkt</li></ul></td></tr></table>',
      ),
    ).toBe('Faktaboks\n\nMer tekst.\n\n- punkt');
  });

  it('a table too large for a grid keeps its flat text', () => {
    const wide = `<tr>${'<td>k</td>'.repeat(400)}</tr>`;
    const markdown = htmlToMarkdown(`<table>${wide}${'<tr><td>r</td></tr>'.repeat(399)}</table>`);
    expect(markdown).not.toContain('|');
    expect(markdown.split('\n').filter((line) => line === 'r')).toHaveLength(399);
  });

  it('a cell of only a dash keeps it, and an empty list item adds no line', () => {
    expect(
      htmlToMarkdown(
        '<table><tr><th>Post</th><th>2025</th></tr><tr><td>Tilskudd</td><td>-</td></tr><tr><td><ul><li>a</li><li></li></ul></td><td> - </td></tr></table>',
      ),
    ).toBe('| Post | 2025 |\n| --- | --- |\n| Tilskudd | - |\n| - a | - |');
  });

  it("a colspan or rowspan inside another attribute's name or value is no span", () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td data-colspan="3">A</td><td title="rowspan=2">B</td></tr><tr><td aria-colspan="3">1</td><td>2</td></tr></table>',
      ),
    ).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |');
  });

  it('a table of empty cells writes no table', () => {
    expect(
      htmlToMarkdown('<table><tr><td><img src=""></td><td><img src=""></td></tr></table>'),
    ).toBe('');
  });

  it("a quoted > in a cell's or row's attributes stays out of its text", () => {
    expect(
      htmlToMarkdown(
        '<table title="x > y"><tr title="a > b"><td title="a > b">A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>',
      ),
    ).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |');
  });

  it("a < in a cell's or row's quoted attribute stays out of its text", () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td title="a<b">A</td><td>B</td></tr><tr title="x<y"><td>1</td><td>2</td></tr></table>',
      ),
    ).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |');
  });

  it('text in a table outside its cells is kept below it', () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td>A</td><td>B</td></tr>mellom<tr>før<td>1</td>inni<td>2</td></tr><tfoot>Fotnote</tfoot></table>',
      ),
    ).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |\n\nmellom før inni Fotnote');
    expect(htmlToMarkdown('<main><table><tr><td>a</td><td>b</td></tr><p>etter</p></main>')).toBe(
      '| a | b |\n| --- | --- |\n\netter',
    );
  });

  it('a table whose cells hold headings keeps its flat text, so its sections stay', () => {
    const markdown = htmlToMarkdown(
      '<table><tr><td><h2>Om oss</h2><p>Tekst en.</p></td><td><h2>Kontakt</h2><p>Tekst to.</p></td></tr></table>',
    );
    expect(markdown).toContain('## Om oss');
    expect(markdown).toContain('## Kontakt');
    expect(markdown).not.toContain('|');
  });

  it('a website source yields the article text only and the page title instead of the URL tail', async () => {
    const html = await digdirPage();
    const { docs, chunks, result } = await ingest(
      websiteSource({
        entries: [{ loc: 'https://www.digdir.no/om-oss/7432' }],
        baseUrl: 'https://www.digdir.no/',
        fetchBody: async () => ({
          bytes: new Uint8Array(html),
          contentType: 'text/html; charset=utf-8',
        }),
      }),
    );

    expect(result.stored).toBe(1);
    expect(docs[0]).toMatchObject({ title: 'Tildelingsbrev og årsrapporter', url: 'om-oss/7432' });
    const text = chunks.join('\n');
    expect(text).toContain('Departementet stiller midler til disposisjon');
    for (const phrase of boilerplate) expect(text).not.toContain(phrase);
    expect(text).not.toMatch(/ {2}|\n{3}/);
  });

  it('a page that waits on its parts is fetched once', async () => {
    const html = await digdirPage();
    let fetched = 0;
    const { converter, derive } = keptPageConverter();
    const source = websiteSource({
      entries: [{ loc: 'https://www.digdir.no/om-oss/7432' }],
      baseUrl: 'https://www.digdir.no/',
      converter,
      fetchBody: async () => {
        fetched += 1;
        return { bytes: new Uint8Array(html), contentType: 'text/html; charset=utf-8' };
      },
    });
    const first = async () => {
      for await (const doc of source.documents()) return doc;
      throw new Error('no page');
    };

    await expect(first()).rejects.toThrow(ConversionPending);
    expect(fetched).toBe(1);
    derive();

    const doc = await first();
    expect(fetched).toBe(1);
    expect(doc.texts[0]).toContain('Departementet stiller midler til disposisjon');
  });

  it('a page title returned by fetchMarkdown also replaces the URL tail', async () => {
    const { docs } = await ingest(
      websiteSource({
        entries: [{ loc: 'https://www.digdir.no/7432' }],
        fetchMarkdown: async () => ({ markdown: '# Hei\n\nTekst.', title: 'Hei' }),
      }),
    );

    expect(docs[0]).toMatchObject({ title: 'Hei' });
  });

  it('a Markdown page is titled from its frontmatter, not from the URL', async () => {
    const markdown = '---\ntitle: "Gi abonnenter tilgang"\n---\n\nTekst om tilgang.\n';
    const { docs } = await ingest(
      websiteSource({
        entries: [{ loc: 'https://docs.example.test/nb/grant-subscriber-access/index.md' }],
        fetchBody: async () => ({
          bytes: new TextEncoder().encode(markdown),
          contentType: 'text/markdown; charset=utf-8',
        }),
      }),
    );

    expect(docs[0]).toMatchObject({
      title: 'Gi abonnenter tilgang',
      frontmatter_title: 'Gi abonnenter tilgang',
    });
  });

  it('a Markdown page keeps its frontmatter product and language as fields', async () => {
    const markdown = '---\ntitle: Kom i gang\nproduct: Maskinporten\nlang: nb\n---\n\nTekst.\n';
    const { docs } = await ingest(
      websiteSource({
        entries: [{ loc: 'https://docs.example.test/docs/Maskinporten/kom_i_gang.md' }],
        fetchBody: async () => ({
          bytes: new TextEncoder().encode(markdown),
          contentType: 'text/markdown; charset=utf-8',
        }),
      }),
    );

    expect(docs[0]).toMatchObject({ product: 'Maskinporten', language: 'nb' });
  });
});

describe('documents through a converter', () => {
  it('only text types are readable without a converter', () => {
    expect(convertibleExtensions()).toEqual([]);
    expect(skipReasonFor('/a/rapport.pdf')).toBe('unsupported_type');
    expect(skipReasonFor('/a/side.HTML')).toBeUndefined();
    expect(websiteSkipReasonFor('https://www.digdir.no/rapport.pdf')).toBe('unsupported_type');
    expect(websiteSkipReasonFor('https://www.digdir.no/om-oss')).toBeUndefined();
  });

  it('a converter makes PDF and DOCX readable, and other binaries stay skipped', () => {
    const converter = fakeConverter();

    expect(convertibleExtensions(converter)).toEqual(['.pdf', '.docx']);
    expect(skipReasonFor('/a/rapport.pdf', converter)).toBeUndefined();
    expect(skipReasonFor('/a/brev.docx', converter)).toBeUndefined();
    expect(skipReasonFor('/a/budsjett.xlsx', converter)).toBe('unsupported_type');
    expect(websiteSkipReasonFor('https://www.digdir.no/rapport.pdf', converter)).toBeUndefined();
    expect(websiteSkipReasonFor('https://www.digdir.no/budsjett.xlsx', converter)).toBe(
      'unsupported_type',
    );
  });

  it('the folder source converts PDF and DOCX and turns conversion failures into skips', async () => {
    const files: Record<string, string> = {
      '/docs/rapport.pdf': 'Årsrapport for 2025.',
      '/docs/brev.docx': 'Tildelingsbrev for 2025.',
      '/docs/skannet.pdf': '',
      '/docs/ødelagt.pdf': '',
      '/docs/notat.md': '# Notat\n\nEt notat.',
      '/docs/budsjett.xlsx': '',
    };
    const converter = fakeConverter({
      'skannet.pdf': new NoTextLayerError('skannet.pdf'),
      'ødelagt.pdf': new Error('bad xref'),
    });
    const read: string[] = [];
    const { chunks, result } = await ingest(
      folderSource({
        entries: Object.keys(files).map((path) => ({ path, lastmod: '1' })),
        basePath: '/docs/',
        converter,
        readBytes: async (path) => {
          read.push(path);
          return encoder.encode(files[path] ?? '');
        },
      }),
    );

    expect(result.stored).toBe(3);
    expect(result.skippedDocuments).toEqual([
      { document: 'skannet.pdf', reason: 'no_text' },
      { document: 'ødelagt.pdf', reason: 'conversion_failed' },
      { document: 'budsjett.xlsx', reason: 'unsupported_type' },
    ]);
    expect(chunks.join('\n')).toContain('Årsrapport for 2025.');
    expect(chunks.join('\n')).toContain('Tildelingsbrev for 2025.');
    expect(read).not.toContain('/docs/budsjett.xlsx');
  });

  it('the folder source keeps skipping PDF and DOCX without a converter', async () => {
    const { result } = await ingest(
      folderSource({
        entries: [
          { path: '/docs/rapport.pdf', lastmod: '1' },
          { path: '/docs/brev.docx', lastmod: '1' },
        ],
        basePath: '/docs/',
        readBytes: async () => encoder.encode('x'),
      }),
    );

    expect(result.stored).toBe(0);
    expect(result.skippedDocuments).toEqual([
      { document: 'rapport.pdf', reason: 'unsupported_type' },
      { document: 'brev.docx', reason: 'unsupported_type' },
    ]);
  });

  it('the website source converts a linked PDF only when given a converter', async () => {
    const options = {
      entries: [{ loc: 'https://www.digdir.no/dokumenter/arsrapport-2025.pdf' }],
      fetchBody: async () => ({
        bytes: encoder.encode('Årsrapporten viser resultater.'),
        contentType: 'application/pdf',
      }),
    };

    const without = await ingest(websiteSource(options));
    const converter = fakeConverter();
    const withConverter = await ingest(websiteSource({ ...options, converter }));

    expect(without.result.skippedDocuments).toEqual([
      {
        document: 'https://www.digdir.no/dokumenter/arsrapport-2025.pdf',
        reason: 'unsupported_type',
      },
    ]);
    expect(withConverter.result.stored).toBe(1);
    expect(withConverter.chunks.join('\n')).toContain('Årsrapporten viser resultater.');
    expect(converter.seen).toEqual(['/dokumenter/arsrapport-2025.pdf']);
  });

  it('a scanned PDF on a website is skipped as no_text instead of failing the run', async () => {
    const { result } = await ingest(
      websiteSource({
        entries: [{ loc: 'https://www.digdir.no/skannet.pdf' }],
        converter: fakeConverter({ 'skannet.pdf': new NoTextLayerError('skannet.pdf') }),
        fetchBody: async () => ({ bytes: encoder.encode('%PDF'), contentType: 'application/pdf' }),
      }),
    );

    expect(result).toMatchObject({ stored: 0, failed: [] });
    expect(result.skippedDocuments).toEqual([
      { document: 'https://www.digdir.no/skannet.pdf', reason: 'no_text' },
    ]);
  });

  it('the website source passes a custom content extractor', async () => {
    const { chunks } = await ingest(
      websiteSource({
        entries: [{ loc: 'https://www.digdir.no/side' }],
        extract: () => '<p>Utdrag fra leseren</p>',
        fetchBody: async () => ({ bytes: encoder.encode('<p>Hele siden</p>') }),
      }),
    );

    expect(chunks).toEqual(['Utdrag fra leseren']);
  });
});

describe('upload source', () => {
  const tenant = '991825827';
  const prefix = 'datasets/veiledning/';
  const signal = new AbortController().signal;

  it('reads uploaded files, converts binaries and skips what it cannot read', async () => {
    const blobs = new InMemoryBlobStore(() => new Date('2026-10-08T10:00:00Z'));
    await blobs.put(
      { tenant, path: `${prefix}Tildelingsbrev_2025.pdf` },
      encoder.encode('Tildelingsbrevet gir rammer for 2025.'),
      'application/pdf',
    );
    await blobs.put(
      { tenant, path: `${prefix}skannet.pdf` },
      encoder.encode('%PDF'),
      'application/pdf',
    );
    await blobs.put(
      { tenant, path: `${prefix}notater/møte.md` },
      encoder.encode('# Møte\n\nReferat fra møtet.'),
      'text/markdown',
    );
    await blobs.put({ tenant, path: `${prefix}budsjett.xlsx` }, encoder.encode('x'), 'x/y');
    await blobs.put(
      { tenant, path: 'datasets/annet/fremmed.md' },
      encoder.encode('# Nei'),
      'text/markdown',
    );

    const { docs, chunks, result } = await ingest(
      uploadSource({
        blobs,
        tenant,
        prefix,
        converter: fakeConverter({ 'skannet.pdf': new NoTextLayerError('skannet.pdf') }),
      }),
    );

    expect(result.stored).toBe(2);
    expect(result.skippedDocuments).toEqual([
      { document: 'budsjett.xlsx', reason: 'unsupported_type' },
      { document: 'skannet.pdf', reason: 'no_text' },
    ]);
    // In the listing's code-point order, as Azure Blob lists: an upper-case T before a lower-case n.
    expect(docs).toEqual([
      expect.objectContaining({
        id: uploadDocumentId(tenant, `${prefix}Tildelingsbrev_2025.pdf`),
        title: 'Tildelingsbrev 2025',
        path: 'Tildelingsbrev_2025.pdf',
      }),
      expect.objectContaining({
        id: uploadDocumentId(tenant, `${prefix}notater/møte.md`),
        title: 'møte',
        path: 'notater/møte.md',
        type: 'upload',
      }),
    ]);
    expect(chunks.join('\n')).not.toContain('Nei');
  });

  it('leaves an uploaded Parquet file out: it is a table for a parquet pipeline, not a document', async () => {
    const blobs = new InMemoryBlobStore();
    await blobs.put(
      { tenant, path: `${prefix}veileder.md` },
      encoder.encode('# Veileder\n\nSlik søker du.'),
      'text/markdown',
    );
    await blobs.put(
      { tenant, path: `${prefix}innspill.parquet` },
      encoder.encode('PAR1'),
      'application/vnd.apache.parquet',
    );

    const { docs, result } = await ingest(uploadSource({ blobs, tenant, prefix }));

    expect(result.stored).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.skippedDocuments ?? []).toEqual([]);
    expect(docs.map((d) => d.path)).toEqual(['veileder.md']);
  });

  it('leaves an uploaded .jsonl out of the upload source: it is a table for a jsonl pipeline', async () => {
    const blobs = new InMemoryBlobStore();
    await blobs.put(
      { tenant, path: `${prefix}veileder.md` },
      encoder.encode('# Veileder\n\nSlik søker du.'),
      'text/markdown',
    );
    await blobs.put(
      { tenant, path: `${prefix}ki-tiltak.jsonl` },
      encoder.encode('{"id":"t1"}\n'),
      'application/jsonl',
    );

    const { docs, result } = await ingest(uploadSource({ blobs, tenant, prefix }));

    expect(result.stored).toBe(1);
    expect(result.skippedDocuments ?? []).toEqual([]);
    expect(docs.map((d) => d.path)).toEqual(['veileder.md']);
  });

  it('a re-upload updates the same document and a removed file is gone after the next run', async () => {
    const engine = memoryEngine({ vectors: false });
    const dataset = { id: 'veiledning', filters: {}, options: {} };
    const writer = engine.writer.connect({ options: {}, timeoutMs: 1000 }, { signal });
    const target = (generation: string) => ({
      engine: 'memory',
      needs: engine.writer.needs,
      dataset,
      writer,
      generation,
    });
    const search = () => openTarget({ adapter: engine.adapter }, { id: dataset.id, filters: {} });
    const blobs = new InMemoryBlobStore();
    const put = (name: string, text: string) =>
      blobs.put({ tenant, path: `${prefix}${name}` }, encoder.encode(text), 'text/markdown');
    const source = () => uploadSource({ blobs, tenant, prefix });

    await put('tilskudd.md', '# Tilskudd\n\nKommunen gir tilskudd til foreninger.');
    await put('frister.md', '# Frister\n\nSøknadsfristen er 1. mars.');
    await runIndexIngest({ source: source(), chunking, target: target('g1') });
    await put('tilskudd.md', '# Tilskudd\n\nTilskudd gis nå også til driftsstøtte.');
    await blobs.delete({ tenant, path: `${prefix}frister.md` });
    await runIndexIngest({ source: source(), chunking, target: target('g2') });

    const port = search();
    expect((await port.search({ query: 'Søknadsfristen', profile: 'content' })).hits).toEqual([]);
    expect((await port.search({ query: 'foreninger', profile: 'content' })).hits).toEqual([]);
    const fresh = await port.search({ query: 'driftsstøtte', profile: 'content' });
    expect(fresh.hits.map((h) => h.document)).toEqual([
      uploadDocumentId(tenant, `${prefix}tilskudd.md`),
    ]);
    expect(await writer.stats(dataset, 'g2')).toMatchObject({ documents: 1 });
  });
});

describe('the Kudos source', () => {
  it('skips a file that fails conversion and keeps the other files of the document', async () => {
    const converter = fakeConverter({
      'skannet.pdf': new NoTextLayerError('skannet.pdf'),
      'skadet.pdf': new Error('broken'),
    });
    const file = (name: string) => ({ url: `https://kudos.example/${name}` });
    const { result, chunks } = await ingest(
      kudosSource({
        documents: [
          { id: 1, title: 'Blandet', files: [file('skannet.pdf'), file('brev.pdf')] },
          { id: 2, title: 'Skannet', files: [file('skannet.pdf')] },
          { id: 3, title: 'Skadet', files: [file('skadet.pdf')] },
        ],
        fetchFile: async () => encoder.encode('Tildelingsbrev for 2025.'),
        converter,
      }),
    );

    expect(result).toMatchObject({ stored: 1, failed: [] });
    expect(result.skippedDocuments).toEqual([
      { document: 'Skannet', reason: 'no_text' },
      { document: 'Skadet', reason: 'conversion_failed' },
    ]);
    expect(chunks.join('\n')).toContain('Tildelingsbrev for 2025.');
  });

  it('keeps every document when Kudos identifies them by uuid only', async () => {
    const file = (name: string) => ({ url: `https://kudos.example/${name}` });
    const { result } = await ingest(
      kudosSource({
        documents: [
          { uuid: '40adee75', title: 'Tildelingsbrev 2025', files: [file('a.pdf')] },
          { uuid: '7c1b9f02', title: 'Tildelingsbrev 2024', files: [file('b.pdf')] },
        ],
        fetchFile: async () => encoder.encode('Tildelingsbrev med mål og styringsparametere.'),
        converter: fakeConverter({}),
      }),
    );

    expect(result).toMatchObject({ stored: 2, failed: [] });
  });
});

describe('XHTML files', () => {
  const xhtml = encoder.encode(
    '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml">' +
      '<head><title>AI Act</title></head><body><nav>Menu</nav>' +
      '<div id="art_26"><p class="oj-ti-art">Article 26</p><p>Obligations of deployers.</p></div>' +
      '</body></html>',
  );
  const first = async (source: IngestSource) => {
    for await (const doc of source.documents()) return doc;
    throw new Error('no document');
  };
  const readAsHtml = (doc: { texts: string[]; skip?: string }) => {
    expect(doc.skip).toBeUndefined();
    expect(doc.texts[0]).toContain('Obligations of deployers.');
    expect(doc.texts[0]).not.toContain('<p');
    expect(doc.texts[0]).not.toContain('Menu');
  };

  it('an .xhtml upload is read as HTML', async () => {
    const blobs = new InMemoryBlobStore(() => new Date('2026-12-04T10:00:00Z'));
    const tenant = '991825827';
    const prefix = 'datasets/eu/';
    await blobs.put({ tenant, path: `${prefix}akt.xhtml` }, xhtml, 'application/xhtml+xml');
    readAsHtml(await first(uploadSource({ blobs, tenant, prefix })));
  });

  it('a folder or website file named .xhtml is read as HTML', async () => {
    readAsHtml(
      await first(
        folderSource({
          entries: [{ path: '/docs/akt.xhtml', lastmod: '1' }],
          basePath: '/docs/',
          readBytes: async () => xhtml,
        }),
      ),
    );
    readAsHtml(
      await first(
        websiteSource({
          entries: [{ loc: 'https://example.org/eli/akt.xhtml' }],
          // A server that names no HTML type: the name tells.
          fetchBody: async () => ({ bytes: xhtml, contentType: 'application/octet-stream' }),
        }),
      ),
    );
  });
});
