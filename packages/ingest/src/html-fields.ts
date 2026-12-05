/**
 * The fields an HTML page gives from its own content (issue 1307), beside the meta tags of
 * `html-meta.ts`. A pipeline names them in two ways:
 *
 * - `labels`: a field name for a label the page prints next to its value, in a table row (the
 *   first cell is the label, the next the value), a `dt` and its `dd`, or a paragraph that starts
 *   with a `strong` label. Labels match whatever their case, spacing or trailing colon.
 * - `select`: a field name for a CSS selector, whose first matching element with text gives the value.
 *   Only tag, `.class`, `#id` and the descendant space are read: anything else is refused when the
 *   pipeline is saved.
 *
 * A value is kept as a field only when it is not empty and at most 2,000 characters, as a meta
 * tag's is. Which names a pipeline may give is checked where the pipeline is saved.
 */
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { isReservedFieldName } from './html-meta.js';

type Element = DefaultTreeAdapterMap['element'];
type Node = DefaultTreeAdapterMap['childNode'];
type Parent = DefaultTreeAdapterMap['parentNode'];

/** The longest value kept: a field, not a text. */
const maxValueLength = 2000;

/** One compound of a selector: an optional tag with any classes and ids. */
interface Compound {
  tag?: string;
  classes: string[];
  ids: string[];
}

const name = '[A-Za-z_][A-Za-z0-9_-]*';
const compoundPattern = new RegExp(`^(${name})?((?:[.#]${name})*)$`);

const compoundOf = (text: string): Compound | undefined => {
  const match = compoundPattern.exec(text);
  if (!match || text === '') return undefined;
  const parts = match[2]?.match(new RegExp(`[.#]${name}`, 'g')) ?? [];
  return {
    ...(match[1] ? { tag: match[1].toLowerCase() } : {}),
    classes: parts.filter((p) => p.startsWith('.')).map((p) => p.slice(1)),
    ids: parts.filter((p) => p.startsWith('#')).map((p) => p.slice(1)),
  };
};

/** A selector's compounds from outermost to innermost, or undefined when it reads more. */
const selectorOf = (selector: string): Compound[] | undefined => {
  const words = selector.trim().split(/\s+/);
  if (selector.length > 200 || words[0] === '') return undefined;
  const compounds = words.map(compoundOf);
  return compounds.every((c) => c !== undefined) ? compounds : undefined;
};

/** Whether a selector uses only what `selectFields` reads: tag, class, id and descendant. */
export const isSupportedSelector = (selector: string): boolean =>
  selectorOf(selector) !== undefined;

const attributeOf = (element: Element, attribute: string) =>
  element.attrs.find((a) => a.name === attribute)?.value;

const isElement = (node: Node): node is Element => 'tagName' in node;

/** Every element in document order, each with its ancestors outermost first. */
const elementsOf = function* (
  node: Parent,
  ancestors: Element[] = [],
): Generator<[Element, Element[]]> {
  for (const child of node.childNodes) {
    if (!isElement(child)) continue;
    yield [child, ancestors];
    // A template's content is not part of the page.
    if (child.tagName !== 'template') yield* elementsOf(child, [...ancestors, child]);
  }
};

/** Elements whose text stands apart from the text around them; inline ones run on, as `32024<span>R1689</span>`. */
const blockTags = new Set(
  (
    'address article aside blockquote br dd details div dl dt figcaption figure footer h1 h2 h3 h4 ' +
    'h5 h6 header hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul'
  ).split(' '),
);

const textOf = (node: Node): string => {
  if (node.nodeName === '#text') return (node as DefaultTreeAdapterMap['textNode']).value;
  if (!isElement(node) || node.tagName === 'script' || node.tagName === 'style') return '';
  const text = node.childNodes.map(textOf).join('');
  return blockTags.has(node.tagName) ? ` ${text} ` : text;
};

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A label as it is compared: case, spacing and a trailing colon do not count. */
const labelKey = (text: string) => clean(text).replace(/\s*:$/, '').toLowerCase();

const keepable = (value: string) => value !== '' && value.length <= maxValueLength;

