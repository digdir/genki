import { parseKnowledgeCatalog, type KnowledgeAdapter } from '@genai/port-knowledge';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CatalogRegistry, type CatalogProblem, type CatalogSeed } from './catalog-registry.js';
import { InMemoryConfigEntryStore, platformScope } from './config-store.js';

const adapter = (engine: string): KnowledgeAdapter => ({
  engine,
  requiresBaseURL: false,
  endpointOptions: z.record(z.string(), z.unknown()),
  datasetOptions: z.record(z.string(), z.unknown()),
  connect: () => {
    throw new Error('not used');
  },
});
const adapters = [adapter('http-search'), adapter('pgvector')];

const problemsOf = (catalog: unknown): CatalogProblem[] => {
  const parsed = parseKnowledgeCatalog(catalog, adapters);
  return parsed.ok ? [] : parsed.errors;
};

const knowledgeServer = { engine: 'pgvector', options: { connection: 'knowledge' } };
const remote = { engine: 'http-search' };
const dataset = (endpoint: string, extra: Record<string, unknown> = {}) => ({
  endpoint,
  residency: 'norway',
  ...extra,
});

const seedWith = (knowledge: unknown): CatalogSeed => ({
  models: { endpoints: {}, models: [] },
  knowledge,
  rerank: { endpoints: {}, rerankers: [] },
});
const emptySeed = seedWith({ endpoints: {}, datasets: [] });

const save = async (
  store: InMemoryConfigEntryStore,
  kind: string,
  id: string,
  spec: unknown,
  at: string,
) => {
  const version = ((await store.history(kind, platformScope, id)).at(-1)?.version ?? 0) + 1;
  await store.append({
    kind,
    scope: platformScope,
    id,
    version,
    spec,
    deleted: false,
    by: 'drift',
    reason: 'test',
    at,
  });
};

const registryOn = (
  store: InMemoryConfigEntryStore,
  seed = emptySeed,
  logged: { msg: string; fields: Record<string, unknown> }[] = [],
) =>
  new CatalogRegistry({
    seed,
    store,
    checks: { models: () => [], knowledge: problemsOf, rerank: () => [] },
    apply: () => {},
    logger: (msg, fields) => logged.push({ msg, fields }),
    now: () => new Date('2026-11-20T10:35:00Z'),
  });

const endpointOf = (registry: CatalogRegistry, id: string) =>
  registry.effective().knowledge.datasets.find((d) => d.id === id)?.endpoint;

