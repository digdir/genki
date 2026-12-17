import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryConfigEntryStore, platformScope } from './config-store.js';
import { techniquesModule } from './techniques.js';
import { bootPlatform, digdir, other, readJson, testService } from './testkit.js';

const third = '974760673';

const person = (subject: string, tenant: string, actions: string[]): Principal => ({
  kind: 'employee',
  issuer: 'test',
  subject,
  tenant,
  authorizedFor: [{ org: tenant, actions }],
});

const people = {
  eier: person('eier', digdir, ['use-services', 'manage-services']),
  ola: person('ola', other, ['use-services', 'manage-services']),
  leser: person('leser', other, ['use-services']),
  tredje: person('tredje', third, ['use-services', 'manage-services']),
};

const reason = 'Prøver ut teknikker';

const technique = (id: string, tenant = digdir, presets = [{ id: 'standard', default: true }]) => ({
  apiVersion: 'genai/v1',
  kind: 'StepFlow',
  metadata: { tenant, id, name: `Teknikk ${id}` },
  spec: {
    purpose: 'Svarer på spørsmålet',
    technique: { purpose: 'answer', slots: ['rank'], presets },
    steps: [
      { id: 'finn', block: 'retrieve@1', input: { query: '{{input.query}}' } },
      {
        id: 'rank',
        slot: { id: 'rank', iface: 'Reranker@1', default: 'rerank@1' },
        input: { query: '{{input.query}}', chunks: '{{finn.chunks}}' },
      },
      { id: 'svar', block: 'answer@1', input: { text: '{{input.query}}' } },
    ],
  },
});

const plainFlow = (id: string, tenant = digdir) => ({
  apiVersion: 'genai/v1',
  kind: 'StepFlow',
  metadata: { tenant, id, name: `Flyt ${id}` },
  spec: {
    purpose: 'Svarer',
    steps: [{ id: 'svar', block: 'answer@1', input: { text: '{{input.query}}' } }],
  },
});

const usingFlow = (id: string, tenant: string, config: Record<string, unknown>) => {
  const service = testService(id, tenant);
  return {
    ...service,
    spec: { ...service.spec, strategy: { id: 'step-flow', version: 1, config } },
  };
};

interface Technique {
  id: string;
  owner: string;
  publisher: 'own' | 'digdir';
  version: number;
  origin?: { ref: string; update?: { version: number } };
  usedBy: { service: string }[];
  presets: { id: string }[];
  definition: { spec: { technique: { origin?: string } } };
}

