/**
 * The HTML a stortinget source writes each innstilling and written question as (issue 1322).
 * Stortinget's own HTML and XML have no heading tags: a section is an element with a title child
 * (`strtngt_tittel` in its HTML, `tit` or `Tittel` in its XML). The writer gives the innstilling's
 * name its h1 and each section a heading by how deep it lies, h2 to h5, so `html-parts` gives them
 * parts and `parts-section` chunks by them. Every file carries Stortinget's credit in its text.
 */
import { DOMParser } from '@xmldom/xmldom';
import { parse as parseHtml, type DefaultTreeAdapterMap } from 'parse5';

/** The licence data.norge.no names for Stortinget's data service. */
export const stortingetLicence = 'NLOD 2.0';

/** The credit NLOD asks for: the source, and the licence. */
export const stortingetCredit =
  'Kilde: Stortinget, data.stortinget.no. Lisens: Norsk lisens for offentlige data (NLOD) 2.0.';

/** The deepest heading a section gets; a deeper one stays at this level. */
const deepestHeading = 5;

export interface InnstillingFacts {
  id: string;
  session: string;
  url: string;
}

/** A written question as the tool's stored copy holds it (ADR 0082), with its page. */
export interface QuestionText {
  id: number;
  number: number;
  session: string;
  title: string;
  question: string | null;
  reasons: string | null;
  answer: string | null;
  askedBy: { name: string; party: string | null } | null;
  to: { title: string } | null;
  answeredBy: { title: string } | null;
  onBehalfOf: string | null;
  dated: string | null;
  answered: string | null;
  url: string;
}

/** A text with nothing to write: Stortinget answered with its error document, or no text. */
export class StortingetTextRefused extends Error {
  override readonly name = 'StortingetTextRefused';
}

// Both formats are read into one small tree of tags, attributes and text that the rules below walk.
interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
}
type Node = Element | string;
type Dialect = 'html' | 'xml';

type Parse5Parent = DefaultTreeAdapterMap['parentNode'];

const htmlTree = (node: Parse5Parent): Node[] =>
  node.childNodes.flatMap((child): Node[] => {
    if (child.nodeName === '#text') return [(child as DefaultTreeAdapterMap['textNode']).value];
    if (!('tagName' in child)) return [];
    return [
      {
        tag: child.tagName,
        attrs: Object.fromEntries(child.attrs.map((a) => [a.name, a.value])),
        children: htmlTree(child),
      },
    ];
  });

interface XmlNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string | null;
  childNodes: ArrayLike<XmlNode>;
  attributes?: ArrayLike<{ name: string; value: string }>;
}

/** XML tags and attributes in lower case, so the lowercase and CamelCase sets read alike. */
const xmlTree = (node: XmlNode): Node[] =>
  Array.from(node.childNodes).flatMap((child): Node[] => {
    if (child.nodeType === 3 || child.nodeType === 4) return [child.nodeValue ?? ''];
    if (child.nodeType !== 1) return [];
    return [
      {
        tag: child.nodeName.toLowerCase(),
        attrs: Object.fromEntries(
          Array.from(child.attributes ?? []).map((a) => [a.name.toLowerCase(), a.value]),
        ),
        children: xmlTree(child),
      },
    ];
  });

const classes = (e: Element) => (e.attrs.class ?? '').split(/\s+/);
const hasClass = (e: Element, name: string) => classes(e).includes(name);
const elements = (e: Element) => e.children.filter((c): c is Element => typeof c !== 'string');

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

const htmlInline = new Set([
  'span',
  'em',
  'strong',
  'b',
  'i',
  'u',
  'sub',
  'sup',
  'a',
  'small',
  'abbr',
  'code',
  'br',
]);
const xmlInline = new Set(['uth', 'sub', 'sup', 'lenke', 'br']);

const isTitle = (e: Element, dialect: Dialect) =>
  dialect === 'html' ? hasClass(e, 'strtngt_tittel') : e.tag === 'tit' || e.tag === 'tittel';

const isFront = (e: Element, dialect: Dialect) =>
  dialect === 'html'
    ? hasClass(e, 'strtngt_startseksjon')
    : e.tag === 'front' || e.tag === 'startseksjon';

/** "Til Stortinget" opens every innstilling and says nothing. */
const isSkipped = (e: Element, dialect: Dialect) =>
  ['head', 'script', 'style', 'colgroup', 'col', 'colspec'].includes(e.tag) ||
  (dialect === 'html' ? hasClass(e, 'strtngt_tilstortinget') : e.tag === 'tilstortinget');

