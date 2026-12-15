import JSZip from 'jszip';
import { describe, expect, it, vi } from 'vitest';
import { conversionText, type ConversionUnit } from '@genai/port-knowledge';
import {
  DocxRefused,
  docxParts,
  docxPartsMaxElements,
  docxPartsMaxXmlBytes,
} from './docx-parts.js';
import { partsSectionChunks } from './parts-section.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const namespaces = [
  `xmlns:w="${W}"`,
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
].join(' ');

interface Parts {
  styles?: string;
  footnotes?: string;
  endnotes?: string;
  comments?: string;
  headers?: string[];
  footers?: string[];
}

/** A Word file from its body's XML and its other parts, zipped as Word zips one. */
const docx = async (body: string, parts: Parts = {}) => {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  );
  zip.file('word/document.xml', `<w:document ${namespaces}><w:body>${body}</w:body></w:document>`);
  if (parts.styles)
    zip.file('word/styles.xml', `<w:styles ${namespaces}>${parts.styles}</w:styles>`);
  if (parts.footnotes)
    zip.file('word/footnotes.xml', `<w:footnotes ${namespaces}>${parts.footnotes}</w:footnotes>`);
  if (parts.endnotes)
    zip.file('word/endnotes.xml', `<w:endnotes ${namespaces}>${parts.endnotes}</w:endnotes>`);
  if (parts.comments)
    zip.file('word/comments.xml', `<w:comments ${namespaces}>${parts.comments}</w:comments>`);
  for (const [i, header] of (parts.headers ?? []).entries())
    zip.file(`word/header${i + 1}.xml`, `<w:hdr ${namespaces}>${header}</w:hdr>`);
  for (const [i, footer] of (parts.footers ?? []).entries())
    zip.file(`word/footer${i + 1}.xml`, `<w:ftr ${namespaces}>${footer}</w:ftr>`);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
};

