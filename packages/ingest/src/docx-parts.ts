/**
 * Parts from a Word file, derivation `docx-parts` 1 (ADR 0055, "Formats", issue 1277).
 *
 * A walk over Word's own XML, not mammoth's HTML: `word/document.xml` in reading order, with
 * `styles.xml` for what a paragraph is, `footnotes.xml` and `endnotes.xml` for the notes at their
 * anchors, and the `header*.xml` and `footer*.xml` parts as furniture. A heading's level is its
 * outline level, the paragraph's own or its style's through `basedOn`, as Word's navigation pane
 * reads it, level 9 being body text; a style named `heading N` with no outline level is level N, and
 * `Title` is the title. Captions and the table of contents are known by their style names, which
 * Word keeps in English whatever the file's language (`caption`, `toc 1`), and by the names
 * Norwegian government templates give captions (`tabell-tittel`, `figur-tittel`, `Kilde`).
 *
 * Only what Word shows is read: a tracked insertion is kept and a deletion dropped, a tracked move
 * keeps its new place, a field keeps its shown result and never its code, and a text box is read at
 * its anchor. Comments, authors and dates are never read. Images get no part.
 */
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { nfc, type ConversionUnit, type PartKind } from '@genai/port-knowledge';
import {
  flowSectionSize,
  oneLine,
  sectionUnits,
  tableOfCells,
  type FlowCell,
  type FlowPart,
} from './flow-parts.js';

/** A Word file's parts were refused: one too large unzipped, or one the walk cannot read. */
export class DocxRefused extends Error {
  override readonly name = 'DocxRefused';
  constructor(readonly reason: 'too_large' | 'conversion_failed') {
    super(`the Word file's parts were refused: ${reason}`);
  }
}

/** Thrown for a zip with no `word/document.xml`, such as a spreadsheet: it is no Word file. */
export class NotDocx extends Error {
  override readonly name = 'NotDocx';
  constructor() {
    super('the zip is no Word file');
  }
}

/** The most bytes a Word file may have for its parts, as fetched. */
export const docxPartsMaxBytes = 20 * 1024 * 1024;

/**
 * The most bytes of XML read from one Word file, every part it reads together, unzipped: a guard
 * against a zip bomb, since the parsed XML takes about 45 times its size in memory and the worker's
 * heap is 3 GB. The largest file checked, a NOU, has 21.8 MB of it, 21.4 MB in `document.xml` (issue 1277).
 */
export const docxPartsMaxXmlBytes = 32 * 1024 * 1024;

/** The most XML elements one Word file's parts may hold, counted before any is parsed. The NOU has 0.73 million. */
export const docxPartsMaxElements = 1_500_000;

/** The deepest a part's XML may nest: the walk below is recursive. */
const maxDepth = 512;

/** How far a style's `basedOn` chain is followed. */
const maxBasedOn = 20;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

const captionStyle = /caption|bildetekst|tabell-?tit|figur-?tit|figurtekst|tabelltekst|^kilde$/i;
const tocStyle = /^toc [1-9]$/i;
const headingStyle = /^heading ([1-9])$/i;

const isElement = (node: Node | null): node is Element => node?.nodeType === 1;

const children = (node: Node): Element[] => {
  const found: Element[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling)
    if (isElement(child)) found.push(child);
  return found;
};

const isW = (element: Element, name: string) =>
  element.namespaceURI === W && element.localName === name;

const childW = (element: Element | undefined, name: string) =>
  element ? children(element).find((c) => isW(c, name)) : undefined;

/** A `w:` attribute, or null when the element has none: xmldom gives '' for a missing one. */
const attrOf = (element: Element | undefined, name: string) =>
  !element
    ? null
    : element.hasAttributeNS(W, name)
      ? element.getAttributeNS(W, name)
      : element.hasAttribute(`w:${name}`)
        ? element.getAttribute(`w:${name}`)
        : null;

const valOf = (element: Element | undefined) => attrOf(element, 'val');

interface EntryStream {
  on(event: 'data', listener: (piece: Uint8Array) => void): EntryStream;
  on(event: 'error' | 'end', listener: () => void): EntryStream;
  pause(): EntryStream;
  resume(): EntryStream;
}

