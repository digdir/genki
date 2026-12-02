/**
 * Builds every chunking of the sample from the local Docling export and the PDFs, and writes one JSONL
 * of chunks per chunking to <out>/chunks/<name>.jsonl. Parts are `docling-parts` 3 (layout and
 * running headers from the PDF); a PDF pdf.js cannot read gives version 1 parts, counted in the log.
 *
 *   npx tsx --conditions=source benchmarks/chunking/build.ts <sample.json> <docling root> <pdf dir> <out>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversionPart, ConversionUnit } from '../../packages/port-knowledge/src/parts.ts';
import { chunkDocument } from '../../packages/ingest/src/chunk-document.ts';
import { doclingPages } from '../../packages/ingest/src/docling-pages.ts';
import { doclingParts } from '../../packages/ingest/src/docling-parts.ts';
import { readDoclingOutput } from '../../packages/ingest/src/docling-output.ts';
import { partsUnitChunks } from '../../packages/ingest/src/parts-unit.ts';
import { readPdfLayout } from '../../packages/providers-documents/src/index.ts';

const [sampleFile, root, pdfDir, out] = process.argv.slice(2);
if (!sampleFile || !root || !pdfDir || !out)
  throw new Error('usage: build.ts <sample.json> <docling root> <pdf dir> <out>');

interface SampleDoc {
  uuid: string;
  title: string;
  type?: string;
  owner?: string;
  year?: number | null;
  file: { sha256: string };
}
export interface Chunk {
  doc: string;
  i: number;
  pageFrom: number;
  pageTo: number;
  /** The text shown and stored. */
  text: string;
  /** The text embedded, when it differs (a context line before it). */
  embed?: string;
  /** The first and last part, for chunkings made from parts groups. */
  seqFrom?: number;
  seqTo?: number;
}

const max = 4000;
const sample = JSON.parse(readFileSync(sampleFile, 'utf8')) as { documents: SampleDoc[] };

type Body = ConversionPart & { pageFrom: number; pageTo: number };
const isHeading = (p: ConversionPart) => p.kind === 'title' || p.kind === 'section_header';

const bodyParts = (units: ConversionUnit[]): Body[] => {
  const seen = new Map<number, Body>();
  for (const unit of units)
    for (const part of unit.parts) {
      if (part.layer !== 'body' || part.text === '' || seen.has(part.seq)) continue;
      const pages = part.regions.map((r) => r.unit);
      seen.set(part.seq, {
        ...part,
        pageFrom: Math.min(unit.unit, ...pages),
        pageTo: Math.max(unit.unit, ...pages),
      });
    }
  return [...seen.values()].sort((a, b) => a.seq - b.seq);
};

/** A text over `limit` cut at whitespace into pieces of at most `limit`. */
const cut = (text: string, limit: number): string[] => {
  if (text.length <= limit) return [text];
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let at = rest.lastIndexOf('\n', limit);
    if (at < limit / 2) at = rest.lastIndexOf(' ', limit);
    if (at < limit / 2) at = limit;
    pieces.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
};

interface Group {
  parts: Body[];
  /** The headings above the group's first part, with its own heading when it starts with one. */
  path: string[];
}

/** Parts packed in order up to `limit`, a new group at every boundary `breaks` names. */
const pack = (parts: Body[], limit: number, breaks: (p: Body) => boolean): Group[] => {
  const groups: Group[] = [];
  let open: Body[] = [];
  let length = 0;
  const close = () => {
    if (open.length === 0) return;
    const first = open[0] as Body;
    groups.push({
      parts: open,
      path: isHeading(first) ? [...first.headingPath, first.text] : first.headingPath,
    });
    open = [];
    length = 0;
  };
  for (const part of parts) {
    const added = part.text.length + (open.length ? 2 : 0);
    // A heading with nothing after it yet stays with what follows it.
    const onlyHeadings = open.every(isHeading);
    if ((breaks(part) && !onlyHeadings) || (open.length && length + added > limit)) close();
    open.push(part);
    length += added;
  }
  close();
  return groups;
};

