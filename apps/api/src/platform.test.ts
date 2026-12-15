import type { Principal, Task } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import {
  auth,
  bootPlatform,
  digdir,
  files,
  klarsprak,
  other,
  plugins,
  principals,
  setup,
} from './testkit.js';

type Json = Record<string, unknown>;
const body = async <T = Json>(res: Response) => (await res.json()) as T;
const listed = async <T = Json>(res: Response) => (await body<{ data: T[] }>(res)).data;

const auditEvents = async (
  send: ReturnType<typeof setup>['send'],
  tenant: string,
  task: string,
  who = 'kari',
) =>
  (
    await body<{ events: { type: string; data: Json }[] }>(
      await send(`/tenants/${tenant}/audit/${task}`, who),
    )
  ).events;

describe('audit of administrative changes', () => {
  it('records the published definition and its version as the target of a publish', async () => {
    const { send, publish } = setup();

    await publish('kari', klarsprak());

    const audit = await listed<{ action: string; target: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(audit.map((a) => [a.action, a.target])).toEqual([
      ['platform.service.publish', 'Service:klarsprak@1'],
    ]);
  });

  it('names the definition as the target of a publish it refuses', async () => {
    const { send, admin } = setup();

    await admin.perform(principals.kari as Principal, 'platform.service.publish', {
      tenant: digdir,
      definition: klarsprak({ settings: { 'finnes.ikke': 1 } }),
      reason: 'første versjon',
    });

    const audit = await listed<{ action: string; target: string; outcome: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(audit.map((a) => [a.action, a.target, a.outcome])).toEqual([
      ['platform.service.publish', 'Service:klarsprak', 'rejected'],
    ]);
  });

  it('refuses a change reason shorter than 10 characters on a settings change', async () => {
    const { send } = setup();
    const change = (reason: string) =>
      send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
        method: 'PUT',
        body: { value: 40 },
        reason,
      });

    expect((await change('123456789')).status).toBe(400);
    expect((await change('1234567890')).status).toBe(200);
  });

  it('runs every mutation as a platform task with an audit event naming the action, target and reason', async () => {
    const { send, publish } = setup();

    const published = await publish('kari', klarsprak());
    const set = await send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
      method: 'PUT',
      body: { value: 40 },
      reason: 'færre treff',
    });
    const pinned = await send(`/tenants/${digdir}/pins/search.topK`, 'kari', {
      method: 'PUT',
      body: { version: 1 },
      reason: 'hold fast ved valget',
    });
    const unset = await send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
      method: 'DELETE',
      reason: 'tilbake til standard',
    });

    const tasks = [published, set, pinned, unset].map((r) => r.headers.get('genai-task'));
    expect([published.status, set.status, pinned.status, unset.status]).toEqual([
      201, 200, 200, 200,
    ]);
    const audit = await listed<{
      task: string;
      action: string;
      actor: string;
      outcome: string;
      reason: string;
    }>(await send(`/tenants/${digdir}/audit`, 'kari'));
    expect(audit.map((a) => [a.task, a.action, a.actor, a.outcome, a.reason])).toEqual([
      [tasks[0], 'platform.service.publish', 'employee:test:kari', 'applied', 'første versjon'],
      [tasks[1], 'platform.setting.set', 'employee:test:kari', 'applied', 'færre treff'],
      [tasks[2], 'platform.setting.pin', 'employee:test:kari', 'applied', 'hold fast ved valget'],
      [tasks[3], 'platform.setting.set', 'employee:test:kari', 'applied', 'tilbake til standard'],
    ]);
    for (const [i, task] of tasks.entries()) {
      const change = (await auditEvents(send, digdir, String(task))).find(
        (e) => e.type === 'x.platform.change',
      );
      expect(change?.data).toMatchObject({
        action: audit[i]?.action,
        tenant: digdir,
        reason: audit[i]?.reason,
      });
    }
    expect(
      (await auditEvents(send, digdir, String(tasks[0]))).find(
        (e) => e.type === 'x.platform.change',
      )?.data,
    ).toMatchObject({
      target: 'Service:klarsprak@1',
    });
  });

  it('decodes a URI-encoded change reason and keeps a plain one as sent', async () => {
    const { send, publish } = setup();
    const reason = 'Endring – «test» ’ æøå';

    const published = await publish('kari', klarsprak(), encodeURIComponent(reason));
    const set = await send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
      method: 'PUT',
      body: { value: 40 },
      reason: encodeURIComponent(reason),
    });
    const plain = await send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
      method: 'PUT',
      body: { value: 30 },
      reason: '100% plain ascii',
    });

    expect([published.status, set.status, plain.status]).toEqual([201, 200, 200]);
    const audit = await listed<{ task: string; reason: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(audit.map((a) => a.reason)).toEqual([reason, reason, '100% plain ascii']);
    const change = (await auditEvents(send, digdir, String(set.headers.get('genai-task')))).find(
      (e) => e.type === 'x.platform.change',
    );
    expect(change?.data).toMatchObject({ reason });
  });

  it('records a refused change as rejected, with the errors, in the audit log', async () => {
    const { send } = setup();

    const res = await send(`/tenants/${digdir}/settings/tools.lovdata.key`, 'kari', {
      method: 'PUT',
      body: { value: 'sk-live-123' },
      reason: 'lim inn nøkkel',
    });

    expect(res.status).toBe(422);
    const [entry] = await listed<{ task: string; outcome: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(entry?.outcome).toBe('rejected');
    const events = await auditEvents(send, digdir, String(entry?.task));
    expect(events.find((e) => e.type === 'x.platform.rejected')?.data).toMatchObject({
      action: 'platform.setting.set',
      errors: [{ path: 'tools.lovdata.key', message: 'a secret must be a secret:// reference' }],
    });
    expect(JSON.stringify(events.filter((e) => e.type.startsWith('x.')))).not.toContain(
      'sk-live-123',
    );
  });

  it('pages the audit log newest first with limit and offset, and says how many entries there are', async () => {
    const { send } = setup();
    for (const value of [11, 12, 13])
      await send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
        method: 'PUT',
        body: { value },
        reason: `topK til ${value}`,
      });

    const page = await body<{ data: { reason: string }[]; total: number }>(
      await send(`/tenants/${digdir}/audit?limit=2&offset=1`, 'kari'),
    );
    const whole = await body<{ data: { reason: string }[]; total: number }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );

    expect(page).toMatchObject({ total: 3 });
    expect(page.data.map((e) => e.reason)).toEqual(['topK til 12', 'topK til 11']);
    expect(whole.data.map((e) => e.reason)).toEqual(['topK til 11', 'topK til 12', 'topK til 13']);
  });

  it('refuses an audit page size outside 1 to 500', async () => {
    const { send } = setup();

    for (const query of ['limit=0', 'limit=501', 'limit=ti', 'offset=-1'])
      expect((await send(`/tenants/${digdir}/audit?${query}`, 'kari')).status).toBe(400);
  });

  it("keeps a tenant's audit log away from other tenants", async () => {
    const { send, publish } = setup();
    const task = (await publish('kari', klarsprak())).headers.get('genai-task');

    expect((await send(`/tenants/${digdir}/audit`, 'ola')).status).toBe(404);
    expect((await send(`/tenants/${other}/audit/${task}`, 'ola')).status).toBe(404);
  });
});

