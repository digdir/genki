export type ContentExtractor = (html: string) => string;

export interface WebPage {
  markdown: string;
  title?: string;
}

interface HtmlElement {
  tag: string;
  attrs: string;
  children: HtmlNode[];
}

type HtmlNode = HtmlElement | string;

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

const droppedTags = new Set([
  'nav',
  'aside',
  'form',
  'button',
  'dialog',
  'footer',
  'svg',
  'iframe',
  'select',
  'textarea',
  'object',
  'canvas',
]);

const droppedRoles =
  /^(navigation|banner|contentinfo|complementary|search|dialog|alertdialog|toolbar)$/i;

const boilerplateMarker =
  /cookie|consent|samtykke|gdpr|skip-?link|skip-?to|hopp-?til|share|sharing|social|deling|breadcrumb|brodsmule|newsletter/i;

const skipLinkText = /^\s*(hopp til|gå til|skip to)\b/i;

const tagPattern = /<(\/?)([a-zA-Z][\w:-]*)(?![\w:-])((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/g;

const parseHtml = (html: string): HtmlElement => {
  const root: HtmlElement = { tag: '#root', attrs: '', children: [] };
  const stack = [root];
  let at = 0;
  for (const m of html.matchAll(tagPattern)) {
    const top = stack[stack.length - 1] as HtmlElement;
    if (m.index > at) top.children.push(html.slice(at, m.index));
    at = m.index + m[0].length;
    const tag = (m[2] as string).toLowerCase();
    if (m[1]) {
      const open = stack.findLastIndex((e) => e.tag === tag);
      if (open > 0) stack.length = open;
      continue;
    }
    const attrs = m[3] ?? '';
    const selfClosing = attrs.endsWith('/');
    const element: HtmlElement = {
      tag,
      attrs: selfClosing ? attrs.slice(0, -1) : attrs,
      children: [],
    };
    top.children.push(element);
    if (!selfClosing && !voidTags.has(tag)) stack.push(element);
  }
  if (at < html.length) (stack[stack.length - 1] as HtmlElement).children.push(html.slice(at));
  return root;
};

const attrPattern = /([^\s"'=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;

const attrIn = (attrs: string, name: string) => {
  for (const m of attrs.matchAll(attrPattern))
    if ((m[1] as string).toLowerCase() === name)
      return m[2] === undefined ? '' : m[2].replace(/^["']|["']$/g, '');
  return undefined;
};

const attr = (element: HtmlElement, name: string) => attrIn(element.attrs, name);

const textOf = (node: HtmlNode): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('');

/**
 * What the extractor leaves out of the page's body (menus, banners, footers, cookie notices,
 * breadcrumbs, skip links), by an element's tag, attributes and text. Shared with `html-parts`, so
 * the two never disagree about what is body (issue 1306). `regionTag` is the tag of the region the
 * element lies in: a `header` is left out only when the region is the whole body.
 */
export const leftOut = (
  tag: string,
  attribute: (name: string) => string | undefined,
  text: () => string,
  regionTag: string,
) => {
  if (droppedTags.has(tag)) return true;
  if (tag === 'header' && (regionTag === 'body' || regionTag === '#root')) return true;
  if (attribute('hidden') !== undefined || attribute('aria-hidden') === 'true') return true;
  if (droppedRoles.test(attribute('role') ?? '')) return true;
  const markers = [attribute('class'), attribute('id'), attribute('aria-label')];
  if (markers.some((m) => m !== undefined && boilerplateMarker.test(m))) return true;
  return tag === 'a' && (attribute('href') ?? '').startsWith('#') && skipLinkText.test(text());
};

const isBoilerplate = (element: HtmlElement, region: HtmlElement) =>
  leftOut(
    element.tag,
    (name) => attr(element, name),
    () => textOf(element),
    region.tag,
  );

const findFirst = (
  node: HtmlElement,
  match: (e: HtmlElement) => boolean,
): HtmlElement | undefined => {
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    if (match(child)) return child;
    const found = findFirst(child, match);
    if (found) return found;
  }
  return undefined;
};

const render = (node: HtmlNode, region: HtmlElement): string => {
  if (typeof node === 'string') return node;
  if (node !== region && isBoilerplate(node, region)) return '';
  const inner = node.children.map((c) => render(c, region)).join('');
  if (node === region || node.tag === '#root') return inner;
  return voidTags.has(node.tag)
    ? `<${node.tag}${node.attrs}>`
    : `<${node.tag}${node.attrs}>${inner}</${node.tag}>`;
};

const rawTextTags = ['script', 'style', 'noscript', 'template'];

const rawTextTagAt = (lower: string, at: number) =>
  rawTextTags.find(
    (tag) => lower.startsWith(tag, at + 1) && !/\w/.test(lower[at + 1 + tag.length] ?? ''),
  );

const withoutRawText = (html: string) => {
  const lower = html.toLowerCase();
  let out = '';
  let from = 0;
  let at = lower.indexOf('<');
  while (at !== -1) {
    if (lower.startsWith('<!--', at)) {
      const close = lower.indexOf('-->', at + 4);
      out += html.slice(from, at);
      if (close === -1) return out;
      from = close + 3;
    } else {
      const tag = rawTextTagAt(lower, at);
      if (tag) {
        const close = lower.indexOf(`</${tag}`, at);
        const end = close === -1 ? -1 : lower.indexOf('>', close);
        out += html.slice(from, at);
        if (end === -1) return out;
        from = end + 1;
      }
    }
    at = lower.indexOf('<', Math.max(at + 1, from));
  }
  return out + html.slice(from);
};

const withoutTags = (html: string) => {
  let text = html;
  for (let before = ''; before !== text;) {
    before = text;
    text = text.replace(/<[^<>]*>/g, '');
  }
  return text;
};

export const extractMainContent: ContentExtractor = (html) => {
  const root = parseHtml(withoutRawText(html));
  const region =
    findFirst(root, (e) => e.tag === 'main') ??
    findFirst(root, (e) => (attr(e, 'role') ?? '').toLowerCase() === 'main') ??
    findFirst(root, (e) => e.tag === 'article') ??
    findFirst(root, (e) => e.tag === 'body') ??
    root;
  return render(region, region);
};

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const decodeEntities = (text: string) =>
  text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, code: string) =>
    code.startsWith('#')
      ? String.fromCodePoint(
          code[1]?.toLowerCase() === 'x'
            ? parseInt(code.slice(2), 16)
            : parseInt(code.slice(1), 10),
        )
      : (entities[code.toLowerCase()] ?? m),
  );

const collapseWhitespace = (html: string) =>
  html
    .split(/(<pre\b[\s\S]*?<\/pre>)/i)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/\s+/g, ' ')))
    .join('');

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

const plainText = (html: string) => oneLine(decodeEntities(withoutTags(html)));

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Marks a list item's line in a cell until the empty ones are dropped. */
const listItem = '\u0001';

/** A cell's text: its paragraphs, line breaks and list items on one line, joined by `<br>`. */
const cellText = (html: string) =>
  decodeEntities(
    withoutTags(
      html
        .replaceAll(listItem, '')
        .replace(/<li\b[^>]*>/gi, `\n${listItem}`)
        .replace(
          /<(br|\/p|\/div|\/li|\/ul|\/ol|\/h[1-6]|\/blockquote|\/pre|\/dd|\/dt)\b[^>]*>/gi,
          '\n',
        ),
    ),
  )
    .split('\n')
    .flatMap((line) => {
      const item = line.startsWith(listItem);
      const text = oneLine(item ? line.slice(listItem.length) : line);
      return text === '' ? [] : [item ? `- ${text}` : text];
    })
    .map((line) => line.replace(/\\/g, '\\\\').replace(/\|/g, '\\|'))
    .join('<br>');

const spanOf = (attrs: string, name: string, max: number) => {
  const value = Number.parseInt(attrIn(attrs, name) ?? '1', 10);
  return Math.min(Math.max(Number.isNaN(value) ? 1 : value, 1), max);
};

/** HTML's own limit on colspan. */
const maxColspan = 1000;

/** The most slots a table's grid may have, rows times columns; a larger table keeps its flat text. */
const maxSlots = 100_000;

/**
 * A tag's attributes up to its `>`, where a quoted `>` is part of a value, as in `tagPattern`, or,
 * when a quoted value holds a `<`, up to the first `>`.
 */
const tagRest = `(?:((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>|([^>]*)>)`;
const rowOpen = new RegExp(`<tr\\b${tagRest}`, 'i');
const cellOpen = new RegExp(`^t[dh]\\b${tagRest}`, 'i');
const tableTag = new RegExp(`<(\\/?)table\\b${tagRest}`, 'gi');

/**
 * A table without a table or a heading inside it as a Markdown table: the first row is the header,
 * a merged cell's text goes in its first slot and the slots it spans stay empty, text between or
 * after its rows goes below it, and text before its first row, such as a caption, above it.
 * Undefined for a table of one cell or none, of empty cells only, or of more than `maxSlots` slots,
 * which keeps today's text.
 */
