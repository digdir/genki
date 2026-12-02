import type { UsageServiceInfo, UsageShape } from '../../data/usage';

interface UsageCatalogue {
  services: UsageServiceInfo[];
  shapes: Record<string, UsageShape>;
}

export const exampleUsageCatalogues: Record<string, UsageCatalogue> = {
  '999777666': {
    services: [
      {
        id: 'byggesak-veileder',
        name: 'Byggesaksveilederen',
        does: 'Svarer',
        model: 'aivar/borealis-27b',
        limit: 4e6,
      },
      {
        id: 'saksframlegg-kort',
        name: 'Saksframlegg i kortversjon',
        does: 'Omskriver',
        model: 'aivar/borealis-27b',
        limit: null,
      },
    ],
    shapes: {
      'byggesak-veileder': { base: 60000, weekend: 0.35, inputShare: 0.9, perRun: 4000 },
      'saksframlegg-kort': { base: 18000, weekend: 0, inputShare: 0.8, perRun: 9000 },
    },
  },
  '999666555': {
    services: [
      {
        id: 'arsrapport-analyse',
        name: 'Årsrapportanalyse',
        does: 'Henter ut data',
        model: 'foundry-openai/gpt-4.1-mini',
        limit: 6e6,
      },
      {
        id: 'regelverkshjelpen',
        name: 'Regelverkshjelpen',
        does: 'Svarer',
        model: 'aivar/borealis-27b',
        limit: null,
      },
    ],
    shapes: {
      'arsrapport-analyse': { base: 95000, weekend: 0, inputShare: 0.95, perRun: 24000 },
      regelverkshjelpen: { base: 40000, weekend: 0.05, inputShare: 0.9, perRun: 5000 },
    },
  },
};