const chunksOf = (doc: string, groups: Group[], limit: number, context?: (g: Group) => string) =>
  groups.flatMap((g) => {
    const text = g.parts.map((p) => p.text).join('\n\n');
    const pageFrom = Math.min(...g.parts.map((p) => p.pageFrom));
    const pageTo = Math.max(...g.parts.map((p) => p.pageTo));
    const seqFrom = (g.parts[0] as Body).seq;
    const seqTo = (g.parts.at(-1) as Body).seq;
    return cut(text, limit).map((piece) => ({
      doc,
      i: 0,
      pageFrom,
      pageTo,
      seqFrom,
      seqTo,
      text: piece,
      ...(context ? { embed: `${context(g)}\n\n${piece}` } : {}),
    }));
  });

/**
 * A Markdown table as one line a row: "<first cell>: <header>: <cell>; <header>: <cell>", the header
 * being the table's first row (Docling joins a header of several rows into one). Separator lines and
 * empty cells are left out; a table that is not a Markdown table is kept as it is.
 */
export const tableRows = (markdown: string): string => {
  const lines = markdown.split('\n').filter((l) => l.trim().startsWith('|'));
  const cells = (l: string) =>
    l
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
  const body = lines.filter((l) => !/^\|?[\s:|-]+\|?$/.test(l.trim()));
  if (body.length < 2) return markdown;
  const header = cells(body[0] as string);
  return body
    .slice(1)
    .map((l) => {
      const row = cells(l);
      const label = row[0] ?? '';
      const pairs = row
        .slice(1)
        .map((v, i) => (v === '' ? '' : header[i + 1] ? `${header[i + 1]}: ${v}` : v))
        .filter(Boolean);
      return label ? `${label}: ${pairs.join('; ')}` : pairs.join('; ');
    })
    .filter((l) => l.replace(/[:;\s]/g, '') !== '')
    .join('\n');
};
const tableStats = { parts: 0, chars: 0, bodyChars: 0 };

const levelOf = (p: Body) => p.level ?? 1;
const sectionBreak = (maxLevel: number) => (p: Body) => isHeading(p) && levelOf(p) <= maxLevel;

const chunkings: Record<string, Chunk[]> = {};
const add = (name: string, chunks: Omit<Chunk, 'i'>[]) => {
  const list = (chunkings[name] ??= []);
  const offset = list.filter((c) => c.doc === chunks[0]?.doc).length;
  chunks.forEach((c, k) => list.push({ ...c, i: offset + k }));
};