const markdownTable = (inner: string) => {
  const [before = '', ...rowParts] = inner.split(rowOpen).filter((_, i) => i % 3 === 0);
  const outside: string[] = [];
  const rows = rowParts
    .map((part) => {
      const [row = '', ...after] = part.split(/<\/tr\b[^>]*>/i);
      const [lead = '', ...cells] = row.split(/<(?=t[dh]\b)/i);
      outside.push(lead);
      const parsed = cells.map((cell) => {
        const open = cellOpen.exec(cell);
        const [body = '', ...rest] = cell.slice(open?.[0].length ?? 0).split(/<\/t[dh]\b[^>]*>/i);
        outside.push(...rest);
        return { attrs: open?.[1] ?? open?.[2] ?? '', text: cellText(body) };
      });
      outside.push(...after);
      return parsed;
    })
    .filter((row) => row.length > 0);
  if (rows.reduce((n, row) => n + row.length, 0) < 2) return undefined;
  if (rows.every((row) => row.every((cell) => cell.text === ''))) return undefined;

  const grid: (string | undefined)[][] = rows.map(() => []);
  let slots = 0;
  for (const [r, row] of rows.entries()) {
    let col = 0;
    for (const cell of row) {
      while (grid[r]?.[col] !== undefined) col += 1;
      const colspan = spanOf(cell.attrs, 'colspan', maxColspan);
      const rowspan = spanOf(cell.attrs, 'rowspan', rows.length - r);
      slots += colspan * rowspan;
      if (slots > maxSlots) return undefined;
      for (const [dr, cells] of grid.slice(r, r + rowspan).entries())
        for (let dc = 0; dc < colspan; dc += 1)
          cells[col + dc] = dr === 0 && dc === 0 ? cell.text : '';
      col += colspan;
    }
  }
  const width = grid.reduce((most, row) => Math.max(most, row.length), 0);
  if (width * grid.length > maxSlots) return undefined;
  const line = (row: (string | undefined)[]) =>
    `| ${Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ')} |`;
  const [header = [], ...body] = grid;
  const caption = plainText(before);
  const below = outside.map(plainText).filter((text) => text !== '');
  return [
    ...(caption ? [caption, ''] : []),
    line(header),
    line(Array<string>(width).fill('---')),
    ...body.map(line),
    ...(below.length > 0 ? ['', below.join(' ')] : []),
  ].join('\n');
};

/**
 * Each table with no table inside it, and inside none, as a Markdown table. Its text is escaped
 * again, so the outer pass decodes it once. A nested table keeps today's text, and so does one
 * whose cells hold a heading, such as a web page laid out in a table, so its sections stay.
 */
const tablesToMarkdown = (html: string) => {
  const tags = new RegExp(tableTag);
  let out = '';
  let from = 0;
  for (let open = tags.exec(html); open; open = tags.exec(html)) {
    if (open[1]) continue;
    const at = open.index;
    let depth = 1;
    let nested = false;
    let close = tags.exec(html);
    for (; close; close = tags.exec(html)) {
      if (close[1]) depth -= 1;
      else [depth, nested] = [depth + 1, true];
      if (depth === 0) break;
    }
    if (!close) break;
    const end = close.index + close[0].length;
    const inner = html.slice(at + open[0].length, close.index);
    const markdown = nested || /<h[1-6]\b/i.test(inner) ? undefined : markdownTable(inner);
    out += html.slice(from, at);
    out += markdown === undefined ? html.slice(at, end) : `\n\n${escapeHtml(markdown)}\n\n`;
    from = end;
  }
  return out + html.slice(from);
};

// A heading's or a table's text is decoded and escaped again, so the outer pass decodes it once.
const contentToMarkdown = (html: string) =>
  decodeEntities(
    withoutTags(
      tablesToMarkdown(collapseWhitespace(html))
        .replace(
          /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
          (_, level: string, text: string) =>
            `\n\n${'#'.repeat(Number(level))} ${escapeHtml(plainText(text))}\n\n`,
        )
        .replace(/<li\b[^>]*>/gi, '\n- ')
        .replace(/<(td|th)\b[^>]*>/gi, ' ')
        .replace(/<\/(p|blockquote|ul|ol|table|pre|figure)\b[^>]*>/gi, '\n\n')
        .replace(
          /<(br|\/div|\/li|\/tr|\/section|\/article|\/figcaption|\/dd|\/dt|\/main|\/header)\b[^>]*>/gi,
          '\n',
        ),
    ),
  )
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export const htmlToPage = (html: string, options: { extract?: ContentExtractor } = {}): WebPage => {
  const content = (options.extract ?? extractMainContent)(html);
  const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(content);
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = [heading?.[1], titleTag?.[1]]
    .map((t) => (t === undefined ? '' : plainText(t)))
    .find((t) => t !== '');
  return { markdown: contentToMarkdown(content), ...(title ? { title } : {}) };
};

export const htmlToMarkdown = (html: string) => htmlToPage(html).markdown;