describe('operators acting in an organisation', () => {
  it('lets an operator publish to an organisation directly, which the organisation sees in its own log', async () => {
    const { send, publish } = setup();

    const res = await publish('operator', klarsprak({ tenant: other, id: 'annen' }), 'retter feil');
    expect(res.status).toBe(201);
    expect(await body(res)).toMatchObject({ publishedBy: 'operator:test:drift' });

    const audit = await listed<{
      action: string;
      actor: string;
      onBehalfOf?: string;
      tenant: string;
    }>(await send(`/tenants/${other}/audit`, 'ola'));
    expect(audit.map((a) => [a.action, a.actor, a.onBehalfOf, a.tenant])).toEqual([
      ['platform.service.publish', 'operator:test:drift', other, other],
    ]);
  });

  it('stores the name the operator signed in with alongside the content reason', async () => {
    const { app, admin } = setup();
    const given = await app.request(`/operator/tenants/${other}/content-reason`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer operator',
        'content-type': 'application/json',
        'actor-name': encodeURIComponent('Ola Drift'),
      },
      body: JSON.stringify({ reason: 'feilsøking av sak 4711' }),
    });

    expect(given.status).toBe(201);
    expect(admin.contentReason(principals.operator as Principal, other)).toMatchObject({
      operator: 'operator:test:drift',
      operatorName: 'Ola Drift',
    });
  });
});

