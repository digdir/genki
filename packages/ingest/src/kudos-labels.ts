import type { LabelText, SchemaLabels } from '@genai/contracts';
import { kudosDocumentsMax } from './pipeline-sources.js';

/** Every document type in KUDOS `/documents`: their counts sum to its total (checked 2026-12-21). */
export const kudosDocumentTypes = [
  'Evaluering',
  'Forhåndsutredning',
  'Instruks',
  'Kartlegging',
  'Kunnskapsoppsummering',
  'KVU/KS1/KS2',
  'Melding til Stortinget',
  'NOU',
  'Områdegjennomgang',
  'Proposisjon til Stortinget',
  'Retningslinjer',
  'Revisjonsberetning',
  'Riksrevisjonsrapport',
  'Statusrapport',
  'Strategi/plan',
  'Studie',
  'Tildelingsbrev',
  'Tilskuddsbrev',
  'Veileder',
  'Årsrapport',
];

/** The Kudos slice's labels, which the portal's form is drawn from (ADR 0030, issue 1437). */
const nb = {
  kind: { label: 'Kildetype' },
  profile: { label: 'Kudos-miljø', help: 'Kan ikke endres på en lagret innlesing.' },
  startingPage: {
    label: 'Første side i listen',
    help: 'For drift: fortsetter en liste fra en senere side.',
  },
  types: { label: 'Dokumenttyper', help: 'Ingen valgt betyr alle typer.' },
  since: {
    label: 'Startdato',
    help: 'Dokumenter publisert fra og med denne datoen. Tomt betyr ingen startdato.',
  },
  until: {
    label: 'Sluttdato',
    help: 'Dokumenter publisert til og med denne datoen. Tomt betyr ingen sluttdato.',
  },
  orgs: {
    label: 'Virksomheter',
    help: 'Navn slik de står i Kudos, ett per linje. Tar med dokumenter der virksomheten er eier, mottaker eller utgiver. Et navn Kudos ikke har, gir ingen dokumenter.',
  },
  documents: {
    label: 'Dokumenter',
    help: `UUID-er fra Kudos, én per linje, høyst ${kudosDocumentsMax}. Bare disse dokumentene leses, og de må også passe med de andre feltene.`,
  },
} satisfies Record<string, LabelText>;

const en: Record<keyof typeof nb, LabelText> = {
  kind: { label: 'Source type' },
  profile: { label: 'Kudos environment', help: 'Cannot be changed on a saved ingestion.' },
  startingPage: {
    label: 'First page of the listing',
    help: 'For operators: resumes a listing from a later page.',
  },
  types: { label: 'Document types', help: 'None selected means all types.' },
  since: {
    label: 'Start date',
    help: 'Documents published on or after this date. Empty means no start date.',
  },
  until: {
    label: 'End date',
    help: 'Documents published on or before this date. Empty means no end date.',
  },
  orgs: {
    label: 'Organisations',
    help: 'Names as Kudos writes them, one per line. Includes documents the organisation owns, received or published. A name Kudos does not have gives no documents.',
  },
  documents: {
    label: 'Documents',
    help: `UUIDs from Kudos, one per line, at most ${kudosDocumentsMax}. Only these documents are read, and they must also match the other fields.`,
  },
};

export const kudosSourceSchemaLabels: SchemaLabels = {
  nb,
  en,
  meta: {
    types: { 'x-options': { enum: kudosDocumentTypes } },
    profile: { 'x-advanced': true },
    startingPage: { 'x-advanced': true },
  },
};
