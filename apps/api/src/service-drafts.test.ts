import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { envSecrets } from '@genai/kernel';
import { actorNames } from './actor-names.js';
import { createAdmin } from './admin.js';
import { createApp } from './app.js';
import { createPlatform } from './composition.js';
import { draftOutdatedType, mergeThreeWay, type DraftConflict } from './service-drafts.js';
import { trustedEntraScope } from './lockdown.js';
import { environmentsOf } from './service-environments.js';
import { digdir, other, principals, settingDefinitions } from './testkit.js';

const service = {
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant: digdir, id: 'svar', name: 'Svar' },
  spec: {
    purpose: 'Svarer kort på spørsmål',
    riskClass: 'minimal',
    input: { accepts: ['text/plain'] },
    output: { kind: 'answer' },
    strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar kort.' } },
    model: { primary: 'fake/gpt', residency: 'global' },
  },
};

const reader: Principal = {
  kind: 'employee',
  issuer: 'test',
  subject: 'reader',
  tenant: digdir,
  authorizedFor: [{ org: digdir, actions: ['use-services'] }],
};

type Spec = typeof service.spec & { settings?: Record<string, unknown> };

const entra: Principal = {
  kind: 'employee',
  issuer: 'test',
  subject: 'entra',
  tenant: digdir,
  scopes: [trustedEntraScope],
};

