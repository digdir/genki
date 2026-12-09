/** Parts from markdown text, derivation `markdown-parts` 1 (ADR 0055, "Formats", #1524). */
import type { ConversionPart, ConversionUnit, PartKind } from '@genai/port-knowledge';
import { codePointLength } from '@genai/port-knowledge';

interface Block {
  kind: PartKind;
  level: number | null;
  text: string;
  /** The block's first line, from 1. */
  line: number;
}

/** Leading spaces of a line, counted up to 4: markdown allows at most 3 before a block marker. */
const indentOf = (line: string) => {
  let n = 0;
  while (n < 4 && line[n] === ' ') n += 1;
  return n;
};

/** A run of `char` from `at`, and its length. */
const runOf = (line: string, at: number, char: string) => {
  let end = at;
  while (line[end] === char) end += 1;
  return end - at;
};

const isBlank = (line: string) => line.trim() === '';

/** An ATX heading's level and text, or undefined: 1 to 6 `#`, then a space or the end of the line. */
const atxOf = (line: string): { level: number; text: string } | undefined => {
  const at = indentOf(line);
  if (at > 3 || line[at] !== '#') return undefined;
  const level = runOf(line, at, '#');
  const after = line[at + level];
  if (level > 6 || (after !== undefined && after !== ' ' && after !== '\t')) return undefined;
  let text = line.slice(at + level).trim();
  // A closing run of `#` goes when a space comes before it, or when it is all the text.
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end -= 1;
  if (end === 0 || text[end - 1] === ' ' || text[end - 1] === '\t')
    text = text.slice(0, end).trim();
  return { level, text };
};

/** A setext underline's level: `=` gives 1, `-` gives 2; anything else after its run is no underline. */
const underlineOf = (line: string): number | undefined => {
  const at = indentOf(line);
  const char = line[at];
  if (at > 3 || (char !== '=' && char !== '-')) return undefined;
  const run = runOf(line, at, char);
  return line.slice(at + run).trim() === '' ? (char === '=' ? 1 : 2) : undefined;
};

/** A fence's char and length when the line opens one: 3 or more backticks or tildes. */
const fenceOf = (line: string): { char: string; length: number } | undefined => {
  const at = indentOf(line);
  const char = line[at];
  if (at > 3 || (char !== '`' && char !== '~')) return undefined;
  const length = runOf(line, at, char);
  if (length < 3) return undefined;
  // A backtick fence's info string may hold no backtick.
  if (char === '`' && line.indexOf('`', at + length) !== -1) return undefined;
  return { char, length };
};

/** Whether the line closes a fence: at least as long a run of its char, and nothing after it. */
const closes = (line: string, fence: { char: string; length: number }) => {
  const at = indentOf(line);
  if (at > 3) return false;
  const run = runOf(line, at, fence.char);
  return run >= fence.length && line.slice(at + run).trim() === '';
};

/** A list item's first line: `-`, `*` or `+`, or 1 to 9 digits and `.` or `)`, then a space or the end. */
const isListItem = (line: string) => /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(line);

/** A list item that may end an open paragraph, as CommonMark says: a bullet with text, or an item numbered 1. */
const interrupts = (line: string) => /^ {0,3}(?:[-*+]|0{0,8}1[.)])[ \t]+\S/.test(line);

const isThematicBreak = (line: string) => /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line);

/**
 * The lines YAML front matter takes at the start of a text: from a `---` line, followed at once by a
 * `key:` line, to the next `---` or `...`. A `---` with anything else under it is a rule.
 */
const frontMatterOf = (lines: string[]) => {
  if (lines[0]?.replace(/^\uFEFF/, '').trimEnd() !== '---') return 0;
  if (!/^[\w-]+\s*:/.test(lines[1] ?? '')) return 0;
  const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
  return end === -1 ? 0 : end + 1;
};

