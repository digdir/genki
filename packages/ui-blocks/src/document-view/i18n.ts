import { defineCatalogue, defineNamespace, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';
import { enSources, nbSources } from '../sources/i18n.js';

// The words shared with Sources are read from Sources' namespace, so the two always say the same.
export const nbDocumentView = defineNamespace({
  title: 'Dokumentvisning',
  emptyTitle: 'Ingen dokument er åpnet',
  // Before a document is open: the control that opens one, as the host says where it is.
  empty:
    'Åpne et utdrag i kildene og velg «Vis i dokumentet», eller velg en fotnote i svaret, så vises dokumentet her.',
  emptyFromSources: 'Åpne et utdrag i kildene og velg «Vis i dokumentet», så vises dokumentet her.',
  emptyFromAnswer: 'Velg en fotnote i svaret, så vises dokumentet her.',
  // The host's control that opens an excerpt in the document, so it and the hint say the same.
  show: 'Vis i dokumentet',
  missingTitle: 'Fant ikke dokumentet',
  missing: 'Dokumentet er ikke blant kildene til dette svaret.',
  scope: {
    one: 'Her er utdraget som ble hentet fra dokumentet. Resten av dokumentet er ikke med her.',
    other:
      'Her er de {count} utdragene som ble hentet fra dokumentet, i den rekkefølgen de står der. Resten av dokumentet er ikke med her.',
  },
  scopeUnordered: {
    one: 'Her er utdraget som ble hentet fra dokumentet. Resten av dokumentet er ikke med her.',
    other:
      'Her er de {count} utdragene som ble hentet fra dokumentet. Resten av dokumentet er ikke med her.',
  },
  // A tool's source: a lookup in a data tool's data, or what another tool returned.
  scopeLookup: {
    one: 'Her er det som ble slått opp i dataene.',
    other: 'Her er de {count} oppslagene i dataene.',
  },
  scopeTool: {
    one: 'Her er det verktøyet svarte.',
    other: 'Her er de {count} svarene fra verktøyet.',
  },
  disclaimer: 'All tekst er sitater fra dokumentet. Ikke generert av kunstig intelligens.',
  disclaimerLookup:
    'All tekst er hentet uendret fra dataene. Ikke generert av kunstig intelligens.',
  disclaimerTool: 'All tekst er det verktøyet svarte. KI-assistenten har ikke skrevet den om.',
  gap: 'Tekst som ikke er med',
  jumps: 'Utdrag i svaret:',
  jumpPage: 's. {page}',
  jumpIn: 'i {title}',
  jumpsIn: 'i {title}:',
  jumpsHere: 'i dette dokumentet:',
  jumpsHereLookup: 'i dette oppslaget:',
  jumpsHereTool: 'i dette verktøysvaret:',
  opened: 'Viser dokumentet {title}.',
  openedSource: 'Viser kilden {title}.',
  backToSources: 'Tilbake til kildene',
  askLabel: 'Spør om dette dokumentet',
  askLabelSource: 'Spør om denne kilden',
  askHint: 'Svaret kommer i tråden.',
  ask: 'Spør',
  askSent: 'Spørsmålet er sendt til tråden.',
  // The whole document, as a file from the host.
  fileLoading: 'Henter dokumentet …',
  fileTitle: 'Dokumentet {title} som PDF',
  openFile: 'Åpne dokumentet (PDF)',
  // The cited pages, drawn by genki with a box round the cited part.
  sheet: 'Side {page}',
  sheets: 'Side {pages}',
  wholePdf: 'Hele PDF-en',
  showWholePdf: 'Vis hele PDF-en',
  showCited: 'Vis sitert sted',
  boxCited: 'Avsnittet svaret viser til, er markert.',
  boxExcerpt: 'Utdraget svaret bygger på, er markert.',
  citedPages: 'Sitert sted i {title}',
  pageImage: 'Side {page} i {title}',
  fileNone: 'Hele dokumentet kan ikke vises her.',
  fileFailed: 'Fikk ikke vist hele dokumentet.',
  // On the excerpt the reader came to, so the mark is said in words, not by colour alone.
  selected: 'Valgt utdrag',
  selectedCited: 'Valgt utdrag. Ordene svaret viser til, er markert.',
});

export const enDocumentView = {
  title: 'Document view',
  emptyTitle: 'No document is open',
  empty:
    'Open an excerpt in the sources and choose “Show in the document”, or choose a footnote in the answer, and the document shows here.',
  emptyFromSources:
    'Open an excerpt in the sources and choose “Show in the document”, and the document shows here.',
  emptyFromAnswer: 'Choose a footnote in the answer, and the document shows here.',
  show: 'Show in the document',
  missingTitle: 'The document was not found',
  missing: 'The document is not among the sources of this answer.',
  scope: {
    one: 'Here is the excerpt that was retrieved from the document. The rest of the document is not shown here.',
    other:
      'Here are the {count} excerpts that were retrieved from the document, in the order they stand there. The rest of the document is not shown here.',
  },
  scopeUnordered: {
    one: 'Here is the excerpt that was retrieved from the document. The rest of the document is not shown here.',
    other:
      'Here are the {count} excerpts that were retrieved from the document. The rest of the document is not shown here.',
  },
  scopeLookup: {
    one: 'Here is what was looked up in the data.',
    other: 'Here are the {count} lookups in the data.',
  },
  scopeTool: {
    one: 'Here is what the tool returned.',
    other: 'Here are the {count} results from the tool.',
  },
  disclaimer: 'All text is quoted from the document. Not generated by artificial intelligence.',
  disclaimerLookup:
    'All text is taken unchanged from the data. Not generated by artificial intelligence.',
  disclaimerTool: 'All text is what the tool returned. The AI assistant has not rewritten it.',
  gap: 'Text not shown',
  jumps: 'Excerpts in the answer:',
  jumpPage: 'p. {page}',
  jumpIn: 'in {title}',
  jumpsIn: 'in {title}:',
  jumpsHere: 'in this document:',
  jumpsHereLookup: 'in this lookup:',
  jumpsHereTool: 'in this tool result:',
  opened: 'Showing the document {title}.',
  openedSource: 'Showing the source {title}.',
  backToSources: 'Back to the sources',
  askLabel: 'Ask about this document',
  askLabelSource: 'Ask about this source',
  askHint: 'The answer comes in the thread.',
  ask: 'Ask',
  askSent: 'The question was sent to the thread.',
  fileLoading: 'Fetching the document …',
  fileTitle: 'The document {title} as PDF',
  openFile: 'Open the document (PDF)',
  sheet: 'Page {page}',
  sheets: 'Pages {pages}',
  wholePdf: 'The whole PDF',
  showWholePdf: 'Show the whole PDF',
  showCited: 'Show the cited place',
  boxCited: 'The paragraph the answer points to is marked.',
  boxExcerpt: 'The excerpt the answer builds on is marked.',
  citedPages: 'The cited place in {title}',
  pageImage: 'Page {page} of {title}',
  fileNone: 'The whole document cannot be shown here.',
  fileFailed: 'The whole document could not be shown.',
  selected: 'Selected excerpt',
  selectedCited: 'Selected excerpt. The words the answer points to are marked.',
} satisfies Translation<typeof nbDocumentView>;

/** The document view's own catalogue, with the Sources words it shares, out of the shared one. */
export const nb = defineCatalogue({ documentView: nbDocumentView, sources: nbSources });
export const en = {
  documentView: enDocumentView,
  sources: enSources,
} satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });
