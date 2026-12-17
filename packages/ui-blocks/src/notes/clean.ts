import type { NoteOrigin } from './model.js';

// The note keeps only the answer's formatting; everything else becomes its words.

const blocks = new Set(['p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'pre', 'section']);
const inline = new Set(['strong', 'em', 'code', 'a', 'br']);
const renamed: Record<string, string> = {
  h1: 'h2',
  h5: 'h4',
  h6: 'h4',
  b: 'strong',
  i: 'em',
  tr: 'p',
};
// Drawn for the eye or the screen reader beside the text, never part of it.
const dropped = new Set(['script', 'style', 'template', 'button', 'svg', 'img', 'figure', 'input']);

const safeHref = (href: string | null) =>
  href !== null && /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : undefined;

const cleanInto = (from: Node, into: Node, doc: Document) => {
  for (const child of [...from.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) {
      into.appendChild(doc.createTextNode(child.textContent ?? ''));
      continue;
    }
    if (!(child instanceof Element)) continue;
    const raw = child.tagName.toLowerCase();
    if (dropped.has(raw) || child.getAttribute('aria-hidden') === 'true') continue;
    if (raw === 'hr') {
      into.appendChild(doc.createElement('hr'));
      continue;
    }
    if (raw === 'td' || raw === 'th') {
      cleanInto(child, into, doc);
      into.appendChild(doc.createTextNode(' '));
      continue;
    }
    // A typed line (a `div`) is a paragraph; a `div` holding blocks is only a wrapper.
    const tag =
      raw === 'div'
        ? child.querySelector(
            'p, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, pre, section, div',
          )
          ? 'div'
          : 'p'
        : (renamed[raw] ?? raw);
    // No footnotes in the note: its sources are listed under it.
    if (tag === 'sup') continue;
    if (!blocks.has(tag) && !inline.has(tag)) {
      cleanInto(child, into, doc);
      continue;
    }
    const element = doc.createElement(tag);
    if (tag === 'a') {
      const href = safeHref(child.getAttribute('href'));
      if (!href) {
        cleanInto(child, into, doc);
        continue;
      }
      element.setAttribute('href', href);
      element.setAttribute('rel', 'noreferrer');
    }
    if (tag === 'section') {
      const origin = child.getAttribute('data-origin');
      if (origin && /^\d+$/.test(origin)) element.setAttribute('data-origin', origin);
    }
    cleanInto(child, element, doc);
    into.appendChild(element);
  }
};

// A block with no words left, as a list item cut at its start: the stray bullet of a careless copy.
const prune = (root: Node) => {
  for (const child of [...root.childNodes]) {
    if (!(child instanceof Element)) continue;
    prune(child);
    const tag = child.tagName.toLowerCase();
    if (blocks.has(tag) && !child.textContent?.trim() && !child.querySelector('hr')) child.remove();
  }
};

/** The note's own HTML from any HTML: only what the note allows, and no empty blocks. */
export const cleanFragment = (from: Node, doc: Document = document): DocumentFragment => {
  const out = doc.createDocumentFragment();
  cleanInto(from, out, doc);
  prune(out);
  return out;
};

export const toHtml = (fragment: Node) => {
  const holder = document.createElement('div');
  holder.appendChild(fragment.cloneNode(true));
  return holder.innerHTML;
};

/** HTML as the note keeps it, from a string that may come from storage or a paste. */
export const cleanHtml = (html: string) => {
  const template = document.createElement('template');
  template.innerHTML = html;
  return toHtml(cleanFragment(template.content));
};

/** The keys of the documents behind the brought-in text still in the note, in its order. */
export const citedSources = (root: ParentNode, origins: readonly NoteOrigin[]): string[] => {
  const order: string[] = [];
  for (const section of root.querySelectorAll<HTMLElement>('section[data-origin]'))
    for (const key of origins[Number(section.dataset.origin)]?.sources ?? [])
      if (!order.includes(key)) order.push(key);
  return order;
};

/** The note's text for a plain paste, blocks on lines of their own. */
export const plainText = (root: HTMLElement) => {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const li of copy.querySelectorAll('li')) li.prepend('- ');
  for (const block of copy.querySelectorAll('p, h2, h3, h4, li, blockquote, pre, hr'))
    block.append('\n');
  return (copy.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
};

/** A paste, cleaned. */
export const pastedHtml = (html: string, text: string) => {
  const template = document.createElement('template');
  if (html) template.innerHTML = html;
  else template.content.append(text);
  return toHtml(cleanFragment(template.content));
};