const matches = (element: Element, compound: Compound) => {
  if (compound.tag && element.tagName !== compound.tag) return false;
  const classes = (attributeOf(element, 'class') ?? '').split(/\s+/);
  const id = attributeOf(element, 'id');
  return compound.classes.every((c) => classes.includes(c)) && compound.ids.every((i) => i === id);
};

/** Whether the element matches the last compound and its ancestors match the rest, in order. */
const selects = (element: Element, ancestors: Element[], compounds: Compound[]) => {
  const last = compounds.at(-1);
  if (!last || !matches(element, last)) return false;
  let at = ancestors.length - 1;
  for (let i = compounds.length - 2; i >= 0; i -= 1) {
    const compound = compounds[i] as Compound;
    while (at >= 0 && !matches(ancestors[at] as Element, compound)) at -= 1;
    if (at < 0) return false;
    at -= 1;
  }
  return true;
};

const childElements = (element: Element) => element.childNodes.filter(isElement);

/** The label and value pairs an element gives, when it is one of the three shapes read. */
const pairOf = (element: Element): [string, string] | undefined => {
  if (element.tagName === 'tr') {
    const cells = childElements(element).filter((c) => c.tagName === 'td' || c.tagName === 'th');
    const [label, value] = cells;
    return label && value ? [textOf(label), textOf(value)] : undefined;
  }
  if (element.tagName === 'dt') {
    const parent = element.parentNode as Element;
    const siblings = childElements(parent);
    const next = siblings[siblings.indexOf(element) + 1];
    return next?.tagName === 'dd' ? [textOf(element), textOf(next)] : undefined;
  }
  if (element.tagName === 'p') {
    const first = element.childNodes.find(
      (c) => !(c.nodeName === '#text' && clean(textOf(c)) === ''),
    );
    if (!first || !isElement(first) || (first.tagName !== 'strong' && first.tagName !== 'b'))
      return undefined;
    const rest = element.childNodes.slice(element.childNodes.indexOf(first) + 1);
    // `<strong>Celexnr.</strong>: 32024R1689` puts the label's colon after the strong.
    return [textOf(first), rest.map(textOf).join('').replace(/^\s*:/, '')];
  }
  return undefined;
};

/** The fields the named labels give, the first of each label. */
export const labelFields = (
  html: string,
  labels: Readonly<Record<string, string>>,
): Record<string, string> => {
  const wanted = new Map<string, string[]>();
  // A name the source or search sets itself is never kept, as in `htmlMeta`, even from a caller
  // that skips the pipeline's own check.
  for (const [field, label] of Object.entries(labels)) {
    if (isReservedFieldName(field)) continue;
    const key = labelKey(label);
    wanted.set(key, [...(wanted.get(key) ?? []), field]);
  }
  const fields: Record<string, string> = {};
  if (wanted.size === 0) return fields;
  const seen = new Set<string>();
  for (const [element] of elementsOf(parse(html))) {
    const pair = pairOf(element);
    if (!pair) continue;
    const key = labelKey(pair[0]);
    const names = wanted.get(key);
    if (!names || seen.has(key)) continue;
    const value = clean(pair[1]);
    if (!keepable(value)) continue;
    seen.add(key);
    for (const field of names) fields[field] = value;
  }
  return fields;
};

/** The fields the named selectors give, from each one's first matching element with text. */
export const selectFields = (
  html: string,
  select: Readonly<Record<string, string>>,
): Record<string, string> => {
  const wanted = Object.entries(select).flatMap(([field, selector]) => {
    if (isReservedFieldName(field)) return [];
    const compounds = selectorOf(selector);
    return compounds ? [{ field, compounds }] : [];
  });
  const fields: Record<string, string> = {};
  if (wanted.length === 0) return fields;
  for (const [element, ancestors] of elementsOf(parse(html))) {
    for (const { field, compounds } of wanted) {
      if (Object.hasOwn(fields, field) || !selects(element, ancestors, compounds)) continue;
      const value = clean(textOf(element));
      if (keepable(value)) fields[field] = value;
    }
  }
  return fields;
};
