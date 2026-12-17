import type { LabelText, SchemaLabels } from '@genai/contracts';

const nb = {
  name: { label: 'Navn' },
  description: { label: 'Beskrivelse' },
  aliases: { label: 'Andre navn' },
  endpoint: { label: 'Søkemotor' },
  engine: { label: 'Type søkemotor' },
  filters: { label: 'Felt som kan filtreres' },
  valueTypes: {
    label: 'Verditype per filterfelt',
    help: 'string eller integer. Standard er string.',
  },
  links: { label: 'Regel for lenker til kildene', values: { 'kudos-legacy': 'Kudos' } },
  licence: { label: 'Lisens' },
  'licence.status': {
    label: 'Lisensstatus',
    values: { licensed: 'Lisens', terms: 'Vilkår uten lisens', unknown: 'Ukjent' },
  },
  'licence.url': { label: 'Adresse til lisensen eller vilkårene' },
  'licence.note': { label: 'Merknad', help: 'Skriv ikke navn på personer.' },
  'licence.credit': { label: 'Kreditering' },
  'licence.credit.text': { label: 'Krediteringstekst' },
  'licence.credit.text.nb': { label: 'Krediteringstekst på bokmål' },
  'licence.credit.text.en': { label: 'Krediteringstekst på engelsk' },
  'licence.credit.licence': { label: 'Lisensens adresse' },
  'licence.credit.url': { label: 'Kildens adresse' },
  sourceOwner: { label: 'Kildeeier' },
  'sourceOwner.name': { label: 'Navn' },
  'sourceOwner.orgNumber': { label: 'Organisasjonsnummer' },
  embedding: { label: 'Innbygging' },
  'embedding.model': { label: 'Innbyggingsmodell' },
  'embedding.dimensions': { label: 'Dimensjoner' },
  generation: {
    label: 'Aktiv generasjon',
    help: 'Settes når datasettet legges på kunnskapsserveren. La det stå som det er.',
  },
  options: { label: 'Valg for søkemotoren' },
} satisfies Record<string, LabelText>;

const en: Record<keyof typeof nb, LabelText> = {
  name: { label: 'Name' },
  description: { label: 'Description' },
  aliases: { label: 'Other names' },
  endpoint: { label: 'Search engine' },
  engine: { label: 'Kind of search engine' },
  filters: { label: 'Fields that can be filtered' },
  valueTypes: {
    label: 'Value type per filter field',
    help: 'string or integer. The default is string.',
  },
  links: { label: 'Rule for links to the sources', values: { 'kudos-legacy': 'Kudos' } },
  licence: { label: 'Licence' },
  'licence.status': {
    label: 'Licence status',
    values: { licensed: 'Licence', terms: 'Terms without a licence', unknown: 'Unknown' },
  },
  'licence.url': { label: 'Address of the licence or terms' },
  'licence.note': { label: 'Note', help: 'Do not write names of people.' },
  'licence.credit': { label: 'Credit' },
  'licence.credit.text': { label: 'Credit text' },
  'licence.credit.text.nb': { label: 'Credit text in Norwegian' },
  'licence.credit.text.en': { label: 'Credit text in English' },
  'licence.credit.licence': { label: "The licence's address" },
  'licence.credit.url': { label: "The source's address" },
  sourceOwner: { label: 'Source owner' },
  'sourceOwner.name': { label: 'Name' },
  'sourceOwner.orgNumber': { label: 'Organisation number' },
  embedding: { label: 'Embedding' },
  'embedding.model': { label: 'Embedding model' },
  'embedding.dimensions': { label: 'Dimensions' },
  generation: {
    label: 'Active generation',
    help: 'Set when the dataset is put on the knowledge server. Leave it as it is.',
  },
  options: { label: 'Options for the search engine' },
};

export const knowledgeCatalogSchemaLabels: SchemaLabels = {
  nb,
  en,
  meta: {
    description: { 'x-widget': 'textarea' },
    filters: { 'x-widget': 'map' },
    valueTypes: { 'x-widget': 'map' },
  },
};