describe('effective settings and platform defaults', () => {
  it('explains each value with its winning layer, what it overrode and the pinned version', async () => {
    const { send, publish } = setup();
    await publish('kari', klarsprak({ settings: { 'search.topK': 20 } }));
    await send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
      method: 'PUT',
      body: { value: 50 },
      reason: 'x er nødvendig nå',
    });

    const forService = await body<Record<string, Json>>(
      await send(`/tenants/${digdir}/settings/effective?service=klarsprak`, 'kari'),
    );
    const forTenant = await body<Record<string, Json>>(
      await send(`/tenants/${digdir}/settings/effective`, 'kari'),
    );

    expect(forService['search.topK']).toMatchObject({
      value: 20,
      source: 'service',
      defaultVersion: 1,
      overridden: [
        { layer: 'default', value: 100 },
        { layer: 'tenant', value: 50 },
      ],
    });
    expect(forTenant['search.topK']).toMatchObject({ value: 50, source: 'tenant' });
    expect(
      (await send(`/tenants/${digdir}/settings/effective?service=finnes-ikke`, 'kari')).status,
    ).toBe(404);
  });

  it('refuses a service setting the platform does not define at publish', async () => {
    const { publish } = setup();

    const res = await publish('kari', klarsprak({ settings: { 'search.colour': 'red' } }));

    expect(res.status).toBe(422);
    expect((await body<{ errors: { path: string }[] }>(res)).errors.map((e) => e.path)).toEqual([
      'spec.settings.search.colour',
    ]);
  });

  it('previews a tenant change with before, after and the services it reaches, without applying it', async () => {
    const { send, publish } = setup();
    await publish('kari', klarsprak());
    await publish(
      'kari',
      klarsprak({
        id: 'ka',
        variants: [{ id: 'default', publicName: 'ka' }],
        settings: { 'search.topK': 5 },
      }),
    );

    const res = await send(`/tenants/${digdir}/settings/search.topK?dryRun=true`, 'kari', {
      method: 'PUT',
      body: { value: 25 },
      reason: 'prøve en ny verdi',
    });

    expect(await body(res)).toMatchObject({
      dryRun: true,
      tenant: { before: 100, after: 25 },
      services: [
        { service: 'klarsprak', status: 'changes', before: 100, after: 25 },
        { service: 'ka', status: 'overridden', before: 5, after: 5 },
      ],
    });
    expect(await body(await send(`/tenants/${digdir}/settings`, 'kari'))).toEqual({
      values: {},
      pins: {},
    });
    expect(await listed(await send(`/tenants/${digdir}/audit`, 'kari'))).toHaveLength(2);
  });

  it('lets operators change a default, shows which services change and which are pinned, and keeps a changelog', async () => {
    const { send, publish, admin } = setup();
    await publish('kari', klarsprak());
    await publish(
      'ola',
      klarsprak({ tenant: other, id: 'annen', variants: [{ id: 'default', publicName: 'annen' }] }),
    );
    await send(`/tenants/${other}/pins/search.topK`, 'ola', {
      method: 'PUT',
      body: { version: 1 },
      reason: 'stabil versjon nå',
    });
    const change = (who: string, query = '') =>
      send(`/settings/defaults/search.topK${query}`, who, {
        method: 'PUT',
        body: { value: 60 },
        reason: 'færre treff',
      });

    expect((await change('kari')).status).toBe(403);
    const preview = await body<{ services: Json[] }>(await change('operator', '?dryRun=true'));
    expect(preview.services.map((s) => [s.tenant, s.service, s.status])).toEqual([
      [digdir, 'klarsprak', 'changes'],
      [other, 'annen', 'pinned'],
    ]);
    const applied = await change('operator');
    expect(applied.status).toBe(200);

    expect(await listed(await send('/settings/defaults/search.topK/changelog', 'kari'))).toEqual([
      {
        key: 'search.topK',
        version: 2,
        value: 60,
        changedAt: '2026-10-06T10:00:00.000Z',
        changedBy: 'operator:test:drift',
        reason: 'færre treff',
      },
    ]);
    const audit = await admin.audit(digdir);
    expect(audit.at(-1)).toMatchObject({
      action: 'platform.default.set',
      actor: 'operator:test:drift',
    });
    expect(
      (await body<Record<string, Json>>(await send(`/tenants/${other}/settings/effective`, 'ola')))[
        'search.topK'
      ],
    ).toMatchObject({
      value: 100,
      source: 'pin',
      pinnedVersion: 1,
    });
  });

  it('lists setting definitions and current defaults', async () => {
    const { send } = setup();

    const definitions = await listed<{ key: string }>(await send('/settings', 'kari'));
    const defaults = await listed<{ key: string; version: number }>(
      await send('/settings/defaults', 'kari'),
    );

    expect(definitions.map((d) => d.key)).toEqual(['search.topK', 'tools.lovdata.key']);
    expect((definitions[0] as { schema?: Json }).schema).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 200,
    });
    expect(defaults.map((d) => [d.key, d.version])).toEqual([
      ['search.topK', 1],
      ['tools.lovdata.key', 1],
    ]);
  });
});