describe('catalog replay', () => {
  it('a dataset stays on an endpoint whose entry was saved after it', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'dataset', 'digdir/docs', dataset('server'), '2026-11-17T09:22:00Z');
    await save(store, 'knowledge-endpoint', 'server', knowledgeServer, '2026-11-20T10:35:00Z');
    const registry = registryOn(store);

    await registry.initialize();

    expect(endpointOf(registry, 'digdir/docs')).toBe('server');
    expect(registry.skipped()).toEqual([]);
  });

  it('saving an endpoint again keeps every dataset on it', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'knowledge-endpoint', 'server', knowledgeServer, '2026-11-05T08:26:00Z');
    await save(store, 'dataset', 'digdir/docs', dataset('server'), '2026-11-17T09:22:00Z');
    await save(store, 'dataset', 'digdir/public', dataset('server'), '2026-11-18T09:00:00Z');
    const registry = registryOn(store);
    await registry.initialize();

    const saved = await registry.publish({
      kind: 'knowledge-endpoint',
      scope: platformScope,
      id: 'server',
      spec: { ...knowledgeServer, sharing: { tenants: '*' } },
      by: 'drift',
      reason: 'share it',
    });
    expect(saved.ok).toBe(true);
    await registry.refresh();

    expect(endpointOf(registry, 'digdir/docs')).toBe('server');
    expect(endpointOf(registry, 'digdir/public')).toBe('server');
    expect(registry.skipped()).toEqual([]);
  });

  it('an endpoint stored with sharing fields the schema no longer has stays shared, and a new save refuses them', async () => {
    const store = new InMemoryConfigEntryStore();
    const stored = { tenants: '*', collectionPrefixes: ['digdir_'] };
    await save(
      store,
      'knowledge-endpoint',
      'server',
      { ...knowledgeServer, sharing: stored },
      '2026-11-05T08:26:00Z',
    );
    const registry = registryOn(store);
    await registry.initialize();

    expect(
      registry.sharedWith(registry.sharingOf('knowledge-endpoint', 'server'), '991825827'),
    ).toBe(true);
    const saved = await registry.publish({
      kind: 'knowledge-endpoint',
      scope: platformScope,
      id: 'server',
      spec: { ...knowledgeServer, sharing: stored },
      by: 'drift',
      reason: 'share it',
    });
    expect(saved.ok).toBe(false);
  });

  it('a dataset replayed from the knowledge database over a seed on another engine keeps its generation', async () => {
    const store = new InMemoryConfigEntryStore();
    const seed = seedWith({
      endpoints: { 'kudos-sok': remote },
      datasets: [{ id: 'digdir/kudos', ...dataset('kudos-sok') }],
    });
    await save(
      store,
      'dataset',
      'digdir/kudos',
      dataset('kunnskapsserveren', { generation: 'g-20261116-abc123' }),
      '2026-11-17T09:22:00Z',
    );
    await save(
      store,
      'knowledge-endpoint',
      'kunnskapsserveren',
      knowledgeServer,
      '2026-11-20T10:35:00Z',
    );
    const registry = registryOn(store, seed);

    await registry.initialize();

    expect(registry.skipped()).toEqual([]);
    expect(registry.datasetOnKnowledgeServer('digdir/kudos')).toBe(true);
    expect(registry.get('dataset', 'digdir/kudos')).toMatchObject({
      origin: 'api',
      spec: { endpoint: 'kunnskapsserveren', generation: 'g-20261116-abc123' },
    });
  });

  it('a skipped catalog entry is reported with its reason', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'dataset', 'digdir/lost', dataset('gone'), '2026-11-17T09:22:00Z');
    const logged: { msg: string; fields: Record<string, unknown> }[] = [];
    const registry = registryOn(store, emptySeed, logged);

    await registry.initialize();

    expect(registry.skipped()).toEqual([
      {
        kind: 'dataset',
        id: 'digdir/lost',
        problems: [{ path: 'datasets.0.endpoint', message: 'unknown endpoint gone' }],
      },
    ]);
    expect(logged.filter((l) => l.msg === 'catalog entry skipped')).toEqual([
      {
        msg: 'catalog entry skipped',
        fields: {
          level: 'error',
          kind: 'dataset',
          id: 'digdir/lost',
          reason: 'datasets.0.endpoint: unknown endpoint gone',
        },
      },
    ]);
  });

  it('logs the endpoint each dataset reads from after every replay', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'knowledge-endpoint', 'server', knowledgeServer, '2026-11-05T08:26:00Z');
    await save(
      store,
      'dataset',
      'digdir/docs',
      dataset('server', { generation: 'g-20261116-abc123' }),
      '2026-11-17T09:22:00Z',
    );
    const logged: { msg: string; fields: Record<string, unknown> }[] = [];
    const registry = registryOn(store, emptySeed, logged);

    await registry.initialize();

    expect(logged).toEqual([
      {
        msg: 'catalog dataset endpoint',
        fields: {
          level: 'info',
          dataset: 'digdir/docs',
          endpoint: 'server',
          engine: 'pgvector',
          generation: 'g-20261116-abc123',
        },
      },
    ]);
  });

  it('an entry that only fits after a later entry is placed on a second pass', async () => {
    const store = new InMemoryConfigEntryStore();
    const seed = seedWith({
      endpoints: { old: remote },
      datasets: [{ id: 'digdir/docs', ...dataset('old') }],
    });
    await save(store, 'knowledge-endpoint', 'new', remote, '2026-11-01T00:00:00Z');
    await store.append({
      kind: 'knowledge-endpoint',
      scope: platformScope,
      id: 'old',
      version: 1,
      spec: remote,
      deleted: true,
      by: 'drift',
      reason: 'test',
      at: '2026-11-02T00:00:00Z',
    });
    await save(store, 'dataset', 'digdir/docs', dataset('new'), '2026-11-03T00:00:00Z');
    const registry = registryOn(store, seed);

    await registry.initialize();

    expect(registry.skipped()).toEqual([]);
    expect(registry.get('knowledge-endpoint', 'old')).toBeUndefined();
    expect(endpointOf(registry, 'digdir/docs')).toBe('new');
  });
});