const isInline = (node: Node, dialect: Dialect) =>
  typeof node === 'string' || (dialect === 'html' ? htmlInline : xmlInline).has(node.tag);

/** The committee's proposed decision: its title ("vedtak:") ends the sentence before it. */
const isDecision = (e: Element, dialect: Dialect) =>
  dialect === 'html'
    ? hasClass(e, 'strtngt_vedtaks')
    : e.tag === 'vedtaks' || e.tag === 'forslag-til-vedtak';

const isParagraph = (e: Element, dialect: Dialect) =>
  dialect === 'html' ? e.tag === 'p' : e.tag === 'a';
const isList = (e: Element, dialect: Dialect) =>
  dialect === 'html' ? e.tag === 'ul' || e.tag === 'ol' : e.tag === 'liste';
const isItem = (e: Element, dialect: Dialect) =>
  dialect === 'html' ? e.tag === 'li' : e.tag === 'pkt';

/**
 * The nodes' text: block markup, such as each paragraph of a cell, is set apart by a space, inline
 * markup is not, so no space comes before the punctuation after it.
 */
const inlineText = (nodes: Node[], dialect: Dialect): string =>
  nodes
    .map((n) =>
      typeof n === 'string'
        ? n
        : n.tag === 'br'
          ? ' '
          : isInline(n, dialect)
            ? inlineText(n.children, dialect)
            : ` ${inlineText(n.children, dialect)} `,
    )
    .join('');

/** An element's text, as `inlineText` gives it. */
const textOf = (node: Node, dialect: Dialect): string =>
  typeof node === 'string' ? node : inlineText(node.children, dialect);

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

type Block =
  | { kind: 'h'; level: number; text: string }
  | { kind: 'p'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'table'; html: string };

interface Cell {
  head: boolean;
  text: string;
  colspan: number;
  rowspan: number;
}

const cellHtml = (cell: Cell) => {
  const tag = cell.head ? 'th' : 'td';
  const spans = `${cell.colspan > 1 ? ` colspan="${cell.colspan}"` : ''}${cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : ''}`;
  return `<${tag}${spans}>${escape(cell.text)}</${tag}>`;
};

const tableHtml = (head: Cell[][], body: Cell[][]) => {
  const rows = (cells: Cell[][]) =>
    cells.map((row) => `<tr>${row.map(cellHtml).join('')}</tr>`).join('');
  return `<table>${head.length > 0 ? `<thead>${rows(head)}</thead>` : ''}<tbody>${rows(body)}</tbody></table>`;
};

const span = (value: string | undefined) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 1 ? n : 1;
};

/** An HTML table's rows, as Stortinget writes them, with their merged cells. */
const htmlTable = (table: Element, dialect: Dialect): string => {
  const head: Cell[][] = [];
  const body: Cell[][] = [];
  const walk = (e: Element, inHead: boolean) => {
    for (const child of elements(e)) {
      if (child.tag === 'tr') {
        const row = elements(child)
          .filter((c) => c.tag === 'td' || c.tag === 'th')
          .map((c) => ({
            head: inHead || c.tag === 'th',
            text: flat(textOf(c, dialect)),
            colspan: span(c.attrs.colspan),
            rowspan: span(c.attrs.rowspan),
          }));
        (inHead ? head : body).push(row);
      } else walk(child, inHead || child.tag === 'thead');
    }
  };
  walk(table, false);
  return tableHtml(head, body);
};

/**
 * A CALS table (`tgroup`, `row`, `entry`): `namest` to `nameend`, or a `spanspec` by its name, spans
 * columns, `morerows` rows.
 */
const calsTable = (table: Element, dialect: Dialect): string => {
  const head: Cell[][] = [];
  const body: Cell[][] = [];
  for (const group of elements(table).filter((e) => e.tag === 'tgroup')) {
    const columns = new Map<string, number>();
    elements(group)
      .filter((e) => e.tag === 'colspec')
      .forEach((spec, i) => {
        if (spec.attrs.colname) columns.set(spec.attrs.colname, Number(spec.attrs.colnum ?? i + 1));
      });
    // A `spanspec` names a merge once; an entry takes it by its `spanname`.
    const spans = new Map(
      elements(group)
        .filter((e) => e.tag === 'spanspec' && e.attrs.spanname)
        .map((e) => [e.attrs.spanname as string, e.attrs] as const),
    );
    for (const part of elements(group).filter((e) => e.tag === 'thead' || e.tag === 'tbody'))
      for (const row of elements(part).filter((e) => e.tag === 'row'))
        (part.tag === 'thead' ? head : body).push(
          elements(row)
            .filter((e) => e.tag === 'entry')
            .map((entry) => {
              const named = spans.get(entry.attrs.spanname ?? '');
              const from = columns.get(entry.attrs.namest ?? named?.namest ?? '');
              const to = columns.get(entry.attrs.nameend ?? named?.nameend ?? '');
              return {
                head: part.tag === 'thead',
                text: flat(textOf(entry, dialect)),
                colspan: from !== undefined && to !== undefined && to > from ? to - from + 1 : 1,
                rowspan: Number(entry.attrs.morerows ?? 0) + 1,
              };
            }),
        );
  }
  return tableHtml(head, body);
};

