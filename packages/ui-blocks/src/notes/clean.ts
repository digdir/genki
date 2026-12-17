// The note holds only the formatting the answer has: headings, paragraphs, lists, quotes, rules,
// links, emphasis and code, and its footnotes. Everything else is unwrapped to its words, so what
// is pasted or brought in cannot carry a script, a style or a stray separator into the note.

const blocks = new Set(['p', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'pre', 'section']);
const inline = new Set(['strong', 'em', 'code', 'a', 'br', 'sup']);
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
    // A line the reader typed, as the browser wraps it, is a paragraph; a `div` holding blocks is
    // only a wrapper.
    const tag =
      raw === 'div'
        ? child.querySelector(
            'p, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, pre, section, div',
          )
          ? 'div'
          : 'p'
        : (renamed[raw] ?? raw);
    if (tag === 'sup') {
      // Only a footnote of the note: a key, and its number drawn by `numberSources`.
      const key = child.getAttribute('data-source');
      if (key) {
        const sup = doc.createElement('sup');
        sup.setAttribute('data-source', key);
        sup.setAttribute('contenteditable', 'false');
        sup.textContent = child.textContent ?? '';
        into.appendChild(sup);
      }
      continue;
    }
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

/**
 * Numbers the note's footnotes 1, 2, 3 by the document each cites, in the order they first appear,
 * and gives the keys in that order: the source list is the documents the text still cites.
 */
export const numberSources = (root: ParentNode): string[] => {
  const order: string[] = [];
  for (const sup of root.querySelectorAll<HTMLElement>('sup[data-source]')) {
    const key = sup.dataset.source ?? '';
    if (!order.includes(key)) order.push(key);
    const number = String(order.indexOf(key) + 1);
    if (sup.textContent !== number) sup.textContent = number;
  }
  return order;
};

/** The note's text for a plain paste: each footnote as `[1]`, blocks on lines of their own. */
export const plainText = (root: HTMLElement) => {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const sup of copy.querySelectorAll('sup[data-source]'))
    sup.textContent = `[${sup.textContent}]`;
  for (const li of copy.querySelectorAll('li')) li.prepend('- ');
  for (const block of copy.querySelectorAll('p, h2, h3, h4, li, blockquote, pre, hr'))
    block.append('\n');
  return (copy.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
};

/**
 * What a paste puts in the note: only what the note allows, and no footnote of a document the note
 * does not know, which would number a source the list cannot name.
 */
export const pastedHtml = (
  html: string,
  text: string,
  known: Readonly<Record<string, unknown>>,
) => {
  const template = document.createElement('template');
  if (html) template.innerHTML = html;
  else template.content.append(text);
  const clean = cleanFragment(template.content);
  for (const sup of clean.querySelectorAll<HTMLElement>('sup[data-source]'))
    if (!Object.hasOwn(known, sup.dataset.source ?? '')) sup.remove();
  return toHtml(clean);
};
