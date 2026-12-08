/**
 * The meta tags an HTML or XHTML file gives as its document's fields, and its canonical link
 * (issue 1283). A pipeline's upload or website source names the tags it keeps in `meta`; a tag it
 * does not name is not kept. The canonical link is kept only when it is a web address.
 */
import { parse, type DefaultTreeAdapterMap } from 'parse5';

type Element = DefaultTreeAdapterMap['element'];
type Parent = DefaultTreeAdapterMap['parentNode'];

/** The fields a document's source sets itself, which a meta tag may never replace. */
export const builtInFieldNames: readonly string[] = [
  'id',
  'doc_num',
  'title',
  'path',
  'url',
  'type',
  'sha256',
  'lastmod',
  'language',
  'total_chunks',
];

/**
 * The names search reads from a hit's fields besides a document's own: each chunk's metadata and
 * its place (page, file, heading path, file link, element id), and the stored row's own columns.
 * A meta tag may never set one of these either, or a file could set the link a source opens.
 */
export const hitFieldNames: readonly string[] = [
  'metadata',
  'fileUrl',
  'file',
  'files',
  'page',
  'pageEnd',
  'headingPath',
  'element_id',
  'ingested_at',
  'owner_orgnr',
];

const reservedNames = new Set([...builtInFieldNames, ...hitFieldNames].map((n) => n.toLowerCase()));

/** Whether a meta tag name is one a source or search sets itself, in any case. */
export const isReservedFieldName = (name: string) => reservedNames.has(name.toLowerCase());

/** The longest meta value kept: a field, not a text. */
const maxValueLength = 2000;

export interface HtmlMeta {
  fields: Record<string, string>;
  canonical?: string;
}

const attributeOf = (element: Element, name: string) =>
  element.attrs.find((a) => a.name === name)?.value;

const elementsOf = function* (node: Parent): Generator<Element> {
  for (const child of node.childNodes) {
    if (!('tagName' in child)) continue;
    yield child;
    // A template's content is not part of the page.
    if (child.tagName !== 'template') yield* elementsOf(child);
  }
};

const webAddress = (href: string) => {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' ? href : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The named meta tags' values, the first of each name, and the first canonical web address. A name
 * a source or search sets itself is never kept, even when a caller names it.
 */
export const htmlMeta = (html: string, names: readonly string[]): HtmlMeta => {
  const wanted = new Map(names.map((name) => [name.toLowerCase(), name]));
  const fields: Record<string, string> = {};
  let canonical: string | undefined;
  for (const element of elementsOf(parse(html))) {
    if (element.tagName === 'meta') {
      const name = wanted.get((attributeOf(element, 'name') ?? '').trim().toLowerCase());
      const content = (attributeOf(element, 'content') ?? '').trim();
      if (
        name &&
        !isReservedFieldName(name) &&
        !Object.hasOwn(fields, name) &&
        content !== '' &&
        content.length <= maxValueLength
      )
        fields[name] = content;
    } else if (element.tagName === 'link' && canonical === undefined) {
      const rel = (attributeOf(element, 'rel') ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('canonical'))
        canonical = webAddress((attributeOf(element, 'href') ?? '').trim());
    }
  }
  return { fields, ...(canonical ? { canonical } : {}) };
};