const boot = async (lockdown = false) => {
  const settings = new SettingsRegistry(settingDefinitions);
  const platform = await createPlatform({
    catalogs: {
      models: {
        endpoints: {
          fake: {
            families: { openai: '' },
            baseURL: 'http://127.0.0.1:9/v1',
            auth: { kind: 'api-key', secret: 'secret://env/fake-key' },
          },
        },
        models: [
          {
            id: 'fake/gpt',
            endpoint: 'fake',
            deployment: 'gpt',
            residency: 'norway',
            capabilities: ['stream'],
          },
        ],
      },
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    secrets: envSecrets({ FAKE_KEY: 'k' }),
    settings,
    definitions: (p) => new InMemoryDefinitionStore({ ...p, settings: settingDefinitions }),
    policy: { decide: async () => ({ allow: true }) },
    ...(lockdown ? { lockdown: { configuredKeys: new Set<string>() } } : {}),
    authenticate: async (request) => {
      const token = request.headers.get('authorization')?.slice(7) ?? '';
      const principal = token === 'reader' ? reader : token === 'entra' ? entra : principals[token];
      return principal ? { principal } : undefined;
    },
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings,
    extensions: platform.extensions,
  });
  const app = createApp('test', {
    platform: {
      store: platform.definitions,
      plugins: platform.plugins,
      settings,
      caller: platform.caller,
      admin,
      drafts: platform.serviceDrafts,
      environments: (tenant, id) => environmentsOf(platform.configEntries, tenant, id),
      serviceAddress: platform.serviceAddress,
      lockdown,
    },
  });
  platform.mount(app, admin);
  const send = async (method: string, path: string, body?: unknown, as = 'kari') => {
    const res = await app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${as}`,
        'change-reason': 'testendring',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const writer = lockdown ? 'entra' : 'kari';
  const publish = (spec: Partial<Spec>, draftRevision?: number) =>
    send(
      'POST',
      '/definitions',
      {
        definition: { ...service, spec: { ...service.spec, ...spec } },
        files: {},
        ...(draftRevision === undefined ? {} : { draftRevision }),
      },
      writer,
    );
  const draftPath = `/tenants/${digdir}/services/svar/draft`;
  const saveDraft = (spec: Partial<Spec>, revision?: number) =>
    send(
      'PUT',
      draftPath,
      {
        definition: { ...service, spec: { ...service.spec, ...spec } },
        files: {},
        ...(revision === undefined ? {} : { revision }),
      },
      writer,
    );
  const draft = async () => (await send('GET', draftPath)).body;
  const latest = async () =>
    (
      (await send('GET', `/tenants/${digdir}/definitions/services/svar`)).body.latest as {
        version: number;
        definition: { spec: Spec };
      }
    ).definition.spec;
  expect((await publish({})).status).toBe(201);
  const remember = (who: string, name: string) =>
    actorNames(platform.configEntries).remember(principals[who] as Principal, name);
  return { send, publish, saveDraft, draft, latest, draftPath, remember };
};

const specOf = (draft: Record<string, unknown>) => (draft.definition as { spec: Spec }).spec;

describe('service drafts and newer published versions', () => {
  it('records the version a draft was started from and the latest published version', async () => {
    const env = await boot();
    expect((await env.saveDraft({ purpose: 'Svarer grundig' })).status).toBe(200);
    expect(await env.draft()).toMatchObject({ baseVersion: 1, latestVersion: 1 });
  });

  it('a setting saved after a draft was started survives publishing the draft', async () => {
    const env = await boot();
    await env.saveDraft({ purpose: 'Svarer grundig' });
    expect((await env.publish({ settings: { 'search.topK': 5 } })).status).toBe(201);

    const followed = await env.draft();
    expect(followed).toMatchObject({ baseVersion: 2, latestVersion: 2 });
    expect(specOf(followed)).toMatchObject({
      purpose: 'Svarer grundig',
      settings: { 'search.topK': 5 },
    });

    const published = await env.publish(specOf(followed), followed.revision as number);
    expect(published.status).toBe(201);
    expect(await env.latest()).toMatchObject({
      purpose: 'Svarer grundig',
      settings: { 'search.topK': 5 },
    });
  });

  it('leaves no draft after a publish without a draft revision that holds every edit of the draft', async () => {
    const env = await boot();
    await env.saveDraft({ purpose: 'Svarer grundig' });
    expect((await env.publish({ purpose: 'Svarer grundig' })).status).toBe(201);

    expect(await env.draft()).toBeNull();
  });

  it('leaves no draft after a publish without a draft revision when the draft held no edits', async () => {
    const env = await boot();
    await env.saveDraft({});
    expect((await env.publish({ settings: { 'search.topK': 5 } })).status).toBe(201);

    expect(await env.draft()).toBeNull();
  });

  it('leaves no draft after an import that publishes every edit of the draft', async () => {
    const env = await boot();
    await env.saveDraft({ purpose: 'Svarer grundig' });
    const bundle = (await env.send('GET', `/tenants/${digdir}/export`)).body as {
      definitions: { definition: { spec: Spec } }[];
    };
    for (const d of bundle.definitions) d.definition.spec.purpose = 'Svarer grundig';
    const imported = await env.send(
      'POST',
      `/tenants/${digdir}/import?onConflict=overwrite`,
      bundle,
    );
    expect(imported.status).toBe(200);
    expect((await env.latest()).purpose).toBe('Svarer grundig');

    expect(await env.draft()).toBeNull();
  });

  it('refuses to publish a draft that would undo a newer published change, and lists the paths', async () => {
    const env = await boot();
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ purpose: 'Svarer presist', settings: { 'search.topK': 5 } });
    const stale = await env.draft();
    expect(stale.baseVersion).toBe(1);

    const refused = await env.publish({ purpose: 'Svarer grundig' }, saved.body.revision as number);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      type: draftOutdatedType,
      title: 'Utkastet bygger på en eldre versjon',
      baseVersion: 1,
      latestVersion: 2,
    });
    expect((refused.body.errors as { path: string }[]).map((e) => e.path).sort()).toEqual([
      'spec.purpose',
      'spec.settings.search.topK',
    ]);
    expect((await env.latest()).purpose).toBe('Svarer presist');
  });

  it('rebases a draft: takes published changes it did not touch, keeps its own and lists conflicts', async () => {
    const env = await boot();
    await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ purpose: 'Svarer presist', settings: { 'search.topK': 5 } });

    const rebased = await env.send('POST', `${env.draftPath}/rebase`, {});
    expect(rebased.status).toBe(200);
    const draft = rebased.body.draft as Record<string, unknown>;
    expect(draft).toMatchObject({ baseVersion: 2, latestVersion: 2 });
    expect(specOf(draft)).toMatchObject({
      purpose: 'Svarer grundig',
      settings: { 'search.topK': 5 },
    });
    expect(rebased.body.conflicts).toEqual([
      { path: 'spec.purpose', published: 'Svarer presist', draft: 'Svarer grundig' },
    ]);

    const published = await env.publish(specOf(draft), draft.revision as number);
    expect(published.status).toBe(201);
    expect(await env.latest()).toMatchObject({
      purpose: 'Svarer grundig',
      settings: { 'search.topK': 5 },
    });
  });

  it('a rebase on open with onlyIfClean applies a draft without conflicts onto the latest version', async () => {
    const env = await boot();
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ settings: { 'search.topK': 5 } }, saved.body.revision as number);
    expect(await env.draft()).toMatchObject({ baseVersion: 1, latestVersion: 2 });
    const stale = await env.send('POST', `${env.draftPath}/rebase`, { onlyIfClean: true });
    expect(stale.body).toMatchObject({ applied: true, conflicts: [] });
    expect(await env.draft()).toMatchObject({ baseVersion: 2, latestVersion: 2 });
  });

  it('a rebase with onlyIfClean leaves a conflicting draft untouched and lists the conflicts', async () => {
    const env = await boot();
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ purpose: 'Svarer presist' });
    const result = await env.send('POST', `${env.draftPath}/rebase`, { onlyIfClean: true });
    expect(result.body).toMatchObject({
      applied: false,
      conflicts: [{ path: 'spec.purpose', published: 'Svarer presist', draft: 'Svarer grundig' }],
    });
    expect(await env.draft()).toMatchObject({
      baseVersion: 1,
      latestVersion: 2,
      revision: saved.body.revision,
    });
  });

  it('a rebase without a draft is not found', async () => {
    const env = await boot();
    expect((await env.send('POST', `${env.draftPath}/rebase`, {})).status).toBe(404);
  });
});

describe('opening a draft with rebase=clean', () => {
  it('opening a behind draft without conflicts returns it rebased onto the latest version', async () => {
    const env = await boot();
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ settings: { 'search.topK': 5 } }, saved.body.revision as number);

    const opened = await env.send('GET', `${env.draftPath}?rebase=clean`);

    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({
      baseVersion: 2,
      latestVersion: 2,
      behind: false,
      conflicts: [],
      rebasedFrom: 1,
    });
    expect(specOf(opened.body)).toMatchObject({
      purpose: 'Svarer grundig',
      settings: { 'search.topK': 5 },
    });
    expect(await env.draft()).toMatchObject({ baseVersion: 2, revision: opened.body.revision });
  });

  it('opening a behind draft with conflicts leaves it untouched and returns the conflicts to choose from', async () => {
    const env = await boot();
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ purpose: 'Svarer presist' });

    const opened = await env.send('GET', `${env.draftPath}?rebase=clean`);

    expect(opened.body).toMatchObject({
      revision: saved.body.revision,
      baseVersion: 1,
      latestVersion: 2,
      behind: true,
      conflicts: [{ path: 'spec.purpose', published: 'Svarer presist', draft: 'Svarer grundig' }],
    });
    expect(opened.body.rebasedFrom).toBeUndefined();
  });

  it('opening a draft that is up to date changes nothing', async () => {
    const env = await boot();
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });

    const opened = await env.send('GET', `${env.draftPath}?rebase=clean`);

    expect(opened.body).toMatchObject({
      revision: saved.body.revision,
      behind: false,
      conflicts: [],
    });
  });

  it('refuses a member who holds only use-services to open a draft, and leaves it unrebased', async () => {
    const env = await boot();
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ settings: { 'search.topK': 5 } }, saved.body.revision as number);

    const opened = await env.send('GET', `${env.draftPath}?rebase=clean`, undefined, 'reader');
    const plain = await env.send('GET', env.draftPath, undefined, 'reader');

    expect([opened.status, plain.status]).toEqual([403, 403]);
    expect(await env.draft()).toMatchObject({ baseVersion: 1, revision: saved.body.revision });
  });

  it('does not write a draft on GET for a read-only person in lockdown', async () => {
    const env = await boot(true);
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ settings: { 'search.topK': 5 } }, saved.body.revision as number);

    const opened = await env.send('GET', `${env.draftPath}?rebase=clean`);

    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ revision: saved.body.revision, behind: true });
    expect(await env.draft()).toMatchObject({ baseVersion: 1, revision: saved.body.revision });
  });

  it('rebases a draft on GET for a trusted Entra login in lockdown', async () => {
    const env = await boot(true);
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ settings: { 'search.topK': 5 } }, saved.body.revision as number);

    const opened = await env.send('GET', `${env.draftPath}?rebase=clean`, undefined, 'entra');

    expect(opened.body).toMatchObject({ baseVersion: 2, behind: false, rebasedFrom: 1 });
  });

  it('opening without rebase=clean returns the stored draft as before', async () => {
    const env = await boot();
    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });
    await env.publish({ settings: { 'search.topK': 5 } }, saved.body.revision as number);

    const opened = await env.draft();

    expect(opened).toMatchObject({ baseVersion: 1, latestVersion: 2 });
    expect(opened.behind).toBeUndefined();
  });
});

describe('the list of service drafts', () => {
  const listPath = `/tenants/${digdir}/service-drafts`;
  const saveNew = (
    send: Awaited<ReturnType<typeof boot>>['send'],
    id: string,
    metadata: Record<string, unknown> = {},
  ) =>
    send('PUT', `/tenants/${digdir}/services/${id}/draft`, {
      definition: { ...service, metadata: { ...metadata } },
      files: {},
    });
  const listed = async (send: Awaited<ReturnType<typeof boot>>['send'], as = 'kari') =>
    (await send('GET', listPath, undefined, as)).body.data as Record<string, unknown>[];

  afterEach(() => vi.useRealTimers());

  it('lists a draft of a service never published, with who saved it last, newest first', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const env = await boot();
    vi.setSystemTime(new Date('2026-11-03T10:00:00Z'));
    await env.saveDraft({ purpose: 'Svarer grundig' });
    vi.setSystemTime(new Date('2026-11-03T11:00:00Z'));
    expect((await saveNew(env.send, 'utkast-k3x9q2', { name: 'Permisjon' })).status).toBe(200);

    expect(await listed(env.send)).toEqual([
      {
        id: 'utkast-k3x9q2',
        name: 'Permisjon',
        purpose: 'Svarer kort på spørsmål',
        outputKind: 'answer',
        latestVersion: null,
        revision: 1,
        at: '2026-11-03T11:00:00.000Z',
        by: 'employee:test:kari',
        trialRuns7d: 0,
      },
      expect.objectContaining({ id: 'svar', name: 'Svar', latestVersion: 1 }),
    ]);
  });

  it('names who saved the draft last when the platform knows the name', async () => {
    const env = await boot();
    await env.remember('kari', 'Kari Nordmann');
    await saveNew(env.send, 'utkast-k3x9q2', { name: 'Permisjon' });

    expect((await listed(env.send))[0]).toMatchObject({
      by: 'employee:test:kari',
      byName: 'Kari Nordmann',
    });
  });

  it('gives a draft with no name yet a null name', async () => {
    const env = await boot();
    await saveNew(env.send, 'utkast-uten-navn');

    expect((await listed(env.send))[0]).toMatchObject({ id: 'utkast-uten-navn', name: null });
  });

  it('leaves out a discarded draft', async () => {
    const env = await boot();
    await saveNew(env.send, 'utkast-forkastet', { name: 'Forkastet' });
    await env.send('DELETE', `/tenants/${digdir}/services/utkast-forkastet/draft`, {});

    expect(await listed(env.send)).toEqual([]);
  });

  it('shows the drafts to any member of the tenant and to nobody outside it', async () => {
    const env = await boot();
    await saveNew(env.send, 'utkast-k3x9q2', { name: 'Permisjon' });

    expect((await listed(env.send, 'reader')).map((d) => d.id)).toEqual(['utkast-k3x9q2']);
    expect((await env.send('GET', listPath, undefined, 'ola')).status).toBe(404);
    expect(
      (await env.send('GET', `/tenants/${other}/service-drafts`, undefined, 'ola')).body,
    ).toEqual({
      data: [],
    });
  });
});

describe('who saved a draft last', () => {
  it('names who saved the draft last on the saved and the opened draft', async () => {
    const env = await boot();
    await env.remember('kari', 'Kari Nordmann');

    const saved = await env.saveDraft({ purpose: 'Svarer grundig' });

    const expected = { by: 'employee:test:kari', byName: 'Kari Nordmann' };
    expect(saved.body).toMatchObject(expected);
    expect(await env.draft()).toMatchObject(expected);
  });

  it('gives a null name when genki does not know who saved the draft', async () => {
    const env = await boot();
    await env.saveDraft({ purpose: 'Svarer grundig' });

    expect(await env.draft()).toMatchObject({ by: 'employee:test:kari', byName: null });
  });
});

describe('three-way merge of a draft', () => {
  it('keeps nested changes from both sides and reports a value changed on both', () => {
    const conflicts: DraftConflict[] = [];
    const merged = mergeThreeWay(
      { spec: { a: 1, b: 1, c: { x: 1 } } },
      { spec: { a: 2, b: 1, c: { x: 1, y: 1 } } },
      { spec: { a: 3, b: 2, c: { x: 2 } } },
      conflicts,
    );
    expect(merged).toEqual({ spec: { a: 2, b: 2, c: { x: 2, y: 1 } } });
    expect(conflicts).toEqual([{ path: 'spec.a', published: 3, draft: 2 }]);
  });

  it('drops a key the draft removed when the published side left it alone', () => {
    const conflicts: DraftConflict[] = [];
    expect(mergeThreeWay({ a: 1, b: 1 }, { b: 1 }, { a: 1, b: 2 }, conflicts)).toEqual({ b: 2 });
    expect(conflicts).toEqual([]);
  });
});

describe('checking a draft before it is published', () => {
  it('runs the publish checks on the saved draft and says it is ready, without publishing it', async () => {
    const env = await boot();
    await env.saveDraft({ purpose: 'Svarer grundig' });

    const checked = await env.send('GET', `${env.draftPath}/checks`);

    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({ service: 'svar', ready: true, problems: [] });
    expect((await env.latest()).purpose).toBe('Svarer kort på spørsmål');
  });

  it('lists what would stop the draft from publishing', async () => {
    const env = await boot();
    await env.saveDraft({ riskClass: 'high' as never });

    const checked = await env.send('GET', `${env.draftPath}/checks`);

    expect(checked.body.ready).toBe(false);
    expect((checked.body.problems as { path: string }[]).length).toBeGreaterThan(0);
    expect((await env.latest()).riskClass).toBe('minimal');
  });

  it('answers 404 without a draft, and never checks the draft of another organisation', async () => {
    const env = await boot();
    await env.saveDraft({ purpose: 'Svarer grundig' });

    const none = await env.send('GET', `/tenants/${digdir}/services/finnes-ikke/draft/checks`);
    const outsider = await env.send('GET', `${env.draftPath}/checks`, undefined, 'ola');

    expect([none.status, outsider.status]).toEqual([404, 404]);
  });
});

describe('a service’s interface in its draft', () => {
  const layout = {
    version: 1,
    template: 'knowledge-assistant-next',
    zones: { primary: [{ block: 'threads' }], main: [{ block: 'chat' }], secondary: [] },
    profile: { assistantName: { nb: 'Svarhjelpen', en: 'The answer helper' } },
  };
  type WithInterface = Spec & { interface?: { layout: typeof layout } };
  const interfaceOf = (draft: Record<string, unknown>) =>
    (specOf(draft) as WithInterface).interface;

  it('is saved in the draft and published with the next version', async () => {
    const env = await boot();
    expect((await env.saveDraft({ interface: { layout } } as Partial<Spec>)).status).toBe(200);
    expect(interfaceOf(await env.draft())).toEqual({ layout });

    const published = await env.send('POST', '/definitions', {
      definition: (await env.draft()).definition,
      files: {},
    });

    expect(published.status).toBe(201);
    expect(((await env.latest()) as WithInterface).interface).toEqual({ layout });
  });

  it('is neither read nor written by another organisation, nor written without manage-services', async () => {
    const env = await boot();
    await env.saveDraft({ interface: { layout } } as Partial<Spec>);
    const changed = {
      definition: {
        ...service,
        spec: {
          ...service.spec,
          interface: { layout: { ...layout, zones: { primary: [], main: [], secondary: [] } } },
        },
      },
      files: {},
    };

    const read = await env.send('GET', env.draftPath, undefined, 'ola');
    const written = await env.send('PUT', env.draftPath, changed, 'ola');
    const elsewhere = await env.send(
      'PUT',
      `/tenants/${other}/services/svar/draft`,
      changed,
      'kari',
    );
    const member = await env.send('PUT', env.draftPath, changed, 'reader');

    expect([read.status, written.status, elsewhere.status, member.status]).toEqual([
      404, 404, 404, 403,
    ]);
    expect(JSON.stringify(read.body)).not.toContain('Svarhjelpen');
    expect(interfaceOf(await env.draft())).toEqual({ layout });
  });

  it('is checked before publishing, so a layout past its limits stops the draft', async () => {
    const env = await boot();
    const long = { ...layout, profile: { assistantName: 'x'.repeat(81) } };
    await env.saveDraft({ interface: { layout: long } } as Partial<Spec>);

    const checked = await env.send('GET', `${env.draftPath}/checks`);

    expect(checked.body.ready).toBe(false);
    expect((checked.body.problems as { path: string }[]).map((p) => p.path)).toContain(
      'spec.interface.layout.profile.assistantName',
    );
  });
});

describe('where a publish goes', () => {
  it('says a publish went to test and prod keeps the version in use', async () => {
    const env = await boot();
    const added = await env.send('POST', `/tenants/${digdir}/services/svar/environments`, {
      name: 'test',
    });
    expect(added.status).toBe(201);

    const result = await env.publish({ purpose: 'Svarer grundig' });
    expect(result.status).toBe(201);
    expect(result.body.environments).toEqual([
      { name: 'prod', version: 1, followsPublishes: false },
      { name: 'test', version: 2, followsPublishes: true },
    ]);
  });

  it('says why a publish gave the service no address', async () => {
    const env = await boot();
    const result = await env.publish({ purpose: 'Svarer grundig' });
    expect(result.body.address).toEqual({ outcome: 'skipped', reason: 'no_zone' });
  });

  it('says prod follows a publish when the service has no other environment', async () => {
    const env = await boot();
    const result = await env.publish({ purpose: 'Svarer grundig' });
    expect(result.body.environments).toEqual([
      { name: 'prod', version: 2, followsPublishes: true },
    ]);
  });
});
