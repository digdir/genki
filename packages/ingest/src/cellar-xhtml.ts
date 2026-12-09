/**
 * The XHTML a cellar source reads an EU act or Commission document as (issue 1376, moved from
 * PR 1353's dev script). The text comes from CELLAR, the Publications Office's open store behind
 * EUR-Lex. An act is written with its recital blocks, articles and annexes as h2 headings that keep
 * CELLAR's ids, so `html-parts` gives them parts and `parts-section` chunks them by article; a
 * Commission document file by file, in CELLAR's order, with Word's heading styles as headings.
 *
 * An amended act is two files: its articles and annexes from its consolidated text, labelled with
 * the date it is consolidated to, and its recitals from the act as adopted, since a consolidated
 * text has none. Every file carries the EU's credit in its text. An inline image is left out, and
 * its alt text stands in its place as `[Image: …]`.
 */
import { parse as parseHtml, type DefaultTreeAdapterMap } from 'parse5';

/** The credit the EU's reuse terms ask for, and that the text was converted. */
export const euCredit =
  '© European Union, https://eur-lex.europa.eu/. Converted for search from the text CELLAR serves; only the text published in the Official Journal of the European Union is authentic.';

/** The EU's reuse licence for CELLAR's texts (Commission Decision 2011/833/EU). */
export const euLicence = 'CC BY 4.0';

/** Recitals are joined into blocks of at most this many characters, the chunker's maximum. */
const recitalBlockChars = 4000;

// CELLAR's XHTML, read with the HTML parser the ingest package uses (ADR 0076), as a small tree of
// tags, attributes and text that the rules below walk.
interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: Node[];
}
type Node = Element | string;

type Parse5Parent = DefaultTreeAdapterMap['parentNode'];

const treeOf = (node: Parse5Parent): Node[] =>
  node.childNodes.flatMap((child): Node[] => {
    if (child.nodeName === '#text') return [(child as DefaultTreeAdapterMap['textNode']).value];
    if (!('tagName' in child)) return [];
    return [
      {
        tag: child.tagName,
        attrs: Object.fromEntries(child.attrs.map((a) => [a.name, a.value])),
        children: treeOf(
          child.tagName === 'template'
            ? (child as DefaultTreeAdapterMap['template']).content
            : child,
        ),
      },
    ];
  });

const parseXhtml = (xhtml: string): Element => ({
  tag: '#root',
  attrs: {},
  children: treeOf(parseHtml(xhtml)),
});

const classOf = (e: Element) => e.attrs.class ?? '';
const hasClass = (e: Element, names: string[]) =>
  classOf(e)
    .split(/\s+/)
    .some((c) => names.includes(c));

const blockTags = new Set([
  'html',
  'body',
  'div',
  'p',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'section',
  'article',
  'blockquote',
  'figure',
  'figcaption',
  'caption',
  'hr',
  'br',
]);
const skippedTags = new Set(['head', 'script', 'style', 'col', 'colgroup', 'svg']);
/** Amendment markers, footnote markers and the consolidated text's own front notes. */
const skippedClasses = [
  'modref',
  'arrow',
  'oj-note-tag',
  'footnoteRef',
  'FootnoteReference',
  'disclaimer',
  'reference',
  'hd-modifiers',
];

/** What stands in an image's place: its alt text, so a reader knows a picture was there. */
export const imagePlaceholder = (alt: string | undefined) => {
  const text = (alt ?? '').replace(/\s+/g, ' ').trim();
  return text ? `[Image: ${text}]` : '[Image]';
};

interface Block {
  text: string;
  cls: string;
  heading?: number;
}

/** A label that belongs at the start of the next block: "1.", "(a)", "(12)", "—". */
const label = /^(?:\(?(?:\d{1,3}[a-z]?|[a-z]{1,2}|[ivxlc]{1,6})[.)]|\(\d{1,3}[a-z]?\)|[—–•-])$/i;