/** The innstilling's name ("Innst. 81 S (2025–2026)") and the front matter's other lines. */
const frontOf = (front: Element, dialect: Dialect) => {
  const lines: { role: string; text: string }[] = [];
  const walk = (e: Element) => {
    for (const child of e.children) {
      if (typeof child === 'string') {
        if (flat(child)) lines.push({ role: '', text: flat(child) });
        continue;
      }
      const role =
        dialect === 'html'
          ? (classes(child).find((c) => c.startsWith('strtngt_')) ?? '').slice('strtngt_'.length)
          : child.tag;
      if (isSkipped(child, dialect)) continue;
      if (role === 'titgrp' || (dialect === 'html' && child.tag === 'div')) walk(child);
      else lines.push({ role, text: flat(textOf(child, dialect)) });
    }
  };
  walk(front);
  const take = (...roles: string[]) => lines.find((l) => roles.includes(l.role))?.text;
  const name = [take('navn', 'innst'), take('aar')].filter(Boolean).join(' ');
  const ingress = take('ingress', 'tit');
  const rest = lines
    .filter((l) => !['navn', 'innst', 'aar'].includes(l.role) && l.text)
    .map((l) => l.text);
  return { name, ingress, rest };
};

/** The text's blocks, with each section's heading at its depth, and the front matter. */
const blocksOf = (root: Element, dialect: Dialect) => {
  const blocks: Block[] = [];
  let front: ReturnType<typeof frontOf> | undefined;
  const paragraph = (text: string) => {
    const t = flat(text);
    // The old XML writes "Til Stortinget" as a paragraph of its own.
    if (t && t !== 'Til Stortinget') blocks.push({ kind: 'p', text: t });
  };
  const walk = (e: Element, depth: number, titlesAsText = false) => {
    let inline: Node[] = [];
    const flush = () => {
      paragraph(inlineText(inline, dialect));
      inline = [];
    };
    for (const child of e.children) {
      if (isInline(child, dialect)) {
        inline.push(child);
        continue;
      }
      flush();
      const el = child as Element;
      if (isSkipped(el, dialect)) continue;
      if (isTitle(el, dialect)) {
        if (titlesAsText) paragraph(inlineText(el.children, dialect));
        continue;
      }
      if (isFront(el, dialect)) {
        front ??= frontOf(el, dialect);
        continue;
      }
      const title = elements(el).find((c) => isTitle(c, dialect));
      if (isDecision(el, dialect)) walk(el, depth, true);
      else if (title && el.tag !== 'titgrp') {
        const text = flat(textOf(title, dialect));
        if (text) blocks.push({ kind: 'h', level: Math.min(depth + 2, deepestHeading), text });
        walk(el, text ? depth + 1 : depth);
      } else if (isParagraph(el, dialect)) paragraph(inlineText(el.children, dialect));
      else if (isList(el, dialect)) {
        const items = elements(el)
          .filter((c) => isItem(c, dialect))
          .map((c) => flat(inlineText(c.children, dialect)))
          .filter(Boolean);
        if (items.length > 0) blocks.push({ kind: 'ul', items });
      } else if (el.tag === 'table')
        blocks.push({
          kind: 'table',
          html: elements(el).some((c) => c.tag === 'tgroup')
            ? calsTable(el, dialect)
            : htmlTable(el, dialect),
        });
      else walk(el, depth);
    }
    flush();
  };
  walk(root, 0);
  return { blocks, front };
};

const blockHtml = (block: Block) => {
  switch (block.kind) {
    case 'h':
      return `<h${block.level}>${escape(block.text)}</h${block.level}>`;
    case 'p':
      return `<p>${escape(block.text)}</p>`;
    case 'ul':
      return `<ul>${block.items.map((i) => `<li>${escape(i)}</li>`).join('')}</ul>`;
    case 'table':
      return block.html;
  }
};