describe('export and import', () => {
  it('exports a tenant with prompt files and secret references, then clones it into another tenant after a dry run', async () => {
    const { send, publish, store } = setup();
    await publish(
      'kari',
      klarsprak({ variants: [{ id: 'default', publicName: 'klarsprak-digdir' }] }),
    );
    await send(`/tenants/${digdir}/settings/tools.lovdata.key`, 'kari', {
      method: 'PUT',
      body: { value: 'secret://991825827/lovdata' },
      reason: 'nøkkel til tjenesten',
    });

    const bundle = await body<{ definitions: { definition: Json; files: Json }[]; settings: Json }>(
      await send(`/tenants/${digdir}/export`, 'kari'),
    );
    expect(bundle.definitions[0]?.files).toEqual(files);
    expect(bundle.settings).toEqual({
      values: { 'tools.lovdata.key': 'secret://991825827/lovdata' },
      pins: {},
    });

    const forOther = {
      ...bundle,
      definitions: bundle.definitions.map((d) => ({
        ...d,
        definition: {
          ...d.definition,
          spec: {
            ...(d.definition.spec as Json),
            variants: [{ id: 'default', publicName: 'klarsprak-annen' }],
          },
        },
      })),
    };
    const dry = await send(`/tenants/${other}/import?dryRun=true`, 'ola', {
      body: forOther,
      reason: 'kloning av virksomheten',
    });
    expect(await body(dry)).toMatchObject({
      dryRun: true,
      plan: [
        { target: 'Service:klarsprak', action: 'create', conflict: false },
        { target: 'setting:tools.lovdata.key', action: 'create', conflict: false },
      ],
    });
    expect(await store.list(other)).toEqual([]);

    const real = await send(`/tenants/${other}/import`, 'ola', {
      body: forOther,
      reason: 'kloning av virksomheten',
    });
    expect(real.status).toBe(200);
    expect((await store.get('Service', other, 'klarsprak'))?.publishedBy).toBe('employee:test:ola');
    const audit = await listed<{ action: string }>(await send(`/tenants/${other}/audit`, 'ola'));
    expect(audit.map((a) => a.action)).toEqual(['platform.tenant.import']);
  });

  it('import applies the risk confirmation rule and records the importing person as confirmer', async () => {
    const { send, publish, store } = setup();
    await publish('kari', klarsprak());
    const bundle = await body<{ definitions: { definition: Json; files: Json }[] }>(
      await send(`/tenants/${digdir}/export`, 'kari'),
    );
    const withRisk = (riskConfirmation?: Json) => ({
      ...bundle,
      definitions: bundle.definitions.map((d) => ({
        ...d,
        definition: {
          ...d.definition,
          spec: {
            ...(d.definition.spec as Json),
            variants: [{ id: 'default', publicName: 'klarsprak-annen' }],
            riskClass: 'limited',
            ...(riskConfirmation ? { riskConfirmation } : {}),
          },
        },
      })),
    });
    const reason = 'kloning av virksomheten';

    const dryUnconfirmed = await send(`/tenants/${other}/import?dryRun=true`, 'ola', {
      body: withRisk(),
      reason,
    });
    const unconfirmed = await send(`/tenants/${other}/import`, 'ola', { body: withRisk(), reason });
    const confirmed = await send(`/tenants/${other}/import`, 'ola', {
      body: withRisk({
        reasons: ['Svarer innbyggere'],
        by: 'employee:test:someone-else',
        at: '2020-01-01T00:00:00.000Z',
      }),
      reason,
    });

    expect(dryUnconfirmed.status).toBe(422);
    expect(unconfirmed.status).toBe(422);
    expect(await unconfirmed.json()).toMatchObject({
      errors: [{ path: 'Service:klarsprak.spec.riskConfirmation' }],
    });
    expect(confirmed.status).toBe(200);
    const stored = (await store.get('Service', other, 'klarsprak'))?.definition as {
      spec: { riskConfirmation: Json };
    };
    expect(stored.spec.riskConfirmation).toMatchObject({
      by: 'employee:test:ola',
      riskClass: 'limited',
      reasons: ['Svarer innbyggere'],
    });
    expect(stored.spec.riskConfirmation.at).not.toBe('2020-01-01T00:00:00.000Z');
  });

  it('refuses a bundle with a plain secret and reports conflicts according to the choice', async () => {
    const { send, publish } = setup();
    await publish('kari', klarsprak());
    await send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
      method: 'PUT',
      body: { value: 30 },
      reason: 'x er nødvendig nå',
    });
    const bundle = await body<Json>(await send(`/tenants/${digdir}/export`, 'kari'));
    await send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
      method: 'PUT',
      body: { value: 70 },
      reason: 'y er nødvendig nå',
    });

    const plain = await send(`/tenants/${digdir}/import`, 'kari', {
      body: { ...bundle, settings: { values: { 'tools.lovdata.key': 'sk-123' }, pins: {} } },
      reason: 'z er nødvendig nå',
    });
    const skip = await send(`/tenants/${digdir}/import?dryRun=true&onConflict=skip`, 'kari', {
      body: bundle,
      reason: 'z er nødvendig nå',
    });

    expect(plain.status).toBe(422);
    expect((await body<{ plan: Json[] }>(skip)).plan).toEqual([
      { target: 'Service:klarsprak', action: 'unchanged', conflict: false },
      { target: 'setting:search.topK', action: 'skip', conflict: true },
    ]);
    expect(
      (
        await send(`/tenants/${other}/import`, 'kari', {
          body: bundle,
          reason: 'z er nødvendig nå',
        })
      ).status,
    ).toBe(404);
  });
});

