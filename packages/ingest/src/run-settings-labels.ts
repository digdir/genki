import type { LabelText, SchemaLabels } from '@genai/contracts';

/** The advanced dataset settings' labels, which the portal's form is drawn from (ADR 0030, issue 1439). */
const nb = {
  maxDocumentFailures: {
    label: 'Stopp innlesingen når så mange dokumenter har feilet',
    help: 'Gjelder fra neste innlesing. Filer som ikke kan leses, hoppes over og telles ikke med. Dokumentene som er lest inn før den stopper, blir med.',
  },
  phrases: { label: 'Søkefraser' },
  'phrases.model': { label: 'Modell' },
  'phrases.fallbackModel': { label: 'Reservemodell' },
  'phrases.perChunk': { label: 'Fraser per tekstbit' },
  aliases: {
    label: 'Andre navn',
    help: 'Ett per linje. En tjeneste kan bruke et av dem i stedet for id-en. Et navn en publisert tjeneste bruker, kan ikke tas bort.',
  },
} satisfies Record<string, LabelText>;

const en: Record<keyof typeof nb, LabelText> = {
  maxDocumentFailures: {
    label: 'Stop the ingestion when this many documents have failed',
    help: 'Applies from the next ingestion. Files that cannot be read are skipped and not counted. Documents ingested before it stops are kept.',
  },
  phrases: { label: 'Search phrases' },
  'phrases.model': { label: 'Model' },
  'phrases.fallbackModel': { label: 'Fallback model' },
  'phrases.perChunk': { label: 'Phrases per chunk' },
  aliases: {
    label: 'Other names',
    help: 'One per line. A service can use one of them instead of the id. A name a published service uses cannot be removed.',
  },
};

export const runSettingsSchemaLabels: SchemaLabels = { nb, en };