const boot = async (configEntries = new InMemoryConfigEntryStore()) => {
  const booted = await bootPlatform({ people, configEntries });
  for (const orgNumber of [other, third])
    await booted.platform.directory.add({ orgNumber, name: orgNumber, status: 'active' }, 'seed');
  const publish = async (definition: unknown) => {
    const result = await booted.platform.definitions.publish(definition, 'test', 'oppsett', {});
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  };
  const call = (
    path: string,
    as: string,
    init: { method?: string; body?: unknown; reason?: string; ifMatch?: string } = {},
  ) =>
    booted.app.request(path, {
      method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
      headers: {
        authorization: `Bearer ${as}`,
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(init.reason ? { 'change-reason': encodeURIComponent(init.reason) } : {}),
        ...(init.ifMatch ? { 'if-match': init.ifMatch } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  const list = async (as: string, tenant: string) =>
    (await readJson<{ data: Technique[] }>(await call(`/tenants/${tenant}/techniques`, as))).data;
  const copy = (as: string, tenant: string, body: Record<string, unknown>) =>
    call(`/tenants/${tenant}/techniques`, as, { body, reason });
  const save = (as: string, tenant: string, id: string, definition: unknown, ifMatch?: string) =>
    call(`/tenants/${tenant}/techniques/${id}`, as, {
      method: 'PUT',
      body: { definition },
      reason,
      ...(ifMatch ? { ifMatch } : {}),
    });
  return { ...booted, publish, call, list, copy, save };
};

describe('techniques API', () => {
  it('a member reads Digdir and own techniques', async () => {
    const { publish, list, copy, call } = await boot();
    await publish(technique('felles'));
    expect((await copy('ola', other, { from: 'felles', id: 'egen', name: 'Egen' })).status).toBe(
      201,
    );

    const seen = await list('leser', other);
    expect(seen.map((t) => [t.id, t.publisher, t.owner])).toEqual(
      expect.arrayContaining([
        ['egen', 'own', other],
        ['felles', 'digdir', digdir],
      ]),
    );
    const read = await call(`/tenants/${other}/techniques/felles`, 'leser');
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ id: 'felles', publisher: 'digdir', version: 1 });
    expect(
      (
        await readJson<{ data: unknown[] }>(
          await call(`/tenants/${other}/techniques/slots`, 'leser'),
        )
      ).data.length,
    ).toBeGreaterThan(0);
  });

  it("never shows one organisation's own technique to another", async () => {
    const { list, copy, publish, call } = await boot();
    await publish(technique('felles'));
    await copy('tredje', third, { from: 'felles', id: 'hemmelig', name: 'Hemmelig' });

    expect((await list('ola', other)).map((t) => t.id)).not.toContain('hemmelig');
    expect((await call(`/tenants/${other}/techniques/hemmelig`, 'ola')).status).toBe(404);
    expect((await call(`/tenants/${third}/techniques/hemmelig`, 'ola')).status).toBe(404);
    expect(
      (await copy('ola', other, { from: 'hemmelig', id: 'stjalet', name: 'Stjålet' })).status,
    ).toBe(404);
  });

  it('a tenant cannot write a Digdir technique', async () => {
    const { publish, save, call } = await boot();
    await publish(technique('felles'));

    const saved = await save('ola', other, 'felles', technique('felles', other), '"1"');
    expect(saved.status).toBe(403);
    expect(await saved.json()).toMatchObject({
      type: 'urn:genai:problem:technique-digdir-read-only',
    });
    const archived = await call(`/tenants/${other}/techniques/felles`, 'ola', {
      method: 'DELETE',
      reason,
    });
    expect(archived.status).toBe(403);
    const rolled = await call(`/tenants/${other}/techniques/felles/rollback`, 'ola', {
      body: { to: 1 },
      reason,
    });
    expect(rolled.status).toBe(403);
  });

  it('a member without manage-services cannot copy', async () => {
    const { publish, copy } = await boot();
    await publish(technique('felles'));
    expect((await copy('leser', other, { from: 'felles', id: 'egen', name: 'Egen' })).status).toBe(
      403,
    );
  });

  it('saving needs a reason and the current version', async () => {
    const { publish, copy, save, call } = await boot();
    await publish(technique('felles'));
    await copy('ola', other, { from: 'felles', id: 'egen', name: 'Egen' });
    const changed = technique('egen', other, [
      { id: 'standard', default: true },
      { id: 'rask', default: false },
    ]);

    const noReason = await call(`/tenants/${other}/techniques/egen`, 'ola', {
      method: 'PUT',
      body: { definition: changed },
      ifMatch: '"1"',
    });
    expect(noReason.status).toBe(400);
    expect((await save('ola', other, 'egen', changed)).status).toBe(400);
    const stale = await save('ola', other, 'egen', changed, '"7"');
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ type: 'urn:genai:problem:definition-stale' });

    const ok = await save('ola', other, 'egen', changed, '"1"');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ version: 2, presets: [{}, { id: 'rask' }] });
    expect((await save('ola', other, 'egen', changed, '"1"')).status).toBe(409);
  });

  it('saving keeps the recorded origin and the path tenant', async () => {
    const { publish, copy, save } = await boot();
    await publish(technique('felles'));
    await copy('ola', other, { from: 'felles', id: 'egen', name: 'Egen' });
    const forged = technique('egen', third);
    (forged.spec.technique as Record<string, unknown>).origin = 'noe-annet@9';

    const saved = await readJson<Technique & { owner: string }>(
      await save('ola', other, 'egen', forged, '"1"'),
    );
    expect(saved.owner).toBe(other);
    expect(saved.definition.spec.technique.origin).toBe('felles@1');
  });

  it('refuses a definition that is not a technique', async () => {
    const { publish, copy, save } = await boot();
    await publish(technique('felles'));
    await copy('ola', other, { from: 'felles', id: 'egen', name: 'Egen' });
    expect((await save('ola', other, 'egen', plainFlow('egen', other), '"1"')).status).toBe(422);
  });

  it('copy records its origin', async () => {
    const { publish, copy, admin } = await boot();
    await publish(technique('felles'));
    const copied = await copy('ola', other, { from: 'felles@1', id: 'egen', name: 'Egen' });

    expect(copied.status).toBe(201);
    expect(copied.headers.get('genai-task')).toBeTruthy();
    expect(await copied.json()).toMatchObject({
      id: 'egen',
      publisher: 'own',
      origin: { ref: 'felles@1', id: 'felles', version: 1 },
    });
    expect(
      (await admin.audit(other)).find((a) => a.action === 'platform.technique.copy'),
    ).toMatchObject({ outcome: 'applied', target: 'technique:egen@1', reason });
  });

  it('refuses a copy onto an id the organisation already has', async () => {
    const { publish, copy } = await boot();
    await publish(technique('felles'));
    await publish(plainFlow('opptatt', other));
    const refused = await copy('ola', other, { from: 'felles', id: 'opptatt', name: 'X' });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ type: 'urn:genai:problem:technique-id-taken' });
  });

  it('starts a blank technique without from', async () => {
    const { copy } = await boot();
    const made = await copy('ola', other, { id: 'blank', name: 'Blank' });
    expect(made.status).toBe(201);
    expect(await made.json()).toMatchObject({
      id: 'blank',
      version: 1,
      presets: [{ id: 'standard' }],
    });
  });

  it('archive is refused while a service uses it', async () => {
    const { publish, copy, call, list } = await boot();
    await publish(technique('felles'));
    await copy('ola', other, { id: 'brukt', name: 'Brukt' });
    await copy('ola', other, { from: 'felles', id: 'ubrukt', name: 'Ubrukt' });
    await publish(usingFlow('svarer', other, { flow: 'brukt@1' }));

    expect((await list('ola', other)).find((t) => t.id === 'brukt')?.usedBy).toMatchObject([
      { service: 'svarer' },
    ]);
    const refused = await call(`/tenants/${other}/techniques/brukt`, 'ola', {
      method: 'DELETE',
      reason,
    });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      type: 'urn:genai:problem:technique-in-use',
      usedBy: [{ service: 'svarer' }],
    });

    const archived = await call(`/tenants/${other}/techniques/ubrukt`, 'ola', {
      method: 'DELETE',
      reason,
    });
    expect(archived.status).toBe(200);
    expect((await list('ola', other)).map((t) => t.id)).not.toContain('ubrukt');
  });

  it('takes the chosen parts from a newer Digdir original', async () => {
    const { publish, copy, list, call } = await boot();
    await publish(technique('felles'));
    await copy('ola', other, { from: 'felles', id: 'egen', name: 'Egen' });
    await publish(
      technique('felles', digdir, [
        { id: 'standard', default: true },
        { id: 'ny', default: false },
      ]),
    );

    expect((await list('ola', other)).find((t) => t.id === 'egen')?.origin).toMatchObject({
      update: { version: 2 },
    });
    const updated = await call(`/tenants/${other}/techniques/egen/update-from-origin`, 'ola', {
      body: { take: ['presets'] },
      reason,
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({
      version: 2,
      origin: { ref: 'felles@2' },
      presets: [{ id: 'standard' }, { id: 'ny' }],
    });
    const again = await call(`/tenants/${other}/techniques/egen/update-from-origin`, 'ola', {
      body: { take: ['presets'] },
      reason,
    });
    expect(again.status).toBe(409);
  });

  it('rolls back by saving an earlier version as the newest', async () => {
    const { publish, copy, save, call } = await boot();
    await publish(technique('felles'));
    await copy('ola', other, { from: 'felles', id: 'egen', name: 'Egen' });
    await save(
      'ola',
      other,
      'egen',
      technique('egen', other, [
        { id: 'standard', default: true },
        { id: 'rask', default: false },
      ]),
      '"1"',
    );

    const rolled = await call(`/tenants/${other}/techniques/egen/rollback`, 'ola', {
      body: { to: 1 },
      reason,
    });
    expect(rolled.status).toBe(200);
    expect(await rolled.json()).toMatchObject({ version: 3, presets: [{ id: 'standard' }] });
    const versions = await readJson<{ data: { version: number; by?: string }[] }>(
      await call(`/tenants/${other}/techniques/egen/versions`, 'ola'),
    );
    expect(versions.data.map((v) => v.version)).toEqual([1, 2, 3]);
  });

  it("shows who saved a version only on the organisation's own", async () => {
    const { publish, call } = await boot();
    await publish(technique('felles'));
    const versions = await readJson<{ data: { by?: string }[] }>(
      await call(`/tenants/${other}/techniques/felles/versions`, 'ola'),
    );
    expect(versions.data[0]?.by).toBeUndefined();
  });

  it('each write leaves an audit task', async () => {
    const { publish, copy, save, call, admin } = await boot();
    await publish(technique('felles'));
    const responses = [
      await copy('ola', other, { from: 'felles', id: 'egen', name: 'Egen' }),
      await save('ola', other, 'egen', technique('egen', other), '"1"'),
      await call(`/tenants/${other}/techniques/egen/rollback`, 'ola', { body: { to: 1 }, reason }),
      await call(`/tenants/${other}/techniques/egen`, 'ola', { method: 'DELETE', reason }),
    ];
    expect(responses.map((r) => r.status)).toEqual([201, 200, 200, 200]);
    expect(responses.every((r) => r.headers.get('genai-task'))).toBe(true);
    const actions = (await admin.audit(other)).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'platform.technique.copy',
        'platform.technique.publish',
        'platform.technique.rollback',
        'platform.technique.archive',
      ]),
    );
  });

  it('compiles a preset and fills without changing anything, and refuses an unknown fill', async () => {
    const { publish, call } = await boot();
    await publish(technique('felles'));

    const compiled = await call(`/tenants/${other}/techniques/felles/compile`, 'leser', {
      body: { preset: 'standard' },
    });
    expect(compiled.status).toBe(200);
    expect(await compiled.json()).toMatchObject({
      config: { flow: 'felles@1', preset: 'standard' },
      fills: { rank: 'rerank@1' },
    });
    const refused = await call(`/tenants/${other}/techniques/felles/compile`, 'leser', {
      body: { fills: { rank: 'finnes-ikke@1' } },
    });
    expect(refused.status).toBe(422);
  });

  it('refuses a service whose preset is not one the technique has', async () => {
    const definitions = {
      get: async (_kind: string, tenant: string, id: string) =>
        tenant === other && id === 'felles'
          ? { version: 1, definition: technique('felles', other) }
          : undefined,
    };
    const module = techniquesModule({ platformTenant: digdir, definitions } as never);

    const problems = await module.checkPublish?.(
      usingFlow('svarer', other, { flow: 'felles@1', preset: 'finnes-ikke' }),
      'test',
    );
    expect(problems).toEqual([expect.objectContaining({ path: 'spec.strategy.config.preset' })]);
    expect(
      await module.checkPublish?.(
        usingFlow('svarer', other, { flow: 'felles@1', preset: 'standard' }),
        'test',
      ),
    ).toEqual([]);
  });

  it('refuses a service whose preset names a model the service is not granted', async () => {
    const withModel = technique('felles', other, [
      { id: 'standard', default: true },
      { id: 'rask', models: { judge: 'egen/billig' } },
    ] as never);
    const definitions = {
      get: async (_kind: string, tenant: string, id: string) =>
        tenant === other && id === 'felles' ? { version: 1, definition: withModel } : undefined,
    };
    const models = { describe: () => [{ id: 'egen/billig', residency: 'norway' }] };
    const module = techniquesModule({ platformTenant: digdir, definitions, models } as never);
    const service = usingFlow('svarer', other, { flow: 'felles@1', preset: 'rask' });

    expect(await module.checkPublish?.(service, 'test')).toEqual([
      expect.objectContaining({
        path: 'spec.strategy.config.preset',
        message: expect.stringContaining('egen/billig'),
      }),
    ]);
    const granted = {
      ...service,
      spec: {
        ...service.spec,
        model: { ...service.spec.model, roles: { judge: 'egen/billig' } },
      },
    };
    expect(await module.checkPublish?.(granted, 'test')).toEqual([]);
    expect(
      await module.checkPublish?.(
        usingFlow('svarer', other, { flow: 'felles@1', preset: 'standard' }),
        'test',
      ),
    ).toEqual([]);
  });

  it('refuses a playground run whose preset names a model the service is not granted, as publish does', async () => {
    const { publish, call } = await boot();
    await publish(
      technique('felles', other, [
        { id: 'standard', default: true },
        { id: 'rask', models: { judge: 'egen/billig' } },
      ] as never),
    );
    const setup = (preset: string) => ({
      setup: {
        service: {
          id: 'svarer',
          version: 'draft',
          definition: usingFlow('svarer', other, { flow: 'felles@1', preset }),
        },
        output: 'text',
      },
      input: { text: 'Hei' },
    });

    const refused = await call(`/tenants/${other}/playground/runs`, 'ola', {
      body: setup('rask'),
    });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      errors: [
        {
          path: 'setup.spec.strategy.config.preset',
          message: expect.stringContaining('egen/billig'),
        },
      ],
    });
    const allowed = await call(`/tenants/${other}/playground/runs`, 'ola', {
      body: setup('standard'),
    });
    expect(allowed.status).not.toBe(422);
    expect(await allowed.text()).not.toContain('egen/billig');
  });

  it('refuses a preset whose own model runs outside the service residency', async () => {
    const withModel = technique('felles', other, [
      { id: 'standard', default: true },
      { id: 'rask', models: { judge: 'global/billig' } },
    ] as never);
    const definitions = {
      get: async (_kind: string, tenant: string, id: string) =>
        tenant === other && id === 'felles' ? { version: 1, definition: withModel } : undefined,
    };
    const models = {
      describe: () => [
        { id: 'global/billig', residency: 'global' },
        { id: 'eu/billig', residency: 'eu' },
      ],
    };
    const module = techniquesModule({ platformTenant: digdir, definitions, models } as never);
    const base = usingFlow('svarer', other, { flow: 'felles@1', preset: 'rask' });
    const service = (residency: string) => ({
      ...base,
      spec: {
        ...base.spec,
        model: { ...base.spec.model, residency, roles: { judge: 'global/billig' } },
      },
    });

    expect(await module.checkPublish?.(service('eu'), 'test')).toEqual([
      expect.objectContaining({
        path: 'spec.strategy.config.preset',
        message: expect.stringContaining('global'),
      }),
    ]);
    expect(await module.checkPublish?.(service('global'), 'test')).toEqual([]);
  });

  it('refuses a variant binding whose model role the service does not name', async () => {
    const definitions = {
      get: async (_kind: string, tenant: string, id: string) =>
        tenant === other && id === 'felles'
          ? { version: 1, definition: technique('felles', other) }
          : undefined,
    };
    const models = { describe: () => [{ id: 'egen/billig', residency: 'norway' }] };
    const module = techniquesModule({ platformTenant: digdir, definitions, models } as never);
    const base = testService('svarer', other);
    const withVariants = (variants: unknown[]) => ({
      ...base,
      spec: {
        ...base.spec,
        variants: [
          'default',
          {
            id: 'teknikk',
            strategy: {
              id: 'step-flow',
              version: 1,
              config: { flow: 'felles@1', models: { verifier: 'egen/billig' } },
            },
          },
          ...variants,
        ],
      },
    });

    expect(await module.checkPublish?.(withVariants([]), 'test')).toEqual([
      expect.objectContaining({
        path: 'spec.variants[1].strategy.config.models.verifier',
        message: expect.stringContaining('egen/billig'),
      }),
    ]);
    expect(
      await module.checkPublish?.(withVariants([{ id: 'billig', model: 'egen/billig' }]), 'test'),
    ).toEqual([]);
  });

  it('refuses a binding model that runs outside the service residency, even when an external agent variant names it', async () => {
    const definitions = {
      get: async (_kind: string, tenant: string, id: string) =>
        tenant === other && id === 'felles'
          ? { version: 1, definition: technique('felles', other) }
          : undefined,
    };
    const models = {
      describe: () => [
        { id: 'global/stor', residency: 'global' },
        { id: 'eu/mellom', residency: 'eu' },
      ],
    };
    const module = techniquesModule({ platformTenant: digdir, definitions, models } as never);
    const base = testService('svarer', other);
    const service = (model: string, variants: unknown[]) => ({
      ...base,
      spec: {
        ...base.spec,
        model: { ...base.spec.model, residency: 'eu', ...(model ? { fallback: model } : {}) },
        variants: [
          'default',
          ...variants,
          {
            id: 'teknikk',
            strategy: {
              id: 'step-flow',
              version: 1,
              config: { flow: 'felles@1', models: { synthesis: model || 'global/stor' } },
            },
          },
        ],
      },
    });
    const external = {
      id: 'ekstern',
      model: 'global/stor',
      strategy: { id: 'remote-agent', version: 1, config: { agent: 'noen' } },
    };

    expect(await module.checkPublish?.(service('', [external]), 'test')).toEqual([
      expect.objectContaining({ path: 'spec.variants[2].strategy.config.models.synthesis' }),
    ]);
    expect(await module.checkPublish?.(service('global/stor', []), 'test')).toEqual([
      expect.objectContaining({
        path: 'spec.variants[1].strategy.config.models.synthesis',
        message: expect.stringContaining('global'),
      }),
    ]);
    expect(await module.checkPublish?.(service('eu/mellom', []), 'test')).toEqual([]);
  });

  it('refuses a service answer setting the technique does not allow', async () => {
    const limited = technique('felles', other);
    const definition = {
      ...limited,
      spec: {
        ...limited.spec,
        technique: { ...limited.spec.technique, limits: { maxTokens: 8000 } },
      },
    };
    const definitions = {
      get: async (_kind: string, tenant: string, id: string) =>
        tenant === other && id === 'felles' ? { version: 1, definition } : undefined,
    };
    const module = techniquesModule({ platformTenant: digdir, definitions } as never);

    expect(
      await module.checkPublish?.(
        usingFlow('svarer', other, { flow: 'felles@1', answer: { maxTokens: 12000 } }),
        'test',
      ),
    ).toEqual([expect.objectContaining({ path: 'spec.strategy.config.answer.maxTokens' })]);
    expect(
      await module.checkPublish?.(
        usingFlow('svarer', other, { flow: 'felles@1', answer: { citeBy: 'excerpt' } }),
        'test',
      ),
    ).toEqual([expect.objectContaining({ path: 'spec.strategy.config.answer.citeBy' })]);
    expect(
      await module.checkPublish?.(
        usingFlow('svarer', other, { flow: 'felles@1', answer: { maxTokens: 8000 } }),
        'test',
      ),
    ).toEqual([]);
  });

  it('refuses technique binding keys on a step flow that is not a technique', async () => {
    const definitions = {
      get: async (_kind: string, tenant: string, id: string) =>
        tenant === other && id === 'flyt'
          ? { version: 1, definition: plainFlow('flyt', other) }
          : undefined,
    };
    const module = techniquesModule({ platformTenant: digdir, definitions } as never);

    expect(
      await module.checkPublish?.(
        usingFlow('svarer', other, { flow: 'flyt@1', serviceInstructions: 'Svar kort.' }),
        'test',
      ),
    ).toEqual([expect.objectContaining({ path: 'spec.strategy.config' })]);
    expect(
      await module.checkPublish?.(usingFlow('svarer', other, { flow: 'flyt@1' }), 'test'),
    ).toEqual([]);
  });

  it('compile preview shows the service instructions, answer settings and model roles', async () => {
    const { publish, call } = await boot();
    await publish(technique('felles'));

    const response = await call(`/tenants/${other}/techniques/felles/compile`, 'leser', {
      body: { serviceInstructions: 'Svar kort.', models: { verifier: 'egen/billig' } },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      config: {
        flow: 'felles@1',
        serviceInstructions: 'Svar kort.',
        models: { verifier: 'egen/billig' },
      },
      models: { verifier: 'egen/billig' },
    });
    const refused = await call(`/tenants/${other}/techniques/felles/compile`, 'leser', {
      body: { answer: { maxTokens: 12000 } },
    });
    expect(refused.status).toBe(422);
  });

  it('a technique for its own organisation only is hidden from every other organisation', async () => {
    const { publish, list, copy, call } = await boot();
    const kaOnly = technique('bare-ka');
    kaOnly.spec.technique = { ...kaOnly.spec.technique, ownOrganisationOnly: true } as never;
    await publish(kaOnly);

    expect((await list('eier', digdir)).map((t) => t.id)).toContain('bare-ka');
    expect((await list('ola', other)).map((t) => t.id)).not.toContain('bare-ka');
    expect((await call(`/tenants/${other}/techniques/bare-ka`, 'ola')).status).toBe(404);
    expect(
      (await call(`/tenants/${other}/techniques/bare-ka/compile`, 'ola', { body: {} })).status,
    ).toBe(404);
    expect((await copy('ola', other, { from: 'bare-ka', id: 'kopi', name: 'Kopi' })).status).toBe(
      404,
    );
    const katalog = await readJson<{ data: { id: string }[] }>(
      await call(`/tenants/${other}/building-blocks?kind=technique`, 'ola'),
    );
    expect(katalog.data.map((b) => b.id)).not.toContain('bare-ka');
  });

  it('update-from-origin never reads a technique hidden from the caller', async () => {
    const { publish, copy, call } = await boot();
    await publish(technique('felles'));
    expect((await copy('ola', other, { from: 'felles', id: 'egen', name: 'Egen' })).status).toBe(
      201,
    );
    const hidden = technique('felles');
    hidden.spec.technique = { ...hidden.spec.technique, ownOrganisationOnly: true } as never;
    hidden.spec.steps = [
      ...hidden.spec.steps,
      { id: 'hemmelig', block: 'answer@1', input: { text: 'hemmelig' } },
    ] as never;
    await publish(hidden);

    const detail = await readJson<Technique>(
      await call(`/tenants/${other}/techniques/egen`, 'ola'),
    );
    expect(detail.origin?.update).toBeUndefined();
    const update = await call(`/tenants/${other}/techniques/egen/update-from-origin`, 'ola', {
      body: { take: ['steps'] },
      reason,
    });
    expect(update.status).toBe(409);
    expect(await update.text()).not.toContain('hemmelig');
  });

  it('refuses a step flow that names a hidden technique as its origin', async () => {
    const { publish, call } = await boot();
    const hidden = technique('bare-ka');
    hidden.spec.technique = { ...hidden.spec.technique, ownOrganisationOnly: true } as never;
    await publish(hidden);
    const forged = technique('lure', other);
    forged.spec.technique = { ...forged.spec.technique, origin: 'bare-ka@0' } as never;

    const published = await call('/definitions', 'ola', {
      body: { definition: forged, files: {} },
      reason,
    });

    expect(published.status).toBe(422);
  });

  it('refuses a technique whose preset names a model that is not released', async () => {
    const catalog = {
      get: (_kind: string, id: string) =>
        id === 'kandidat/ny' ? { scope: platformScope, spec: { release: 'candidate' } } : undefined,
    };
    const module = techniquesModule({ platformTenant: digdir, catalog } as never);
    const withCandidate = technique('felles', other, [
      { id: 'standard', default: true },
      { id: 'ny', models: { primary: 'kandidat/ny' } },
    ] as never);

    expect(await module.checkPublish?.(withCandidate, 'test')).toEqual([
      expect.objectContaining({ path: 'spec.technique.presets[1].models.primary' }),
    ]);
    expect(await module.checkPublish?.(technique('felles', other), 'test')).toEqual([]);
  });

  it('switching a technique off in Katalog switches off the step flow it is', async () => {
    const entries = new InMemoryConfigEntryStore();
    const { publish, call } = await boot(entries);
    await publish(technique('felles'));
    const katalog = `/tenants/${other}/building-blocks/technique/felles`;
    expect((await call(`${katalog}/adopt`, 'ola', { body: {}, reason })).status).toBeLessThan(300);

    const changed = await call(`${katalog}/settings`, 'ola', {
      method: 'PUT',
      body: { settings: { enabled: false } },
      reason,
    });

    expect(changed.status).toBe(200);
    const kept = await entries.history('block-adoption', other, 'step_flow:felles');
    expect(kept.at(-1)?.spec).toMatchObject({ settings: { enabled: false } });
    expect(await entries.history('block-adoption', other, 'technique:felles')).toEqual([]);
  });

  it('refuses a technique body over 4 MiB', async () => {
    const { publish, copy, save } = await boot();
    await publish(technique('felles'));
    await copy('ola', other, { from: 'felles', id: 'egen', name: 'Egen' });
    const huge = { ...technique('egen', other), padding: 'x'.repeat(5 * 1024 * 1024) };
    expect((await save('ola', other, 'egen', huge, '"1"')).status).toBe(413);
  });

  it('hides who saved a Digdir technique in the Katalog history too', async () => {
    const { publish, call } = await boot();
    await publish(technique('felles'));
    const history = await readJson<{ data: { by?: string }[] }>(
      await call(`/tenants/${other}/building-blocks/technique/felles/versions`, 'ola'),
    );
    expect(history.data.length).toBeGreaterThan(0);
    expect(history.data.every((v) => v.by === undefined)).toBe(true);
  });

  it('existing step flows still list as step_flow, techniques as technique', async () => {
    const { publish, call, configEntries } = await boot();
    await publish(technique('felles'));
    await publish(plainFlow('vanlig'));
    await configEntries.append({
      kind: 'recipe-share',
      scope: digdir,
      id: 'vanlig',
      version: 1,
      spec: { flow: 'vanlig', state: 'shared' },
      deleted: false,
      by: 'drift',
      at: '2026-11-19T10:00:00Z',
      reason: 'Deler oppskriften',
    });
    const kinds = async (kind: string) =>
      (
        await readJson<{ data: { id: string }[] }>(
          await call(`/tenants/${other}/building-blocks?kind=${kind}`, 'ola'),
        )
      ).data.map((b) => b.id);

    expect(await kinds('step_flow')).toContain('vanlig');
    expect(await kinds('step_flow')).not.toContain('felles');
    expect(await kinds('technique')).toContain('felles');
  });
});