/** An element's text as paragraphs, each with its class and its heading level by Word's style. */
const blocksOf = (element: Element, skipped: string[] = skippedClasses): Block[] => {
  const out: Block[] = [];
  let buffer = '';
  const flush = (cls: string) => {
    const text = buffer
      .replace(/\s+/g, ' ')
      .replace(/ ([.,;:])/g, '$1')
      .trim();
    buffer = '';
    if (!text) return;
    const heading = /\bHeading([1-6])\b/.exec(cls);
    out.push({ text, cls, ...(heading ? { heading: Number(heading[1]) } : {}) });
  };
  const walk = (node: Node, parent: string) => {
    if (typeof node === 'string') {
      buffer += node;
      return;
    }
    // An older text's footnote marker, a link to its note: not part of the text.
    if (node.tag === 'a' && /^ntc/.test(node.attrs.id ?? '')) return;
    if (node.tag === 'img') {
      buffer += ` ${imagePlaceholder(node.attrs.alt)} `;
      return;
    }
    if (skippedTags.has(node.tag) || hasClass(node, skipped)) return;
    if (!blockTags.has(node.tag)) {
      for (const child of node.children) walk(child, parent);
      if (hasClass(node, ['num'])) buffer += ' ';
      return;
    }
    flush(parent);
    for (const child of node.children) walk(child, classOf(node));
    flush(classOf(node));
  };
  walk(element, classOf(element));
  // Join a lone label with the block after it: "1." + "Deployers shall …" is one paragraph.
  const joined: Block[] = [];
  for (const block of out) {
    const previous = joined.at(-1);
    if (previous && previous.heading === undefined && label.test(previous.text))
      previous.text = `${previous.text} ${block.text}`;
    else joined.push({ ...block });
  }
  return joined;
};

const findAll = (root: Element, id: RegExp): { element: Element; match: RegExpExecArray }[] => {
  const found: { element: Element; match: RegExpExecArray }[] = [];
  const walk = (e: Element) => {
    const match = id.exec(e.attrs.id ?? '');
    if (match) {
      found.push({ element: e, match });
      return;
    }
    for (const child of e.children) if (typeof child !== 'string') walk(child);
  };
  walk(root);
  return found;
};

const byClass = (blocks: Block[], names: string[]) =>
  blocks.findIndex((b) => b.cls.split(/\s+/).some((c) => names.includes(c)));

/** An element's heading and subtitle, by the classes the Official Journal and consolidated texts use. */
const titled = (blocks: Block[], headingClasses: string[], subtitleClasses: string[]) => {
  const rest = [...blocks];
  const h = byClass(rest, headingClasses);
  const heading = h >= 0 ? (rest.splice(h, 1)[0] as Block).text : undefined;
  const s = byClass(rest, subtitleClasses);
  const subtitle = s >= 0 ? (rest.splice(s, 1)[0] as Block).text : undefined;
  return { heading, subtitle, rest };
};

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface Section {
  /** The heading's level, 2 to 6; an EU file has no h1. */
  level: number;
  id?: string;
  heading: string;
  paragraphs: string[];
}

/** One XHTML file: its title, its opening lines with the credit, then its sections. */
const xhtmlOf = (file: { title: string; opening: string[]; sections: Section[] }) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE html>',
    '<html xmlns="http://www.w3.org/1999/xhtml" lang="en" xml:lang="en">',
    '<head>',
    '<meta charset="utf-8"/>',
    `<title>${escape(file.title)}</title>`,
    '</head>',
    '<body>',
    ...file.opening.map((line) => `<p>${escape(line)}</p>`),
    `<p>${escape(euCredit)} Licence: ${euLicence}.</p>`,
    ...file.sections.flatMap((s) => [
      `<h${s.level}${s.id ? ` id="${escape(s.id)}"` : ''}>${escape(s.heading)}</h${s.level}>`,
      ...s.paragraphs.map((p) => `<p>${escape(p)}</p>`),
    ]),
    '</body>',
    '</html>',
    '',
  ].join('\n');

