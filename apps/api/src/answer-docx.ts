import { storeZip } from '@genai/port-blob';
import {
  blocksOf,
  referenceText,
  type AnswerDocument,
  type AnswerWords,
  type Inline,
} from './answer-document.js';

const xml = (text: string) =>
  text
    .replace(/[^\t\n\r -\ud7ff\ue000-\ufffd\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
const header = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const styles = `${header}<w:styles xmlns:w="${W}">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial" w:eastAsia="Arial"/><w:sz w:val="22"/><w:lang w:val="nb-NO"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="160"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;

export const answerDocx = (document: AnswerDocument, words: AnswerWords): Uint8Array => {
  const links: string[] = [];
  const linkId = (url: string) => {
    const at = links.indexOf(url);
    if (at >= 0) return `rIdL${at + 1}`;
    links.push(url);
    return `rIdL${links.length}`;
  };
  const run = (inline: Inline, extra: { bold?: boolean } = {}) => {
    const props = [
      inline.href ? '<w:rStyle w:val="Hyperlink"/>' : '',
      inline.code ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>' : '',
      inline.bold || extra.bold ? '<w:b/>' : '',
      inline.italic ? '<w:i/>' : '',
      inline.note ? '<w:vertAlign w:val="superscript"/>' : '',
    ].join('');
    const text = inline.note ? `[${inline.text}]` : inline.text;
    const r = `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
    return inline.href
      ? `<w:hyperlink r:id="${linkId(inline.href)}" w:history="1">${r}</w:hyperlink>`
      : r;
  };
  const runs = (inlines: Inline[], extra?: { bold?: boolean }) =>
    inlines.map((i) => run(i, extra)).join('');
  const paragraph = (content: string, props = '') =>
    `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content}</w:p>`;
  const style = (id: string) => `<w:pStyle w:val="${id}"/>`;

  const body: string[] = [paragraph(run({ text: document.title }), style('Title'))];
  for (const block of blocksOf(document.body)) {
    if (block.kind === 'heading')
      body.push(paragraph(runs(block.inlines), style(`Heading${Math.min(block.level, 3)}`)));
    else if (block.kind === 'paragraph') body.push(paragraph(runs(block.inlines)));
    else if (block.kind === 'quote') body.push(paragraph(runs(block.inlines), style('Quote')));
    else if (block.kind === 'item')
      body.push(
        paragraph(
          run({ text: `${block.marker}\t` }) + runs(block.inlines),
          `<w:tabs><w:tab w:val="left" w:pos="${360 * (block.depth + 1)}"/></w:tabs><w:spacing w:after="60"/><w:ind w:left="${360 * (block.depth + 1)}" w:hanging="360"/>`,
        ),
      );
    else if (block.kind === 'code')
      for (const line of block.lines) body.push(paragraph(run({ text: line }), style('Code')));
    else {
      const columns = block.rows.reduce((most, row) => Math.max(most, row.length), 0);
      const width = Math.floor(9000 / columns);
      const border = (side: string) =>
        `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>`;
      body.push(
        `<w:tbl><w:tblPr><w:tblW w:w="${width * columns}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>${block.rows
          .map(
            (row, r) =>
              `<w:tr>${Array.from({ length: columns }, (_, c) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${paragraph(runs(row[c] ?? [], { bold: r === 0 }), '<w:spacing w:after="0"/>')}</w:tc>`).join('')}</w:tr>`,
          )
          .join('')}</w:tbl>`,
        paragraph(''),
      );
    }
  }
  if (document.references.length > 0) {
    body.push(paragraph(run({ text: words.sources }), style('Heading1')));
    for (const reference of document.references)
      body.push(
        paragraph(
          run({ text: referenceText(reference, words) }) +
            (reference.url
              ? run({ text: ' ' }) + run({ text: reference.url, href: reference.url })
              : ''),
        ),
      );
  }

  const main = `${header}<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const relationships = `${header}<Relationships xmlns="${PR}"><Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/>${links
    .map(
      (url, i) =>
        `<Relationship Id="rIdL${i + 1}" Type="${R}/hyperlink" Target="${xml(url)}" TargetMode="External"/>`,
    )
    .join('')}</Relationships>`;
  const core = `${header}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(document.title)}</dc:title></cp:coreProperties>`;
  const types = `${header}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const root = `${header}<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const encode = (text: string) => new TextEncoder().encode(text);
  return storeZip([
    { name: '[Content_Types].xml', data: encode(types) },
    { name: '_rels/.rels', data: encode(root) },
    { name: 'docProps/core.xml', data: encode(core) },
    { name: 'word/document.xml', data: encode(main) },
    { name: 'word/styles.xml', data: encode(styles) },
    { name: 'word/_rels/document.xml.rels', data: encode(relationships) },
  ]);
};
