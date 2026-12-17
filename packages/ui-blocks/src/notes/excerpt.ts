import { cleanFragment, toHtml } from './clean.js';
import type { NoteExcerpt, NoteSource } from './model.js';

/** A footnote as the answer draws it: `<sup data-citation="N">`, N its index in the answer. */
export const footnoteSelector = 'sup[data-citation]';

// What the eye or the screen reader gets beside the words: never part of the excerpt's text.
const beside = '.ds-sr-only, [aria-hidden="true"]';

const listTags = new Set(['UL', 'OL']);
const blockTags = new Set(['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE']);

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);

/**
 * The text a range chooses in an answer, as the note takes it: the answer's formatting, each
 * footnote turned into the note's own, naming its document, and the documents in the order the
 * excerpt first cites them. `sourceOf` gives the document a footnote cites, by its index in the
 * answer; a footnote with none is left out. When the range cites nothing, the footnote that ends
 * its sentence is taken, the first after the range in the same block, so a sentence chosen
 * without its mark keeps its source.
 */
export const noteExcerpt = (
  range: Range,
  root: Element,
  sourceOf: (citation: number) => NoteSource | undefined,
): NoteExcerpt | undefined => {
  const raw = range.cloneContents();
  // A range inside one list or one block clones without it: put it back, so a list stays a list
  // and a sentence stays a paragraph.
  const common = elementOf(range.commonAncestorContainer);
  let holder: Node = raw;
  if (common && root.contains(common)) {
    const block = common.closest('p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, ul, ol');
    if (block && root.contains(block)) {
      const tag = listTags.has(block.tagName)
        ? block.tagName
        : blockTags.has(block.tagName)
          ? block.tagName === 'LI'
            ? 'P'
            : block.tagName
          : 'P';
      const wrap = document.createElement(tag);
      wrap.appendChild(raw);
      holder = wrap;
    }
  }

  const sources: NoteSource[] = [];
  const keyOf = (citation: number) => {
    const source = sourceOf(citation);
    if (!source) return undefined;
    if (!sources.some((one) => one.key === source.key)) sources.push(source);
    return source.key;
  };
  const scratch = document.createElement('div');
  scratch.appendChild(holder);
  for (const sup of scratch.querySelectorAll<HTMLElement>(footnoteSelector)) {
    const key = keyOf(Number(sup.dataset.citation));
    if (key === undefined) {
      sup.remove();
      continue;
    }
    const mark = document.createElement('sup');
    mark.setAttribute('data-source', key);
    sup.replaceWith(mark);
  }

  // The sentence's own footnote, just after what was chosen.
  if (sources.length === 0) {
    const end = elementOf(range.endContainer);
    const block = end?.closest('p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th');
    if (block && root.contains(block)) {
      // The first footnote after the range's end, in the block the range ends in.
      const after = [...block.querySelectorAll<HTMLElement>(footnoteSelector)].find(
        (sup) => range.comparePoint(sup, 0) > 0,
      );
      const key = after ? keyOf(Number(after.dataset.citation)) : undefined;
      if (key !== undefined) {
        const mark = document.createElement('sup');
        mark.setAttribute('data-source', key);
        const last =
          [...scratch.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, pre')].at(-1) ??
          scratch;
        last.appendChild(mark);
      }
    }
  }

  const words = scratch.cloneNode(true) as HTMLElement;
  for (const hidden of words.querySelectorAll(`${beside}, sup`)) hidden.remove();
  const text = (words.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;

  for (const hidden of scratch.querySelectorAll(beside)) hidden.remove();
  return { html: toHtml(cleanFragment(scratch)), text, sources };
};