/** Articles by CELLAR's ids: art_1, art_2 and on, or art alone for an act's sole article. */
const articleSections = (root: Element): Section[] =>
  findAll(root, /^art(?:_(\d+[a-z]*))?$/).map(({ element, match }) => {
    const number = match[1];
    const { heading, subtitle, rest } = titled(blocksOf(element), articleHeadingClasses, [
      'oj-sti-art',
      'stitle-article-norm',
    ]);
    return {
      level: 2,
      id: number === undefined ? 'art' : `art_${number}`,
      heading: `${heading ?? (number === undefined ? 'Sole article' : `Article ${number}`)}${subtitle ? `: ${subtitle}` : ''}`,
      paragraphs: rest.map((b) => b.text),
    };
  });

const hasArticleIds = (sections: Section[]) =>
  sections.some((s) => s.id === 'art' || s.id?.startsWith('art_'));

const annexSections = (root: Element): Section[] =>
  findAll(root, /^anx_([IVXLCDM]+[A-Za-z]?)$/).map(({ element, match }) => {
    const number = match[1] as string;
    const { subtitle, rest } = titled(
      blocksOf(element),
      ['oj-doc-ti', 'title-annex-1'],
      ['oj-doc-ti', 'title-annex-2'],
    );
    return {
      level: 2,
      id: `anx_${number}`,
      heading: `Annex ${number}${subtitle ? `: ${subtitle}` : ''}`,
      paragraphs: rest.map((b) => b.text),
    };
  });

/** The recitals in blocks of at most 4,000 characters, each headed by its range, with the first recital's id. */
const recitalSections = (root: Element): Section[] => {
  const recitals = findAll(root, /^rct_(\d+)$/).map(({ element, match }) => ({
    number: match[1] as string,
    text: blocksOf(element)
      .map((b) => b.text)
      .join(' '),
  }));
  const groups: (typeof recitals)[] = [];
  for (const recital of recitals) {
    const group = groups.at(-1);
    const length = group ? group.reduce((n, r) => n + r.text.length + 2, 0) : 0;
    if (group && length + recital.text.length <= recitalBlockChars) group.push(recital);
    else groups.push([recital]);
  }
  return groups.map((group) => {
    const first = (group[0] as (typeof recitals)[number]).number;
    const last = (group.at(-1) as (typeof recitals)[number]).number;
    return {
      level: 2,
      id: `rct_${first}`,
      heading: first === last ? `Recital ${first}` : `Recitals ${first} to ${last}`,
      paragraphs: group.map((r) => r.text),
    };
  });
};

const articleHeadingClasses = ['ti-art', 'oj-ti-art', 'title-article-norm'];
const articleHeading = /^(?:Article\s+\d+[a-z]*|Sole Article|Single Article)\b/i;
const annexHeadingClasses = ['doc-ti', 'oj-doc-ti', 'title-annex-1'];
const annexHeading = /^ANNEX\b/i;
/** The title, the page header, the closing formula, the signature and the footnotes of an old text. */
const titleClasses = ['doc-ti', 'oj-doc-ti', 'title-doc-first', 'title-doc-last'];
const outsideTheText = [
  ...skippedClasses,
  'hd-date',
  'hd-lg',
  'hd-ti',
  'hd-oj',
  'hd-coll',
  'hd-uniq',
  'oj-hd-date',
  'oj-hd-lg',
  'oj-hd-ti',
  'oj-hd-oj',
  'oj-hd-coll',
  'oj-hd-uniq',
  'final',
  'oj-final',
  'signatory',
  'oj-signatory',
  'note',
  'oj-note',
];
const isClass = (block: Block, names: string[]) =>
  block.cls.split(/\s+/).some((c) => names.includes(c));

