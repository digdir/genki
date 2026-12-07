/**
 * What the parts of formats that flow share (ADR 0055, "Units and places"): a web page's
 * (`html-parts`, issue 1306) and a Word file's (`docx-parts`, issue 1277). Both have no fixed
 * pages, so a unit is a section, and both build a table's part from its cells.
 */
import {
  codePointLength,
  type ConversionPart,
  type ConversionUnit,
  type PartKind,
  type PartLayer,
  type PartLocator,
} from '@genai/port-knowledge';

/** A unit, a section, is split past this many characters, as `parts-section`'s limit (issue 1275). */
export const flowSectionSize = 4000;

/** The most slots a table's grid may have; a larger table is read as text. */
export const maxTableSlots = 100_000;

export const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A table's cell as its format gives it: a header cell or not, its spans and its lines of text. */
export interface FlowCell {
  header: boolean;
  colspan: number;
  rowspan: number;
  lines: string[];
}

/**
 * A table's part from its rows of cells: its text a Markdown table, the first row the header and a
 * merged cell's text in its first slot, and its `html` with only `table`, `tr`, `th` and `td` and
 * their `colspan` and `rowspan`, every text escaped. Undefined for a table of one cell or none, of
 * empty cells only, or of more than `maxTableSlots` slots: its cells are then read as text.
 */
export const tableOfCells = (cells: FlowCell[][]): { text: string; html: string } | undefined => {
  const rows = cells.filter((row) => row.length > 0);
  if (rows.reduce((n, row) => n + row.length, 0) < 2) return undefined;
  if (rows.every((row) => row.every((cell) => cell.lines.length === 0))) return undefined;
  const grid: (string | undefined)[][] = rows.map(() => []);
  let slots = 0;
  for (const [r, row] of rows.entries()) {
    let col = 0;
    for (const cell of row) {
      while (grid[r]?.[col] !== undefined) col += 1;
      slots += cell.colspan * cell.rowspan;
      if (slots > maxTableSlots) return undefined;
      const text = cell.lines
        .map((l) => l.replace(/\\/g, '\\\\').replace(/\|/g, '\\|'))
        .join('<br>');
      for (const [dr, slotRow] of grid.slice(r, r + cell.rowspan).entries())
        for (let dc = 0; dc < cell.colspan; dc += 1)
          slotRow[col + dc] = dr === 0 && dc === 0 ? text : '';
      col += cell.colspan;
    }
  }
  const width = grid.reduce((most, row) => Math.max(most, row.length), 0);
  if (width * grid.length > maxTableSlots) return undefined;
  const line = (row: (string | undefined)[]) =>
    `| ${Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ')} |`;
  const [header = [], ...body] = grid;
  const text = [line(header), line(Array<string>(width).fill('---')), ...body.map(line)].join('\n');
  const html = `<table>${rows
    .map(
      (row) =>
        `<tr>${row
          .map((cell) => {
            const tag = cell.header ? 'th' : 'td';
            const spans = `${cell.colspan > 1 ? ` colspan="${cell.colspan}"` : ''}${
              cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : ''
            }`;
            return `<${tag}${spans}>${escapeHtml(cell.lines.join(' '))}</${tag}>`;
          })
          .join('')}</tr>`,
    )
    .join('')}</table>`;
  return { text, html };
};

/** A part as a format's walk finds it, in reading order, before its offsets, unit and heading path. */
export interface FlowPart {
  kind: PartKind;
  level: number | null;
  layer: Extract<PartLayer, 'body' | 'furniture'>;
  text: string;
  html?: string;
  /** Where the part came from in the source. */
  native: string;
  locator?: PartLocator;
}

const isHeading = (part: FlowPart) => part.kind === 'section_header' || part.kind === 'title';

/**
 * A flowing file's parts as ADR 0055 stores them. A unit is a section: it starts at each body
 * heading of the shallowest level the file uses more than once, or of a shallower one, and a new
 * unit of the same section starts at a part boundary once its text would pass `size` characters. A
 * unit's label is its section's heading. A heading with no level, a title, counts as level 1 for its
 * heading path and opens a section only when no level is used more than once. Offsets count code
 * points over NFC text; furniture has none.
 */
export const sectionUnits = (found: readonly FlowPart[], size: number): ConversionUnit[] => {
  const counts = new Map<number, number>();
  for (const part of found)
    if (part.layer === 'body' && isHeading(part) && part.level !== null)
      counts.set(part.level, (counts.get(part.level) ?? 0) + 1);
  const repeated = [...counts].filter(([, n]) => n > 1).map(([level]) => level);
  const sectionLevel = repeated.length > 0 ? Math.min(...repeated) : 0;

  const units: ConversionUnit[] = [];
  const open = (label: string | null) => {
    units.push({
      unit: units.length + 1,
      kind: 'section',
      label,
      width: null,
      height: null,
      textStart: null,
      textEnd: null,
      unitTo: units.length + 1,
      seqFrom: 0,
      seqTo: -1,
      parts: [],
    });
    return units[units.length - 1] as ConversionUnit;
  };
  let unit = open(null);
  // Whether the open unit holds a body part yet.
  let hasBody = false;
  let unitLength = 0;
  let length = 0;
  const path: { level: number; text: string }[] = [];
  for (const [seq, part] of found.entries()) {
    const body = part.layer === 'body';
    const partLength = codePointLength(part.text);
    const startsSection = body && isHeading(part) && (part.level ?? 1) <= sectionLevel;
    if (startsSection) {
      if (hasBody) {
        unit = open(part.text);
        hasBody = false;
      } else unit.label = part.text;
      unitLength = 0;
    } else if (body && hasBody && unitLength + 2 + partLength > size) {
      unit = open(unit.label);
      hasBody = false;
      unitLength = 0;
    }
    if (body) hasBody = true;
    if (body && isHeading(part)) {
      while (
        path.length > 0 &&
        (path[path.length - 1] as { level: number }).level >= (part.level ?? 1)
      )
        path.pop();
    }
    const headingPath = path.map((h) => h.text);
    if (body && isHeading(part)) path.push({ level: part.level ?? 1, text: part.text });
    let start: number | null = null;
    let end: number | null = null;
    if (body) {
      start = length > 0 ? length + 2 : 0;
      end = start + partLength;
      length = end;
      unitLength += (unitLength > 0 ? 2 : 0) + partLength;
      unit.textStart ??= start;
      unit.textEnd = end;
    }
    const made: ConversionPart = {
      seq,
      kind: part.kind,
      layer: part.layer,
      level: part.level,
      headingPath,
      text: part.text,
      ...(part.html !== undefined ? { html: part.html } : {}),
      start,
      end,
      regions: [
        { unit: unit.unit, start, end, ...(part.locator ? { locator: part.locator } : {}) },
      ],
      native: part.native,
    };
    if (unit.parts.length === 0) unit.seqFrom = seq;
    unit.seqTo = seq;
    unit.parts.push(made);
  }
  // A unit that holds no parts, a file with nothing in it, is not kept, unless it is the only one.
  return units.length === 1 && units[0]?.parts.length === 0 ? [] : units;
};