/** Reads a zip entry's bytes as text, refusing it past `maxBytes` once that many are unzipped. */
const entryText = (zip: JSZip, name: string, maxBytes: number) => {
  const entry = zip.file(name);
  if (!entry) return Promise.resolve(undefined);
  return new Promise<string>((resolve, reject) => {
    const pieces: Uint8Array[] = [];
    let total = 0;
    // jszip's own stream of the entry's unzipped bytes, which its types leave out.
    const stream = (
      entry as unknown as { internalStream(type: 'uint8array'): EntryStream }
    ).internalStream('uint8array');
    stream
      .on('data', (piece: Uint8Array) => {
        total += piece.byteLength;
        if (total > maxBytes) {
          stream.pause();
          reject(new DocxRefused('too_large'));
          return;
        }
        pieces.push(piece);
      })
      .on('error', () => reject(new DocxRefused('conversion_failed')))
      .on('end', () => resolve(Buffer.concat(pieces).toString('utf8')))
      .resume();
  });
};

/** Parses one XML part, refusing one that is not XML or nests past `maxDepth`. */
const parseXml = (xml: string): Element => {
  let failed = false;
  const document = new DOMParser({
    errorHandler: {
      warning: () => undefined,
      error: () => undefined,
      fatalError: () => {
        failed = true;
      },
    },
  }).parseFromString(xml, 'application/xml');
  const root = document?.documentElement;
  if (failed || !root) throw new DocxRefused('conversion_failed');
  const stack: [Element, number][] = [[root, 0]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [element, depth] = next;
    if (depth > maxDepth) throw new DocxRefused('conversion_failed');
    for (const child of children(element)) stack.push([child, depth + 1]);
  }
  return root;
};

interface Style {
  name: string;
  basedOn: string | null;
  outline: number | null;
  numbered: boolean | null;
}

const stylesOf = (root: Element | undefined) => {
  const styles = new Map<string, Style>();
  for (const element of root ? children(root) : []) {
    if (!isW(element, 'style')) continue;
    const id = attrOf(element, 'styleId');
    if (!id) continue;
    const pPr = childW(element, 'pPr');
    const outline = valOf(childW(pPr, 'outlineLvl'));
    const numId = valOf(childW(childW(pPr, 'numPr'), 'numId'));
    styles.set(id, {
      name: valOf(childW(element, 'name')) ?? id,
      basedOn: valOf(childW(element, 'basedOn')),
      outline: outline === null ? null : Number.parseInt(outline, 10),
      numbered: numId === null ? null : numId !== '0',
    });
  }
  return styles;
};

/** A style and the styles it is based on, nearest first. */
const chainOf = (styles: Map<string, Style>, id: string | null) => {
  const chain: Style[] = [];
  const seen = new Set<string>();
  for (let at = id; at && !seen.has(at) && chain.length <= maxBasedOn;) {
    seen.add(at);
    const style = styles.get(at);
    if (!style) break;
    chain.push(style);
    at = style.basedOn;
  }
  return chain;
};

/** What a paragraph is, from its own properties and its style's. */
const paragraphKind = (
  styles: Map<string, Style>,
  pPr: Element | undefined,
): { kind: PartKind; level: number | null; furniture: boolean } => {
  const chain = chainOf(styles, valOf(childW(pPr, 'pStyle')));
  const names = chain.map((style) => style.name.toLowerCase());
  if (names.some((name) => tocStyle.test(name)))
    return { kind: 'text', level: null, furniture: true };
  const own = valOf(childW(pPr, 'outlineLvl'));
  const outline =
    own !== null
      ? Number.parseInt(own, 10)
      : (chain.find((style) => style.outline !== null)?.outline ?? null);
  const named = names.find((name) => headingStyle.test(name) || name === 'title');
  if (outline === null && named === 'title')
    return { kind: 'title', level: null, furniture: false };
  if (outline !== null && Number.isInteger(outline)) {
    if (outline >= 0 && outline < 9)
      return { kind: 'section_header', level: outline + 1, furniture: false };
  } else if (named && named !== 'title')
    return {
      kind: 'section_header',
      level: Number(headingStyle.exec(named)?.[1]),
      furniture: false,
    };
  if (names.some((name) => captionStyle.test(name)))
    return { kind: 'caption', level: null, furniture: false };
  const ownNumber = valOf(childW(childW(pPr, 'numPr'), 'numId'));
  const numbered =
    ownNumber !== null
      ? ownNumber !== '0'
      : (chain.find((style) => style.numbered !== null)?.numbered ?? false);
  return { kind: numbered ? 'list_item' : 'text', level: null, furniture: false };
};

