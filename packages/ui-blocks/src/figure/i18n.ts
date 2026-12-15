import { defineCatalogue, defineNamespace, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';

export const nbFigure = defineNamespace({
  number: 'Figur {n}',
  showAs: 'Vis som',
  tree: 'Tre',
  table: 'Tabell',
  chart: 'Diagram',
  open: 'Åpne figuren i stort format',
  openShort: 'Åpne i stort format',
  close: 'Lukk figuren',
  showAll: 'Vis alle {count}',
  showFewer: 'Vis færre',
  sourceLabel: 'Kilde:',
  madeFromData: 'Laget av dataene fra kilden, ikke skrevet av kunstig intelligens.',
  extractedByAi: 'Hentet ut av KI fra kildene. Hver celle viser kilden.',
  notFound: 'Ikke funnet',
  chartLabel: 'Søylediagram: {bars}',
  bar: '{label} {value}',
  tableRegion: '{title}, tabell',
});

export const enFigure = {
  number: 'Figure {n}',
  showAs: 'Show as',
  tree: 'Tree',
  table: 'Table',
  chart: 'Chart',
  open: 'Open the figure in large format',
  openShort: 'Open in large format',
  close: 'Close the figure',
  showAll: 'Show all {count}',
  showFewer: 'Show fewer',
  sourceLabel: 'Source:',
  madeFromData: 'Made from the source’s data, not written by artificial intelligence.',
  extractedByAi: 'Extracted by AI from the sources. Each cell shows its source.',
  notFound: 'Not found',
  chartLabel: 'Bar chart: {bars}',
  bar: '{label} {value}',
  tableRegion: '{title}, table',
} satisfies Translation<typeof nbFigure>;

export const nb = defineCatalogue({ figure: nbFigure });
export const en = { figure: enFigure } satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });
