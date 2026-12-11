import { deflateSync } from 'node:zlib';
import {
  blocksOf,
  referenceText,
  type AnswerDocument,
  type AnswerWords,
  type Inline,
} from './answer-document.js';

type Font = 'F1' | 'F2' | 'F3' | 'F4' | 'F5';

const fonts: Record<Font, string> = {
  F1: 'Helvetica',
  F2: 'Helvetica-Bold',
  F3: 'Helvetica-Oblique',
  F4: 'Courier',
  F5: 'Helvetica-BoldOblique',
};

const helvetica = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

const winAnsi = new Map<number, number>([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
]);

const byteOf = (char: string): number => {
  const code = char.codePointAt(0) ?? 0x3f;
  if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) return code;
  const mapped = winAnsi.get(code);
  if (mapped !== undefined) return mapped;
  if (char === '\t' || code === 0x2009 || code === 0x202f) return 0x20;
  const base = char.normalize('NFD').charAt(0);
  return base !== char && base.charCodeAt(0) < 0x7f ? base.charCodeAt(0) : 0x3f;
};

export const winAnsiBytes = (text: string) => [...text.normalize('NFC')].map(byteOf);

const charWidth = (byte: number, font: Font) => {
  if (font === 'F4') return 600;
  const base =
    byte >= 32 && byte <= 126
      ? (helvetica[byte - 32] ?? 556)
      : byte === 0xc6 || byte === 0x97 || byte === 0x85
        ? 1000
        : byte === 0xe6
          ? 889
          : byte >= 0xc0 && byte < 0xe0
            ? 722
            : 556;
  return font === 'F2' || font === 'F5' ? base * 1.08 : base;
};

const widthOf = (text: string, font: Font, size: number) =>
  (winAnsiBytes(text).reduce((sum, b) => sum + charWidth(b, font), 0) * size) / 1000;

const asciiUrl = (url: string) => url.replace(/[^\x20-\x7e]/gu, (char) => encodeURIComponent(char));

const hex = (text: string) =>
  `<${winAnsiBytes(text)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')}>`;

interface Segment {
  text: string;
  font: Font;
  size: number;
  href?: string;
  x: number;
  width: number;
}

interface Token {
  text: string;
  font: Font;
  size: number;
  href?: string;
  gap: boolean;
}

const fontOf = (inline: Inline, bold: boolean): Font =>
  inline.code
    ? 'F4'
    : (inline.bold ?? bold)
      ? inline.italic
        ? 'F5'
        : 'F2'
      : inline.italic
        ? 'F3'
        : 'F1';

const tokensOf = (inlines: Inline[], size: number, bold: boolean): Token[] => {
  const tokens: Token[] = [];
  let gap = false;
  for (const inline of inlines) {
    const font = fontOf(inline, bold);
    const text = inline.note ? `[${inline.text}]` : inline.text;
    for (const part of text.split(/(\s+)/)) {
      if (part === '') continue;
      if (/^\s+$/.test(part)) {
        gap = true;
        continue;
      }
      tokens.push({
        text: part,
        font,
        size: inline.code ? size * 0.9 : size,
        ...(inline.href ? { href: inline.href } : {}),
        gap,
      });
      gap = false;
    }
  }
  return tokens;
};

const flow = (inlines: Inline[], size: number, width: number, bold = false): Segment[][] => {
  const lines: Segment[][] = [[]];
  let x = 0;
  const place = (token: Token, text: string, gap: boolean) => {
    const line = lines.at(-1) ?? [];
    const space = gap && line.length > 0 ? widthOf(' ', token.font, token.size) : 0;
    const w = widthOf(text, token.font, token.size);
    const last = line.at(-1);
    if (last && last.font === token.font && last.size === token.size && last.href === token.href) {
      last.text += `${space ? ' ' : ''}${text}`;
      last.width += space + w;
    } else
      line.push({
        text,
        font: token.font,
        size: token.size,
        ...(token.href ? { href: token.href } : {}),
        x: x + space,
        width: w,
      });
    x += space + w;
  };
  for (const token of tokens(inlines)) {
    const w = widthOf(token.text, token.font, token.size);
    const space = token.gap ? widthOf(' ', token.font, token.size) : 0;
    if ((lines.at(-1)?.length ?? 0) > 0 && x + space + w > width) {
      lines.push([]);
      x = 0;
    }
    if (w <= width) {
      place(token, token.text, token.gap);
      continue;
    }
    let piece = '';
    for (const char of token.text) {
      if (piece && x + widthOf(piece + char, token.font, token.size) > width) {
        place(token, piece, false);
        lines.push([]);
        x = 0;
        piece = '';
      }
      piece += char;
    }
    if (piece) place(token, piece, token.gap);
  }
  return lines.filter((line) => line.length > 0);

  function tokens(given: Inline[]) {
    return tokensOf(given, size, bold);
  }
};

const page = { width: 595.28, height: 841.89, margin: 56 };
const contentWidth = page.width - 2 * page.margin;

interface Page {
  ops: string[];
  links: { rect: number[]; url: string }[];
}

const number = (n: number) => (Math.round(n * 100) / 100).toString();

export const answerPdf = (document: AnswerDocument, words: AnswerWords): Uint8Array => {
  const pages: Page[] = [];
  let current: Page = { ops: [], links: [] };
  let y = 0;
  const newPage = () => {
    current = { ops: [], links: [] };
    pages.push(current);
    y = page.height - page.margin;
  };
  newPage();
  const room = (height: number) => {
    if (y - height < page.margin && y < page.height - page.margin) newPage();
  };
  const drawSegment = (segment: Segment, left: number, baseline: number) => {
    current.ops.push(
      `BT /${segment.font} ${number(segment.size)} Tf ${number(left + segment.x)} ${number(baseline)} Td ${hex(segment.text)} Tj ET`,
    );
    if (segment.href)
      current.links.push({
        rect: [
          left + segment.x,
          baseline - 2,
          left + segment.x + segment.width,
          baseline + segment.size,
        ],
        url: segment.href,
      });
  };
  const text = (
    inlines: Inline[],
    options: { size?: number; bold?: boolean; indent?: number; after?: number; prefix?: string },
  ) => {
    const size = options.size ?? 11;
    const indent = options.indent ?? 0;
    const leading = size * 1.35;
    const lines = flow(inlines, size, contentWidth - indent, options.bold);
    lines.forEach((line, i) => {
      room(leading);
      y -= leading;
      if (i === 0 && options.prefix)
        drawSegment(
          { text: options.prefix, font: 'F1', size, x: 0, width: 0 },
          page.margin + indent - 14,
          y,
        );
      for (const segment of line) drawSegment(segment, page.margin + indent, y);
    });
    y -= options.after ?? size * 0.55;
  };
  const table = (rows: Inline[][][]) => {
    const columns = rows.reduce((most, row) => Math.max(most, row.length), 0);
    const cell = contentWidth / columns;
    const pad = 4;
    const size = 9.5;
    const leading = size * 1.3;
    rows.forEach((row, r) => {
      const flowed = Array.from({ length: columns }, (_, c) =>
        flow(row[c] ?? [], size, cell - 2 * pad, r === 0),
      );
      const height = Math.max(1, ...flowed.map((lines) => lines.length)) * leading + 2 * pad;
      room(height);
      const top = y;
      flowed.forEach((lines, c) => {
        const left = page.margin + c * cell;
        current.ops.push(
          `0.65 G 0.5 w ${number(left)} ${number(top - height)} ${number(cell)} ${number(height)} re S 0 G`,
        );
        lines.forEach((line, i) => {
          for (const segment of line)
            drawSegment(segment, left + pad, top - pad - (i + 1) * leading + size * 0.25);
        });
      });
      y = top - height;
    });
    y -= 8;
  };

  text([{ text: document.title }], { size: 20, bold: true, after: 12 });
  for (const block of blocksOf(document.body)) {
    if (block.kind === 'heading') {
      room(40);
      y -= 6;
      text(block.inlines, { size: [16, 14, 12][block.level - 1] ?? 11, bold: true });
    } else if (block.kind === 'paragraph') text(block.inlines, {});
    else if (block.kind === 'quote')
      text(
        block.inlines.map((i) => ({ ...i, italic: true as const })),
        { indent: 20 },
      );
    else if (block.kind === 'item')
      text(block.inlines, {
        indent: 18 * (block.depth + 1),
        prefix: block.marker,
        after: 3,
      });
    else if (block.kind === 'code') {
      for (const line of block.lines)
        text([{ text: line || ' ', code: true }], { size: 9.5, after: 0 });
      y -= 6;
    } else table(block.rows);
  }
  if (document.references.length > 0) {
    room(40);
    y -= 6;
    text([{ text: words.sources }], { size: 16, bold: true });
    for (const reference of document.references)
      text(
        [
          { text: referenceText(reference, words) },
          ...(reference.url ? [{ text: ` ${reference.url}`, href: reference.url }] : []),
        ],
        { size: 10, after: 4 },
      );
  }

  const objects: (string | Uint8Array)[] = [];
  const add = (body: string | Uint8Array) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add('');
  const pagesId = add('');
  const fontIds = Object.fromEntries(
    (Object.keys(fonts) as Font[]).map((key) => [
      key,
      add(`<< /Type /Font /Subtype /Type1 /BaseFont /${fonts[key]} /Encoding /WinAnsiEncoding >>`),
    ]),
  );
  const fontRefs = Object.entries(fontIds)
    .map(([key, id]) => `/${key} ${id} 0 R`)
    .join(' ');
  const encoder = new TextEncoder();
  const kids = pages.map((p) => {
    const content = deflateSync(Buffer.from(p.ops.join('\n'), 'latin1'));
    const stream = add(
      new Uint8Array([
        ...encoder.encode(`<< /Length ${content.byteLength} /Filter /FlateDecode >>\nstream\n`),
        ...content,
        ...encoder.encode('\nendstream'),
      ]),
    );
    const annots = p.links.map((link) =>
      add(
        `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${link.rect.map(number).join(' ')}] /A << /S /URI /URI ${hex(asciiUrl(link.url))} >> >>`,
      ),
    );
    return add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /Font << ${fontRefs} >> >> /Contents ${stream} 0 R${annots.length ? ` /Annots [${annots.map((a) => `${a} 0 R`).join(' ')}]` : ''} >>`,
    );
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const title = Buffer.from(`\ufeff${document.title}`, 'utf16le').swap16().toString('hex');
  const info = add(`<< /Title <${title}> /Producer (genki) >>`);

  const parts: Uint8Array[] = [encoder.encode('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')];
  let offset = parts[0]?.byteLength ?? 0;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(offset);
    const bytes = new Uint8Array([
      ...encoder.encode(`${i + 1} 0 obj\n`),
      ...(typeof body === 'string' ? encoder.encode(body) : body),
      ...encoder.encode('\nendobj\n'),
    ]);
    parts.push(bytes);
    offset += bytes.byteLength;
  });
  parts.push(
    encoder.encode(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
        .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
        .join(
          '',
        )}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
};
