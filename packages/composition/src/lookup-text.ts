import { createHash } from 'node:crypto';
import type { Localized } from '@genai/port-tools';

/**
 * What a data tool's source in «Kilder» says (#758): Markdown in bokmål and English, built from the
 * tool's own result, never from the model's text.
 */

/** The same call gives the same id, so asking twice in a run lists one source. */
export const lookupId = (tool: string, input: unknown) =>
  `${tool}:${createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 16)}`;

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

/** A Markdown table, its cells with pipes escaped. */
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

// What Markdown would read as markup, written as itself.
const markup = /[\\`*_[\]<>|#~]/g;

/**
 * Words the model chose, «julebord», as plain text on one line: whitespace collapsed and Markdown
 * escaped, so they cannot draw a row or a heading in text that says no AI wrote it (#758).
 */
export const quoted = (words: string): Localized => {
  const plain = words
    .replace(/\s+/g, ' ')
    .trim()
    .replace(markup, (c) => `\\${c}`);
  return { nb: `«${plain}»`, en: `"${plain}"` };
};

/** Both languages at once: `both((l) => …)` gives `{ nb, en }`. */
export const both = (text: (language: 'nb' | 'en') => string): Localized => ({
  nb: text('nb'),
  en: text('en'),
});