/** The text's blocks in reading order: headings, fenced code and paragraphs, each with its first line. */
const blocksOf = (text: string): Block[] => {
  const lines = text.split(/\r\n|\r|\n/);
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let paragraphLine = 0;
  /** Whether the open paragraph is a list: a list item ends a paragraph, and a list has no underline. */
  let list = false;
  const skip = frontMatterOf(lines);
  let fence: { char: string; length: number; lines: string[]; line: number } | undefined;
  const flush = () => {
    if (paragraph.length > 0)
      blocks.push({ kind: 'text', level: null, text: paragraph.join('\n'), line: paragraphLine });
    paragraph = [];
    list = false;
  };
  for (const [index, line] of lines.entries()) {
    if (index < skip) continue;
    if (fence) {
      fence.lines.push(line);
      if (closes(line, fence)) {
        blocks.push({ kind: 'code', level: null, text: fence.lines.join('\n'), line: fence.line });
        fence = undefined;
      }
      continue;
    }
    const opened = fenceOf(line);
    if (opened) {
      flush();
      fence = { ...opened, lines: [line], line: index + 1 };
      continue;
    }
    if (isBlank(line)) {
      flush();
      continue;
    }
    const atx = atxOf(line);
    if (atx) {
      flush();
      blocks.push({ kind: 'section_header', level: atx.level, text: atx.text, line: index + 1 });
      continue;
    }
    // A thematic break (`---`, `***`, `___`) is no text, unless it underlines a paragraph's heading.
    if (isThematicBreak(line) && (paragraph.length === 0 || list || !underlineOf(line))) {
      flush();
      continue;
    }
    if (isListItem(line) && !list && (paragraph.length === 0 || interrupts(line))) {
      flush();
      list = true;
    }
    const underline = paragraph.length > 0 && !list ? underlineOf(line) : undefined;
    if (underline !== undefined) {
      blocks.push({
        kind: 'section_header',
        level: underline,
        text: paragraph.map((l) => l.trim()).join(' '),
        line: paragraphLine,
      });
      paragraph = [];
      continue;
    }
    if (paragraph.length === 0) paragraphLine = index + 1;
    paragraph.push(line);
  }
  // A fence left open runs to the end of the text, as markdown reads it.
  if (fence)
    blocks.push({ kind: 'code', level: null, text: fence.lines.join('\n'), line: fence.line });
  flush();
  return blocks.filter((block) => block.text.trim() !== '');
};

/** A line's slices of at most `max` UTF-16 code units, never splitting a code point. */
const slicesOf = (line: string, max: number): string[] => {
  const slices: string[] = [];
  let slice = '';
  for (const char of line) {
    if (slice.length + char.length > max) {
      slices.push(slice);
      slice = '';
    }
    slice += char;
  }
  return [...slices, slice];
};

/**
 * A block over `max` as blocks of whole lines, each at most `max` long, so no part is longer than a
 * chunk may be; a line over `max` is cut into slices. Each keeps the line it starts on.
 */
const piecesOf = (block: Block, max: number): Block[] => {
  if (block.text.length <= max) return [block];
  const pieces: Block[] = [];
  let open: string[] = [];
  let openLine = block.line;
  const close = () => {
    if (open.length > 0) pieces.push({ ...block, text: open.join('\n'), line: openLine });
    open = [];
  };
  for (const [offset, line] of block.text.split('\n').entries()) {
    for (const slice of slicesOf(line, max)) {
      if (open.length > 0 && open.join('\n').length + 1 + slice.length > max) close();
      if (open.length === 0) openLine = block.line + offset;
      open.push(slice);
    }
  }
  close();
  return pieces;
};

/**
 * One `section` unit: a part per ATX or setext heading, paragraph or fenced code block. With
 * `maxPartLength`, a paragraph or code block over it is cut into parts at line boundaries (#1524).
 */
export const markdownParts = (
  text: string,
  options: { maxPartLength?: number } = {},
): ConversionUnit[] => {
  const max = options.maxPartLength;
  const blocks = blocksOf(text).flatMap((block) =>
    max === undefined || block.kind === 'section_header' ? [block] : piecesOf(block, max),
  );
  if (blocks.length === 0) return [];
  const path: { level: number; text: string }[] = [];
  const parts: ConversionPart[] = [];
  let length = 0;
  for (const [seq, block] of blocks.entries()) {
    const heading = block.kind === 'section_header';
    if (heading)
      while (path.length > 0 && (path[path.length - 1]?.level ?? 0) >= (block.level ?? 1))
        path.pop();
    const start = length > 0 ? length + 2 : 0;
    const end = start + codePointLength(block.text);
    length = end;
    parts.push({
      seq,
      kind: block.kind,
      layer: 'body',
      level: block.level,
      headingPath: path.map((h) => h.text),
      text: block.text,
      start,
      end,
      regions: [{ unit: 1, start, end }],
      native: `line:${block.line}`,
    });
    if (heading) path.push({ level: block.level ?? 1, text: block.text });
  }
  const label = parts.find((p) => p.kind === 'section_header')?.text ?? null;
  return [
    {
      unit: 1,
      kind: 'section',
      label,
      width: null,
      height: null,
      textStart: 0,
      textEnd: length,
      unitTo: 1,
      seqFrom: 0,
      seqTo: parts.length - 1,
      parts,
    },
  ];
};
