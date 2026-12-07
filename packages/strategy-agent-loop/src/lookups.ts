import { createTranslator, defineCatalogue, type Translation } from '@genai/i18n';
import type { LookupSource, Source } from '@genai/port-tools';
import type { SourceRecord } from './sources.js';

/**
 * Sources from a tool's own data (#758): a register lookup or a sum in the accounts is the tool
 * source of its call, cited [T1] like any tool result, and listed in «Kilder» unnumbered when the
 * answer does not cite it.
 */

const nb = defineCatalogue({
  lookup: { step: 'Slo opp i {source}' },
});

const en = {
  lookup: { step: 'Looked up {source}' },
} satisfies Translation<typeof nb>;

export const lookupCatalogues = { nb, en };

type Language = 'nb' | 'en';

const languageOf = (language: string): Language => (language === 'en' ? 'en' : 'nb');

/** The step's title in «Fremgangsmåte» and the run view, «Slo opp i Statsregnskapet (DFØ)». */
export const lookupLabel = (language: string, source: string) =>
  createTranslator({ nb, en }, languageOf(language))('lookup.step', { source });

export const isLookup = (s: Source): s is Source & { lookup: LookupSource } =>
  s.lookup !== undefined;

/**
 * The source in the answer's language: the tool's text ending with the cite line and the credit,
 * so a client that knows nothing of lookups still shows where the data is from. Its id is the
 * tool's own until the call gets a [T] marker, which gives it the run's tool id.
 */
export const lookupRecord = (
  s: Source & { lookup: LookupSource },
  language: string,
): SourceRecord => {
  const at = languageOf(language);
  const { lookup } = s;
  return {
    chunkId: s.id,
    document: s.id,
    title: lookup.title[at],
    ...(s.url === undefined ? {} : { url: s.url }),
    kind: 'lookup',
    credit: {
      text: lookup.credit.text[at],
      ...(lookup.credit.licence === undefined ? {} : { licence: lookup.credit.licence }),
      ...(lookup.credit.url === undefined ? {} : { url: lookup.credit.url }),
    },
    text: `${lookup.text[at]}\n\n${lookup.cite[at]}\n${lookup.credit.text[at]}`,
  };
};

/**
 * The lookups the answer does not cite, listed after its sources so an answer from a data tool
 * alone still has one (#700). The same lookup twice in a run is listed once.
 */
export const uncitedLookups = (
  lookups: readonly SourceRecord[],
  cited: readonly SourceRecord[],
): SourceRecord[] => {
  const seen = new Set(cited.map((s) => `${s.title}\n${s.text}`));
  return lookups.filter((s) => {
    const key = `${s.title}\n${s.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
