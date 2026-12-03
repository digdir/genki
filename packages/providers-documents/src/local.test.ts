import { describe, expect, it } from 'vitest';
import {
  DocumentTooLargeError,
  NoTextLayerError,
  markerPageSeparator,
  readDocument,
  textLayer,
  toMarkdown,
} from '@genai/ingest';
import { docxBodyBytes, docxBytes } from '@genai/port-blob';
import {
  TooManyPagesError,
  UnsupportedDocumentError,
  createLocalConverter,
  pdfPageCount,
  readEachPage,
} from './index.js';

const encoder = new TextEncoder();

const pdfBytes = (pages: string[][]) => {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body) + 1;
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds: number[] = [];
  const pagesId = 2 + pages.length * 2 + 1;
  for (const lines of pages) {
    const ops = lines.length
      ? `BT /F1 12 Tf 72 720 Td 16 TL ${lines.map((l) => `(${l}) Tj T*`).join(' ')} ET`
      : '0 0 m 200 200 l S';
    const content = add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  add(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
  );
  const all = [`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, ...objects];
  let out = '%PDF-1.4\n';
  const offsets = all.map((body, i) => {
    const offset = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = out.length;
  out += `xref\n0 ${all.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${all.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return encoder.encode(out);
};

describe('local document converter', () => {
  const converter = createLocalConverter();
  const markdownOf = (c: typeof converter, file: Parameters<typeof toMarkdown>[1]) =>
    toMarkdown(c, file);

  it('the text layer gives one page per PDF page and one for other types', async () => {
    const pdf = await converter.convert({
      name: 'arsrapport.pdf',
      bytes: pdfBytes([['Arsrapport 2025'], [], ['Side tre om budsjett.']]),
    });
    expect(pdf).toEqual({
      pages: ['Arsrapport 2025', '', 'Side tre om budsjett.'],
      converter: textLayer,
    });
    expect(pdf.output).toBeUndefined();

    const docx = await converter.convert({
      name: 'brev.docx',
      bytes: docxBytes(['Brev', 'Tekst']),
    });
    expect(docx.pages).toEqual(['Brev\n\nTekst']);
    const md = await converter.convert({ name: 'notat.md', bytes: encoder.encode('# Notat') });
    expect(md).toEqual({ pages: ['# Notat'], converter: textLayer });
  });

  it('a PDF without a text layer converts to empty pages, which toMarkdown refuses as NoTextLayerError', async () => {
    const scan = { name: 'skannet.pdf', bytes: pdfBytes([[], []]) };
    expect((await converter.convert(scan)).pages).toEqual(['', '']);
    await expect(markdownOf(converter, scan)).rejects.toBeInstanceOf(NoTextLayerError);
  });

  it('reads the text layer of a PDF and keeps page boundaries like Marker', async () => {
    const markdown = await markdownOf(converter, {
      name: 'arsrapport.pdf',
      bytes: pdfBytes([
        ['Arsrapport 2025', 'Direktoratet leverte alle mal.'],
        ['Side to handler om budsjett.'],
      ]),
    });

    const pages = markdown.split(markerPageSeparator);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain('Arsrapport 2025');
    expect(pages[0]).toContain('Direktoratet leverte alle mal.');
    expect(pages[1]).toBe('Side to handler om budsjett.');
  });

  it('a PDF without a text layer becomes a no_text skip during ingestion', async () => {
    expect(
      await readDocument({ name: 'skannet.pdf', bytes: pdfBytes([[]]) }, { converter }),
    ).toEqual({ skip: 'no_text' });
    expect(
      await readDocument(
        { name: 'ødelagt.pdf', bytes: encoder.encode('ikke en pdf') },
        { converter },
      ),
    ).toEqual({ skip: 'conversion_failed' });
  });

  it('converts DOCX paragraphs to markdown', async () => {
    const markdown = await markdownOf(converter, {
      name: 'brev.docx',
      bytes: docxBytes(['Tildelingsbrev 2025', 'Departementet stiller midler til disposisjon.']),
    });

    expect(markdown).toBe('Tildelingsbrev 2025\n\nDepartementet stiller midler til disposisjon.');
  });

  it('a table in a Word file is stored as a Markdown table', async () => {
    const run = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
    const cell = (...paragraphs: string[]) => `<w:tc>${paragraphs.map(run).join('')}</w:tc>`;
    const row = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`;
    const markdown = await markdownOf(converter, {
      name: 'tildelingsbrev.docx',
      bytes: docxBodyBytes(
        run('Tildeling') +
          `<w:tbl>${row(cell('Post'), cell('Beløp'))}${row(cell('01 Driftsutgifter'), cell('100', 'kroner'))}</w:tbl>` +
          run('Slutt'),
      ),
    });

    expect(markdown).toBe(
      'Tildeling\n\n| Post | Beløp |\n| --- | --- |\n| 01 Driftsutgifter | 100<br>kroner |\n\nSlutt',
    );
  });

  it('passes text through and cleans HTML', async () => {
    expect(
      await markdownOf(converter, { name: 'notat.md', bytes: encoder.encode('# Notat\n\nTekst') }),
    ).toBe('# Notat\n\nTekst');
    expect(
      await markdownOf(converter, {
        name: 'side',
        mimetype: 'text/html; charset=utf-8',
        bytes: encoder.encode('<nav>Meny</nav><main><h1>Side</h1><p>Innhold</p></main>'),
      }),
    ).toBe('# Side\n\nInnhold');
  });

  it('refuses files above the size limit and types it does not read', async () => {
    const small = createLocalConverter({ maxBytes: 10 });

    await expect(
      markdownOf(small, { name: 'stor.pdf', bytes: new Uint8Array(11) }),
    ).rejects.toBeInstanceOf(DocumentTooLargeError);
    await expect(
      markdownOf(converter, { name: 'budsjett.xlsx', bytes: new Uint8Array(1) }),
    ).rejects.toBeInstanceOf(UnsupportedDocumentError);
  });

  it('refuses a Word file whose zip entries declare more than the unzipped size limit', async () => {
    const bytes = docxBytes(['x'.repeat(5000)]);
    await expect(
      markdownOf(createLocalConverter({ maxUnzippedBytes: 4000 }), { name: 'stor.docx', bytes }),
    ).rejects.toBeInstanceOf(DocumentTooLargeError);
    await expect(
      markdownOf(createLocalConverter({ maxUnzippedBytes: 100_000 }), {
        name: 'liten.docx',
        bytes,
      }),
    ).resolves.toContain('xxx');
  });

  it('refuses a PDF with more pages than the page limit', async () => {
    const bytes = pdfBytes([['En'], ['To'], ['Tre']]);
    await expect(
      markdownOf(createLocalConverter({ maxPages: 2 }), { name: 'lang.pdf', bytes }),
    ).rejects.toBeInstanceOf(TooManyPagesError);
    await expect(
      markdownOf(createLocalConverter({ maxPages: 3 }), { name: 'kort.pdf', bytes }),
    ).resolves.toContain('Tre');
  });
});

describe('reading a PDF page by page', () => {
  const broken = new Error('UnknownErrorException: Illegal character: 41');

  it('a PDF page the text layer cannot read is left empty, and the rest of the file is kept', async () => {
    const reported: [number, unknown][] = [];
    const pages = await readEachPage(
      3,
      async (n) => {
        if (n === 2) throw broken;
        return `Side ${n}.`;
      },
      (page, error) => reported.push([page, error]),
    );

    expect(pages).toEqual(['Side 1.', '', 'Side 3.']);
    expect(reported).toEqual([[2, broken]]);
  });

  it('a PDF none of whose pages can be read still fails', async () => {
    await expect(
      readEachPage(2, async () => {
        throw broken;
      }),
    ).rejects.toBe(broken);
  });

  it("counts a PDF's pages without reading their text", async () => {
    expect(await pdfPageCount(pdfBytes([['én'], [], ['tre']]))).toBe(3);
    // A file pdf.js cannot open has no count, and does not throw: it is only for the task line.
    expect(await pdfPageCount(encoder.encode('ikke en pdf'))).toBeUndefined();
  });
});
