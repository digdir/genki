/**
 * The `parts-section` chunker (ADR 0055, "Chunks and reads"): a chunk starts at each heading of
 * level 1 to 3, from one file's stored conversion parts, and a section over the size limit goes on
 * in a new chunk at a part boundary, or between the rows of a table over the limit.
 */
import { codePointLength, sectionHeadingKinds } from '@genai/port-knowledge';
import type { ConversionPart, ConversionUnit } from '@genai/port-knowledge';
import type { PartsChunk } from './parts-unit.js';

/** The deepest heading level that starts a chunk; a deeper heading stays in its section's chunk. */
export const sectionChunkLevel = 3;

/** The separator the conversion's text joins its body parts with (`conversionText`). */
const joiner = '\n\n';

type Body = ConversionPart & { start: number; end: number; unit: number };

const isHeading = (part: ConversionPart) => sectionHeadingKinds.includes(part.kind);
/** A heading with no level counts as level 1. */
const opensSection = (part: ConversionPart) =>
  isHeading(part) && (part.level ?? 1) <= sectionChunkLevel;
/** A document index is laid out as a table, and is cut as one. */
const isTable = (part: ConversionPart) => part.kind === 'table' || part.kind === 'document_index';

/** A part, or a run of a table's rows: `from` and `to` index the part's text. */
interface Segment {
  part: Body;
  from: number;
  to: number;
  /** The table's header row and separator line, repeated before a run of rows after the first. */
  header?: string;
}

const whole = (part: Body): Segment => ({ part, from: 0, to: part.text.length });

const textOf = (segment: Segment) => {
  const rows = segment.part.text.slice(segment.from, segment.to);
  return segment.header ? `${segment.header}\n${rows}` : rows;
};

const lengthOf = (segments: Segment[]) =>
  segments.reduce((sum, s, i) => sum + textOf(s).length + (i > 0 ? joiner.length : 0), 0);

/** The segment's span of the conversion's text, in code points; a repeated header is outside it. */
const spanOf = (segment: Segment): [number, number] => {
  const { part, from, to } = segment;
  return [
    part.start + codePointLength(part.text.slice(0, from)),
    part.start + codePointLength(part.text.slice(0, to)),
  ];
};

/** The units a segment reaches: a part's regions, and for a run of rows the regions it overlaps. */
const unitsOf = (segment: Segment): number[] => {
  const { part } = segment;
  const all = [part.unit, ...part.regions.map((region) => region.unit)];
  if (segment.from === 0 && segment.to === part.text.length) return all;
  const [start, end] = spanOf(segment);
  const overlapping = part.regions
    .filter((r) => r.start !== null && r.end !== null && r.start < end && r.end > start)
    .map((r) => r.unit);
  return overlapping.length > 0 ? overlapping : all;
};

const chunkOf = (segments: Segment[], headingPath: string[]): PartsChunk => {
  const first = segments[0] as Segment;
  const last = segments[segments.length - 1] as Segment;
  const units = segments.flatMap(unitsOf);
  return {
    text: segments.map(textOf).join(joiner),
    seqFrom: first.part.seq,
    seqTo: last.part.seq,
    textStart: spanOf(first)[0],
    textEnd: spanOf(last)[1],
    pageFrom: Math.min(...units),
    pageTo: Math.max(...units),
    headingPath,
    contextLine: true,
  };
};

/** The body parts of one file's units, once each, in `seq` order, with the unit each starts in. */
const bodyOf = (units: readonly ConversionUnit[]): Body[] => {
  const seen = new Map<number, Body>();
  for (const unit of units)
    for (const part of unit.parts)
      if (
        part.layer === 'body' &&
        part.text !== '' &&
        part.start !== null &&
        part.end !== null &&
        !seen.has(part.seq)
      )
        seen.set(part.seq, { ...part, start: part.start, end: part.end, unit: unit.unit });
  return [...seen.values()].sort((a, b) => a.seq - b.seq);
};

/**
 * The parts packed as one: a table with a caption directly before it, or else directly after it.
 * Every other part is a block of its own.
 */
const blocksOf = (body: Body[]): Body[][] => {
  const blocks: Body[][] = [];
  for (let i = 0; i < body.length; i++) {
    const part = body[i] as Body;
    const next = body[i + 1];
    if (part.kind === 'caption' && next && isTable(next)) {
      const after = body[i + 2];
      const withAfter = after?.kind === 'caption' && !(body[i + 3] && isTable(body[i + 3] as Body));
      blocks.push(withAfter ? [part, next, after] : [part, next]);
      i += withAfter ? 2 : 1;
    } else if (
      isTable(part) &&
      next?.kind === 'caption' &&
      !(body[i + 2] && isTable(body[i + 2] as Body))
    ) {
      blocks.push([part, next]);
      i += 1;
    } else blocks.push([part]);
  }
  return blocks;
};

