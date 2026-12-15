import type { Principal } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { InMemoryDefinitionStore, platformSettings, SettingsRegistry } from '@genai/definitions';
import { Hono } from 'hono';
import { tenantAccess } from './access.js';
import { createAdmin } from './admin.js';
import { blockCaseMax, createBlockCasesModule } from './block-cases.js';
import { InMemoryConfigEntryStore } from './config-store.js';
import type { MountDeps } from './platform-modules.js';
import { bootPlatform, digdir, other, plugins } from './testkit.js';

const people: Record<string, Principal> = {
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  erik: {
    kind: 'employee',
    issuer: 'test',
    subject: 'erik',
    tenant: other,
    authorizedFor: [{ org: other, actions: ['read', 'use-services'] }],
  },
  drift: { kind: 'operator', issuer: 'test', subject: 'drift' },
  liv: {
    kind: 'employee',
    issuer: 'test',
    subject: 'liv',
    tenant: other,
    authorizedFor: [{ org: other, actions: ['use-services', 'manage-datasets'] }],
  },
};

const reason = 'Lagrer et tilfelle med mange kilder';

const block = (tenant: string, id: string) => ({
  apiVersion: 'genai/v1',
  kind: 'Block',
  metadata: { tenant, id, name: id },
  spec: {
    tier: 'declarative',
    title: { nb: id },
    zones: ['main'],
    sharing: 'organisation',
    texts: { nb: { hello: 'Hei' } },
    template: {
      version: 1,
      root: { type: 'card', children: [{ type: 'paragraph', text: [{ t: 'hello' }] }] },
    },
  },
});

const many = {
  name: 'Mange kilder',
  state: 'filled',
  data: {
    question: { text: 'Hva er klarspråk?' },
    answer: { status: 'done', text: 'Et svar [1] [2].' },
    sources: [
      { index: 1, title: 'En svært lang tittel '.repeat(10), url: 'https://www.digdir.no/a' },
      { index: 2, title: 'Kort', publishedAt: '2025-03-14' },
    ],
  },
};

const boot = async (studio = true) => {
  const booted = await bootPlatform({
    people,
    ...(studio ? { envFlags: ['blockStudio' as const] } : {}),
  });
  for (const orgNumber of [digdir, other])
    await booted.platform.directory.ensure(
      { orgNumber, name: `Virksomhet ${orgNumber}`, status: 'active' },
      'platform:seed',
    );
  const save = async (who: string, definition: unknown) => {
    const response = await booted.send('/definitions', who, {
      body: { definition, files: {} },
      reason: 'ny utgave av kortet',
    });
    expect(response.status, await response.clone().text()).toBe(201);
  };
  const put = (id: string, body: unknown, as = 'ola', tenant = other, blockId = 'kort') =>
    booted.send(`/tenants/${tenant}/blocks/${tenant}/${blockId}/cases/${id}`, as, {
      method: 'PUT',
      body,
      reason,
    });
  const list = (as = 'ola', tenant = other, blockId = 'kort') =>
    booted.send(`/tenants/${tenant}/blocks/${tenant}/${blockId}/cases`, as);
  const remove = (id: string, as = 'ola', withReason: string | undefined = reason) =>
    booted.send(`/tenants/${other}/blocks/${other}/kort/cases/${id}`, as, {
      method: 'DELETE',
      ...(withReason ? { reason: withReason } : {}),
    });
  return { ...booted, save, put, list, remove };
};

const cases = async (response: Response) =>
  ((await response.json()) as { data: { case: string; name: string; version: number }[] }).data;