/** Paragraphs in sections of at most 4,000 characters under one heading, the first one plain. */
const grouped = (heading: string, paragraphs: string[]): Section[] => {
  const groups: string[][] = [];
  for (const paragraph of paragraphs) {
    const group = groups.at(-1);
    const length = group ? group.reduce((n, p) => n + p.length + 2, 0) : 0;
    if (group && length + paragraph.length <= recitalBlockChars) group.push(paragraph);
    else groups.push([paragraph]);
  }
  return groups.map((group, i) => ({
    level: 2,
    heading: i === 0 ? heading : `${heading}, part ${i + 1}`,
    paragraphs: group,
  }));
};

/**
 * An older text without CELLAR's ids, by its own Article and ANNEX headings (docs/curated-list-sources.md).
 * A title after the act's articles, such as an agreement it concludes, and an ANNEX heading each start a
 * part, and an Article heading under a part carries the part's heading, so it is never read as the act's own.
 */
const ownHeadingSections = (root: Element) => {
  const blocks = blocksOf(root, outsideTheText);
  const first = blocks.findIndex(
    (b) => isClass(b, articleHeadingClasses) && articleHeading.test(b.text),
  );
  if (first < 0) return { preamble: [], articles: [] };
  // What lies before the act's title is the page header, such as the Official Journal's flag.
  const title = blocks.slice(0, first).findIndex((b) => isClass(b, titleClasses));
  const preamble = grouped(
    'Preamble',
    blocks
      .slice(Math.max(title, 0), first)
      .flatMap((b) => (isClass(b, titleClasses) ? [] : [b.text])),
  );
  type Part = Section & { annex?: boolean; titled?: boolean; part?: boolean };
  const articles: Part[] = [];
  let part: Part | undefined;
  for (const block of blocks.slice(first)) {
    const current = articles.at(-1);
    const fresh = current !== undefined && current.paragraphs.length === 0;
    if (isClass(block, articleHeadingClasses) && articleHeading.test(block.text))
      articles.push({
        level: 2,
        heading: part ? `${part.heading}: ${block.text}` : block.text,
        paragraphs: [],
      });
    // An annex's own title right under its heading is its subtitle, even when it starts with ANNEX.
    else if (fresh && current.annex && !current.titled && isClass(block, titleClasses)) {
      current.heading = `${current.heading}: ${block.text}`;
      current.titled = true;
    } else if (isClass(block, annexHeadingClasses) && annexHeading.test(block.text)) {
      part = { level: 2, heading: block.text, paragraphs: [], annex: true };
      articles.push(part);
    } else if (isClass(block, titleClasses)) {
      // A part's title may run over several lines: "COOPERATION AGREEMENT", "between … and Morocco".
      if (fresh && current === part && !current.annex)
        current.heading = `${current.heading} ${block.text}`;
      else if (!(fresh && current === part)) {
        part = { level: 2, heading: block.text, paragraphs: [], part: true };
        articles.push(part);
      }
    } else if (
      isClass(block, ['oj-sti-art', 'sti-art', 'stitle-article-norm']) &&
      fresh &&
      current !== part
    )
      current.heading = `${current.heading}: ${block.text}`;
    else current?.paragraphs.push(block.text);
  }
  return {
    preamble,
    articles: articles.map(({ level, heading, paragraphs }) => ({ level, heading, paragraphs })),
  };
};

/** A text CELLAR serves that has none of the parts a reader needs. */
export class CellarTextRefused extends Error {
  override readonly name = 'CellarTextRefused';
}

/** What a file is written from: the work's title, CELEX and dates, as the listing gives them. */
export interface CellarWorkText {
  celex: string;
  title: string;
  date?: string;
}

/** An act nothing amends in force, read as adopted: its recitals, articles and annexes. */
export const adoptedActXhtml = (work: CellarWorkText, xhtml: string) => {
  const root = parseXhtml(xhtml);
  const recitals = recitalSections(root);
  const byIds = articleSections(root);
  const own = ownHeadingSections(root);
  const articles = hasArticleIds(byIds) ? [...byIds, ...annexSections(root)] : own.articles;
  if (articles.length === 0)
    throw new CellarTextRefused(
      `${work.celex} has no articles, by CELLAR's ids or its own headings`,
    );
  const sections = [...(recitals.length > 0 ? recitals : own.preamble), ...articles];
  return xhtmlOf({
    title: work.title,
    opening: [work.title, ...(work.date ? [`Adopted on ${work.date}.`] : [])],
    sections,
  });
};

