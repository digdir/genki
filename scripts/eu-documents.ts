/**
 * Turns the reviewed list of EU documents (scripts/eu-documents/list.yaml) into XHTML files for the
 * eu-documents dataset in Digdir's organisation (issue 1283). The texts come from CELLAR, the Publications Office's
 * open store behind EUR-Lex, by content negotiation. Each act is written with its recital blocks,
 * articles and annexes as h2 headings that keep CELLAR's ids, so `html-parts` gives them parts and
 * `parts-section` chunks them by article; each Commission document file by file, in CELLAR's order.
 *
 * An amended act is read only in its latest consolidated version in force, and is refused rather
 * than read as adopted when that text is missing, or older than an amending act in force, so no
 * replaced article reads as current. It is two
 * files: its articles and annexes from the consolidated text, and its recitals from the act as
 * adopted, since a consolidated text has none. Every file carries its CELEX, ELI, type,
 * consolidation date and licence as meta tags, its EUR-Lex page as its canonical link, and the EU's
 * credit in its text. Nothing in a file depends on the day of the run but the version it reads.
 *
 *   npm run eu-documents -- --out <folder> [--list scripts/eu-documents/list.yaml]
 *
 * Then upload the files it names to Digdir's eu-documents dataset (docs/curated-list-sources.md).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseHtml, type DefaultTreeAdapterMap } from 'parse5';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

export const euDocumentTypes = ['act', 'communication', 'staff-working-document'] as const;
export type EuDocumentType = (typeof euDocumentTypes)[number];

const euListLine = z
  .strictObject({
    celex: z
      .string()
      .regex(/^[1-9]\d{4}[A-Z]{1,2}\d{4}$/, 'must be a CELEX number such as 32024R1689'),
    /** The short name a file is named by, such as `AI Act`. */
    name: z.string().trim().min(1).max(80),
    type: z.enum(euDocumentTypes),
    licence: z.string().trim().min(1),
    why: z.string().trim().min(1),
    /** A document served as several files: each file's name in CELLAR's order, null for the document itself. */
    files: z.array(z.string().trim().min(1).max(80).nullable()).min(1).optional(),
  })
  .refine((line) => new Set(line.files ?? []).size === (line.files ?? []).length, {
    message: 'names a file twice',
    path: ['files'],
  });
export type EuListLine = z.input<typeof euListLine>;

export interface DocumentMeta {
  eli?: string;
  date?: string;
  title?: string;
}

/** One file for the dataset: its name in the upload and its XHTML. */
export interface EuFile {
  name: string;
  xhtml: string;
}

/** The credit the EU's reuse terms ask for, and that the text was converted. */
export const euCredit =
  '© European Union, https://eur-lex.europa.eu/. Converted for search from the text CELLAR serves; only the text published in the Official Journal of the European Union is authentic.';

/** Recitals are joined into blocks of at most this many characters, the chunker's maximum. */
const recitalBlockChars = 4000;

/** The list, refused whole when a line lacks its CELEX, name, type, licence or why, or names a CELEX twice. */
export const readEuList = (text: string): EuListLine[] => {
  const parsed: unknown = parseYaml(text);
  if (!Array.isArray(parsed)) throw new Error('the EU documents list must be a list of lines');
  const seen = new Set<string>();
  return parsed.map((raw, i) => {
    const line = euListLine.safeParse(raw);
    if (!line.success) {
      const issues = line.error.issues
        .map((issue) => `${issue.path.join('.') || 'line'}: ${issue.message}`)
        .join('; ');
      throw new Error(`the EU documents list's line ${i + 1} is refused: ${issues}`);
    }
    if (seen.has(line.data.celex))
      throw new Error(`the EU documents list names ${line.data.celex} twice`);
    seen.add(line.data.celex);
    return line.data;
  });
};

/**
 * A file's name, as genki's upload keeps it (letters, digits, `.`, `_` and `-` only), so the name the
 * script prints is the one in the dataset, and a re-upload replaces the same document: the short
 * name, the part's name when there is one, and the CELEX.
 */