const unknownEndpoints = (catalog: unknown): CatalogProblem[] => {
  const { endpoints, models } = catalog as {
    endpoints: Record<string, unknown>;
    models: { id: string; endpoint: string }[];
  };
  return models
    .filter((m) => !(m.endpoint in endpoints))
    .map((m) => ({ path: 'models', message: `unknown endpoint ${m.endpoint}` }));
};

const leftoverOn = (
  store: InMemoryConfigEntryStore,
  used: { models?: string[]; rerankers?: string[]; datasets?: string[] } = {},
) =>
  new CatalogRegistry({
    seed: emptySeed,
    store,
    checks: { models: unknownEndpoints, knowledge: problemsOf, rerank: () => [] },
    apply: () => {},
    references: async () => ({
      models: new Set(used.models),
      datasets: new Set(used.datasets),
      rerankers: new Set(used.rerankers),
    }),
    now: () => new Date('2026-11-20T10:35:00Z'),
  });

const leftover = 'nimbrel-cortex/cortex';

describe('skipped entries', () => {
  it('a leftover model nobody uses is marked unused', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'model', leftover, { endpoint: 'gone' }, '2026-11-17T09:22:00Z');
    const registry = leftoverOn(store);

    await registry.initialize();

    expect(registry.skipped()).toMatchObject([{ kind: 'model', id: leftover, unused: true }]);
  });

  it('a skipped model a published service uses is not marked unused', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'model', leftover, { endpoint: 'gone' }, '2026-11-17T09:22:00Z');
    const registry = leftoverOn(store, { models: [leftover] });

    await registry.initialize();

    expect(registry.skipped()[0]?.unused).toBeUndefined();
  });

  it('a skipped model a dataset embeds with is not marked unused', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'knowledge-endpoint', 'server', remote, '2026-11-05T08:26:00Z');
    await save(
      store,
      'dataset',
      'digdir/docs',
      dataset('server', { embedding: { model: leftover, dimensions: 1024 } }),
      '2026-11-06T08:26:00Z',
    );
    await save(store, 'model', leftover, { endpoint: 'gone' }, '2026-11-17T09:22:00Z');
    const registry = leftoverOn(store);

    await registry.initialize();

    expect(registry.skipped()).toHaveLength(1);
    expect(registry.skipped()[0]?.unused).toBeUndefined();
  });

  it('a skipped dataset is never marked unused', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'dataset', 'digdir/lost', dataset('gone'), '2026-11-17T09:22:00Z');
    const registry = leftoverOn(store);

    await registry.initialize();

    expect(registry.skipped()).toHaveLength(1);
    expect(registry.skipped()[0]?.unused).toBeUndefined();
  });

  it('an operator can delete a skipped entry, and replay never reports it again', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'model', leftover, { endpoint: 'gone' }, '2026-11-17T09:22:00Z');
    const registry = leftoverOn(store);
    await registry.initialize();

    const result = await registry.remove({
      kind: 'model',
      scope: platformScope,
      id: leftover,
      by: 'drift',
      reason: 'its APIs were deleted',
      ifVersion: 1,
    });

    expect(result.ok).toBe(true);
    expect(registry.skipped()).toEqual([]);
    expect((await store.history('model', platformScope, leftover)).at(-1)).toMatchObject({
      version: 2,
      deleted: true,
      by: 'drift',
      reason: 'its APIs were deleted',
      spec: { endpoint: 'gone' },
    });
    const replayed = leftoverOn(store);
    await replayed.initialize();
    expect(replayed.skipped()).toEqual([]);
  });

  it('a skipped entry is deleted only in its own scope', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'model', leftover, { endpoint: 'gone' }, '2026-11-17T09:22:00Z');
    const registry = leftoverOn(store);
    await registry.initialize();

    const result = await registry.remove({
      kind: 'model',
      scope: '312521172',
      id: leftover,
      by: 'drift',
      reason: 'test',
    });

    expect(result.ok).toBe(false);
    expect(registry.skipped()).toHaveLength(1);
  });

  it('a skipped entry a published service uses cannot be deleted', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'model', leftover, { endpoint: 'gone' }, '2026-11-17T09:22:00Z');
    const registry = leftoverOn(store, { models: [leftover] });
    await registry.initialize();

    const result = await registry.remove({
      kind: 'model',
      scope: platformScope,
      id: leftover,
      by: 'drift',
      reason: 'test',
    });

    expect(result).toMatchObject({
      ok: false,
      errors: [{ message: `${leftover} is used by a published service` }],
    });
  });

  it('deleting an id with no journal entry is still refused', async () => {
    const registry = leftoverOn(new InMemoryConfigEntryStore());
    await registry.initialize();

    const result = await registry.remove({
      kind: 'model',
      scope: platformScope,
      id: 'nobody/none',
      by: 'drift',
      reason: 'test',
    });

    expect(result).toMatchObject({ ok: false, errors: [{ message: 'no model nobody/none' }] });
  });
});