/**
 * An amended act's articles and annexes from its consolidated text, labelled with the date it is
 * consolidated to and, when an amending act in force is newer than that, with that act, so a
 * reader knows the text may lag.
 */
export const consolidatedActXhtml = (
  work: CellarWorkText & { consolidated: { celex: string; date: string }; lateBy?: string[] },
  xhtml: string,
) => {
  const current = parseXhtml(xhtml);
  const byIds = articleSections(current);
  const articles = hasArticleIds(byIds)
    ? [...byIds, ...annexSections(current)]
    : ownHeadingSections(current).articles;
  if (articles.length === 0)
    throw new CellarTextRefused(
      `${work.celex}'s consolidated version ${work.consolidated.celex} has no articles, by CELLAR's ids or its own headings`,
    );
  const { celex, date } = work.consolidated;
  return xhtmlOf({
    title: work.title,
    opening: [
      work.title,
      `Consolidated text in force on ${date} (${celex}): the articles and annexes as amended. The recitals are in the act as adopted.`,
      ...(work.lateBy && work.lateBy.length > 0
        ? [
            `Amended since by ${work.lateBy.join(', ')}, which CELLAR has not consolidated yet: check EUR-Lex for the text in force today.`,
          ]
        : []),
    ],
    sections: articles,
  });
};

/** An amended act's recitals from the act as adopted, which are never amended. */
export const recitalsXhtml = (work: CellarWorkText, xhtml: string) => {
  const root = parseXhtml(xhtml);
  const byIds = recitalSections(root);
  // An older text's recitals are its preamble, the text before its first Article heading.
  const sections = byIds.length > 0 ? byIds : ownHeadingSections(root).preamble;
  if (sections.length === 0) throw new CellarTextRefused(`${work.celex} has no recitals`);
  return xhtmlOf({
    title: work.title,
    opening: [
      work.title,
      `The recitals of the act as adopted${work.date ? ` on ${work.date}` : ''}, which are never amended.`,
    ],
    sections,
  });
};

/**
 * A Commission document, from each file CELLAR serves in its order. Word's heading styles become
 * headings one level down, since an EU file has no h1; a file's title page and table of contents,
 * all before its first top-level heading, are left out when it has such headings. A file after the
 * first opens with its own heading, so its text never runs on under the last file's.
 */
export const commissionXhtml = (work: CellarWorkText, files: string[]) => {
  const sections: Section[] = [];
  const opening: string[] = [];
  files.forEach((file, i) => {
    const blocks = blocksOf(parseXhtml(file));
    const top = blocks.findIndex((b) => b.heading === 1);
    const kept = top >= 0 ? blocks.slice(top) : blocks;
    if (i > 0)
      sections.push({ level: 2, heading: `File ${i + 1} of ${files.length}`, paragraphs: [] });
    for (const block of kept) {
      if (block.heading !== undefined)
        sections.push({
          level: Math.min(block.heading + 1, 6),
          heading: block.text,
          paragraphs: [],
        });
      else (sections.at(-1)?.paragraphs ?? opening).push(block.text);
    }
  });
  return xhtmlOf({
    title: work.title,
    opening: [work.title, ...(work.date ? [`Adopted on ${work.date}.`] : []), ...opening],
    sections,
  });
};

/** The act's own consolidated version with the latest date that is not after today. */
export const latestConsolidation = (
  celex: string,
  candidates: string[],
  today: string,
): { celex: string; date: string } | undefined => {
  const prefix = `0${celex.slice(1)}-`;
  return candidates
    .filter((c) => c.startsWith(prefix) && /^\d{8}$/.test(c.slice(prefix.length)))
    .map((c) => {
      const d = c.slice(prefix.length);
      return { celex: c, date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` };
    })
    .filter((c) => c.date <= today)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
};
