import { describe, expect, it, vi } from 'vitest';
import { InMemoryConfigEntryStore } from './config-store.js';
import {
  InMemoryExecutionStore,
  InMemoryIngestionBackend,
  IngestionService,
  type JobRunStore,
} from './ingestion.js';

const tenant = '991825827';
const onKnowledge = `${tenant}/docs`;
const onPlatform = `${tenant}/annet`;

const boot = () => {
  const start = vi.fn<JobRunStore['start']>(async (input) => ({
    ok: true,
    value: { ...input, status: 'running', runsAsJobs: true },
  }));
  const service = new IngestionService({
    store: new InMemoryConfigEntryStore(),
    executions: new InMemoryExecutionStore(),
    backend: new InMemoryIngestionBackend(),
    jobs: {
      runsAsJobs: (dataset) => dataset === onKnowledge,
      runs: { start } as unknown as JobRunStore,
    },
  });
  const save = (dataset: string, id: string, spec: Record<string, unknown>) =>
    service.save({
      scope: tenant,
      dataset,
      id,
      spec: { name: id, source: { kind: 'folder', path: 'docs' }, ...spec },
      by: 'ingrid',
      reason: 'test',
    });
  return { service, save, start };
};

const messages = (result: Awaited<ReturnType<ReturnType<typeof boot>['save']>>) =>
  result.ok ? [] : result.errors.map((e) => e.message);