/** What a paragraph's runs give: its text, the notes anchored in it, and its text boxes. */
interface Read {
  text: string;
  notes: { kind: 'footnote' | 'endnote'; id: string }[];
  boxes: Element[];
}

/** Elements whose content Word never shows, or that this derivation never reads. */
const skipped = new Set([
  'del',
  'moveFrom',
  'delText',
  'delInstrText',
  'instrText',
  'pPr',
  'rPr',
  'sdtPr',
  'sdtEndPr',
  'tcPr',
  'tblPr',
  'trPr',
  'tblGrid',
  'sectPr',
  'commentReference',
  'annotationRef',
  'footnoteRef',
  'endnoteRef',
  'separator',
  'continuationSeparator',
  'rt',
]);

interface Walk {
  styles: Map<string, Style>;
  notes: Map<string, Element>;
  /** The fields open across runs and paragraphs: true while a field's code is read, false in its result. */
  fields: boolean[];
  found: FlowPart[];
  /** Body paragraphs and tables in document order, for each part's `native`. */
  index: number;
}

/** Reads a paragraph's inline content in document order. */
const readRuns = (walk: Walk, node: Element, read: Read) => {
  for (const child of children(node)) {
    if (child.namespaceURI === MC) {
      // Word shows mc:Choice; mc:Fallback repeats it for older readers.
      if (child.localName === 'AlternateContent') {
        const choice = children(child).find(
          (c) => c.namespaceURI === MC && c.localName === 'Choice',
        );
        if (choice) readRuns(walk, choice, read);
      }
      continue;
    }
    if (child.namespaceURI !== W) {
      // A drawing's or a shape's text boxes are read at the anchor; anything else is not text.
      collectBoxes(child, read.boxes);
      continue;
    }
    const name = child.localName;
    if (skipped.has(name)) continue;
    if (name === 'fldChar') {
      const type = attrOf(child, 'fldCharType');
      if (type === 'begin') walk.fields.push(true);
      else if (type === 'separate' && walk.fields.length > 0)
        walk.fields[walk.fields.length - 1] = false;
      else if (type === 'end') walk.fields.pop();
      continue;
    }
    if (name === 't') {
      if (!walk.fields.includes(true)) read.text += child.textContent ?? '';
      continue;
    }
    if (name === 'tab' || name === 'ptab') read.text += ' ';
    else if (name === 'br' || name === 'cr') {
      const type = attrOf(child, 'type');
      read.text += type === 'page' || type === 'column' ? ' ' : '\n';
    } else if (name === 'noBreakHyphen') read.text += '-';
    else if (name === 'footnoteReference' || name === 'endnoteReference') {
      const id = attrOf(child, 'id');
      if (id) read.notes.push({ kind: name === 'footnoteReference' ? 'footnote' : 'endnote', id });
    } else if (name === 'drawing' || name === 'pict' || name === 'object')
      collectBoxes(child, read.boxes);
    else readRuns(walk, child, read);
  }
};

/**
 * Reads a paragraph's runs. A field still reading its code at the paragraph's end is read as its
 * result from there: Word keeps a field's code in one paragraph, so a code with no `separate` or
 * `end` would otherwise hide the rest of the file. The field stays open, so its `end` still closes it.
 */
const readParagraph = (walk: Walk, paragraph: Element, read: Read) => {
  readRuns(walk, paragraph, read);
  walk.fields = walk.fields.map(() => false);
};

/** The `w:txbxContent` elements under a drawing or a shape, outermost only. */
const collectBoxes = (node: Element, boxes: Element[]) => {
  for (const child of children(node)) {
    if (child.namespaceURI === MC && child.localName === 'Fallback') continue;
    if (isW(child, 'txbxContent')) boxes.push(child);
    else collectBoxes(child, boxes);
  }
};