const p = (text: string, style?: string, pPr = '') =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${pPr}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const style = (id: string, name: string, inner = '') =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${inner}</w:style>`;

const partsOf = (units: ConversionUnit[]) => units.flatMap((unit) => unit.parts);
const byText = (units: ConversionUnit[], text: string) => {
  const found = partsOf(units).find((part) => part.text === text);
  if (!found) throw new Error(`no part with the text ${text}`);
  return found;
};
const allText = (units: ConversionUnit[]) => partsOf(units).map((part) => part.text);

describe('docx-parts', () => {
  it('parses one Word file at a time in a process, whichever queue asks, and a failure frees the next', async () => {
    const word = await docx(p('Hei'));
    const load = JSZip.loadAsync.bind(JSZip);
    let open = 0;
    let most = 0;
    const spy = vi.spyOn(JSZip, 'loadAsync').mockImplementation(async (...args) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 20));
      open -= 1;
      return load(...args);
    });
    try {
      const results = await Promise.allSettled([
        docxParts(word),
        docxParts(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01])),
        docxParts(word),
      ]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
      expect(most).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("a Word heading's level comes from its outline level, also through its style's basedOn", async () => {
    const styles = [
      style('Overskrift1', 'heading 1', '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>'),
      style('Kapittel', 'Kapittel', '<w:basedOn w:val="Overskrift1"/>'),
      style('Underkapittel', 'Underkapittel', '<w:pPr><w:outlineLvl w:val="2"/></w:pPr>'),
      style('Heading2', 'heading 2'),
      style('Title', 'Title'),
    ].join('');
    const units = await docxParts(
      await docx(
        [
          p('Rapporten', 'Title'),
          p('Innledning', 'Overskrift1'),
          p('Bakgrunn', 'Kapittel'),
          p('Detaljer', 'Underkapittel'),
          p('Navnet sier nivå 2', 'Heading2'),
          p('Eget nivå', undefined, '<w:outlineLvl w:val="1"/>'),
          p('Brødtekst.'),
        ].join(''),
        { styles },
      ),
    );
    const heading = (text: string) => {
      const part = byText(units, text);
      return [part.kind, part.level];
    };
    expect(heading('Rapporten')).toEqual(['title', null]);
    expect(heading('Innledning')).toEqual(['section_header', 1]);
    // Kapittel has no outline level of its own: it inherits Overskrift1's through basedOn.
    expect(heading('Bakgrunn')).toEqual(['section_header', 1]);
    expect(heading('Detaljer')).toEqual(['section_header', 3]);
    expect(heading('Navnet sier nivå 2')).toEqual(['section_header', 2]);
    expect(heading('Eget nivå')).toEqual(['section_header', 2]);
    expect(heading('Brødtekst.')).toEqual(['text', null]);
  });

  it('a paragraph with outline level 9 is body text, not a heading', async () => {
    const styles = style('Overskrift1', 'heading 1', '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>');
    const units = await docxParts(
      await docx(
        [
          p('Ser ut som en overskrift', 'Overskrift1', '<w:outlineLvl w:val="9"/>'),
          p('Brødtekst.'),
        ].join(''),
        { styles },
      ),
    );
    const part = byText(units, 'Ser ut som en overskrift');
    expect([part.kind, part.level, part.layer]).toEqual(['text', null, 'body']);
  });

  it('a paragraph with numbering is a list item part, through its style too, and numbering 0 is text', async () => {
    const styles = style(
      'Punkt',
      'List Bullet',
      '<w:pPr><w:numPr><w:numId w:val="4"/></w:numPr></w:pPr>',
    );
    const numbered = (id: string) =>
      `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr>`;
    const units = await docxParts(
      await docx(
        [
          p('Et nummerert punkt', undefined, numbered('2')),
          p('Et punkt fra stilen', 'Punkt'),
          p('Nummerering slått av', 'Punkt', numbered('0')),
          p('Vanlig tekst'),
        ].join(''),
        { styles },
      ),
    );
    expect(byText(units, 'Et nummerert punkt').kind).toBe('list_item');
    expect(byText(units, 'Et punkt fra stilen').kind).toBe('list_item');
    expect(byText(units, 'Nummerering slått av').kind).toBe('text');
    expect(byText(units, 'Vanlig tekst').kind).toBe('text');
  });

  it('a paragraph in a caption style is a caption part', async () => {
    const styles = [
      style('Bildetekst', 'caption'),
      style('Tabelltittel', 'tabell-tittel'),
      style('Figurtittel', 'figur-tittel'),
      style('Kilde', 'Kilde'),
      style('Min', 'Min tabelltittel', '<w:basedOn w:val="Tabelltittel"/>'),
    ].join('');
    const units = await docxParts(
      await docx(
        [
          p('Figur 1 Utvikling', 'Bildetekst'),
          p('Tabell 2 Tall', 'Tabelltittel'),
          p('Figur 3 Kart', 'Figurtittel'),
          p('Kilde: SSB', 'Kilde'),
          p('Tabell 4 Arvet', 'Min'),
          p('Vanlig tekst.'),
        ].join(''),
        { styles },
      ),
    );
    for (const text of [
      'Figur 1 Utvikling',
      'Tabell 2 Tall',
      'Figur 3 Kart',
      'Kilde: SSB',
      'Tabell 4 Arvet',
    ])
      expect(byText(units, text).kind, text).toBe('caption');
    expect(byText(units, 'Vanlig tekst.').kind).toBe('text');
  });

  it('a footnote is a part at its anchor', async () => {
    const units = await docxParts(
      await docx(
        [
          '<w:p><w:r><w:t>Første avsnitt.</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>',
          '<w:p><w:r><w:t>Andre avsnitt.</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>',
          p('Tredje avsnitt.'),
        ].join(''),
        {
          footnotes:
            '<w:footnote w:type="separator" w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
            '<w:footnote w:id="2"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> Se lov om forvaltning.</w:t></w:r></w:p></w:footnote>',
          endnotes:
            '<w:endnote w:id="1"><w:p><w:r><w:t>En sluttnote.</w:t></w:r></w:p></w:endnote>',
        },
      ),
    );
    const body = partsOf(units).filter((part) => part.layer === 'body');
    expect(body.map((part) => [part.kind, part.text])).toEqual([
      ['text', 'Første avsnitt.'],
      ['footnote', 'Se lov om forvaltning.'],
      ['text', 'Andre avsnitt.'],
      ['footnote', 'En sluttnote.'],
      ['text', 'Tredje avsnitt.'],
    ]);
  });

  it('a Word table is one table part with its merged cells, its html built from the cells', async () => {
    const cell = (text: string, tcPr = '') => `<w:tc><w:tcPr>${tcPr}</w:tcPr>${p(text)}</w:tc>`;
    const table =
      '<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>' +
      `<w:tr><w:trPr><w:tblHeader/></w:trPr>${cell('Fylke')}${cell('Tall', '<w:gridSpan w:val="2"/>')}</w:tr>` +
      `<w:tr>${cell('Agder', '<w:vMerge w:val="restart"/>')}${cell('1')}${cell('2')}</w:tr>` +
      `<w:tr>${cell('', '<w:vMerge/>')}${cell('3')}${cell('4')}</w:tr>` +
      '</w:tbl>';
    const units = await docxParts(await docx(p('Før.') + table + p('Etter.')));
    const tables = partsOf(units).filter((part) => part.kind === 'table');
    expect(tables).toHaveLength(1);
    expect(tables[0]?.text).toBe(
      ['| Fylke | Tall |  |', '| --- | --- | --- |', '| Agder | 1 | 2 |', '|  | 3 | 4 |'].join(
        '\n',
      ),
    );
    expect(tables[0]?.html).toBe(
      '<table><tr><th>Fylke</th><th colspan="2">Tall</th></tr>' +
        '<tr><td rowspan="2">Agder</td><td>1</td><td>2</td></tr>' +
        '<tr><td>3</td><td>4</td></tr></table>',
    );
    // The cells' paragraphs are in the table only.
    expect(allText(units).filter((text) => text === 'Agder')).toEqual([]);
  });

  it('headers and footers are furniture and never chunked', async () => {
    const units = await docxParts(
      await docx(p('Brødtekst.'), {
        headers: [p('Digitaliseringsdirektoratet')],
        footers: [p('Side 1 av 9')],
      }),
    );
    expect(byText(units, 'Digitaliseringsdirektoratet')).toMatchObject({
      kind: 'page_header',
      layer: 'furniture',
      start: null,
    });
    expect(byText(units, 'Side 1 av 9')).toMatchObject({ kind: 'page_footer', layer: 'furniture' });
    const chunks = partsSectionChunks(units, { splitMaxLength: 4000 }).map((chunk) => chunk.text);
    expect(chunks.join(' ')).not.toMatch(/Digitaliseringsdirektoratet|Side 1 av 9/);
  });

  it("a tracked deletion is not in the parts' text", async () => {
    const units = await docxParts(
      await docx(
        '<w:p><w:r><w:t xml:space="preserve">Fristen er </w:t></w:r>' +
          '<w:del w:id="1" w:author="Saksbehandler" w:date="2026-01-02T10:00:00Z"><w:r><w:delText>tre</w:delText></w:r></w:del>' +
          '<w:ins w:id="2" w:author="Saksbehandler" w:date="2026-01-02T10:00:00Z"><w:r><w:t>fire</w:t></w:r></w:ins>' +
          '<w:r><w:t xml:space="preserve"> uker.</w:t></w:r></w:p>',
      ),
    );
    expect(allText(units)).toEqual(['Fristen er fire uker.']);
  });

  it("a Word file's unit is a section, split past 4,000 characters", async () => {
    const styles = style('Overskrift1', 'heading 1', '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>');
    const long = 'Ord '.repeat(400).trim();
    const units = await docxParts(
      await docx(
        [
          p('Forord.'),
          p('Kapittel 1', 'Overskrift1'),
          ...Array.from({ length: 4 }, () => p(long)),
          p('Kapittel 2', 'Overskrift1'),
          p('Kort.'),
        ].join(''),
        { styles },
      ),
    );
    expect(units.map((unit) => [unit.kind, unit.label])).toEqual([
      ['section', null],
      ['section', 'Kapittel 1'],
      ['section', 'Kapittel 1'],
      ['section', 'Kapittel 2'],
    ]);
    for (const unit of units)
      expect((unit.textEnd ?? 0) - (unit.textStart ?? 0)).toBeLessThanOrEqual(4000);
    // The parts' offsets index the conversion's text.
    const text = conversionText(partsOf(units));
    const part = byText(units, 'Kort.');
    expect(text.slice(part.start ?? 0, part.end ?? 0)).toBe('Kort.');
  });

  it("no comment, author or date is in a Word file's parts", async () => {
    const units = await docxParts(
      await docx(
        '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Vedtaket står.</w:t></w:r><w:commentRangeEnd w:id="0"/>' +
          '<w:r><w:commentReference w:id="0"/></w:r>' +
          '<w:ins w:id="3" w:author="Kari Nordmann" w:initials="KN" w:date="2026-03-04T09:00:00Z"><w:r><w:t xml:space="preserve"> Endelig.</w:t></w:r></w:ins></w:p>',
        {
          comments:
            '<w:comment w:id="0" w:author="Ola Nordmann" w:initials="ON" w:date="2026-03-04T09:00:00Z"><w:p><w:r><w:t>Sjekk dette</w:t></w:r></w:p></w:comment>',
        },
      ),
    );
    const stored = JSON.stringify(units);
    for (const left of ['Sjekk dette', 'Ola', 'Kari', 'KN', 'ON"', '2026-03-04'])
      expect(stored, left).not.toContain(left);
    expect(allText(units)).toEqual(['Vedtaket står. Endelig.']);
  });

  it('a paragraph in a toc style is furniture', async () => {
    const styles = [
      style('INNH1', 'toc 1'),
      style('INNH2', 'toc 2'),
      style('Overskrift1', 'heading 1', '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>'),
    ].join('');
    const units = await docxParts(
      await docx(
        [
          p('1 Innledning ........ 3', 'INNH1'),
          p('1.1 Bakgrunn ........ 4', 'INNH2'),
          p('Innledning', 'Overskrift1'),
          p('Brødtekst.'),
        ].join(''),
        { styles },
      ),
    );
    expect(byText(units, '1 Innledning ........ 3').layer).toBe('furniture');
    expect(byText(units, '1.1 Bakgrunn ........ 4').layer).toBe('furniture');
    expect(
      partsSectionChunks(units, { splitMaxLength: 4000 })
        .map((chunk) => chunk.text)
        .join(' '),
    ).not.toContain('....');
  });

  it('a tracked move keeps only its new place, and a field keeps its shown result, never its code', async () => {
    const units = await docxParts(
      await docx(
        [
          '<w:p><w:moveFrom w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z"><w:r><w:t>Flyttet setning.</w:t></w:r></w:moveFrom><w:r><w:t>Første.</w:t></w:r></w:p>',
          '<w:p><w:r><w:t>Andre.</w:t></w:r><w:moveTo w:id="2" w:author="A" w:date="2026-01-01T00:00:00Z"><w:r><w:t xml:space="preserve"> Flyttet setning.</w:t></w:r></w:moveTo></w:p>',
          '<w:p><w:r><w:t xml:space="preserve">Se side </w:t></w:r>' +
            '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF _Toc1 \\h </w:instrText></w:r>' +
            '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>' +
            '<w:r><w:t xml:space="preserve"> og </w:t></w:r>' +
            '<w:fldSimple w:instr=" HYPERLINK &quot;https://lovdata.no&quot; "><w:r><w:t>Lovdata</w:t></w:r></w:fldSimple></w:p>',
        ].join(''),
      ),
    );
    expect(allText(units)).toEqual(['Første.', 'Andre. Flyttet setning.', 'Se side 7 og Lovdata']);
  });

  it('a field whose code has no end hides nothing past its paragraph', async () => {
    const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>';
    const code = '<w:r><w:instrText> PAGE </w:instrText></w:r>';
    const units = await docxParts(
      await docx(
        [
          `<w:p>${begin}${code}<w:r><w:t>Før feltet.</w:t></w:r></w:p>`,
          p('Teksten etter feltet.'),
          p('Siste avsnitt.'),
        ].join(''),
      ),
    );
    expect(allText(units)).toEqual(
      expect.arrayContaining(['Teksten etter feltet.', 'Siste avsnitt.']),
    );
  });

  it("a text box's paragraphs are body parts at its anchor", async () => {
    const box =
      '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent>' +
      p('Faktaboks: 42 kommuner.') +
      '</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>' +
      '<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>' +
      p('Faktaboks: 42 kommuner.') +
      '</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>';
    const units = await docxParts(
      await docx(`<w:p><w:r><w:t>Avsnittet med boksen.</w:t></w:r>${box}</w:p>${p('Neste.')}`),
    );
    expect(partsOf(units).map((part) => [part.layer, part.text])).toEqual([
      ['body', 'Avsnittet med boksen.'],
      ['body', 'Faktaboks: 42 kommuner.'],
      ['body', 'Neste.'],
    ]);
    // In a table cell, a text box's paragraphs are lines of the cell, after its paragraph.
    const shape = `<w:r><w:pict><v:shape><v:textbox><w:txbxContent>${p('BP 3')}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
    const cell = (inner: string) => `<w:tc>${inner}</w:tc>`;
    const table = await docxParts(
      await docx(
        `<w:tbl><w:tr>${cell(`<w:p>${shape}<w:r><w:t>Total prosjekt</w:t></w:r></w:p>`)}${cell(p('11'))}</w:tr></w:tbl>`,
      ),
    );
    expect(partsOf(table).map((part) => part.text)).toEqual([
      '| Total prosjekt<br>BP 3 | 11 |\n| --- | --- |',
    ]);
  });

  it('an image gets no part, and its caption stays a caption part', async () => {
    const image =
      '<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Bilde 1" descr="Et kart over Norge"/><a:graphic><a:graphicData/></a:graphic></wp:inline></w:drawing></w:r></w:p>';
    const units = await docxParts(
      await docx(image + p('Figur 1 Kart over Norge', 'Bildetekst'), {
        styles: style('Bildetekst', 'caption'),
      }),
    );
    expect(partsOf(units).map((part) => [part.kind, part.text])).toEqual([
      ['caption', 'Figur 1 Kart over Norge'],
    ]);
  });

  it('a Word file whose XML is past 32 MB unzipped in all, or past 1.5 million elements, has its parts refused', async () => {
    expect(docxPartsMaxXmlBytes).toBe(32 * 1024 * 1024);
    expect(docxPartsMaxElements).toBe(1_500_000);
    // Each part under the limit, together past it: 20 MB of body and 13 MB of footnotes.
    const text = (mb: number) => 'x'.repeat(mb * 1024 * 1024);
    const together = await docx(p(text(20)), {
      footnotes: `<w:footnote w:id="1"><w:p><w:r><w:t>${text(13)}</w:t></w:r></w:p></w:footnote>`,
    });
    await expect(docxParts(together)).rejects.toMatchObject({ reason: 'too_large' });
    // About 10 MB of XML, but 1.6 million elements.
    const many = await docx('<w:p/>'.repeat(1_600_000) + p('Tekst.'));
    await expect(docxParts(many)).rejects.toMatchObject({ reason: 'too_large' });
  }, 60_000);

  it('a Word file over 20 MB, past the XML limit unzipped, or XML nested past 512 has its parts refused', async () => {
    const big = await docx(p('x'.repeat(5000)));
    await expect(docxParts(big, { maxBytes: big.byteLength - 1 })).rejects.toMatchObject({
      name: 'DocxRefused',
      reason: 'too_large',
    });
    // Small zipped, past the limit unzipped: a zip bomb.
    await expect(docxParts(big, { maxXmlBytes: 4000 })).rejects.toMatchObject({
      reason: 'too_large',
    });
    const deep = await docx(
      `${'<w:sdt><w:sdtContent>'.repeat(600)}${p('Dypt.')}${'</w:sdtContent></w:sdt>'.repeat(600)}`,
    );
    await expect(docxParts(deep)).rejects.toBeInstanceOf(DocxRefused);
    await expect(docxParts(new TextEncoder().encode('no zip'))).rejects.toMatchObject({
      reason: 'conversion_failed',
    });
  });

  it('a Word file whose XML has an unclosed tag has its parts refused', async () => {
    const unclosed = await docx(`<w:p><w:r><w:t>Uten slutt.</w:t></w:r>`);
    await expect(docxParts(unclosed)).rejects.toMatchObject({
      name: 'DocxRefused',
      reason: 'conversion_failed',
    });
    const badStyles = await docx(p('Tekst.'), { styles: '<w:style>' });
    await expect(docxParts(badStyles)).rejects.toMatchObject({ reason: 'conversion_failed' });
  });
});
