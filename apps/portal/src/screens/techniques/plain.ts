type Plain = Record<'nb' | 'en', { name: string; line: string }>;

const digdirTechniques: Record<string, Plain> = {
  agent: {
    nb: { name: 'Agent', line: 'Søker og leser i runder til den har nok, og svarer med kilder.' },
    en: {
      name: 'Agent',
      line: 'Searches and reads in rounds until it has enough, then answers with sources.',
    },
  },
  'deep-research': {
    nb: {
      name: 'Dyp research',
      line: 'Leser mange dokumenter og setter funnene i en tabell med kilde i hver celle.',
    },
    en: {
      name: 'Deep research',
      line: 'Reads many documents and puts the findings in a table with a source in every cell.',
    },
  },
  sparring: {
    nb: {
      name: 'Sparring',
      line: 'Svarer raskt eller grundig, viser en plan ved brede spørsmål og kan skrive om svaret.',
    },
    en: {
      name: 'Sparring',
      line: 'Answers fast or thoroughly, shows a plan for broad questions and can rewrite the answer.',
    },
  },
  'ka-agent': {
    nb: {
      name: 'Agent med kontroll',
      line: 'Agent som søker, leser og svarer med kilder, og kontrollerer påstandene før svaret.',
    },
    en: {
      name: 'Agent with checks',
      line: 'An agent that searches, reads and answers with sources, and checks the claims before the answer.',
    },
  },
  'ka-svar': {
    nb: {
      name: 'KA-svar',
      line: 'Søker og leser kort, og svarer med kontrollerte kilder.',
    },
    en: {
      name: 'KA answer',
      line: 'Searches and reads briefly, and answers with checked sources.',
    },
  },
  'fact-check': {
    nb: {
      name: 'Faktasjekk',
      line: 'Sjekker en påstand mot kildene og viser hvilke deler de støtter.',
    },
    en: {
      name: 'Fact check',
      line: 'Checks a claim against the sources and shows which parts they support.',
    },
  },
  'scope-router': {
    nb: {
      name: 'Sorter spørsmålet',
      line: 'Svarer bare på det kildene dekker, og sier fra om resten.',
    },
    en: {
      name: 'Sort the question',
      line: 'Answers only what the sources cover and says so about the rest.',
    },
  },
  'search-only': {
    nb: { name: 'Bare søk', line: 'Finner og rangerer kildene uten å skrive et svar.' },
    en: { name: 'Search only', line: 'Finds and ranks the sources without writing an answer.' },
  },
  'simple-answer': {
    nb: { name: 'Enkelt svar', line: 'Svarer i ett kall til modellen, uten å søke.' },
    en: { name: 'Simple answer', line: 'Answers in one model call, without searching.' },
  },
  't-agent-rag': {
    nb: { name: 'Søkeagent', line: 'En allsidig agent som søker i kildene og svarer med kilder.' },
    en: {
      name: 'Search agent',
      line: 'A general agent that searches the sources and answers with sources.',
    },
  },
  't-ai-overview': {
    nb: {
      name: 'Kort oversikt',
      line: 'Et kort svar med kilder over treffene, eller ingen svar når grunnlaget er tynt.',
    },
    en: {
      name: 'Short overview',
      line: 'A short answer with sources above the results, or none when the basis is thin.',
    },
  },
  't-altinn-docs-tuned': {
    nb: {
      name: 'Søk tilpasset Altinn-dokumentasjon',
      line: 'Søk justert for Altinns dokumentasjon.',
    },
    en: { name: 'Search tuned for Altinn docs', line: "Search tuned for Altinn's documentation." },
  },
  't-answer-briefly-with-sources': {
    nb: {
      name: 'Kort svar med kilder',
      line: 'Søker, rangerer treffene og svarer kort med kilder.',
    },
    en: {
      name: 'Brief answer with sources',
      line: 'Searches, ranks the results and answers briefly with sources.',
    },
  },
  't-basic-rag': {
    nb: { name: 'Søk og svar', line: 'Planlegger søk, rangerer treffene og svarer med kilder.' },
    en: {
      name: 'Search and answer',
      line: 'Plans searches, ranks the results and answers with sources.',
    },
  },
  't-compare-documents': {
    nb: {
      name: 'Sammenlign dokumenter',
      line: 'Sammenligner hva ulike dokumenttyper sier, med kilder.',
    },
    en: {
      name: 'Compare documents',
      line: 'Compares what different document types say, with sources.',
    },
  },
  't-docs-outline': {
    nb: {
      name: 'Disposisjon for ny side',
      line: 'Foreslår en disposisjon for en ny dokumentasjonsside ut fra sidene som finnes.',
    },
    en: {
      name: 'Outline for a new page',
      line: 'Suggests an outline for a new documentation page from the pages that exist.',
    },
  },
  't-docs-release-cross-check': {
    nb: {
      name: 'Sjekk dokumentasjon mot endringslogg',
      line: 'Lager en liste over sider som må endres etter en ny versjon.',
    },
    en: {
      name: 'Check docs against release notes',
      line: 'Lists the pages that need changes after a release.',
    },
  },
  't-entity-extraction': {
    nb: {
      name: 'Hent ut navn og datoer',
      line: 'Henter ut personer, organisasjoner, datoer og steder fra en tekst.',
    },
    en: {
      name: 'Extract names and dates',
      line: 'Pulls people, organisations, dates and places out of a text.',
    },
  },
  't-fact-checker': {
    nb: { name: 'Sjekk påstander', line: 'Sjekker påstander mot dokumentene.' },
    en: { name: 'Check claims', line: 'Checks claims against the documents.' },
  },
  't-multi-query-rag': {
    nb: {
      name: 'Bredt søk og svar',
      line: 'Søker på flere måter, slår sammen treffene og svarer.',
    },
    en: {
      name: 'Broad search and answer',
      line: 'Searches several ways, merges the results and answers.',
    },
  },
  't-multi-retrieval': {
    nb: { name: 'Bredt søk', line: 'Søker på flere måter og slår sammen treffene.' },
    en: { name: 'Broad search', line: 'Searches several ways and merges the results.' },
  },
  't-ordered-sources-answer': {
    nb: {
      name: 'Søk i fast rekkefølge',
      line: 'Søker i dokumenttypene én om gangen, i rekkefølge, og svarer fra det første som finnes.',
    },
    en: {
      name: 'Search in a set order',
      line: 'Searches the document types one at a time, in order, and answers from what is found first.',
    },
  },
  't-research-assistant': {
    nb: {
      name: 'Oversikt over kildene',
      line: 'Søker bredt og samler det kildene sier, for spørsmål som trenger en oversikt.',
    },
    en: {
      name: 'Survey of the sources',
      line: 'Searches broadly and pulls together what the sources say, for questions that need an overview.',
    },
  },
  't-retrieve-and-rerank': {
    nb: { name: 'Søk og ranger', line: 'Søker på spørsmålet og rangerer treffene, uten svar.' },
    en: {
      name: 'Search and rank',
      line: 'Searches on the question and ranks the results, without an answer.',
    },
  },
  't-summarization': {
    nb: { name: 'Oppsummer', line: 'Lager et sammendrag av innholdet.' },
    en: { name: 'Summarise', line: 'Writes a summary of the content.' },
  },
};

export const plainDigdirTechnique = (id: string, locale: 'nb' | 'en') =>
  Object.hasOwn(digdirTechniques, id) ? digdirTechniques[id]?.[locale] : undefined;
