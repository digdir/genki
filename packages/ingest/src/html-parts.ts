/**
 * Parts from an HTML or XHTML file, derivation `html-parts` 1 (ADR 0055, "Formats", issue 1306).
 *
 * The page is parsed with parse5, as a browser parses it, so a part's `CssSelector` selects its
 * element on the page a reader opens. What is body follows the extractor `htmlToPage` reads with:
 * the same main region (`main`, else `[role=main]`, `article` or `body`) and the same rules for
 * what it leaves out (`leftOut`), which become `furniture` parts here, kept to be drawn and never
 * chunked. Headings come from `h1` to `h6` and from `role="heading"` with `aria-level` only: a
 * heading written as a class, such as an EU act's `p.oj-ti-art`, stays text.
 */
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import {
  codePointLength,
  nfc,
  type ConversionPart,
  type ConversionUnit,
  type PartKind,
  type PartLayer,
} from '@genai/port-knowledge';
import { leftOut } from './html.js';

/** A unit, a section, is split past this many characters, as `parts-section`'s limit (issue 1275). */
export const htmlSectionSize = 4000;

type Node = DefaultTreeAdapterMap['childNode'];
type Element = DefaultTreeAdapterMap['element'];
type Parent = DefaultTreeAdapterMap['parentNode'];

/** Elements whose content is never text a reader sees on the page. */
const unread = new Set(['script', 'style', 'noscript', 'template', 'head', 'svg', 'iframe']);

/** Elements that end a run of text and start a part of their own. */
const blockTags = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'caption',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

/** Inside a table cell, the ends of these start a new line of the cell's text, as `htmlToPage`'s cells do. */
const cellLineEnds = new Set([
  'p',
  'div',
  'li',
  'ul',
  'ol',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'dd',
  'dt',
]);

const voidTags = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

/** A page nested deeper than `maxDepth` elements: its parts are refused and it is read as text. */
export class HtmlTooDeep extends Error {
  override readonly name = 'HtmlTooDeep';
}

/**
 * The deepest a page's elements may nest for its parts: Blink's HTML parser stops nesting at 512, so
 * a deeper page is no page a browser shows, and the walk below is recursive.
 */
const maxDepth = 512;

/** HTML's own limit on colspan. */
const maxColspan = 1000;

/** The most slots a table's grid may have; a larger table is read as text, as `htmlToPage` does. */
const maxSlots = 100_000;

const isElement = (node: Node | Parent): node is Element => 'tagName' in node;

const attributeOf = (element: Element, name: string) =>
  element.attrs.find((a) => a.name === name)?.value;

const childrenOf = (node: Parent): Node[] => ('childNodes' in node ? node.childNodes : []);

const elementChildren = (node: Parent) => childrenOf(node).filter(isElement);

const textOf = (node: Node | Parent): string =>
  node.nodeName === '#text'
    ? (node as DefaultTreeAdapterMap['textNode']).value
    : 'childNodes' in node && !(isElement(node) && unread.has(node.tagName))
      ? node.childNodes.map(textOf).join('')
      : '';

const findFirst = (node: Parent, match: (e: Element) => boolean): Element | undefined => {
  for (const child of elementChildren(node)) {
    if (match(child)) return child;
    const found = findFirst(child, match);
    if (found) return found;
  }
  return undefined;
};