describe('dataset ids', () => {
  it('a platform dataset id cannot begin with an organisation number', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(store, 'knowledge-endpoint', 'server', knowledgeServer, '2026-11-05T08:26:00Z');
    const registry = registryOn(store);
    await registry.initialize();

    // A tenant's dataset ids take this form, and a drop of one removes every dataset with its id.
    const refused = await registry.publish({
      kind: 'dataset',
      scope: platformScope,
      id: '991825827/arkiv',
      spec: dataset('server'),
      by: 'drift',
      reason: 'test',
    });
    expect(refused).toMatchObject({ ok: false, errors: [{ path: 'id' }] });
    const kept = await registry.publish({
      kind: 'dataset',
      scope: platformScope,
      id: 'digdir/arkiv',
      spec: dataset('server'),
      by: 'drift',
      reason: 'test',
    });
    expect(kept.ok).toBe(true);
  });
});

describe('a dataset defined in git', () => {
  const gitSeed = (patch: Record<string, unknown> = {}) =>
    seedWith({
      endpoints: { server: knowledgeServer },
      datasets: [{ id: 'digdir/docs', name: 'Docs', ...dataset('server', patch) }],
    });
  const docsOf = (registry: CatalogRegistry) =>
    registry.effective().knowledge.datasets.find((d) => d.id === 'digdir/docs');

  it('an entry stored before edits were recorded keeps every field it differs from git in', async () => {
    const store = new InMemoryConfigEntryStore();
    await save(
      store,
      'dataset',
      'digdir/docs',
      { name: 'Docs', ...dataset('server', { generation: 'g-20261101-aaaaaa' }) },
      '2026-11-17T09:22:00Z',
    );
    const registry = registryOn(store, gitSeed({ links: 'kudos-legacy' }));

    await registry.initialize();

    expect(docsOf(registry)?.generation).toBe('g-20261101-aaaaaa');
    expect(docsOf(registry)?.links).toBeUndefined();
  });

  it("a change that names no fields counts only the fields it changes as the person's", async () => {
    const store = new InMemoryConfigEntryStore();
    const first = registryOn(store, gitSeed({ generation: 'g-20261101-aaaaaa' }));
    await first.initialize();
    const current = first.get('dataset', 'digdir/docs')?.spec ?? {};
    await first.publish({
      kind: 'dataset',
      scope: platformScope,
      id: 'digdir/docs',
      spec: { ...current, name: 'Dokumenter' },
      by: 'drift',
      reason: 'test',
    });

    const next = registryOn(
      store,
      gitSeed({ generation: 'g-20261101-aaaaaa', residency: 'global' }),
    );
    await next.initialize();

    expect(docsOf(next)).toMatchObject({ name: 'Dokumenter', residency: 'global' });
  });
});