const textOf = (raw: string) =>
  nfc(
    raw
      .split('\n')
      .map(oneLine)
      .filter((line) => line !== '')
      .join('\n'),
  );

/** A paragraph's text alone, for a table cell or a note, with its boxes and notes left out. */
const paragraphText = (walk: Walk, paragraph: Element) => {
  const read: Read = { text: '', notes: [], boxes: [] };
  readParagraph(walk, paragraph, read);
  return textOf(read.text);
};

/** Every paragraph under a container, in document order, also inside tables and content controls. */
const paragraphsIn = (node: Element): Element[] =>
  children(node).flatMap((child) =>
    isW(child, 'p')
      ? [child]
      : child.namespaceURI === W && !skipped.has(child.localName)
        ? paragraphsIn(child)
        : [],
  );

const noteText = (walk: Walk, note: Element) =>
  paragraphsIn(note)
    .map((p) => paragraphText(walk, p))
    .filter((t) => t !== '')
    .join('\n');

/** A cell's paragraph as lines of the cell: its text, then its text boxes' paragraphs. */
const cellLines = (walk: Walk, paragraph: Element): string[] => {
  const read: Read = { text: '', notes: [], boxes: [] };
  readParagraph(walk, paragraph, read);
  const text = oneLine(textOf(read.text));
  const own =
    text === ''
      ? []
      : paragraphKind(walk.styles, childW(paragraph, 'pPr')).kind === 'list_item'
        ? [`- ${text}`]
        : [text];
  return [
    ...own,
    ...read.boxes.flatMap((box) => paragraphsIn(box).flatMap((p) => cellLines(walk, p))),
  ];
};

/** Rows of a table, through content controls and custom XML around them. */
const rowsOf = (node: Element): Element[] =>
  children(node).flatMap((child) =>
    isW(child, 'tr')
      ? [child]
      : isW(child, 'sdt') || isW(child, 'customXml')
        ? rowsOf(childW(child, 'sdtContent') ?? child)
        : [],
  );

const cellsOf = (node: Element): Element[] =>
  children(node).flatMap((child) =>
    isW(child, 'tc')
      ? [child]
      : isW(child, 'sdt') || isW(child, 'customXml')
        ? cellsOf(childW(child, 'sdtContent') ?? child)
        : [],
  );

const hasDescendant = (node: Element, match: (e: Element) => boolean): boolean =>
  children(node).some((child) => match(child) || hasDescendant(child, match));

/**
 * A table's cells with their spans: `gridSpan` as colspan, and a `vMerge` that goes on from the
 * cell above as that cell's rowspan. Undefined for a table with a table inside it, or with a heading
 * in a cell: it is read as paragraphs then.
 */
const tableCells = (walk: Walk, table: Element): FlowCell[][] | undefined => {
  if (hasDescendant(table, (e) => isW(e, 'tbl'))) return undefined;
  const rows = rowsOf(table);
  const grid: FlowCell[][] = [];
  // The cell that starts a vertical merge, by its first column.
  const merging = new Map<number, FlowCell>();
  for (const row of rows) {
    const header = childW(childW(row, 'trPr'), 'tblHeader') !== undefined;
    const cells: FlowCell[] = [];
    let column = Number.parseInt(valOf(childW(childW(row, 'trPr'), 'gridBefore')) ?? '0', 10) || 0;
    for (const tc of cellsOf(row)) {
      const tcPr = childW(tc, 'tcPr');
      const colspan = Math.min(
        Math.max(Number.parseInt(valOf(childW(tcPr, 'gridSpan')) ?? '1', 10) || 1, 1),
        1000,
      );
      const vMerge = childW(tcPr, 'vMerge');
      const merge = vMerge === undefined ? undefined : (valOf(vMerge) ?? 'continue');
      const paragraphs = paragraphsIn(tc);
      if (
        paragraphs.some(
          (p) => paragraphKind(walk.styles, childW(p, 'pPr')).kind === 'section_header',
        )
      )
        return undefined;
      if (merge === 'continue' && merging.has(column)) {
        (merging.get(column) as FlowCell).rowspan += 1;
      } else {
        const cell: FlowCell = {
          header,
          colspan,
          rowspan: 1,
          lines: paragraphs.flatMap((p) => cellLines(walk, p)),
        };
        cells.push(cell);
        if (merge === 'restart') merging.set(column, cell);
        else merging.delete(column);
      }
      column += colspan;
    }
    grid.push(cells);
  }
  return grid;
};

