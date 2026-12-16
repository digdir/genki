import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { InMemoryConfigEntryStore } from './config-store.js';
import {
  InMemoryExecutionStore,
  IngestionService,
  type IngestionBackend,
  type JobRunStore,
} from './ingestion.js';
import { readPipelineSeeds, seedPipelines } from './pipeline-seeds.js';

const local = join(import.meta.dirname, '..', 'config', 'local');
const dataset = 'digdir/eea-notes';
const nlod = 'https://data.norge.no/nlod/no/2.0';

const idle: IngestionBackend = {
  name: 'test',
  available: true,
  run: () => new Promise(() => undefined),
};

const service = () =>
  new IngestionService({
    store: new InMemoryConfigEntryStore(),
    executions: new InMemoryExecutionStore(),
    backend: idle,
    jobs: { runsAsJobs: () => true, runs: {} as unknown as JobRunStore },
  });

describe('EØS notes pipelines', () => {
  it("the EØS notes dataset is seeded with NLOD 2.0 and regjeringen.no's credit", () => {
    const catalogue = parseYaml(readFileSync(join(local, 'knowledge.yaml'), 'utf8')) as {
      datasets: Record<string, unknown>[];
    };
    const entry = catalogue.datasets.find((d) => d.id === dataset);
    expect(entry).toMatchObject({
      endpoint: 'kunnskapsserveren',
      // The generation genki-test's dataset of the same id is read by.
      generation: 'g-20261205-a63101',
      licence: {
        status: 'licensed',
        url: nlod,
        credit: {
          text: {
            nb: 'Inneholder data under Norsk lisens for offentlige data (NLOD) tilgjengeliggjort av regjeringen.no',
            en: 'Contains data under the Norwegian licence for Open Government data (NLOD) distributed by regjeringen.no',
          },
          licence: nlod,
          url: 'https://www.regjeringen.no/no/sub/eos-notatbasen/',
        },
      },
      filters: { celex: 'multiselect', ministry: 'multiselect', eea_stage: 'multiselect' },
    });
  });

  it("the EØS notes pipeline is seeded with the notes' include, labels and select", async () => {
    const seed = readPipelineSeeds(join(local, 'pipelines')).seeds.find(
      (s) => s.dataset === dataset,
    );
    expect(seed?.spec).toMatchObject({
      source: {
        kind: 'website',
        sitemap: 'https://www.regjeringen.no/globalassets/sitemap/sitemap.xml',
        include: ['**/eos-notatbasen/notatene/**'],
        labels: { celex: 'Celexnr.', ministry: 'Hovedansvarlig(e) departement(er)' },
        select: { eea_stage: '.eos-sakstrinn li.selected' },
      },
      chunking: { strategy: { kind: 'parts-section' } },
    });
    // The seed saves on a dataset on the knowledge database, as the platform's deploy does.
    if (!seed) return;
    expect(await seedPipelines(service(), [seed])).toMatchObject([{ state: 'created' }]);
  });
});