describe('dataset fields a later version adds (expand, then contract)', () => {
  const withServer = async (store: InMemoryConfigEntryStore) =>
    save(store, 'knowledge-endpoint', 'server', knowledgeServer, '2026-11-05T08:26:00Z');
  const accessRights = { status: 'unknown', note: 'Spurt 10. des.' };

  it("a stored dataset entry with a field this version doesn't know still loads", async () => {
    const store = new InMemoryConfigEntryStore();
    await withServer(store);
    await save(
      store,
      'dataset',
      'digdir/docs',
      dataset('server', { name: 'Docs', accessRights }),
      '2026-11-17T09:22:00Z',
    );
    const registry = registryOn(store);

    await registry.initialize();

    expect(registry.skipped()).toEqual([]);
    expect(endpointOf(registry, 'digdir/docs')).toBe('server');
    expect(registry.get('dataset', 'digdir/docs')?.spec.accessRights).toEqual(accessRights);
  });

  it("a save of a dataset keeps a stored field this version doesn't know", async () => {
    const store = new InMemoryConfigEntryStore();
    await withServer(store);
    await save(
      store,
      'dataset',
      'digdir/docs',
      dataset('server', { name: 'Docs', accessRights }),
      '2026-11-17T09:22:00Z',
    );
    const registry = registryOn(store);
    await registry.initialize();
    const current = registry.get('dataset', 'digdir/docs')?.spec ?? {};

    const saved = await registry.publish({
      kind: 'dataset',
      scope: platformScope,
      id: 'digdir/docs',
      spec: { ...current, name: 'Dokumenter' },
      by: 'drift',
      reason: 'test',
    });

    expect(saved.ok).toBe(true);
    expect(registry.get('dataset', 'digdir/docs')?.spec).toMatchObject({
      name: 'Dokumenter',
      accessRights,
    });
  });

  it("a new dataset field this version doesn't know is still refused", async () => {
    const store = new InMemoryConfigEntryStore();
    await withServer(store);
    const registry = registryOn(store);
    await registry.initialize();

    const saved = await registry.publish({
      kind: 'dataset',
      scope: platformScope,
      id: 'digdir/docs',
      spec: dataset('server', { name: 'Docs', accesRights: accessRights }),
      by: 'drift',
      reason: 'test',
    });

    expect(saved).toMatchObject({ ok: false, errors: [{ path: 'spec.accesRights' }] });
  });

  const storedWithLicence = async () => {
    const store = new InMemoryConfigEntryStore();
    await withServer(store);
    await save(
      store,
      'dataset',
      'digdir/docs',
      dataset('server', { name: 'Docs', accessRights }),
      '2026-11-17T09:22:00Z',
    );
    const registry = registryOn(store);
    await registry.initialize();
    return registry;
  };

  it("a catalog save that leaves out a stored field this version doesn't know keeps it", async () => {
    const registry = await storedWithLicence();

    const saved = await registry.publish({
      kind: 'dataset',
      scope: platformScope,
      id: 'digdir/docs',
      spec: dataset('server', { name: 'Dokumenter' }),
      by: 'drift',
      reason: 'test',
    });

    expect(saved.ok).toBe(true);
    expect(registry.get('dataset', 'digdir/docs')?.spec).toMatchObject({
      name: 'Dokumenter',
      accessRights,
    });
  });

  it("a catalog save that changes a stored field this version doesn't know is refused", async () => {
    const registry = await storedWithLicence();

    const saved = await registry.publish({
      kind: 'dataset',
      scope: platformScope,
      id: 'digdir/docs',
      spec: dataset('server', { name: 'Docs', accessRights: 'invalid' }),
      by: 'drift',
      reason: 'test',
    });

    expect(saved).toMatchObject({ ok: false, errors: [{ path: 'spec.accessRights' }] });
    expect(registry.get('dataset', 'digdir/docs')?.spec.accessRights).toEqual(accessRights);
  });

  it('a new dataset field named like an object built-in is refused', async () => {
    const registry = await storedWithLicence();

    const saved = await registry.publish({
      kind: 'dataset',
      scope: platformScope,
      id: 'digdir/docs',
      spec: dataset('server', { name: 'Docs', accessRights, toString: 'x' }),
      by: 'drift',
      reason: 'test',
    });

    expect(saved).toMatchObject({ ok: false, errors: [{ path: 'spec.toString' }] });
  });

  it("a git-defined dataset with edits keeps a stored field this version doesn't know", async () => {
    const store = new InMemoryConfigEntryStore();
    await save(
      store,
      'dataset',
      'digdir/docs',
      { name: 'Docs', ...dataset('server', { description: 'Endret', accessRights }) },
      '2026-11-17T09:22:00Z',
    );
    await save(
      store,
      'dataset-edits',
      'digdir/docs',
      { fields: ['description'] },
      '2026-11-17T09:22:00Z',
    );
    const registry = registryOn(
      store,
      seedWith({
        endpoints: { server: knowledgeServer },
        datasets: [{ id: 'digdir/docs', name: 'Docs', ...dataset('server') }],
      }),
    );
    await registry.initialize();

    const saved = await registry.publish({
      kind: 'dataset',
      scope: platformScope,
      id: 'digdir/docs',
      spec: { name: 'Dokumenter', ...dataset('server', { description: 'Endret' }) },
      by: 'drift',
      reason: 'test',
    });

    expect(saved.ok).toBe(true);
    expect(registry.get('dataset', 'digdir/docs')?.spec).toMatchObject({
      name: 'Dokumenter',
      description: 'Endret',
      accessRights,
    });
    expect(registry.skipped()).toEqual([]);
  });

  it('an unknown dataset key in knowledge.yaml still fails at start', async () => {
    const registry = new CatalogRegistry({
      seed: seedWith({
        endpoints: { server: knowledgeServer },
        datasets: [{ id: 'digdir/docs', ...dataset('server', { accessRights }) }],
      }),
      store: new InMemoryConfigEntryStore(),
      checks: { models: () => [], knowledge: problemsOf, rerank: () => [] },
      // As the runtime's knowledge router does on every catalog it is given.
      apply: (catalogs) => {
        const problems = problemsOf(catalogs.knowledge);
        if (problems.length > 0) throw new Error(problems.map((p) => p.path).join('; '));
      },
    });

    await expect(registry.initialize()).rejects.toThrow('datasets.0');
  });
});

describe('the other names of a dataset (issue 1439)', () => {
  const published = async (datasets: string[]) => {
    const registry = leftoverOn(new InMemoryConfigEntryStore(), { datasets });
    await registry.initialize();
    const publish = (aliases: string[]) =>
      registry.publish({
        kind: 'dataset',
        scope: 'platform',
        id: 'digdir/docs',
        spec: dataset('server', { aliases }),
        by: 'kari',
        reason: 'test',
      });
    await registry.publish({
      kind: 'knowledge-endpoint',
      scope: 'platform',
      id: 'server',
      spec: remote,
      by: 'kari',
      reason: 'test',
    });
    expect(await publish(['digdir/used', 'digdir/free'])).toMatchObject({ ok: true });
    return publish;
  };

  it('refuses to take away an alias a published service uses', async () => {
    const publish = await published(['digdir/used']);
    expect(await publish(['digdir/free'])).toEqual({
      ok: false,
      errors: [{ path: 'spec.aliases', message: 'digdir/used is used by a published service' }],
    });
  });

  it('takes away an alias no published service uses', async () => {
    const publish = await published(['digdir/used']);
    expect(await publish(['digdir/used'])).toMatchObject({ ok: true });
  });
});
