import type { SchemaLabels } from '@genai/contracts';

export const platformServiceSchemaLabels: SchemaLabels = {
  nb: { review: { label: 'Instruksjoner for gjennomsynet' } },
  en: { review: { label: 'Review instructions' } },
  titles: {
    'builder-assistant': { nb: 'Byggeassistenten', en: 'The builder assistant' },
    optimiser: { nb: 'Forbedringsassistenten', en: 'The improvement assistant' },
    'demo-writer': { nb: 'Demoregissøren', en: 'The demo writer' },
    'demo-director': { nb: 'Demoregissøren i samtale', en: 'The demo director in a conversation' },
    'demo-cut': { nb: 'Klipperen', en: 'The film cutter' },
  },
};