/** Adds a paragraph's part, then the notes anchored in it and its text boxes' paragraphs. */
const addParagraph = (walk: Walk, paragraph: Element, furniture: boolean) => {
  const native = `p${walk.index++}`;
  const read: Read = { text: '', notes: [], boxes: [] };
  readParagraph(walk, paragraph, read);
  const text = textOf(read.text);
  const what = paragraphKind(walk.styles, childW(paragraph, 'pPr'));
  if (text !== '')
    walk.found.push({
      kind: what.kind,
      level: what.level,
      layer: furniture || what.furniture ? 'furniture' : 'body',
      text,
      native,
    });
  addNotes(walk, read.notes, furniture);
  for (const box of read.boxes) addBlocks(walk, box, furniture);
};

const addNotes = (walk: Walk, notes: Read['notes'], furniture: boolean) => {
  for (const note of notes) {
    const element = walk.notes.get(`${note.kind}:${note.id}`);
    const text = element ? noteText(walk, element) : '';
    if (text !== '')
      walk.found.push({
        kind: 'footnote',
        level: null,
        layer: furniture ? 'furniture' : 'body',
        text,
        native: `${note.kind}${note.id}`,
      });
  }
};

const addTable = (walk: Walk, table: Element, furniture: boolean) => {
  const cells = tableCells(walk, table);
  const part = cells && tableOfCells(cells);
  if (!part) {
    addBlocks(walk, table, furniture);
    return;
  }
  walk.found.push({
    kind: 'table',
    level: null,
    layer: furniture ? 'furniture' : 'body',
    text: nfc(part.text),
    html: nfc(part.html),
    native: `tbl${walk.index++}`,
  });
  // The notes anchored in the table's cells come after it.
  const notes: Read['notes'] = [];
  for (const p of paragraphsIn(table)) {
    const read: Read = { text: '', notes: [], boxes: [] };
    readParagraph(walk, p, read);
    notes.push(...read.notes);
  }
  addNotes(walk, notes, furniture);
};

/** Reads a container's block content: paragraphs, tables, and the controls and boxes around them. */
const addBlocks = (walk: Walk, container: Element, furniture: boolean) => {
  for (const child of children(container)) {
    if (child.namespaceURI === MC) {
      if (child.localName === 'AlternateContent') {
        const choice = children(child).find(
          (c) => c.namespaceURI === MC && c.localName === 'Choice',
        );
        if (choice) addBlocks(walk, choice, furniture);
      }
      continue;
    }
    if (child.namespaceURI !== W || skipped.has(child.localName)) continue;
    if (child.localName === 'p') addParagraph(walk, child, furniture);
    else if (child.localName === 'tbl') addTable(walk, child, furniture);
    else if (child.localName === 'tr' || child.localName === 'tc')
      addBlocks(walk, child, furniture);
    else addBlocks(walk, child, furniture);
  }
};

const notesOf = (root: Element | undefined, kind: 'footnote' | 'endnote') => {
  const notes = new Map<string, Element>();
  for (const note of root ? children(root) : []) {
    if (!isW(note, kind)) continue;
    const type = attrOf(note, 'type');
    const id = attrOf(note, 'id');
    if (id && (!type || type === 'normal')) notes.set(`${kind}:${id}`, note);
  }
  return notes;
};

/** Header and footer parts by their number, so `header2.xml` comes after `header1.xml`. */
const furnitureNames = (zip: JSZip, kind: 'header' | 'footer') =>
  Object.keys(zip.files)
    .filter((name) => new RegExp(`^word/${kind}\\d*\\.xml$`).test(name))
    .sort(
      (a, b) => Number(/(\d*)\.xml$/.exec(a)?.[1] || 0) - Number(/(\d*)\.xml$/.exec(b)?.[1] || 0),
    );