const versions: Record<string, number> = { 'docling-parts 3': 0, 'docling-parts 1': 0 };
let n = 0;
for (const d of sample.documents) {
  n += 1;
  const sha = d.file.sha256;
  const doclingBytes = readFileSync(join(root, 'docling', sha.slice(0, 2), sha, 'docling.json'));
  const document = readDoclingOutput(doclingBytes);
  const doc = `kudos:${d.uuid}`;

  // Pages: docling-pages 1, chunked as the kudos pipeline does (`page`, 4000).
  const pages = doclingPages(document);
  add(
    'pages',
    pages.flatMap((page, k) =>
      chunkDocument(d.uuid, [page], {
        strategy: { kind: 'page', splitMaxLength: max },
        minimumLength: 1,
        maximumLength: max,
        metadataStyle: 'pr',
      }).map((c) => ({ doc, pageFrom: k + 1, pageTo: k + 1, text: c.content_markdown })),
    ),
  );

  let units: ConversionUnit[];
  try {
    const layout = await readPdfLayout(readFileSync(join(pdfDir, `${sha}.pdf`)));
    units = doclingParts(document, { layout, runningHeaders: true }).units;
    versions['docling-parts 3'] = (versions['docling-parts 3'] ?? 0) + 1;
  } catch {
    units = doclingParts(document).units;
    versions['docling-parts 1'] = (versions['docling-parts 1'] ?? 0) + 1;
  }

  add(
    'parts-unit',
    partsUnitChunks(units, { splitMaxLength: max }).map((c) => ({
      doc,
      pageFrom: c.pageFrom,
      pageTo: c.pageTo,
      text: c.text,
    })),
  );

  const body = bodyParts(units);
  const context = (g: Group) => [d.title, ...g.path].filter(Boolean).join(' > ');
  for (const level of [1, 2, 3]) {
    const groups = pack(body, max, sectionBreak(level));
    add(`section-L${level}`, chunksOf(doc, groups, max));
    add(`section-L${level}+ctx`, chunksOf(doc, groups, max, context));
  }
  for (const size of [500, 1000]) {
    // Small chunks never cross a heading of any level.
    const groups = pack(body, size, isHeading);
    add(`small-${size}`, chunksOf(doc, groups, max));
    add(`small-${size}+ctx`, chunksOf(doc, groups, max, context));
  }
  // Tables as rows: each row one line, its cells named by their column headers.
  const rows = body.map((p) => (p.kind === 'table' ? { ...p, text: tableRows(p.text) } : p));
  tableStats.parts += body.filter((p) => p.kind === 'table').length;
  tableStats.chars += body.filter((p) => p.kind === 'table').reduce((s, p) => s + p.text.length, 0);
  tableStats.bodyChars += body.reduce((s, p) => s + p.text.length, 0);
  add('small-1000+ctx+rows', chunksOf(doc, pack(rows, 1000, isHeading), max, context));
  add('section-L3+ctx+rows', chunksOf(doc, pack(rows, max, sectionBreak(3)), max, context));
  // Round 2: the document's type, owner and year in the context line; more heading levels; a smaller limit.
  const facts = [d.type, d.owner, d.year]
    .filter((v) => v !== undefined && v !== null && v !== '')
    .join(', ');
  const meta = (g: Group) =>
    [facts ? `${d.title} (${facts})` : d.title, ...g.path].filter(Boolean).join(' > ');
  add('section-L3+meta', chunksOf(doc, pack(body, max, sectionBreak(3)), max, meta));
  add('section-L4+ctx', chunksOf(doc, pack(body, max, sectionBreak(4)), max, context));
  add('section-all+ctx', chunksOf(doc, pack(body, max, isHeading), max, context));
  add('section-L3+ctx-2000', chunksOf(doc, pack(body, 2000, sectionBreak(3)), 2000, context));
  // Longer sections: up to 7,000 characters (fits genki's 8,191-byte embedding input with the line),
  // and whole sections with no limit (the embedding then sees only their first 8,191 bytes).
  add('section-L3+ctx-7000', chunksOf(doc, pack(body, 7000, sectionBreak(3)), 7000, context));
  add(
    'section-L3+ctx-whole',
    chunksOf(doc, pack(body, Infinity, sectionBreak(3)), Infinity, context),
  );
  if (n % 20 === 0) console.log(`${n} of ${sample.documents.length}`);
}

mkdirSync(join(out, 'chunks'), { recursive: true });
for (const [name, chunks] of Object.entries(chunkings))
  writeFileSync(
    join(out, 'chunks', `${name}.jsonl`),
    chunks.map((c) => JSON.stringify(c)).join('\n') + '\n',
  );
console.log('parts versions:', versions);
console.log(
  'tables:',
  tableStats,
  `${((100 * tableStats.chars) / tableStats.bodyChars).toFixed(1)} % of body text`,
);
for (const [name, chunks] of Object.entries(chunkings)) {
  const lengths = chunks.map((c) => c.text.length).sort((a, b) => a - b);
  console.log(
    `${name}: ${chunks.length} chunks, median ${lengths[Math.floor(lengths.length / 2)]} chars`,
  );
}