describe('pipelines into a dataset on the knowledge database', () => {
  it('a second pipeline into a dataset on the knowledge database is refused', async () => {
    const { save } = boot();
    expect((await save(onKnowledge, 'docs', {})).ok).toBe(true);
    expect((await save(onKnowledge, 'docs', { description: 'endret' })).ok).toBe(true);
    const second = await save(onKnowledge, 'nyheter', {});
    expect(messages(second)).toEqual([
      'a dataset on the knowledge database is filled by one pipeline until co-owners are built; it has docs',
    ]);
    expect((await save(onPlatform, 'docs', {})).ok).toBe(true);
    expect((await save(onPlatform, 'nyheter', {})).ok).toBe(true);
  });

  it('a pipeline with phrases into a dataset on the knowledge database is refused', async () => {
    const { save } = boot();
    const result = await save(onKnowledge, 'docs', { phrases: { model: 'gpt-4.1-mini' } });
    expect(messages(result)).toEqual([
      'search phrases cannot fill a dataset on the knowledge database until the ingestion setup holds them',
    ]);
    expect((await save(onPlatform, 'docs', { phrases: { model: 'gpt-4.1-mini' } })).ok).toBe(true);
  });

  it('changing chunking on a pipeline into a dataset on the knowledge database is refused', async () => {
    const { save } = boot();
    expect((await save(onKnowledge, 'docs', { chunking: { maximumLength: 4000 } })).ok).toBe(true);
    const changed = await save(onKnowledge, 'docs', { chunking: { maximumLength: 2000 } });
    expect(messages(changed)).toEqual([
      "chunking changes through a new generation, which is not built yet; the dataset's generation keeps the chunking it was filled with",
    ]);
    expect((await save(onKnowledge, 'docs', { chunking: { maximumLength: 4000 } })).ok).toBe(true);
  });

  it('changing chunking after deleting and saving the pipeline again is refused', async () => {
    const { service, save } = boot();
    expect((await save(onKnowledge, 'docs', { chunking: { maximumLength: 4000 } })).ok).toBe(true);
    await service.remove({
      scope: tenant,
      dataset: onKnowledge,
      id: 'docs',
      by: 'ingrid',
      reason: 'test',
    });
    const again = await save(onKnowledge, 'docs', { chunking: { maximumLength: 2000 } });
    expect(again.ok).toBe(false);
  });

  it('a database or Episerver source into a dataset on the knowledge database is refused, and a Parquet source is taken', async () => {
    const { save } = boot();
    const episerver = await save(onKnowledge, 'cms', {
      source: { kind: 'episerver', path: 'export.json', language: 'no' },
    });
    expect(messages(episerver)).toEqual([
      'a source of kind episerver cannot fill a dataset on the knowledge database yet',
    ]);
    for (const kind of ['upload', 'website', 'kudos', 'parquet']) {
      const { save: fresh } = boot();
      const source =
        kind === 'website'
          ? { kind, sitemap: 'https://www.example.no/sitemap.xml' }
          : kind === 'kudos'
            ? { kind, types: ['Årsrapport'] }
            : kind === 'parquet'
              ? {
                  kind,
                  upload: { name: 'innspill.parquet' },
                  mapping: { fields: { id: 'id', title: 'title', text: ['body'] } },
                }
              : { kind };
      expect((await fresh(onKnowledge, kind, { source })).ok).toBe(true);
    }
  });

  it('a parts chunking is accepted for upload, folder and website sources', async () => {
    const parts = { chunking: { strategy: { kind: 'parts-section', splitMaxLength: 4000 } } };
    for (const source of [
      { kind: 'upload' },
      { kind: 'folder', path: 'docs' },
      { kind: 'website', sitemap: 'https://www.example.no/sitemap.xml' },
      { kind: 'kudos', types: ['Årsrapport'] },
    ]) {
      const saved = await boot().save(onKnowledge, source.kind, { ...parts, source });
      expect(messages(saved)).toEqual([]);
    }
  });

  it('a new pipeline on the knowledge database that names no strategy is saved with parts-section', async () => {
    const { service, save } = boot();
    expect((await save(onKnowledge, 'docs', { source: { kind: 'upload' } })).ok).toBe(true);
    expect((await service.get(tenant, onKnowledge, 'docs'))?.spec.chunking.strategy).toEqual({
      kind: 'parts-section',
      splitMaxLength: 4000,
    });
  });

  it('a new pipeline on another engine that names no strategy is saved with the heading split', async () => {
    const { service, save } = boot();
    expect((await save(onPlatform, 'docs', { source: { kind: 'upload' } })).ok).toBe(true);
    expect((await service.get(tenant, onPlatform, 'docs'))?.spec.chunking.strategy).toEqual({
      kind: 'header-based',
    });
  });

  it('a pipeline with a null chunking is refused, not saved with a default strategy', async () => {
    const saved = await boot().save(onKnowledge, 'docs', { chunking: null });
    expect(saved.ok).toBe(false);
  });

  it('a saved pipeline keeps the strategy it was saved with', async () => {
    const { service, save } = boot();
    const headings = { chunking: { strategy: { kind: 'header-based' } } };
    expect((await save(onKnowledge, 'docs', headings)).ok).toBe(true);
    // Saved again with no strategy, as a client that leaves chunking out sends it.
    const again = await save(onKnowledge, 'docs', { description: 'endret' });
    expect(messages(again)).toEqual([]);
    expect((await service.get(tenant, onKnowledge, 'docs'))?.spec.chunking.strategy).toEqual({
      kind: 'header-based',
    });
  });

  it('a parts-section pipeline is saved with splitMaxLength', async () => {
    const { service, save } = boot();
    const strategy = { kind: 'parts-section', splitMaxLength: 4000 };
    const saved = await save(onKnowledge, 'kudos', {
      source: { kind: 'kudos', types: ['Årsrapport'] },
      chunking: { strategy },
    });
    expect(saved.ok).toBe(true);
    expect((await service.get(tenant, onKnowledge, 'kudos'))?.spec.chunking.strategy).toEqual(
      strategy,
    );
    const unnamed = await boot().save(onKnowledge, 'kudos', {
      source: { kind: 'kudos', types: ['Årsrapport'] },
      chunking: { strategy: { kind: 'parts-section', maxLength: 4000 } },
    });
    expect(unnamed.ok).toBe(false);
  });

  it('a parts strategy is refused for a dataset off the knowledge database', async () => {
    const parts = { chunking: { strategy: { kind: 'parts-unit', splitMaxLength: 4000 } } };
    const elsewhere = await boot().save(onPlatform, 'kudos', {
      ...parts,
      source: { kind: 'kudos', types: ['Årsrapport'] },
    });
    expect(messages(elsewhere)).toEqual([
      'a parts chunking needs a dataset on the knowledge database, where conversion parts are stored',
    ]);
  });

  it('a disabled pipeline keeps its documents', async () => {
    const { service, save, start } = boot();
    expect((await save(onKnowledge, 'docs', {})).ok).toBe(true);
    const disabled = await save(onKnowledge, 'docs', { enabled: false });
    expect(disabled.ok).toBe(true);
    const pipeline = await service.get(tenant, onKnowledge, 'docs');
    expect(pipeline?.spec.enabled).toBe(false);
    // Disabling starts nothing: no run, so no listing that could delete a document.
    expect(start).not.toHaveBeenCalled();
  });
});