export const fileNameOf = (line: Pick<EuListLine, 'name' | 'celex'>, part?: string | null) =>
  `${[line.name, part ?? '', line.celex]
    .join(' ')
    .normalize('NFC')
    .replace(/[^A-Za-z0-9æøåÆØÅ._]+/g, '-')
    .replace(/^-+|-+$/g, '')}.xhtml`;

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
        children: treeOf(child.tagName === 'template' ? child.content : child),
      },
    ];
  });

export const parseXhtml = (xhtml: string): Element => ({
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
const skippedTags = new Set(['head', 'script', 'style', 'img', 'col', 'colgroup', 'svg']);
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

interface Block {
  text: string;
  cls: string;
  heading?: number;
}

/** A label that belongs at the start of the next block: "1.", "(a)", "(12)", "—". */
const label = /^(?:\(?(?:\d{1,3}[a-z]?|[a-z]{1,2}|[ivxlc]{1,6})[.)]|\(\d{1,3}[a-z]?\)|[—–•-])$/i;

/** An element's text as paragraphs, each with its class and its heading level by Word's style. */
export const blocksOf = (element: Element): Block[] => {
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
    if (skippedTags.has(node.tag) || hasClass(node, skippedClasses)) return;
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

const eurLexCelex = (celex: string) =>
  `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${celex}`;

/** The act's page as adopted: its ELI on EUR-Lex, or its CELEX page when it has none. */
const adoptedPage = (celex: string, meta: DocumentMeta) =>
  meta.eli?.startsWith('http://data.europa.eu/eli/')
    ? `https://eur-lex.europa.eu/eli/${meta.eli.slice('http://data.europa.eu/eli/'.length)}`
    : eurLexCelex(celex);

interface Section {
  /** The heading's level, 2 to 6; an EU file has no h1. */
  level: number;
  id?: string;
  heading: string;
  paragraphs: string[];
}

/** One XHTML file: its meta tags and canonical link, its opening lines with the credit, then its sections. */
const xhtmlOf = (file: {
  title: string;
  meta: Record<string, string | undefined>;
  canonical: string;
  opening: string[];
  licence: string;
  sections: Section[];
}) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE html>',
    '<html xmlns="http://www.w3.org/1999/xhtml" lang="en" xml:lang="en">',
    '<head>',
    '<meta charset="utf-8"/>',
    `<title>${escape(file.title)}</title>`,
    ...Object.entries(file.meta).flatMap(([name, content]) =>
      content ? [`<meta name="${name}" content="${escape(content)}"/>`] : [],
    ),
    `<link rel="canonical" href="${escape(file.canonical)}"/>`,
    '</head>',
    '<body>',
    ...file.opening.map((line) => `<p>${escape(line)}</p>`),
    `<p>${escape(euCredit)} Licence: ${escape(file.licence)}.</p>`,
    ...file.sections.flatMap((s) => [
      `<h${s.level}${s.id ? ` id="${escape(s.id)}"` : ''}>${escape(s.heading)}</h${s.level}>`,
      ...s.paragraphs.map((p) => `<p>${escape(p)}</p>`),
    ]),
    '</body>',
    '</html>',
    '',
  ].join('\n');

/** "Regulation (EU) 2024/1689 of …", the act's official title as CELLAR's metadata gives it. */
const officialTitle = (line: EuListLine, meta: DocumentMeta) => meta.title ?? line.celex;

const articleSections = (root: Element): Section[] =>
  findAll(root, /^art_(\d+[a-z]*)$/).map(({ element, match }) => {
    const number = match[1] as string;
    const { heading, subtitle, rest } = titled(
      blocksOf(element),
      ['oj-ti-art', 'title-article-norm'],
      ['oj-sti-art', 'stitle-article-norm'],
    );
    return {
      level: 2,
      id: `art_${number}`,
      heading: `${heading ?? `Article ${number}`}${subtitle ? `: ${subtitle}` : ''}`,
      paragraphs: rest.map((b) => b.text),
    };
  });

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

/**
 * An act's files. An act nothing amends is one file, read as adopted. An amended act is two: its
 * articles and annexes from the consolidated text, labelled with the date it is consolidated to and
 * linked to that text, and its recitals from the act as adopted, linked to the act as adopted.
 */
export const actFiles = (input: {
  line: EuListLine;
  meta: DocumentMeta;
  original: string;
  consolidated?: { celex: string; date: string; xhtml: string };
}): EuFile[] => {
  const { line, meta } = input;
  const original = parseXhtml(input.original);
  const common = { celex: line.celex, eli: meta.eli, document_type: line.type };
  const title = officialTitle(line, meta);
  const adopted = meta.date ? `Adopted on ${meta.date}.` : undefined;
  const recitals = recitalSections(original);
  if (!input.consolidated) {
    const sections = [...recitals, ...articleSections(original), ...annexSections(original)];
    if (!sections.some((s) => s.id?.startsWith('art_')))
      throw new Error(`${line.celex} has no articles CELLAR's ids name`);
    return [
      {
        name: fileNameOf(line),
        xhtml: xhtmlOf({
          title: fileNameOf(line).replace(/\.xhtml$/, ''),
          meta: { ...common, licence: line.licence },
          canonical: adoptedPage(line.celex, meta),
          opening: [title, ...(adopted ? [adopted] : [])],
          licence: line.licence,
          sections,
        }),
      },
    ];
  }
  const { celex, date, xhtml } = input.consolidated;
  const current = parseXhtml(xhtml);
  const articles = articleSections(current);
  if (articles.length === 0)
    throw new Error(
      `${line.celex}'s consolidated version ${celex} has no articles CELLAR's ids name`,
    );
  const recitalsName = fileNameOf(line, 'recitals');
  return [
    {
      name: fileNameOf(line),
      xhtml: xhtmlOf({
        title: fileNameOf(line).replace(/\.xhtml$/, ''),
        meta: { ...common, consolidated_to: date, licence: line.licence },
        canonical: eurLexCelex(celex),
        opening: [
          title,
          `Consolidated text in force on ${date} (${celex}): the articles and annexes as amended. The recitals are in ${recitalsName.replace(/\.xhtml$/, '')}.`,
        ],
        licence: line.licence,
        sections: [...articles, ...annexSections(current)],
      }),
    },
    {
      name: recitalsName,
      xhtml: xhtmlOf({
        title: recitalsName.replace(/\.xhtml$/, ''),
        meta: { ...common, licence: line.licence },
        canonical: adoptedPage(line.celex, meta),
        opening: [
          title,
          `The recitals of the act as adopted${meta.date ? ` on ${meta.date}` : ''}, which are never amended. The articles in force are in ${fileNameOf(line).replace(/\.xhtml$/, '')}.`,
        ],
        licence: line.licence,
        sections: recitals,
      }),
    },
  ];
};

/**
 * A Commission document's files, one per file CELLAR serves, named from the list. Word's heading
 * styles become headings one level down, since an EU file has no h1; a file's title page and table
 * of contents, all before its first top-level heading, are left out when it has such headings.
 */
export const commissionFiles = (input: {
  line: EuListLine;
  meta: DocumentMeta;
  parts: string[];
}): EuFile[] => {
  const { line, meta } = input;
  const names = line.files ?? [null];
  if (names.length !== input.parts.length)
    throw new Error(
      `the list names ${names.length} files for ${line.celex}, but CELLAR serves ${input.parts.length}`,
    );
  return input.parts.map((part, i) => {
    const own = names[i] ?? null;
    const blocks = blocksOf(parseXhtml(part));
    const top = blocks.findIndex((b) => b.heading === 1);
    const kept = top >= 0 ? blocks.slice(top) : blocks;
    const sections: Section[] = [];
    const opening: string[] = [];
    for (const block of kept) {
      if (block.heading !== undefined)
        sections.push({
          level: Math.min(block.heading + 1, 6),
          heading: block.text,
          paragraphs: [],
        });
      else (sections.at(-1)?.paragraphs ?? opening).push(block.text);
    }
    const name = fileNameOf(line, own);
    return {
      name,
      xhtml: xhtmlOf({
        title: name.replace(/\.xhtml$/, ''),
        meta: { celex: line.celex, eli: meta.eli, document_type: line.type, licence: line.licence },
        canonical: eurLexCelex(line.celex),
        opening: [
          own ? `${line.name}, ${own}` : line.name,
          ...(meta.title ? [meta.title] : []),
          ...(meta.date ? [`Adopted on ${meta.date}.`] : []),
          ...opening,
        ],
        licence: line.licence,
        sections,
      }),
    };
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

const sparqlEndpoint = 'https://publications.europa.eu/webapi/rdf/sparql';
const celexResource = (celex: string) => `https://publications.europa.eu/resource/celex/${celex}`;
const userAgent = 'genki-eu-documents';

const metaQuery = (celex: string) => `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
SELECT ?eli ?date ?title ?cons ?amended_by ?amended_in_force WHERE {
  ?w cdm:resource_legal_id_celex "${celex}"^^xsd:string .
  OPTIONAL { ?w cdm:resource_legal_eli ?eli }
  OPTIONAL { ?w cdm:work_date_document ?date }
  OPTIONAL { ?e cdm:expression_belongs_to_work ?w ;
               cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ;
               cdm:expression_title ?title }
  OPTIONAL { ?c cdm:act_consolidated_consolidates_resource_legal ?w ; cdm:resource_legal_id_celex ?cons }
  OPTIONAL { ?a cdm:resource_legal_amends_resource_legal ?w ; cdm:resource_legal_id_celex ?amended_by .
             OPTIONAL { ?a cdm:resource_legal_date_entry-into-force ?amended_in_force } }
}`;

const sparqlResult = z.object({
  results: z.object({
    bindings: z.array(z.record(z.string(), z.object({ value: z.string() }))),
  }),
});

export type Fetcher = (
  url: string,
  init?: { headers?: Record<string, string>; redirect?: 'manual' },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

const cellarHost = 'publications.europa.eu';

/** A CELLAR address over https: CELLAR links and redirects to its own http addresses. */
const overHttps = (url: string) => {
  const parsed = new URL(url);
  if (parsed.hostname !== cellarHost) return undefined;
  parsed.protocol = 'https:';
  return parsed.href;
};

/** A document's files, fetched from CELLAR one request at a time. */
export const documentFiles = async (
  line: EuListLine,
  options: { fetch: Fetcher; today: string; pauseMs?: number },
): Promise<EuFile[]> => {
  const pause = () =>
    options.pauseMs ? new Promise((r) => setTimeout(r, options.pauseMs)) : Promise.resolve();
  /** One request over https, following CELLAR's redirects to its own files over https too. */
  const get = async (url: string, accept: string, celex = line.celex) => {
    let at = url;
    for (let hops = 0; ; hops++) {
      const response = await options.fetch(at, {
        headers: { Accept: accept, 'Accept-Language': 'eng', 'User-Agent': userAgent },
        redirect: 'manual',
      });
      await pause();
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get('location') ?? '';
      const next = hops < 5 ? overHttps(new URL(location, at).href) : undefined;
      if (!next) throw new Error(`CELLAR redirects ${celex} to ${location}, which is not read`);
      at = next;
    }
  };

  const sparql = await get(
    `${sparqlEndpoint}?query=${encodeURIComponent(metaQuery(line.celex))}`,
    'application/sparql-results+json',
  );
  if (sparql.status !== 200)
    throw new Error(`CELLAR's SPARQL endpoint answered ${sparql.status} for ${line.celex}`);
  const bindings = sparqlResult.parse(JSON.parse(await sparql.text())).results.bindings;
  const first = (key: string) => bindings.map((b) => b[key]?.value).find((v) => v);
  const meta: DocumentMeta = {
    ...(first('eli') ? { eli: first('eli') } : {}),
    ...(first('date') ? { date: (first('date') as string).slice(0, 10) } : {}),
    ...(first('title') ? { title: first('title') } : {}),
  };
  const all = (key: string) => [
    ...new Set(bindings.map((b) => b[key]?.value).filter((v): v is string => !!v)),
  ];
  const consolidations = all('cons');
  const amendedBy = all('amended_by');
  /**
   * Each amending act's latest date of entry into force up to the day of the run. CELLAR gives an
   * act several when parts of it apply later, and each one passed is an amendment in force.
   */
  const inForce = new Map<string, string>();
  for (const b of bindings) {
    const act = b.amended_by?.value;
    const date = b.amended_in_force?.value.slice(0, 10);
    if (act && date && date <= options.today && date > (inForce.get(act) ?? ''))
      inForce.set(act, date);
  }

  /** One document's files: one when CELLAR answers 200, each listed item in order when it answers 300. */
  const xhtmlFiles = async (celex: string) => {
    const response = await get(celexResource(celex), 'application/xhtml+xml', celex);
    const body = await response.text();
    if (response.status === 200) return [body];
    if (response.status !== 300)
      throw new Error(`CELLAR answered ${response.status} for the XHTML of ${celex}`);
    const items = [
      ...body.matchAll(
        /<li title="item"><a href="([^"]+)">[\s\S]*?<li title="stream_order"[^>]*>(\d+)<\/li>/g,
      ),
    ]
      .map((m) => ({ url: overHttps(m[1] as string), order: Number(m[2]) }))
      .sort((a, b) => a.order - b.order);
    if (items.length === 0) throw new Error(`CELLAR listed no XHTML files for ${celex}`);
    const parts: string[] = [];
    for (const item of items) {
      if (!item.url) throw new Error(`CELLAR lists a file of ${celex} outside ${cellarHost}`);
      const part = await get(item.url, 'application/xhtml+xml', celex);
      if (part.status !== 200)
        throw new Error(`CELLAR answered ${part.status} for ${item.url} of ${celex}`);
      parts.push(await part.text());
    }
    return parts;
  };

  /** An act's text is one file: one CELLAR serves in several is refused, never cut to its first. */
  const oneFile = async (celex: string) => {
    const parts = await xhtmlFiles(celex);
    if (parts.length !== 1)
      throw new Error(
        `CELLAR serves ${parts.length} files for ${celex}, and an act is read from one; ${line.celex} is refused`,
      );
    return parts[0] as string;
  };

  if (line.type !== 'act')
    return commissionFiles({ line, meta, parts: await xhtmlFiles(line.celex) });
  const original = await oneFile(line.celex);
  // An act nothing amends is read as adopted: its consolidated versions say the same, and some have no English text.
  if (amendedBy.length === 0) return actFiles({ line, meta, original });
  // An amended act is read only in its consolidated text, never as adopted, so no replaced article reads as current.
  const version = latestConsolidation(line.celex, consolidations, options.today);
  if (!version)
    throw new Error(
      `${line.celex} is amended by ${amendedBy.join(', ')}, but CELLAR has no consolidated version in force`,
    );
  // An amending act in force after the version's date means CELLAR has not consolidated it yet.
  for (const [act, date] of [...inForce].sort(([a], [b]) => a.localeCompare(b)))
    if (date > version.date)
      throw new Error(
        `${act} has amended ${line.celex} since ${date}, but its latest consolidated version ${version.celex} is dated ${version.date}; ${line.celex} is refused until CELLAR consolidates it`,
      );
  const consolidated = await oneFile(version.celex).then(
    (text) => text,
    (error: unknown) => {
      throw new Error(
        `${line.celex} is amended, and its consolidated version ${version.celex} could not be read: ${(error as Error).message}`,
      );
    },
  );
  return actFiles({
    line,
    meta,
    original,
    consolidated: { ...version, xhtml: consolidated },
  });
};

/** The upload cap for a file in a dataset (ADR 0039). */
const uploadMaxBytes = 50 * 1024 * 1024;

const main = async () => {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const out = option('--out');
  if (!out) {
    console.error('usage: npm run eu-documents -- --out <folder> [--list <list.yaml>]');
    process.exit(2);
  }
  const listPath =
    option('--list') ??
    join(fileURLToPath(new URL('.', import.meta.url)), 'eu-documents', 'list.yaml');
  const list = readEuList(readFileSync(listPath, 'utf8'));
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' });
  const files: EuFile[] = [];
  for (const line of list)
    files.push(...(await documentFiles(line, { fetch, today, pauseMs: 1000 })));
  const tooLarge = files.filter((f) => Buffer.byteLength(f.xhtml, 'utf8') > uploadMaxBytes);
  if (tooLarge.length > 0)
    throw new Error(`files over the upload cap: ${tooLarge.map((f) => f.name).join(', ')}`);
  mkdirSync(out, { recursive: true });
  for (const file of files) {
    writeFileSync(join(out, file.name), file.xhtml);
    console.log(file.name);
  }
  console.log(
    `wrote ${files.length} files from ${list.length} documents to ${out}. Upload exactly these to Digdir's eu-documents dataset, delete any file there not named above, and run the eu-documents pipeline.`,
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
