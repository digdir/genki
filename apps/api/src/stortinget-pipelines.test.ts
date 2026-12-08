import { readFileSync } from 'node:fs';
import { stortingetSyncCron } from '@genai/composition';
import { nextRun, parseCron } from '@genai/jobs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { InMemoryConfigEntryStore, platformScope } from './config-store.js';
import {
  InMemoryExecutionStore,
  IngestionService,
  scheduleCron,
  type IngestionBackend,
  type JobRunStore,
} from './ingestion.js';
import { readPipelineSeeds, seedPipelines } from './pipeline-seeds.js';

const local = join(import.meta.dirname, '..', 'config', 'local');
const dataset = 'digdir/stortinget';

const idle: IngestionBackend = {
  name: 'test',
  available: true,
  run: () => new Promise(() => undefined),
};

const service = (onKnowledge: boolean) =>
  new IngestionService({
    store: new InMemoryConfigEntryStore(),
    executions: new InMemoryExecutionStore(),
    backend: idle,
    jobs: { runsAsJobs: () => onKnowledge, runs: {} as unknown as JobRunStore },
  });

describe('stortinget pipelines', () => {
  it('a stortinget source fills only a dataset on the knowledge database', async () => {
    const save = (ingestion: IngestionService, on: string) =>
      ingestion.save({
        scope: platformScope,
        dataset: on,
        id: 'stortinget',
        spec: { name: 'Stortinget', source: { kind: 'stortinget' } },
        by: 'kari',
        reason: 'Test',
      });

    const saved = await save(service(false), 'digdir/public-docs');

    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    expect(saved.errors).toEqual([
      {
        path: 'spec.source.kind',
        message: 'a stortinget source fills only a dataset on the knowledge database',
      },
    ]);
    expect((await save(service(true), dataset)).ok).toBe(true);
  });

  it('the stortinget dataset and pipeline seeds are accepted as the API reads them', async () => {
    const catalogue = parseYaml(readFileSync(join(local, 'knowledge.yaml'), 'utf8')) as {
      datasets: {
        id: string;
        endpoint: string;
        generation?: string;
        description?: string;
        filters?: Record<string, unknown>;
      }[];
    };
    const entry = catalogue.datasets.find((d) => d.id === dataset);
    expect(entry).toMatchObject({
      endpoint: 'kunnskapsserveren',
      generation: expect.stringMatching(/^g-\d{8}-[0-9a-f]{6}$/),
    });
    // A service narrows the dataset by the fields the source writes on every document.
    expect(entry?.filters).toEqual({
      type: 'multiselect',
      session: 'multiselect',
      committee: 'multiselect',
      case_id: 'multiselect',
      publication: 'multiselect',
      minister: 'multiselect',
      title: 'text',
      date: 'range',
    });
    // The dataset's description gives the credit NLOD asks for.
    expect(entry?.description).toMatch(/Kilde Stortinget/);
    expect(entry?.description).toMatch(/NLOD\) 2\.0/);

    const seed = readPipelineSeeds(join(local, 'pipelines')).seeds.find(
      (s) => s.dataset === dataset,
    );
    expect(seed?.spec).toMatchObject({
      source: { kind: 'stortinget' },
      chunking: { strategy: { kind: 'parts-section', splitMaxLength: 4000 } },
      schedule: 'daily',
      enabled: true,
    });
    // The seed saves on a dataset on the knowledge database, as the platform's deploy does.
    if (!seed) return;
    expect(await seedPipelines(service(true), [seed])).toMatchObject([{ state: 'created' }]);
  });
  it("the stortinget pipeline's daily run comes after the tool's nightly sync", () => {
    for (const day of ['2026-12-08T12:00:00Z', '2026-06-21T12:00:00Z']) {
      const sync = nextRun(parseCron(stortingetSyncCron), new Date(day));
      const run = nextRun(parseCron(scheduleCron.daily), new Date(day));
      expect(run.getTime() - sync.getTime(), day).toBeGreaterThanOrEqual(45 * 60_000);
      expect(run.getTime() - sync.getTime(), day).toBeLessThan(24 * 60 * 60_000);
    }
  });
});