/** Whether the file is XHTML, by its XML declaration or the XHTML namespace on its root. */
const xhtml = (html: string) =>
  /^\s*<\?xml\b/i.test(html.slice(0, 200)) ||
  /<html\b[^>]*\bxmlns\s*=\s*["']http:\/\/www\.w3\.org\/1999\/xhtml["']/i.test(html.slice(0, 2000));

/** An element closed with `/>`, as an XML parser closes it; its attributes as `tagPattern` reads them. */
const selfClosed = /<([a-zA-Z][\w:-]*)(?![\w:-])((?:[^<>"'/]|\/(?!>)|"[^"<]*"|'[^'<]*')*)\/>/g;

/**
 * XHTML for the HTML parser: an element closed with `/>` gets its end tag, since a browser that
 * opens the file as XHTML closes it there, and an HTML parser would leave a `div` or an `a` open.
 */
const asHtml = (html: string) =>
  xhtml(html)
    ? html.replace(selfClosed, (whole, tag: string, attributes: string) =>
        voidTags.has(tag.toLowerCase()) ? whole : `<${tag}${attributes}></${tag}>`,
      )
    : html;

/** `CSS.escape`, as CSSOM defines it, for an id in a selector. */
export const cssEscape = (value: string) => {
  const chars = [...value];
  return chars
    .map((char, i) => {
      const code = char.codePointAt(0) as number;
      if (code === 0) return '�';
      const hex = () => `\\${code.toString(16)} `;
      if ((code >= 0x1 && code <= 0x1f) || code === 0x7f) return hex();
      if (i === 0 && code >= 0x30 && code <= 0x39) return hex();
      if (i === 1 && code >= 0x30 && code <= 0x39 && chars[0] === '-') return hex();
      if (i === 0 && char === '-' && chars.length === 1) return '\\-';
      if (code >= 0x80 || /[-_0-9a-zA-Z]/.test(char)) return char;
      return `\\${char}`;
    })
    .join('');
};

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What decides a run of text's kind: the nearest element that gives one. */
interface KindOf {
  kind: PartKind;
  level: number | null;
}

const headingTag = /^h([1-6])$/;

const kindOf = (element: Element): KindOf | undefined => {
  const tag = headingTag.exec(element.tagName);
  if (tag) return { kind: 'section_header', level: Number(tag[1]) };
  if ((attributeOf(element, 'role') ?? '').trim().toLowerCase() === 'heading') {
    const level = Number.parseInt(attributeOf(element, 'aria-level') ?? '', 10);
    // ARIA's default level for role=heading is 2.
    return { kind: 'section_header', level: Number.isInteger(level) && level > 0 ? level : 2 };
  }
  if (element.tagName === 'li') return { kind: 'list_item', level: null };
  if (element.tagName === 'pre') return { kind: 'code', level: null };
  if (element.tagName === 'figcaption' || element.tagName === 'caption')
    return { kind: 'caption', level: null };
  return undefined;
};

/** A part as the walk finds it, before its offsets, unit and heading path. */
interface Found {
  kind: PartKind;
  level: number | null;
  layer: Extract<PartLayer, 'body' | 'furniture'>;
  text: string;
  html?: string;
  element: Element;
}

/** Where the walk is: inside the region, in furniture, or outside the region on its way to it. */
type Place = 'body' | 'furniture' | 'outside';

interface Cell {
  header: boolean;
  colspan: number;
  rowspan: number;
  lines: string[];
}

const spanOf = (element: Element, name: string, max: number) => {
  const value = Number.parseInt(attributeOf(element, name) ?? '1', 10);
  return Math.min(Math.max(Number.isNaN(value) ? 1 : value, 1), max);
};

/**
 * The rows of a table, each its cells, through its `thead`, `tbody` and `tfoot` in page order, with
 * only the sections, rows and cells `read` keeps, so a hidden row is left out as `htmlToPage` does.
 */
const rowsOf = (table: Element, read: (e: Element) => boolean) =>
  elementChildren(table)
    .filter(read)
    .flatMap((child) =>
      child.tagName === 'tr'
        ? [child]
        : ['thead', 'tbody', 'tfoot'].includes(child.tagName)
          ? elementChildren(child).filter((row) => row.tagName === 'tr' && read(row))
          : [],
    )
    .map((row) =>
      elementChildren(row).filter((c) => (c.tagName === 'td' || c.tagName === 'th') && read(c)),
    );

const hasDescendant = (node: Parent, match: (e: Element) => boolean) =>
  findFirst(node, match) !== undefined;

/**
 * A table's part: its text a Markdown table, the first row the header and a merged cell's text in
 * its first slot, and its `html` built from the cells, with only `table`, `tr`, `th` and `td` and
 * their `colspan` and `rowspan`, every text escaped. Undefined for a table that `htmlToPage` keeps
 * as text: a layout table, with a table or a heading inside it, one of one cell or none, of empty
 * cells only, or of more than `maxSlots` slots. Then its cells are read as text.
 */
const tablePart = (
  table: Element,
  cellLines: (cell: Element) => string[],
  read: (e: Element) => boolean,
): { text: string; html: string } | undefined => {
  if (hasDescendant(table, (e) => e.tagName === 'table' || headingTag.test(e.tagName)))
    return undefined;
  const rows: Cell[][] = rowsOf(table, read)
    .map((cells, r, all) =>
      cells.map((cell) => ({
        header: cell.tagName === 'th',
        colspan: spanOf(cell, 'colspan', maxColspan),
        rowspan: spanOf(cell, 'rowspan', all.length - r),
        lines: cellLines(cell),
      })),
    )
    .filter((row) => row.length > 0);
  if (rows.reduce((n, row) => n + row.length, 0) < 2) return undefined;
  if (rows.every((row) => row.every((cell) => cell.lines.length === 0))) return undefined;
  const grid: (string | undefined)[][] = rows.map(() => []);
  let slots = 0;
  for (const [r, row] of rows.entries()) {
    let col = 0;
    for (const cell of row) {
      while (grid[r]?.[col] !== undefined) col += 1;
      slots += cell.colspan * cell.rowspan;
      if (slots > maxSlots) return undefined;
      const text = cell.lines
        .map((l) => l.replace(/\\/g, '\\\\').replace(/\|/g, '\\|'))
        .join('<br>');
      for (const [dr, cells] of grid.slice(r, r + cell.rowspan).entries())
        for (let dc = 0; dc < cell.colspan; dc += 1)
          cells[col + dc] = dr === 0 && dc === 0 ? text : '';
      col += cell.colspan;
    }
  }
  const width = grid.reduce((most, row) => Math.max(most, row.length), 0);
  if (width * grid.length > maxSlots) return undefined;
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

/** The page's parts in reading order, each with its element, before offsets and units. */
/** Throws `HtmlTooDeep` for a page nested deeper than `maxDepth`, counted without recursion. */
const checkDepth = (document: Parent) => {
  const stack: [Parent, number][] = [[document, 0]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [node, depth] = next;
    if (depth > maxDepth) throw new HtmlTooDeep(`the page nests deeper than ${maxDepth} elements`);
    for (const child of elementChildren(node)) stack.push([child, depth + 1]);
  }
};

const partsFound = (html: string): { found: Found[]; ids: Map<string, number> } => {
  const document = parse(asHtml(html));
  checkDepth(document);
  const htmlElement = elementChildren(document).find((e) => e.tagName === 'html');
  const body = htmlElement && elementChildren(htmlElement).find((e) => e.tagName === 'body');
  const ids = new Map<string, number>();
  for (const element of (function* all(node: Parent): Generator<Element> {
    for (const child of elementChildren(node)) {
      yield child;
      yield* all(child);
    }
  })(document)) {
    const id = attributeOf(element, 'id');
    if (id !== undefined && id !== '') ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  if (!body) return { found: [], ids };
  const region =
    findFirst(document, (e) => e.tagName === 'main') ??
    findFirst(document, (e) => (attributeOf(e, 'role') ?? '').toLowerCase() === 'main') ??
    findFirst(document, (e) => e.tagName === 'article') ??
    body;
  const onTheWay = new Set<Parent>();
  for (let at: Parent | null = region; at && at !== document; at = (at as Element).parentNode)
    onTheWay.add(at);
  const left = (element: Element) =>
    leftOut(
      element.tagName,
      (name) => attributeOf(element, name),
      () => textOf(element),
      region.tagName,
    );
  const placeOf = (element: Element, place: Place): Place => {
    if (element === region) return 'body';
    if (place === 'body') return left(element) ? 'furniture' : 'body';
    if (place === 'outside') return onTheWay.has(element) ? 'outside' : 'furniture';
    return place;
  };
  const layerOf = (place: Place) => (place === 'body' ? 'body' : 'furniture');

  const cellLines = (cell: Element, place: Place) => {
    const lines: { item: boolean; text: string }[] = [{ item: false, text: '' }];
    const newLine = (item = false) => lines.push({ item, text: '' });
    const visit = (node: Node, at: Place) => {
      if (!isElement(node)) {
        if (node.nodeName === '#text')
          (lines[lines.length - 1] as { text: string }).text += (
            node as DefaultTreeAdapterMap['textNode']
          ).value;
        return;
      }
      if (unread.has(node.tagName)) return;
      const inner = placeOf(node, at);
      if (at === 'body' && inner !== 'body') return;
      if (node.tagName === 'br') return newLine();
      if (node.tagName === 'li') newLine(true);
      for (const child of node.childNodes) visit(child, inner);
      if (cellLineEnds.has(node.tagName)) newLine();
    };
    for (const child of cell.childNodes) visit(child, place);
    return lines.flatMap((line) => {
      const text = oneLine(line.text);
      return text === '' ? [] : [line.item ? `- ${text}` : text];
    });
  };

  const found: Found[] = [];
  /** Reads a block's children: runs of inline text become parts; blocks inside are read in turn. */
  const block = (container: Element, place: Place, kind: KindOf | undefined) => {
    let pieces: string[] = [];
    let after: Found[] = [];
    const flush = () => {
      const raw = pieces.join('');
      pieces = [];
      const text =
        kind?.kind === 'code'
          ? raw.replace(/^\r?\n/, '').trimEnd()
          : raw
              .split('\n')
              .map(oneLine)
              .filter((line) => line !== '')
              .join('\n');
      if (text !== '')
        found.push({
          kind: kind?.kind ?? 'text',
          level: kind?.level ?? null,
          layer: layerOf(place),
          text: nfc(text),
          element: container,
        });
      found.push(...after);
      after = [];
    };
    const visit = (node: Node) => {
      if (!isElement(node)) {
        if (node.nodeName === '#text') {
          const value = (node as DefaultTreeAdapterMap['textNode']).value;
          // A line break in the source is a space, unless the text is code.
          pieces.push(kind?.kind === 'code' ? value : value.replace(/\n/g, ' '));
        }
        return;
      }
      if (unread.has(node.tagName)) return;
      const inner = placeOf(node, place);
      const own = kindOf(node);
      if (node.tagName === 'br') {
        pieces.push('\n');
        return;
      }
      if (blockTags.has(node.tagName) || own?.kind === 'section_header') {
        flush();
        if (node.tagName === 'table') table(node, inner);
        else block(node, inner, own ?? kind);
        return;
      }
      if (inner !== place) {
        // Inline furniture inside a paragraph, such as a share link: a part of its own after it,
        // so the paragraph's text stays whole.
        const before = found.length;
        block(node, inner, own ?? kind);
        after.push(...found.splice(before));
        return;
      }
      for (const child of node.childNodes) visit(child);
    };
    for (const child of container.childNodes) visit(child);
    flush();
  };
  const table = (element: Element, place: Place) => {
    const caption = elementChildren(element).find((c) => c.tagName === 'caption');
    const part = tablePart(
      element,
      (cell) => cellLines(cell, place),
      (e) => place !== 'body' || placeOf(e, place) === 'body',
    );
    if (!part) return block(element, place, undefined);
    if (caption) block(caption, placeOf(caption, place), kindOf(caption));
    found.push({
      kind: 'table',
      level: null,
      layer: layerOf(place),
      text: nfc(part.text),
      html: nfc(part.html),
      element,
    });
  };
  block(body, body === region ? 'body' : 'outside', undefined);
  return { found, ids };
};

/**
 * A part's place on the page: a `CssSelector` from the nearest element, itself or an ancestor, with
 * an `id` no other element has, else from `body`, down to the part's element by `nth-of-type`.
 */
const selectorOf = (element: Element, ids: Map<string, number>, nth: (e: Element) => number) => {
  const steps: string[] = [];
  for (let at: Element = element; ;) {
    const id = attributeOf(at, 'id');
    if (id !== undefined && id !== '' && ids.get(id) === 1) {
      steps.unshift(`#${cssEscape(id)}`);
      break;
    }
    if (at.tagName === 'body' || at.tagName === 'html') {
      steps.unshift(at.tagName);
      break;
    }
    const parent = at.parentNode;
    if (!parent || !isElement(parent)) {
      steps.unshift(cssEscape(at.tagName));
      break;
    }
    steps.unshift(`${cssEscape(at.tagName)}:nth-of-type(${nth(at)})`);
    at = parent;
  }
  return steps.join(' > ');
};

/**
 * An element's place among its parent's children of its tag, from 1, each parent's children counted
 * once, so the selectors of a page with many siblings take linear time.
 */
const nthOfType = () => {
  const counted = new Map<Element, number>();
  return (element: Element) => {
    const known = counted.get(element);
    if (known !== undefined) return known;
    const seen = new Map<string, number>();
    for (const child of element.parentNode ? elementChildren(element.parentNode) : [element]) {
      const n = (seen.get(child.tagName) ?? 0) + 1;
      seen.set(child.tagName, n);
      counted.set(child, n);
    }
    return counted.get(element) ?? 1;
  };
};

const isHeading = (found: Found) => found.kind === 'section_header';

/**
 * The parts of an HTML or XHTML page as ADR 0055 stores them. A unit is a section: it starts at
 * each body heading of the shallowest level the page uses more than once, or of a shallower one,
 * and a new unit of the same section starts at a part boundary once its text would pass
 * `sectionSize` characters. A unit's label is its section's heading. Offsets count code points
 * over NFC text; furniture has none.
 */
export const htmlParts = (
  html: string,
  options: { sectionSize?: number } = {},
): ConversionUnit[] => {
  const size = options.sectionSize ?? htmlSectionSize;
  const { found, ids } = partsFound(html);
  const nth = nthOfType();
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
    const value = selectorOf(part.element, ids, nth);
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
      regions: [{ unit: unit.unit, start, end, locator: { type: 'CssSelector', value } }],
      native: value,
    };
    if (unit.parts.length === 0) unit.seqFrom = seq;
    unit.seqTo = seq;
    unit.parts.push(made);
  }
  // A unit that holds no parts, a page with nothing in it, is not kept, unless it is the only one.
  return units.length === 1 && units[0]?.parts.length === 0 ? [] : units;
};
