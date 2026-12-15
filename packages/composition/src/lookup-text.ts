import { hasher } from '@genai/crypto-policy/node';
import type { Localized } from '@genai/port-tools';

/**
 * What a data tool's source in «Kilder» says (#758): Markdown in bokmål and English, built from the
 * tool's own result, never from the model's text.
 */

/** The same call gives the same id, for a lookup the answer gets no [T] marker for. */
export const lookupId = (tool: string, input: unknown) =>
  `${tool}:${hasher('content').update(JSON.stringify(input)).digest('hex').slice(0, 16)}`;

// What Markdown would read as markup, written as itself: «&» too, so «&lt;» is not read as «<».
const markup = /[\\`*_[\]<>|#~&]/g;

/**
 * Text from the data or the model as plain text in Markdown, on one line: a name with «_», «*» or
 * «&lt;» stays a name, and one that starts «1. » or «- » is not read as a list item.
 */
export const plainMarkdown = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(markup, (c) => `\\${c}`)
    .replace(/^(\d+)([.)])(?= |$)/, '$1\\$2')
    .replace(/^([-+])(?= |$)/, '\\$1');

const cell = plainMarkdown;

/** A Markdown table, its cells as plain text. */
export const table = (head: string[], rows: string[][]) =>
  [
    `| ${head.map(cell).join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
  ].join('\n');

const group = (digits: string, separator: string) =>
  digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);

// A space a line never breaks at, so a narrow «Kilder» never splits an amount.
const nbsp = '\u00a0';

/** A kroner amount as the tool gives it, «4500001.50», as «4 500 001,50 kr» and «NOK 4,500,001.50». */
export const amount = (kroner: string): Localized => {
  const negative = kroner.startsWith('-');
  const [whole = '0', ore = '00'] = kroner.replace(/^-/, '').split('.');
  const sign = negative ? '-' : '';
  return {
    nb: `${sign}${group(whole, nbsp)},${ore}${nbsp}kr`,
    en: `${sign}NOK${nbsp}${group(whole, ',')}.${ore}`,
  };
};

/**
 * Words the model chose, «julebord», on one line with whitespace collapsed (#758). In a source's
 * Markdown text pass `markdown`, so they cannot draw a row or a heading in text that says no AI
 * wrote it; a title is plain text and keeps them as they are.
 */
export const quoted = (words: string, markdown = false): Localized => {
  const line = words.replace(/\s+/g, ' ').trim();
  const plain = markdown ? plainMarkdown(line) : line;
  return { nb: `«${plain}»`, en: `"${plain}"` };
};

/** Both languages at once: `both((l) => …)` gives `{ nb, en }`. */
export const both = (text: (language: 'nb' | 'en') => string): Localized => ({
  nb: text('nb'),
  en: text('en'),
});