describe('saved cases on a design element', () => {
  it('saves a case with the element, lists it and audits the save with the reason', async () => {
    const { save, put, list, admin } = await boot();
    await save('ola', block(other, 'kort'));

    const saved = await put('mange-kilder', many);

    expect(saved.status).toBe(201);
    expect(await saved.json()).toMatchObject({
      case: 'mange-kilder',
      name: 'Mange kilder',
      state: 'filled',
      version: 1,
      updatedBy: 'employee:test:ola',
    });
    expect(await cases(await list())).toMatchObject([{ case: 'mange-kilder', data: many.data }]);
    expect(
      (await admin.audit(other)).find((a) => a.action === 'platform.block-case.save'),
    ).toMatchObject({ outcome: 'applied', target: 'block:kort/case:mange-kilder', reason });
  });

  it('edits a saved case and answers 409 when it changed since it was read', async () => {
    const { save, put } = await boot();
    await save('ola', block(other, 'kort'));
    await put('tom', { name: 'Tom', state: 'empty', data: {} });

    const edited = await put('tom', { name: 'Tomt svar', state: 'empty', data: {}, version: 1 });
    const stale = await put('tom', { name: 'Gammel', state: 'empty', data: {}, version: 1 });

    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ name: 'Tomt svar', version: 2 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ type: 'urn:genai:problem:block-case-conflict' });
  });

  it('removes a case with a reason, and answers 404 for one that is not there', async () => {
    const { save, put, list, remove } = await boot();
    await save('ola', block(other, 'kort'));
    await put('tom', { name: 'Tom', data: {} });

    expect((await remove('tom')).status).toBe(200);
    expect(await cases(await list())).toEqual([]);
    expect((await remove('tom')).status).toBe(404);
  });

  it('refuses a case the scrub rules find personal data in, and names where', async () => {
    const { save, put, list } = await boot();
    await save('ola', block(other, 'kort'));

    const refused = await put('ekte', {
      name: 'Fra en ekte samtale',
      data: {
        question: { text: 'Mitt fødselsnummer er 15838510075' },
        answer: { text: 'ola@example.no' },
      },
    });

    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      type: 'urn:genai:problem:block-case-personal-data',
      errors: [{ path: 'data.question.text' }, { path: 'data.answer.text' }],
    });
    expect(await cases(await list())).toEqual([]);
  });

  it('refuses a case id the scrub rules find personal data in', async () => {
    const { save, put } = await boot();
    await save('ola', block(other, 'kort'));

    const refused = await put('15838510075', { name: 'Tom', data: {} });

    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      type: 'urn:genai:problem:block-case-personal-data',
      errors: [{ path: 'case' }],
    });
  });

  it('takes no cases on an archived element', async () => {
    const { save, put, send } = await boot();
    await save('ola', block(other, 'kort'));
    const archived = await send(`/tenants/${other}/blocks/kort`, 'ola', {
      method: 'DELETE',
      reason: 'Rydder bort en blokk ingen bruker',
    });
    expect(archived.status).toBe(200);

    expect((await put('tom', { name: 'Tom', data: {} })).status).toBe(404);
  });

  it("refuses an operator without today's content reason the list of cases", async () => {
    const { save, send } = await boot();
    await save('ola', block(other, 'kort'));

    const response = await send(`/tenants/${other}/blocks/${other}/kort/cases`, 'drift');

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      type: 'urn:genai:problem:content-reason-required',
    });
  });

  it('keeps the scrubbed marks of a real answer, which hold no personal data', async () => {
    const { save, put } = await boot();
    await save('ola', block(other, 'kort'));

    const saved = await put('skrubbet', {
      name: 'Skrubbet',
      data: { answer: { text: 'Skriv til [REDACTED:email]' } },
    });

    expect(saved.status).toBe(201);
  });

  it('refuses stage data outside the fields and limits a block reads', async () => {
    const { save, put } = await boot();
    await save('ola', block(other, 'kort'));

    for (const data of [
      { prompt: 'Du er en assistent' },
      { answer: { status: 'ferdig' } },
      { sources: [{ url: 'javascript:alert(1)' }] },
      { sources: Array.from({ length: 51 }, () => ({ title: 'x' })) },
      { answer: { text: 'x'.repeat(20_001) } },
    ])
      expect((await put('feil', { name: 'Feil', data })).status).toBe(400);
    expect((await put('Store-Bokstaver', { name: 'Feil', data: {} })).status).toBe(400);
  });

  it('says in the catalogue language what a case id may hold', async () => {
    const { save, put } = await boot();
    await save('ola', block(other, 'kort'));
    const response = await put('Store-Bokstaver', { name: 'Feil', data: {} });
    const body = (await response.json()) as { errors: { path: string; message: string }[] };
    expect(body.errors).toEqual([
      { path: 'case', message: 'Id-en kan bare ha små bokstaver, tall og bindestrek' },
    ]);
  });

  it(`refuses more than ${blockCaseMax} cases on one element`, async () => {
    const { save, put } = await boot();
    await save('ola', block(other, 'kort'));
    for (let i = 0; i < blockCaseMax; i += 1)
      expect((await put(`c${i}`, { name: `Tilfelle ${i}`, data: {} })).status).toBe(201);

    const refused = await put('en-til', { name: 'En til', data: {} });

    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ type: 'urn:genai:problem:block-case-limit' });
  });

  it('refuses a save or a removal without a change reason', async () => {
    const { save, put, send, remove } = await boot();
    await save('ola', block(other, 'kort'));
    await put('tom', { name: 'Tom', data: {} });

    const unsaid = await send(`/tenants/${other}/blocks/${other}/kort/cases/tom`, 'ola', {
      method: 'PUT',
      body: { name: 'Tom', data: {} },
    });

    expect(unsaid.status).toBe(400);
    expect((await remove('tom', 'ola', '')).status).toBe(400);
  });

  it('refuses a member without manage-services the list, a save and a removal with 403', async () => {
    const { save, put, list, remove } = await boot();
    await save('ola', block(other, 'kort'));
    await put('tom', { name: 'Tom', data: {} });

    for (const who of ['erik', 'liv']) {
      expect((await put('ny', { name: 'Ny', data: {} }, who)).status).toBe(403);
      expect((await remove('tom', who)).status).toBe(403);
      expect((await list(who)).status).toBe(403);
    }
  });

  it("answers 404 to another organisation, on its own path and on the element's", async () => {
    const { save, put, list } = await boot();
    await save('ola', block(other, 'kort'));
    await put('tom', { name: 'Tom', data: {} });

    expect((await list('kari')).status).toBe(404);
    expect((await put('tom', { name: 'Tatt', data: {} }, 'kari')).status).toBe(404);
    expect((await list('kari', digdir)).status).toBe(404);
    expect((await put('tom', { name: 'Tom', data: {} }, 'kari', digdir)).status).toBe(404);
  });

  it("answers 404 for another organisation's element under the organisation's own path", async () => {
    const { save, send } = await boot();
    await save('kari', block(digdir, 'kort'));
    await save('ola', block(other, 'kort'));

    const listed = await send(`/tenants/${other}/blocks/${digdir}/kort/cases`, 'ola');
    const saved = await send(`/tenants/${other}/blocks/${digdir}/kort/cases/tom`, 'ola', {
      method: 'PUT',
      body: { name: 'Tom', data: {} },
      reason,
    });

    expect(listed.status).toBe(404);
    expect(saved.status).toBe(404);
  });

  it('answers 404 for an element the organisation does not have', async () => {
    const { put, list } = await boot();

    expect((await list('ola', other, 'finnes-ikke')).status).toBe(404);
    expect((await put('tom', { name: 'Tom', data: {} }, 'ola', other, 'finnes-ikke')).status).toBe(
      404,
    );
  });

  it('answers 404 while blockStudio is off', async () => {
    const { save, list, put } = await boot(false);
    await save('ola', block(other, 'kort'));

    expect((await list()).status).toBe(404);
    expect((await put('tom', { name: 'Tom', data: {} })).status).toBe(404);
  });
});

