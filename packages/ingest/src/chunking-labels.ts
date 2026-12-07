import type { LabelText, SchemaLabels, UiText } from '@genai/contracts';
import { pipelineSpec, type PipelineSpec } from './pipeline-sources.js';

/** `chunking.strategy` of the pipeline schema, which the pipeline form's picker is drawn from (issue 1276). */
export const chunkStrategySpec = pipelineSpec.shape.chunking.unwrap().shape.strategy.unwrap();

export type ChunkStrategyKind = PipelineSpec['chunking']['strategy']['kind'];

/** Each kind's name and the line on what it does, in bokmål and English (ADR 0030). */
export const chunkStrategyKinds: Record<ChunkStrategyKind, { label: UiText; help: UiText }> = {
  'header-based': {
    label: { nb: 'Etter overskrifter', en: 'By headings' },
    help: {
      nb: 'Deler ved overskriftene i dokumentet. Med en lengste bit satt deles en lengre bit videre ved avsnitt.',
      en: 'Splits at the headings of the document. With a longest piece set, a longer piece is split further at paragraphs.',
    },
  },
  'fixed-width': {
    label: { nb: 'Fast lengde', en: 'Fixed width' },
    help: {
      nb: 'Deler teksten i biter med like mange tegn, med en overlapp mellom bitene.',
      en: 'Splits the text into pieces of the same number of characters, overlapping by a number of characters.',
    },
  },
  page: {
    label: { nb: 'Side for side', en: 'Page by page' },
    help: {
      nb: 'Hver side er en bit, delt ved avsnitt, linjer og setninger når den er lengre enn grensen.',
      en: 'Each page is a piece, split at paragraphs, lines and sentences when it is longer than the limit.',
    },
  },
  'parts-unit': {
    label: { nb: 'Side for side fra konverteringen', en: 'Page by page from the conversion' },
    help: {
      nb: 'Hver side fra filens lagrede konvertering er en bit, uten topp- og bunntekst. Bare i kunnskapsdatabasen.',
      en: "Each page of the file's stored conversion is a piece, without headers and footers. Only on the knowledge database.",
    },
  },
  'parts-section': {
    label: { nb: 'Avsnitt fra konverteringen', en: 'Sections from the conversion' },
    help: {
      nb: 'En bit per overskrift fra filens lagrede konvertering, søkt med dokumenttittel og overskriftssti. Bare i kunnskapsdatabasen.',
      en: "A piece per heading of the file's stored conversion, searched with the document title and heading path. Only on the knowledge database.",
    },
  },
};

const nb = {
  kind: {
    label: 'Oppdeling',
    values: Object.fromEntries(
      Object.entries(chunkStrategyKinds).map(([kind, k]) => [kind, k.label.nb]),
    ),
  },
  splitMaxLength: {
    label: 'Lengste bit (tegn)',
    help: 'En lengre bit deles videre.',
  },
  width: { label: 'Lengde per bit (tegn)' },
  overlap: { label: 'Overlapp (tegn)', help: 'Tegn som gjentas fra forrige bit.' },
} satisfies Record<string, LabelText>;

const en: Record<keyof typeof nb, LabelText> = {
  kind: {
    label: 'Chunking',
    values: Object.fromEntries(
      Object.entries(chunkStrategyKinds).map(([kind, k]) => [kind, k.label.en]),
    ),
  },
  splitMaxLength: {
    label: 'Longest piece (characters)',
    help: 'A longer piece is split further.',
  },
  width: { label: 'Length of each piece (characters)' },
  overlap: { label: 'Overlap (characters)', help: 'Characters repeated from the piece before.' },
};

export const chunkStrategySchemaLabels: SchemaLabels = { nb, en };
