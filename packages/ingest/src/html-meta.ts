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

/** The named meta tags' values, the first of each name, and the first canonical web address. */
export const htmlMeta = (html: string, names: readonly string[]): HtmlMeta => {
  const wanted = new Map(names.map((name) => [name.toLowerCase(), name]));
  const fields: Record<string, string> = {};
  let canonical: string | undefined;
  for (const element of elementsOf(parse(html))) {
    if (element.tagName === 'meta') {
      const name = wanted.get((attributeOf(element, 'name') ?? '').trim().toLowerCase());
      const content = (attributeOf(element, 'content') ?? '').trim();
      if (name && !(name in fields) && content !== '' && content.length <= maxValueLength)
        fields[name] = content;
    } else if (element.tagName === 'link' && canonical === undefined) {
      const rel = (attributeOf(element, 'rel') ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('canonical'))
        canonical = webAddress((attributeOf(element, 'href') ?? '').trim());
    }
  }
  return { fields, ...(canonical ? { canonical } : {}) };
};