describe('saved cases on an element with only a working draft', () => {
  const mount = (drafted: string[]) => {
    const definitions = new InMemoryDefinitionStore(plugins);
    const deps = {
      platformTenant: digdir,
      configEntries: new InMemoryConfigEntryStore(),
      definitions,
      flags: { on: async () => true },
      blockDrafts: {
        get: async (tenant: string, block: string) =>
          tenant === other && drafted.includes(block)
            ? { tenant, block, draft: 'd1', revision: 1 }
            : undefined,
      },
    };
    const module = createBlockCasesModule()(deps as unknown as MountDeps);
    const admin = createAdmin({
      store: definitions,
      plugins,
      settings: new SettingsRegistry(platformSettings),
      extensions: module.handlers ?? {},
    });
    const app = new Hono();
    module.mount(app, {
      ...deps,
      admin,
      access: tenantAccess,
      authenticate: async (request: Request) =>
        people[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''],
    } as unknown as MountDeps);
    return (id: string, block = 'utkast') =>
      app.request(`/tenants/${other}/blocks/${other}/${block}/cases/${id}`, {
        method: 'PUT',
        headers: {
          authorization: 'Bearer ola',
          'content-type': 'application/json',
          'change-reason': reason,
        },
        body: JSON.stringify({ name: 'Tom', data: {} }),
      });
  };

  it('takes cases on an element that has only a working draft', async () => {
    const put = mount(['utkast']);

    expect((await put('tom')).status).toBe(201);
  });

  it('answers 404 for an element with neither an edition nor a draft', async () => {
    const put = mount(['utkast']);

    expect((await put('tom', 'annet')).status).toBe(404);
  });
});