/**
 * The parts of a Word file as ADR 0055 stores them: a section a unit (`sectionUnits`), split past
 * `sectionSize` characters, each part's `native` its paragraph or table in `document.xml` in order
 * (`p12`, `tbl13`) or its note (`footnote2`). The file's headers come first and its footers last, as
 * furniture. Throws `NotDocx` for a zip with no `word/document.xml`, and `DocxRefused` for a file
 * past `maxBytes`, XML past `maxXmlBytes` or `maxElements` in all its parts together, or XML that
 * cannot be read or nests too deep. One Word file is parsed at a time in a process; the others wait.
 */
export const docxParts = (bytes: Uint8Array, options: DocxPartsOptions = {}) => {
  const parsed = parsing.then(() => readDocx(bytes, options));
  parsing = parsed.catch(() => undefined);
  return parsed;
};

interface DocxPartsOptions {
  sectionSize?: number;
  maxBytes?: number;
  maxXmlBytes?: number;
  maxElements?: number;
}

/**
 * The Word file being parsed in this process: at `docxPartsMaxXmlBytes` one parse takes about half
 * the worker's 3 GB heap, and chat files, kept documents and datasets all parse here (#1524).
 */
let parsing: Promise<unknown> = Promise.resolve();

const readDocx = async (
  bytes: Uint8Array,
  options: DocxPartsOptions,
): Promise<ConversionUnit[]> => {
  const maxBytes = options.maxBytes ?? docxPartsMaxBytes;
  const maxXmlBytes = options.maxXmlBytes ?? docxPartsMaxXmlBytes;
  const maxElements = options.maxElements ?? docxPartsMaxElements;
  if (bytes.byteLength > maxBytes) throw new DocxRefused('too_large');
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new DocxRefused('conversion_failed');
  }
  if (!zip.file('word/document.xml')) throw new NotDocx();
  // Every part is unzipped and its elements counted before any is parsed, within one budget for all.
  const names = [
    'word/document.xml',
    'word/styles.xml',
    'word/footnotes.xml',
    'word/endnotes.xml',
    ...furnitureNames(zip, 'header'),
    ...furnitureNames(zip, 'footer'),
  ];
  const texts = new Map<string, string>();
  let left = maxXmlBytes;
  let elements = 0;
  for (const name of names) {
    const text = await entryText(zip, name, left);
    if (text === undefined) continue;
    left -= Buffer.byteLength(text, 'utf8');
    // An element starts with `<` and a name; comments, declarations and end tags do not.
    elements += text.match(/<[\p{L}_]/gu)?.length ?? 0;
    if (elements > maxElements) throw new DocxRefused('too_large');
    texts.set(name, text);
  }
  const read = async (name: string) => {
    const text = texts.get(name);
    return text === undefined ? undefined : parseXml(text);
  };
  const document = await read('word/document.xml');
  const body = childW(document, 'body');
  if (!body) throw new DocxRefused('conversion_failed');
  const walk: Walk = {
    styles: stylesOf(await read('word/styles.xml')),
    notes: new Map([
      ...notesOf(await read('word/footnotes.xml'), 'footnote'),
      ...notesOf(await read('word/endnotes.xml'), 'endnote'),
    ]),
    fields: [],
    found: [],
    index: 0,
  };
  const furniture = async (kind: 'header' | 'footer') => {
    const found: FlowPart[] = [];
    for (const name of furnitureNames(zip, kind)) {
      const root = await read(name);
      if (!root) continue;
      const before = walk.found.length;
      walk.fields = [];
      addBlocks(walk, root, true);
      for (const part of walk.found.splice(before))
        found.push({
          ...part,
          kind: part.kind === 'table' ? 'table' : kind === 'header' ? 'page_header' : 'page_footer',
          native: `${name.slice('word/'.length, -'.xml'.length)}:${part.native}`,
        });
    }
    return found;
  };
  const headers = await furniture('header');
  const footers = await furniture('footer');
  walk.fields = [];
  walk.index = 0;
  addBlocks(walk, body, false);
  return sectionUnits(
    [...headers, ...walk.found, ...footers],
    options.sectionSize ?? flowSectionSize,
  );
};
