import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { InMemoryConfigEntryStore, platformScope } from './config-store.js';
import {
  InMemoryExecutionStore,
  IngestionService,
  type IngestionBackend,
  type JobRunStore,
} from './ingestion.js';
import { readPipelineSeeds, seedPipelines } from './pipeline-seeds.js';

const local = join(import.meta.dirname, '..', 'config', 'local');
const dataset = 'digdir/eu-documents';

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

const save = (ingestion: IngestionService, source: Record<string, unknown>, on = dataset) =>
  ingestion.save({
    scope: platformScope,
    dataset: on,
    id: 'eu-documents',
    spec: { name: 'EU', source: { kind: 'cellar', ...source } },
    by: 'kari',
    reason: 'Test',
  });

describe('cellar pipelines', () => {
  it('a change to a cellar pipeline that narrows its types or subjects is refused', async () => {
    const narrowed: [string, Record<string, unknown>, Record<string, unknown>, RegExp][] = [
      ['spec.source.types', {}, { types: ['REG', 'DIR'] }, /typene mister REG_IMPL/],
      ['spec.source.subjects', {}, { subjects: ['3030'] }, /et utvalg av emner settes/],
      [
        'spec.source.subjects',
        { subjects: ['3030', '5181'] },
        { subjects: ['3030'] },
        /emnene mister 5181/,
      ],
      [
        'spec.source.commissionSince',
        { commissionSince: '2020-12-01' },
        { commissionSince: '2024-01-01' },
        /startdatoen flyttes fra 2020-12-01 til 2024-01-01/,
      ],
    ];
    for (const [path, before, after, message] of narrowed) {
      const ingestion = service(true);
      expect((await save(ingestion, before)).ok).toBe(true);
      const saved = await save(ingestion, after);

      expect(saved.ok, path).toBe(false);
      if (saved.ok) continue;
      expect(saved.errors[0]?.path).toBe(path);
      expect(saved.errors[0]?.message).toMatch(message);
      expect(saved.errors[0]?.message).toMatch(/kan bare utvides/);
    }

    // A wider slice is saved like any change.
    const ingestion = service(true);
    expect((await save(ingestion, { types: ['REG'], subjects: ['3030'] })).ok).toBe(true);
    expect((await save(ingestion, { commissionSince: '2020-12-01' })).ok).toBe(true);
  });

  it('a narrowing is compared with the last cellar version, also after the pipeline changed kind', async () => {
    const ingestion = service(true);
    expect((await save(ingestion, {})).ok).toBe(true);
    const other = await ingestion.save({
      scope: platformScope,
      dataset,
      id: 'eu-documents',
      spec: { name: 'EU', source: { kind: 'upload' } },
      by: 'kari',
      reason: 'Test',
    });
    expect(other.ok).toBe(true);
    const saved = await save(ingestion, { types: ['REG'] });

    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    expect(saved.errors[0]?.path).toBe('spec.source.types');
  });

  it('a cellar source is refused outside the knowledge database', async () => {
    const saved = await save(service(false), {}, 'digdir/public-docs');

    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    expect(saved.errors).toEqual([
      {
        path: 'spec.source.kind',
        message: 'a cellar source fills only a dataset on the knowledge database',
      },
    ]);
    expect((await save(service(true), {})).ok).toBe(true);
  });

  it('the EU dataset and its daily cellar pipeline are in the platform catalogue', async () => {
    const catalogue = parseYaml(readFileSync(join(local, 'knowledge.yaml'), 'utf8')) as {
      datasets: {
        id: string;
        endpoint: string;
        generation?: string;
        filters?: Record<string, unknown>;
        options?: Record<string, unknown>;
      }[];
    };
    const entry = catalogue.datasets.find((d) => d.id === dataset);
    expect(entry).toMatchObject({
      endpoint: 'kunnskapsserveren',
      generation: expect.stringMatching(/^g-\d{8}-[0-9a-f]{6}$/),
      options: { textSearchConfig: 'english' },
    });
    // A service narrows the dataset to its acts by type and subject, and by date.
    expect(entry?.filters).toMatchObject({
      document_type: 'multiselect',
      eurovoc: 'multiselect',
      eurovoc_labels: 'multiselect',
      directory_codes: 'multiselect',
      celex: 'multiselect',
      author: 'multiselect',
      date: 'range',
      in_force_from: 'range',
      consolidated_to: 'range',
    });

    const seed = readPipelineSeeds(join(local, 'pipelines')).seeds.find(
      (s) => s.dataset === dataset,
    );
    expect(seed?.spec).toMatchObject({
      source: {
        kind: 'cellar',
        types: [
          'REG',
          'REG_IMPL',
          'REG_DEL',
          'DIR',
          'DIR_IMPL',
          'DIR_DEL',
          'DEC',
          'DEC_IMPL',
          'DEC_DEL',
        ],
        commissionSince: '2020-12-01',
      },
      chunking: { strategy: { kind: 'parts-section', splitMaxLength: 4000 } },
      schedule: 'daily',
      enabled: true,
    });
    expect(seed?.spec.source).not.toHaveProperty('subjects');
    // The seed saves on a dataset on the knowledge database, as the platform's deploy does.
    if (!seed) return;
    expect(await seedPipelines(service(true), [seed])).toMatchObject([{ state: 'created' }]);
  });
});