/** A title short enough for every chunk's context line, cut at a word. */
const shortTitle = (title: string, max = 200) => {
  if (title.length <= max) return title;
  const cut = title.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 40))} …`;
};

const page = (title: string, h1: string, lead: string[], blocks: Block[]) =>
  [
    '<!DOCTYPE html>',
    '<html lang="no">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>${escape(title)}</title>`,
    '</head>',
    '<body>',
    `<h1>${escape(h1)}</h1>`,
    ...lead.map((line) => `<p>${escape(line)}</p>`),
    `<p>${escape(stortingetCredit)}</p>`,
    ...blocks.map(blockHtml),
    '</body>',
    '</html>',
    '',
  ].join('\n');

const innstillingPage = (facts: InnstillingFacts, root: Element, dialect: Dialect) => {
  const { blocks, front } = blocksOf(root, dialect);
  if (!blocks.some((b) => b.kind !== 'h'))
    throw new StortingetTextRefused(`${facts.id} holds no text`);
  const name = front?.name || facts.id;
  const title = front?.ingress ? shortTitle(`${name}: ${front.ingress}`) : name;
  return page(title, name, [...(front?.rest ?? []), `Kilde: ${facts.url}`], blocks);
};

/** Stortinget answers an id it does not have with an XML `<feil>` document, as HTTP 200. */
const refusedAnswer = (text: string, id: string) => {
  if (/^\s*(?:<\?xml[^>]*>\s*)?<feil[\s>]/.test(text))
    throw new StortingetTextRefused(`data.stortinget.no has no text for ${id}`);
};

/** An innstilling from Stortinget's HTML (from 2016-2017). */
export const innstillingHtml = (facts: InnstillingFacts, html: string): string => {
  refusedAnswer(html, facts.id);
  return innstillingPage(
    facts,
    { tag: '#root', attrs: {}, children: htmlTree(parseHtml(html)) },
    'html',
  );
};

/** An innstilling from Stortinget's XML, lowercase (to 2015-2016) or CamelCase. */
export const innstillingXmlHtml = (facts: InnstillingFacts, xml: string): string => {
  refusedAnswer(xml, facts.id);
  let failed = '';
  const document = new DOMParser({
    errorHandler: {
      warning: () => undefined,
      error: () => undefined,
      fatalError: (message: string) => {
        failed ||= message;
      },
    },
  }).parseFromString(xml, 'application/xml') as unknown as XmlNode;
  if (failed) throw new StortingetTextRefused(`the XML of ${facts.id} cannot be read: ${failed}`);
  return innstillingPage(facts, { tag: '#root', attrs: {}, children: xmlTree(document) }, 'xml');
};

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : undefined);

/** A text the copy keeps with its line breaks, as paragraphs. */
const paragraphs = (text: string | null): Block[] =>
  (text ?? '')
    .split(/\n+/)
    .map(flat)
    .filter(Boolean)
    .map((t) => ({ kind: 'p', text: t }));

/** A written question and its answer, from stortinget@1's stored copy. */
export const questionHtml = (q: QuestionText): string => {
  const h1 = `Skriftlig spørsmål nr. ${q.number} (${q.session}): ${flat(q.title)}`;
  const asker = q.askedBy
    ? `${q.askedBy.name}${q.askedBy.party ? ` (${q.askedBy.party})` : ''}`
    : undefined;
  const lead = [
    [
      `Skriftlig spørsmål nr. ${q.number} (${q.session})`,
      asker ? `fra ${asker}` : '',
      q.to ? `til ${q.to.title}` : '',
      day(q.dated) ? `datert ${day(q.dated)}` : '',
    ]
      .filter(Boolean)
      .join(' ')
      .concat('.'),
    ...(q.answered
      ? [
          [
            `Besvart ${day(q.answered)}`,
            q.answeredBy ? `av ${q.answeredBy.title}` : '',
            q.onBehalfOf ? `på vegne av ${q.onBehalfOf}` : '',
          ]
            .filter(Boolean)
            .join(' ')
            .concat('.'),
        ]
      : []),
    `Kilde: ${q.url}`,
  ];
  const blocks: Block[] = [];
  for (const [heading, text] of [
    ['Spørsmål', q.question],
    ['Begrunnelse', q.reasons],
    ['Svar', q.answer],
  ] as const) {
    const body = paragraphs(text);
    if (body.length > 0) blocks.push({ kind: 'h', level: 2, text: heading }, ...body);
  }
  return page(shortTitle(h1), h1, lead, blocks);
};