describe('task timeline and the operator tenant list', () => {
  it("shows a task's status, numbers and steps to its own tenant, without its audit-only events", async () => {
    const { send, publish } = setup();
    const task = (await publish('kari', klarsprak())).headers.get('genai-task');

    const res = await send(`/tenants/${digdir}/tasks/${task}/timeline`, 'kari');

    expect(res.status).toBe(200);
    const timeline = await body<{ steps: { type: string; blocks: Json[] }[] } & Json>(res);
    expect(timeline).toMatchObject({
      id: task,
      service: 'platform.service.publish',
      status: 'completed',
      trigger: 'api',
      caller: 'employee',
      inputTokens: 0,
      costOre: 0,
    });
    expect(timeline.steps.map((s) => s.type)).toEqual(['trigger', 'result']);
    expect(JSON.stringify(timeline)).not.toContain('x.platform.change');
    expect((await send(`/tenants/${other}/tasks/${task}/timeline`, 'ola')).status).toBe(404);
    expect((await send(`/tenants/${digdir}/tasks/${task}/timeline`, 'ola')).status).toBe(404);
    expect((await send(`/tenants/${digdir}/tasks/finnes-ikke/timeline`, 'kari')).status).toBe(404);
  });

  it('a timeline asked for some step types keeps only those and counts the rest, in its own tenant only', async () => {
    const { send, publish } = setup();
    const task = (await publish('kari', klarsprak())).headers.get('genai-task');

    const whole = await body<{ steps: { type: string }[] } & Json>(
      await send(`/tenants/${digdir}/tasks/${task}/timeline`, 'kari'),
    );
    const results = await body<{ steps: { type: string }[] } & Json>(
      await send(`/tenants/${digdir}/tasks/${task}/timeline?types=result,read`, 'kari'),
    );

    expect(whole).not.toHaveProperty('omittedSteps');
    expect(results.steps.map((s) => s.type)).toEqual(['result']);
    expect(results.omittedSteps).toBe(1);
    expect(
      (await send(`/tenants/${other}/tasks/${task}/timeline?types=result`, 'ola')).status,
    ).toBe(404);
    expect(
      (await send(`/tenants/${digdir}/tasks/${task}/timeline?types=result`, 'ola')).status,
    ).toBe(404);
  });

  it('shows tokens and cost on a timeline only with view-usage or to the person who started the task', async () => {
    Object.assign(principals, {
      tove: {
        kind: 'employee',
        issuer: 'test',
        subject: 'tove',
        tenant: digdir,
        authorizedFor: [{ org: digdir, actions: ['use-services', 'manage-services'] }],
      },
    });
    const { send, publish } = setup();
    const byKari = (await publish('kari', klarsprak())).headers.get('genai-task');
    const byTove = (await publish('tove', klarsprak({ id: 'klarsprak-to' }))).headers.get(
      'genai-task',
    );

    const notOwn = await body<Json>(
      await send(`/tenants/${digdir}/tasks/${byKari}/timeline`, 'tove'),
    );
    const own = await body<Json>(await send(`/tenants/${digdir}/tasks/${byTove}/timeline`, 'tove'));

    for (const field of ['inputTokens', 'outputTokens', 'costOre'])
      expect(notOwn).not.toHaveProperty(field);
    expect(notOwn.stats).not.toHaveProperty('inputTokens');
    expect(notOwn.stats).not.toHaveProperty('byModel');
    expect(own).toMatchObject({ inputTokens: 0, costOre: 0 });
  });

  it('names the service on the timeline, a playground draft as Prøveområdet and a builder assistant run as Byggeassistenten, in the asked language', async () => {
    const { store, admin, settings } = setup();
    await store.publish(klarsprak(), 'test', 'seed', files);
    const descriptor = (await store.capabilities())[0]?.capability.descriptor;
    const taskOf = (id: string, capability: string) =>
      ({
        id,
        tenant: digdir,
        service: { capability: { id: capability, version: '1' } },
        status: 'completed',
        principal: { kind: 'employee', id: JSON.stringify(['test', 'kari']) },
        createdAt: '2026-10-06T10:00:00.000Z',
        endedAt: '2026-10-06T10:00:01.000Z',
        usage: {},
      }) as unknown as Task;
    const tasks: Record<string, Task> = {
      t1: taskOf('t1', descriptor?.id ?? ''),
      t2: taskOf('t2', 'platform/draft/playground/abc'),
      t3: taskOf('t3', 'platform/draft/assistant/def'),
    };
    const app = createApp('test', {
      platform: {
        store,
        plugins,
        settings,
        auth,
        admin,
        tasks: { task: async (id) => tasks[id], events: async () => [] },
      },
    });
    const read = async (id: string, language = 'nb') =>
      body(
        await app.request(`/tenants/${digdir}/tasks/${id}/timeline`, {
          headers: { authorization: 'Bearer kari', 'accept-language': language },
        }),
      );

    expect(descriptor?.title).toBeTruthy();
    expect(await read('t1')).toMatchObject({ serviceName: descriptor?.title });
    expect(await read('t2')).toMatchObject({ serviceName: 'Prøveområdet (utkast)' });
    expect(await read('t3')).toMatchObject({ serviceName: 'Byggeassistenten' });
    expect(await read('t3', 'en')).toMatchObject({ serviceName: 'The builder assistant' });
  });

  it('shows operators every tenant value and service value on top of the defaults', async () => {
    const { send, publish } = setup();
    await publish('kari', klarsprak({ settings: { 'search.topK': 20 } }));
    await send(`/tenants/${digdir}/settings/search.topK`, 'kari', {
      method: 'PUT',
      body: { value: 40 },
      reason: 'færre treff',
    });

    expect((await send('/operator/settings/overrides', 'kari')).status).toBe(403);
    const overrides = await body<{
      tenants: Record<string, { values: Json }>;
      services: { tenant: string; service: string; settings: Json }[];
    }>(await send('/operator/settings/overrides', 'operator'));
    expect(overrides.tenants[digdir]?.values).toEqual({ 'search.topK': 40 });
    expect(overrides.tenants[other]?.values).toEqual({});
    expect(overrides.services).toEqual([
      expect.objectContaining({
        tenant: digdir,
        service: 'klarsprak',
        settings: { 'search.topK': 20 },
      }),
    ]);
  });

  it("lists the tenant's services that set their own value for a setting, to its members only", async () => {
    const { send, publish } = setup();
    await publish('kari', klarsprak({ settings: { 'search.topK': 20 } }));
    await publish('kari', klarsprak({ id: 'enkel' }));
    await publish('ola', klarsprak({ tenant: other, settings: { 'search.topK': 5 } }));

    const own = await body<{ data: unknown[] }>(
      await send(`/tenants/${digdir}/settings/overrides?key=search.topK`, 'kari'),
    );
    const outsider = await send(`/tenants/${digdir}/settings/overrides?key=search.topK`, 'ola');
    const unknown = await send(`/tenants/${digdir}/settings/overrides?key=finnes.ikke`, 'kari');
    const missing = await send(`/tenants/${digdir}/settings/overrides`, 'kari');

    expect(own.data).toEqual([{ service: 'klarsprak', name: 'Klarspråk', value: 20 }]);
    expect(outsider.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(missing.status).toBe(400);
  });

  it('lists every tenant with its service count for operators only', async () => {
    const { send, publish } = setup();
    await publish('kari', klarsprak());

    expect((await send('/operator/tenants', 'kari')).status).toBe(403);
    expect(await listed(await send('/operator/tenants', 'operator'))).toEqual([
      { orgNumber: digdir, name: digdir, status: 'active', services: 1, quotaUsedPercent: 0 },
      {
        orgNumber: other,
        name: 'Testetaten',
        status: 'onboarding',
        services: 0,
        quotaUsedPercent: 0,
      },
    ]);
  });

  it('names a tenant outside the directory after its known organisation instead of its org number', async () => {
    const { send, publish } = setup({
      organisationName: (org) => (org === digdir ? 'Digitaliseringsdirektoratet' : undefined),
    });
    await publish('kari', klarsprak());

    const tenants = await listed<{ orgNumber: string; name: string }>(
      await send('/operator/tenants', 'operator'),
    );

    expect(tenants.find((t) => t.orgNumber === digdir)?.name).toBe('Digitaliseringsdirektoratet');
    expect(tenants.find((t) => t.orgNumber === other)?.name).toBe('Testetaten');
  });

  it('names an organisation known only by its number from Enhetsregisteret, for the person and for operators', async () => {
    const { send, publish } = setup({
      registeredName: async (org) => (org === digdir ? 'DIGITALISERINGSDIREKTORATET' : undefined),
    });
    await publish('kari', klarsprak());

    const me = (await (await send('/me', 'kari')).json()) as {
      organisations: { orgNumber: string; name: string }[];
    };
    const tenants = await listed<{ orgNumber: string; name: string }>(
      await send('/operator/tenants', 'operator'),
    );

    expect(me.organisations.find((o) => o.orgNumber === digdir)?.name).toBe(
      'DIGITALISERINGSDIREKTORATET',
    );
    expect(tenants.find((t) => t.orgNumber === digdir)?.name).toBe('DIGITALISERINGSDIREKTORATET');
    expect(tenants.find((t) => t.orgNumber === other)?.name).toBe('Testetaten');
  });

  it('leaves an archived service out of the tenant service count', async () => {
    let state = 'active';
    const { send, publish } = setup({ lifecycle: async () => ({ state }) });
    await publish('kari', klarsprak());
    state = 'archived';

    const tenants = await listed<{ orgNumber: string; services: number }>(
      await send('/operator/tenants', 'operator'),
    );

    expect(tenants.find((t) => t.orgNumber === digdir)?.services).toBe(0);
  });

  it('shows how much of its monthly token quota each tenant has used', async () => {
    const used: Record<string, number> = { [digdir]: 1_500, [other]: 0 };
    const { send, publish } = setup({
      tenantQuota: async (tenant) => ({ usedPercent: ((used[tenant] ?? 0) / 10_000) * 100 }),
    });
    await publish('kari', klarsprak());

    const tenants = await listed<{ orgNumber: string; quotaUsedPercent: number }>(
      await send('/operator/tenants', 'operator'),
    );

    expect(tenants.map((t) => [t.orgNumber, t.quotaUsedPercent])).toEqual([
      [digdir, 15],
      [other, 0],
    ]);
  });

  it('describes the admin routes in the OpenAPI document', async () => {
    const { send } = setup();

    const doc = await body<{ paths: Record<string, unknown> }>(
      await send('/openapi.json', undefined),
    );

    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/settings',
        '/settings/defaults',
        '/settings/defaults/{key}',
        '/settings/defaults/{key}/changelog',
        '/tenants/{tenant}/settings',
        '/tenants/{tenant}/settings/effective',
        '/tenants/{tenant}/settings/{key}',
        '/tenants/{tenant}/pins/{key}',
        '/tenants/{tenant}/export',
        '/tenants/{tenant}/import',
        '/operator/tenants/{tenant}/content-reason',
        '/tenants/{tenant}/audit',
        '/tenants/{tenant}/audit/{task}',
        '/tenants/{tenant}/tasks/{task}/timeline',
        '/operator/tenants',
      ]),
    );
  });
});