const separatorLine = /^[\s|:-]*-[\s|:-]*$/;

/**
 * A table block over the limit as runs of rows between rows, each at most `max` where one row
 * allows it. Each run after the first starts with the table's header row and separator line. A
 * caption before the table is in the first run, one after it in the last, and counts against its
 * limit: until the caption fits, the last run's first rows become a run of their own before it.
 * Undefined when the table has fewer than two rows to cut between.
 */
const tablePieces = (block: Body[], max: number): Segment[][] | undefined => {
  const at = block.findIndex(isTable);
  const table = block[at] as Body;
  const before = block.slice(0, at).map(whole);
  const after = block.slice(at + 1).map(whole);
  const lines: [number, number][] = [];
  let from = 0;
  for (const line of table.text.split('\n')) {
    lines.push([from, from + line.length]);
    from += line.length + 1;
  }
  const second = lines[1];
  const hasHeader = second !== undefined && separatorLine.test(table.text.slice(...second));
  const header = hasHeader ? table.text.slice(0, second[1]) : undefined;
  const rows = hasHeader ? lines.slice(2) : lines;
  if (rows.length < 2) return undefined;
  const last = rows.length - 1;
  /** Rows `first` to `to` as one run; the first run starts at the table's start, header and all. */
  const runOf = (first: number, to: number): Segment =>
    first === 0
      ? { part: table, from: 0, to: (rows[to] as [number, number])[1] }
      : {
          part: table,
          from: (rows[first] as [number, number])[0],
          to: (rows[to] as [number, number])[1],
          ...(header ? { header } : {}),
        };
  const pieces: Segment[][] = [];
  let open: Segment[] = before;
  let start = 0;
  for (let row = 1; row <= last; row++) {
    if (lengthOf([...open, runOf(start, row)]) <= max) continue;
    pieces.push([...open, runOf(start, row - 1)]);
    open = [];
    start = row;
  }
  let cut = start;
  const fits = () => lengthOf([...(cut === start ? open : []), runOf(cut, last), ...after]) <= max;
  while (after.length > 0 && cut < last && !fits()) cut++;
  if (cut > start) {
    pieces.push([...open, runOf(start, cut - 1)]);
    open = [];
  }
  pieces.push([...open, runOf(cut, last), ...after]);
  return pieces;
};

/**
 * One file's chunks by section, from the body parts of its units in `seq` order (ADR 0055):
 *
 * - A chunk starts at each `section_header` or `title` part of level 1 to 3 (no level counts as 1),
 *   unless the open chunk holds only headings: a heading with nothing after it yet stays with what
 *   follows, unless what follows does not fit with it, as in the chunking research's build: then the
 *   heading is a chunk alone. Parts before the first heading are a chunk of their own.
 * - A section over `splitMaxLength` goes on in a new chunk at a part boundary. Every piece carries
 *   the section's heading path, its own heading included, and the pages of its own parts.
 * - A caption directly before or after a table stays with it. A table over the limit is cut
 *   between rows, and each piece after the first repeats its header row and separator line, which
 *   lie outside the piece's span; a caption after it counts against the last piece's limit. Any
 *   other part over the limit is a chunk of its own.
 *
 * A chunk's text is its span of the conversion's text, apart from a repeated table header. Each
 * chunk asks for the context line, the document title and its heading path, which is embedded and
 * searched with it but not part of its text.
 */
export const partsSectionChunks = (
  units: readonly ConversionUnit[],
  options: { splitMaxLength: number },
): PartsChunk[] => {
  const max = options.splitMaxLength;
  const chunks: PartsChunk[] = [];
  let section: string[] = [];
  let open: Segment[] = [];
  let openPath: string[] = [];
  const close = () => {
    if (open.length > 0) chunks.push(chunkOf(open, openPath));
    open = [];
  };
  for (const block of blocksOf(bodyOf(units))) {
    const first = block[0] as Body;
    if (opensSection(first)) {
      if (!open.every((s) => isHeading(s.part))) close();
      section = [...first.headingPath, first.text];
      // The last opening heading of a run of headings names the chunk's section.
      openPath = section;
    }
    const segments = block.map(whole);
    const length = lengthOf(segments);
    if (open.length > 0 && lengthOf([...open, ...segments]) > max) close();
    if (open.length === 0) openPath = section;
    if (length <= max) {
      open.push(...segments);
      continue;
    }
    const pieces = block.some(isTable) ? tablePieces(block, max) : undefined;
    for (const piece of pieces ?? [segments]) chunks.push(chunkOf(piece, section));
  }
  close();
  return chunks;
};
