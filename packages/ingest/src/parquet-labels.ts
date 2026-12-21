import type { LabelText, SchemaLabels } from '@genai/contracts';

/** The Parquet mapping's labels, which the portal's column form is drawn from (ADR 0030, issue 1441). */
const nb = {
  fields: { label: 'Kolonner', help: 'Hvilke kolonner i filen som blir hva i dokumentet.' },
  'fields.id': { label: 'ID', help: 'En kolonne med en verdi som er ulik for hver rad.' },
  'fields.title': { label: 'Tittel' },
  'fields.text': {
    label: 'Tekst',
    help: 'Kolonnene som blir dokumentets tekst, i den rekkefølgen de står.',
  },
  'fields.url': { label: 'Lenke', help: 'En kolonne med en https-adresse til raden.' },
  'fields.date': { label: 'Dato', help: 'Lagres som datoen dokumentet sist ble endret.' },
  'fields.year': {
    label: 'År',
    help: 'En dato- eller årskolonne; de fire første sifrene lagres som år.',
  },
  'fields.metadata': {
    label: 'Felter å filtrere på',
    help: 'Kolonner som lagres på dokumentet. Slå dem på under Filtre for å filtrere søk på dem.',
  },
  column: { label: 'Kolonne' },
  as: { label: 'Lagres som' },
  constants: { label: 'Faste verdier', help: 'Felt med samme verdi på hvert dokument.' },
  filter: { label: 'Vilkår', help: 'Bare rader som oppfyller hvert vilkår, blir dokumenter.' },
  op: {
    label: 'Sammenligning',
    values: {
      eq: 'er lik',
      neq: 'er ulik',
      in: 'er en av',
      not_in: 'er ingen av',
      is_null: 'er tom',
      not_null: 'er ikke tom',
    },
  },
  value: { label: 'Verdi' },
  maxRows: { label: 'Flest rader', help: 'Rader ut over dette leses ikke.' },
  lookups: {
    label: 'Oppslag',
    help: 'Felt hentet fra en annen Parquet-fil med samme nøkkel.',
  },
  'lookups.file': { label: 'Fil i samme Hugging Face-datasett' },
  'lookups.url': { label: 'Adresse til filen' },
  'lookups.upload': { label: 'Opplastet fil' },
  name: { label: 'Filnavn' },
  key: { label: 'Nøkkelkolonne i oppslagsfilen' },
  on: { label: 'Kolonne i kilden med nøkkelen' },
  'lookups.fields': { label: 'Kolonner som hentes' },
  'lookups.maxRows': { label: 'Flest rader i oppslagsfilen' },
  maxMemoryBytes: { label: 'Mest minne (byte)' },
  maxBytes: { label: 'Største fil (byte)' },
} satisfies Record<string, LabelText>;

const en: Record<keyof typeof nb, LabelText> = {
  fields: { label: 'Columns', help: 'Which columns of the file become what in the document.' },
  'fields.id': { label: 'ID', help: 'A column whose value differs on every row.' },
  'fields.title': { label: 'Title' },
  'fields.text': {
    label: 'Text',
    help: "The columns that become the document's text, in the order they are listed.",
  },
  'fields.url': { label: 'Link', help: 'A column with an https address for the row.' },
  'fields.date': { label: 'Date', help: 'Stored as the date the document last changed.' },
  'fields.year': {
    label: 'Year',
    help: 'A date or year column; its first four digits are stored as the year.',
  },
  'fields.metadata': {
    label: 'Fields to filter on',
    help: 'Columns stored on the document. Turn them on under Filters to filter searches on them.',
  },
  column: { label: 'Column' },
  as: { label: 'Stored as' },
  constants: { label: 'Fixed values', help: 'Fields with the same value on every document.' },
  filter: { label: 'Conditions', help: 'Only rows that meet every condition become documents.' },
  op: {
    label: 'Comparison',
    values: {
      eq: 'equals',
      neq: 'does not equal',
      in: 'is one of',
      not_in: 'is none of',
      is_null: 'is empty',
      not_null: 'is not empty',
    },
  },
  value: { label: 'Value' },
  maxRows: { label: 'Most rows', help: 'Rows past this are not read.' },
  lookups: { label: 'Lookups', help: 'Fields taken from another Parquet file with the same key.' },
  'lookups.file': { label: 'File in the same Hugging Face dataset' },
  'lookups.url': { label: 'Address of the file' },
  'lookups.upload': { label: 'Uploaded file' },
  name: { label: 'File name' },
  key: { label: 'Key column in the lookup file' },
  on: { label: 'Column in the source with the key' },
  'lookups.fields': { label: 'Columns taken' },
  'lookups.maxRows': { label: 'Most rows in the lookup file' },
  maxMemoryBytes: { label: 'Most memory (bytes)' },
  maxBytes: { label: 'Largest file (bytes)' },
};

export const parquetMappingSchemaLabels: SchemaLabels = { nb, en };