describe("a tenant's change list", () => {
  it('leaves out operator actions that did not change the tenant, though the platform log keeps them', async () => {
    const { send, publish, admin } = setup();
    await publish('kari', klarsprak());
    const changed = await send('/settings/defaults/search.topK', 'operator', {
      method: 'PUT',
      body: { value: 30 },
      reason: 'ny plattformstandard',
    });
    expect(changed.status).toBe(200);

    const asTenant = await listed<{ action: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(asTenant.map((a) => a.action)).toEqual(['platform.service.publish']);
    expect((await admin.audit(digdir)).map((a) => a.action)).toContain('platform.default.set');
  });

  it("names the person who made a change when the API knows the person's name", async () => {
    const { send } = setup();
    await send('/definitions', 'kari', {
      body: { definition: klarsprak(), files },
      reason: 'første versjon',
      name: 'Kari Nordmann',
    });

    const audit = await listed<{ actor: string; actorName?: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(audit[0]).toMatchObject({ actor: 'employee:test:kari', actorName: 'Kari Nordmann' });
  });

  it('names the person from their login when the browser sends no name', async () => {
    const { send } = setup();
    await send('/definitions', 'kristin', {
      body: { definition: klarsprak(), files },
      reason: 'første versjon',
    });

    const audit = await listed<{ actor: string; actorName?: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(audit[0]).toMatchObject({
      actor: 'employee:test:kristin@digdir.example',
      actorName: 'Kristin Entra',
    });
  });

  it('names an operator in the organisation log to operators, never to the organisation', async () => {
    const { send } = setup();
    await send('/definitions', 'operator', {
      body: { definition: klarsprak(), files },
      reason: 'første versjon',
      name: 'Ola Drift',
    });

    const asOperator = await listed<{ actor: string; actorName?: string }>(
      await send(`/tenants/${digdir}/audit`, 'operator'),
    );
    const asTenant = await listed<{ actor: string; actorName?: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(asOperator[0]).toMatchObject({ actor: 'operator:test:drift', actorName: 'Ola Drift' });
    expect(asTenant[0]?.actor).toBe('operator:test:drift');
    expect(asTenant[0]).not.toHaveProperty('actorName');
  });

  it('never names an operator to the organisation, on any route, and names them to operators', async () => {
    const { send } = setup();
    await send('/definitions', 'operator', {
      body: { definition: klarsprak(), files },
      reason: 'første versjon',
      name: 'Ola Drift',
    });
    const paths = [
      `/tenants/${digdir}/definitions/services/klarsprak`,
      `/tenants/${digdir}/definitions/services/klarsprak/versions/1`,
      `/tenants/${digdir}/audit`,
    ];

    for (const path of paths) {
      const asTenant = await send(path, 'kari');
      const asOperator = await send(path, 'operator');
      expect(asTenant.status, path).toBe(200);
      expect(await asTenant.text(), path).not.toContain('Ola Drift');
      expect(await asOperator.text(), path).toContain('Ola Drift');
    }
  });

  it('names an operator who acts in their own organisation like any member of it', async () => {
    const { send } = setup();
    await send('/definitions', 'group-operator', {
      body: { definition: klarsprak(), files },
      reason: 'første versjon',
      name: 'Gro Drift',
    });

    const asTenant = await listed<{ actor: string; actorName?: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(asTenant[0]).toMatchObject({
      actor: 'employee:test:gruppe-drift',
      actorName: 'Gro Drift',
    });
  });

  it('keeps an operator who acts in an organisation they do not belong to an operator, unnamed', async () => {
    const { send } = setup();
    await send('/definitions', 'operator-employed-at-other', {
      body: { definition: klarsprak(), files },
      reason: 'første versjon',
      name: 'Ola Drift',
    });

    const asTenant = await listed<{ actor: string; actorName?: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(asTenant[0]?.actor).toBe('operator:test:drift');
    expect(asTenant[0]).not.toHaveProperty('actorName');
  });

  it("gives each entry its target's name when the platform knows one, asked for the log's organisation", async () => {
    const asked: [string, string[]][] = [];
    const { send } = setup({
      targetNames: async (tenant, targets) => {
        asked.push([tenant, targets]);
        return new Map([['Service:klarsprak@1', 'Klarspråk']]);
      },
    });
    await send('/definitions', 'kari', {
      body: { definition: klarsprak(), files },
      reason: 'første versjon',
    });

    const entries = await listed<{ target: string; targetName?: string }>(
      await send(`/tenants/${digdir}/audit`, 'kari'),
    );
    expect(entries[0]).toMatchObject({ target: 'Service:klarsprak@1', targetName: 'Klarspråk' });
    expect(asked).toEqual([[digdir, ['Service:klarsprak@1']]]);
  });

  it("gives a reason the portal wrote in the reader's language and marks it, and a typed reason as written", async () => {
    const { app, send } = setup();
    await send('/definitions', 'kari', {
      body: { definition: klarsprak(), files },
      reason: 'Utkast lagret fra byggeren',
    });
    await send('/definitions', 'kari', {
      body: { definition: klarsprak(), files },
      reason: 'rettet en skrivefeil',
    });
    const read = async (language: string) =>
      listed<{ reason: string; systemReason?: true }>(
        await app.request(`/tenants/${digdir}/audit`, {
          headers: { authorization: 'Bearer kari', 'accept-language': language },
        }),
      );

    const english = await read('en');
    const bokmal = await read('nb');

    expect(english.map((e) => [e.reason, e.systemReason])).toEqual([
      ['Draft saved from the builder', true],
      ['rettet en skrivefeil', undefined],
    ]);
    expect(bokmal[0]).toMatchObject({ reason: 'Utkast lagret fra byggeren', systemReason: true });
  });
});

describe('the signed-in person', () => {
  it('answers /me with the token’s organisation name over the directory’s', async () => {
    const { store, admin, settings } = setup();
    const altinn: Principal = {
      kind: 'employee',
      issuer: 'test',
      subject: 'kari',
      authorizedFor: [{ org: digdir }],
      orgNames: { [digdir]: 'Digdir' },
    };
    const app = createApp('test', {
      platform: {
        store,
        plugins,
        settings,
        admin,
        auth: { authenticate: async () => altinn },
        tasks: { task: async () => undefined, events: async () => [] },
        tenantDirectory: async () => [{ orgNumber: digdir, name: 'Digitaliseringsdirektoratet' }],
      },
    });

    const me = await body<{ organisations: { orgNumber: string; name: string }[] }>(
      await app.request('/me', { headers: { authorization: 'Bearer altinn' } }),
    );

    expect(me.organisations.map((o) => [o.orgNumber, o.name])).toEqual([[digdir, 'Digdir']]);
  });

  it('answers /me with the email the login carried, and without one when it carried none', async () => {
    const { send } = await bootPlatform({
      people: {
        kari: {
          kind: 'employee',
          issuer: 'test',
          subject: 'kari',
          tenant: digdir,
          email: 'kari@digdir.no',
        },
        ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: digdir },
      },
    });

    expect(await body(await send('/me', 'kari'))).toMatchObject({ email: 'kari@digdir.no' });
    expect(await body(await send('/me', 'ola'))).not.toHaveProperty('email');
  });

  it('answers /me with where the rights come from only when Entra ID groups give them', async () => {
    const { store, admin, settings } = setup();
    const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir };
    const me = async (rightsFromEntraGroups: boolean) =>
      body<Record<string, unknown>>(
        await createApp('test', {
          platform: {
            store,
            plugins,
            settings,
            admin,
            auth: { authenticate: async () => kari },
            tasks: { task: async () => undefined, events: async () => [] },
            rightsFromEntraGroups,
          },
        }).request('/me', { headers: { authorization: 'Bearer kari' } }),
      );

    expect(await me(true)).toMatchObject({ rightsFrom: 'entra-groups' });
    expect(await me(false)).not.toHaveProperty('rightsFrom');
  });

  it('names who adds people to the Entra ID groups only when the groups give the rights', async () => {
    const { store, admin, settings } = setup();
    const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir };
    const me = async (rightsFromEntraGroups: boolean) =>
      body<Record<string, unknown>>(
        await createApp('test', {
          platform: {
            store,
            plugins,
            settings,
            admin,
            auth: { authenticate: async () => kari },
            tasks: { task: async () => undefined, events: async () => [] },
            rightsFromEntraGroups,
            accessContact: 'Plattformteamet, genki@example.no',
          },
        }).request('/me', { headers: { authorization: 'Bearer kari' } }),
      );

    expect(await me(true)).toMatchObject({ accessContact: 'Plattformteamet, genki@example.no' });
    expect(await me(false)).not.toHaveProperty('accessContact');
  });

  it('tells a platform operator, and no one else, that they are one', async () => {
    const { store, admin, settings } = setup();
    const me = async (principal: Principal) =>
      body<Record<string, unknown>>(
        await createApp('test', {
          platform: {
            store,
            plugins,
            settings,
            admin,
            auth: { authenticate: async () => principal },
            tasks: { task: async () => undefined, events: async () => [] },
          },
        }).request('/me', { headers: { authorization: 'Bearer x' } }),
      );

    expect(
      await me({ kind: 'operator', issuer: 'test', subject: 'drift', tenant: digdir }),
    ).toMatchObject({ operator: true });
    expect(
      await me({ kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir }),
    ).not.toHaveProperty('operator');
  });
});
