import type { Principal } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { blockArchiveKind } from './block-archive.js';
import { bundleText, codeBlock } from './block-code.test-utils.js';
import { environmentBlockProblems } from './environment-blocks.js';
import { appendVersion } from './config-store.js';
import { bootPlatform, digdir, files, other, testService, type BootOptions } from './testkit.js';

const reason = 'Nytt kort i bruk før resten av testutgaven';

const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  lise: {
    kind: 'employee',
    issuer: 'test',
    subject: 'lise',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['read', 'use-services'] }],
  },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
  per: { kind: 'employee', issuer: 'test', subject: 'per', tenant: digdir },
  testkey: {
    kind: 'employee',
    issuer: 'test',
    subject: 'testkey',
    tenant: digdir,
    confinedTo: { tenant: digdir, service: 'svar', environments: ['test'] },
  },
};

const block = (tenant: string, id: string, title: string, spec: Record<string, unknown> = {}) => ({
  apiVersion: 'genai/v1',
  kind: 'Block',
  metadata: { tenant, id, name: id },
  spec: {
    tier: 'built-in',
    builtIn: 'chat',
    title: { nb: title, en: title },
    zones: ['main', 'secondary'],
    sharing: 'organisation',
    ...spec,
  },
});

const service = (
  purpose: string,
  edition: number,
  more: { extra?: unknown[]; spec?: Record<string, unknown> } = {},
) => {
  const base = testService('svar', digdir);
  return {
    ...base,
    spec: {
      ...base.spec,
      purpose,
      ...more.spec,
      interface: {
        layout: {
          version: 1,
          zones: {
            primary: [{ block: 'threads' }],
            main: [
              { block: 'chat', ref: `${digdir}/kort@${String(edition)}` },
              ...(more.extra ?? []),
            ],
            secondary: [],
          },
        },
      },
    },
  };
};

interface Moved {
  environment: string;
  version: number;
  previousVersion: number;
  block: { publisher: string; id: string; version: number; previousVersion: number };
  published: number[];
  environments: { name: string; version: number; followsPublishes: boolean }[];
  latestVersion: number;
}

interface Version {
  version: number;
  definition: { spec: { purpose: string; interface: { layout: { zones: { main: unknown[] } } } } };
}

const boot = async (options: Pick<BootOptions, 'blockOrigin' | 'policy'> = {}) => {
  const booted = await bootPlatform({ people, ...options });
  const { send, platform } = booted;
  const seed = async (definition: unknown) => {
    const published = await platform.definitions.publish(definition, 'platform:seed', 'kort');
    if (!published.ok) throw new Error(JSON.stringify(published.errors));
  };
  for (const title of ['Kort', 'Kort med ramme', 'Kort med skygge'])
    await seed(block(digdir, 'kort', title));
  await seed(block(digdir, 'annet', 'Annet'));
  const publish = async (
    purpose: string,
    edition: number,
    more: Parameters<typeof service>[2] = {},
  ) => {
    const response = await send('/definitions', 'kari', {
      body: { definition: service(purpose, edition, more), files },
      reason: 'ny versjon av svar',
    });
    if (response.status !== 201) throw new Error(await response.text());
  };
  const environments = `/tenants/${digdir}/services/svar/environments`;
  const addEnvironment = async (name: string) => {
    const response = await send(environments, 'kari', { body: { name }, reason });
    if (response.status !== 201) throw new Error(await response.text());
  };
  const blockPath = (environment: string, id = 'kort', publisher = digdir) =>
    `${environments}/${environment}/blocks/${publisher}/${id}`;
  const putIn = (
    environment: string,
    body: Record<string, unknown>,
    init: { as?: string; reason?: string; id?: string; publisher?: string } = {},
  ) =>
    send(blockPath(environment, init.id, init.publisher), init.as ?? 'kari', {
      method: 'PUT',
      body,
      ...(init.reason === '' ? {} : { reason: init.reason ?? reason }),
    });
  const rollBack = (environment: string, body: Record<string, unknown> = {}, as = 'kari') =>
    send(`${blockPath(environment)}/rollback`, as, { body, reason });
  const version = async (n?: number) =>
    (await platform.definitions.get('Service', digdir, 'svar', n)) as unknown as Version;
  const editionIn = async (n?: number) =>
    ((await version(n)).definition.spec.interface.layout.zones.main[0] as { ref: string }).ref;
  const pointers = async () =>
    (
      (await (await send(environments, 'kari')).json()) as {
        environments: { name: string; version: number; followsPublishes: boolean }[];
      }
    ).environments;
  return {
    ...booted,
    publish,
    addEnvironment,
    putIn,
    rollBack,
    version,
    editionIn,
    pointers,
    seed,
  };
};

const withTestAhead = async () => {
  const booted = await boot();
  await booted.publish('Svarer kort', 1);
  await booted.addEnvironment('test');
  await booted.publish('Svarer kort og vennlig', 2);
  return booted;
};

describe('one design element into one environment', () => {
  it('puts an edition into prod from the version prod runs, without the rest of the test edition', async () => {
    const { putIn, version, editionIn, pointers } = await withTestAhead();

    const response = await putIn('prod', { version: 3, environmentVersion: 1 });
    const moved = (await response.json()) as Moved;

    expect(response.status).toBe(200);
    expect(moved).toMatchObject({
      environment: 'prod',
      version: 3,
      previousVersion: 1,
      block: { publisher: digdir, id: 'kort', version: 3, previousVersion: 1 },
      published: [3, 4],
      latestVersion: 4,
    });
    expect((await version(3)).definition.spec.purpose).toBe('Svarer kort');
    expect(await editionIn(3)).toBe(`${digdir}/kort@3`);
    expect(await pointers()).toEqual([
      expect.objectContaining({ name: 'prod', version: 3, followsPublishes: false }),
      expect.objectContaining({ name: 'test', version: 4, followsPublishes: true }),
    ]);
  });

  it('does not drag an environment that follows publishes along when prod gets the element', async () => {
    const { putIn, version, editionIn } = await withTestAhead();

    await putIn('prod', { version: 3 });

    const latest = await version();
    expect(latest.version).toBe(4);
    expect(latest.definition.spec.purpose).toBe('Svarer kort og vennlig');
    expect(await editionIn(4)).toBe(`${digdir}/kort@2`);
  });

  it('keeps an environment that follows publishes following when it gets the element itself, and pins the others', async () => {
    const { publish, addEnvironment, putIn, editionIn, pointers, send } = await boot();
    await publish('Svarer kort', 1);
    await addEnvironment('test');
    await addEnvironment('demo');

    const response = await putIn('test', { version: 2 });
    const history = (await (
      await send(`/tenants/${digdir}/services/svar/environment-history?limit=3`, 'kari')
    ).json()) as { data: { environment: string; action: string; block?: unknown }[] };

    expect(response.status).toBe(200);
    expect(((await response.json()) as Moved).published).toEqual([2]);
    expect(await editionIn(2)).toBe(`${digdir}/kort@2`);
    expect(await pointers()).toEqual([
      expect.objectContaining({ name: 'prod', version: 1, followsPublishes: false }),
      expect.objectContaining({ name: 'demo', version: 1, followsPublishes: false }),
      expect.objectContaining({ name: 'test', version: 2, followsPublishes: true }),
    ]);
    expect(history.data.slice(0, 2)).toEqual([
      expect.objectContaining({ environment: 'demo', action: 'changed', version: 1 }),
      expect.objectContaining({
        environment: 'test',
        action: 'promoted',
        block: { publisher: digdir, id: 'kort', version: 2, previousVersion: 1 },
      }),
    ]);
  });

  it('puts an older edition into test, not only the newest', async () => {
    const { putIn, editionIn, pointers } = await withTestAhead();

    const response = await putIn('test', { version: 1, environmentVersion: 2 });

    expect(response.status).toBe(200);
    const test = (await pointers()).find((p) => p.name === 'test');
    expect(test).toMatchObject({ followsPublishes: true });
    expect(await editionIn(test?.version)).toBe(`${digdir}/kort@1`);
    expect((await pointers()).find((p) => p.name === 'prod')?.version).toBe(1);
  });

  it('publishes the element into a service with only prod, which keeps following publishes', async () => {
    const { publish, putIn, editionIn, pointers } = await boot();
    await publish('Svarer kort', 1);

    const response = await putIn('prod', { version: 2 });

    expect(response.status).toBe(200);
    expect(((await response.json()) as Moved).published).toEqual([2]);
    expect(await editionIn()).toBe(`${digdir}/kort@2`);
    expect(await pointers()).toEqual([
      expect.objectContaining({ name: 'prod', version: 2, followsPublishes: true }),
    ]);
  });

  it('keeps sharing as the latest version has it, not as the version the environment runs', async () => {
    const { putIn, version, platform } = await withTestAhead();
    const shared = await version(2);
    await platform.definitions.publish(
      {
        ...shared.definition,
        spec: { ...shared.definition.spec, availableTo: [other] },
      },
      'operator:test:op',
      'deles med Testetaten',
      files,
    );

    await putIn('prod', { version: 3 });

    expect(
      ((await version(4)).definition.spec as unknown as { availableTo: unknown }).availableTo,
    ).toEqual([other]);
  });

  it('stamps the risk confirmation with the person who moves the element', async () => {
    const { publish, addEnvironment, putIn, version } = await boot();
    const limited = {
      spec: {
        riskClass: 'limited',
        riskConfirmation: { by: 'employee:test:kari', at: '2026-11-29T10:00:00.000Z', reasons: [] },
      },
    };
    await publish('Svarer kort', 1, limited);
    await addEnvironment('test');
    await publish('Svarer kort og vennlig', 2, limited);

    const response = await putIn('prod', { version: 3 }, { as: 'per' });

    expect(response.status).toBe(200);
    for (const n of [3, 4])
      expect(
        (
          (await version(n)).definition.spec as unknown as {
            riskConfirmation: { by: string };
          }
        ).riskConfirmation.by,
      ).toBe('employee:test:per');
  });

  it('records the change with its reason in the audit log', async () => {
    const { putIn, admin } = await withTestAhead();

    await putIn('prod', { version: 3 });

    expect(
      (await admin.audit(digdir)).filter((e) => e.action.startsWith('platform.service.')),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'platform.service.environments.promote',
          outcome: 'applied',
          reason,
        }),
        expect.objectContaining({ action: 'platform.service.publish', reason }),
      ]),
    );
  });
});

describe('when the latest version cannot be published again', () => {
  it('says the latest version moved and pins the environments that followed publishes', async () => {
    const { publish, addEnvironment, putIn, pointers, configEntries } = await boot();
    await publish('Svarer kort', 1);
    await addEnvironment('test');
    await publish('Svarer kort og vennlig', 2, {
      extra: [{ block: 'chat', ref: `${digdir}/annet@1` }],
    });
    await appendVersion(configEntries, {
      kind: blockArchiveKind,
      scope: digdir,
      id: 'annet',
      spec: { version: 1 },
      deleted: false,
      by: 'employee:test:kari',
      reason: 'annet er lagt bort',
    });

    const response = await putIn('prod', { version: 3 });
    const moved = (await response.json()) as Moved & { warnings?: { path: string }[] };

    expect(response.status).toBe(200);
    expect(moved.published).toEqual([3]);
    expect(moved.warnings?.map((w) => w.path)).toEqual(['latestVersion']);
    expect(await pointers()).toEqual([
      expect.objectContaining({ name: 'prod', version: 3, followsPublishes: false }),
      expect.objectContaining({ name: 'test', version: 2, followsPublishes: false }),
    ]);
  });
});

describe('publishing a service version only on top of the version expected', () => {
  it('refuses as a conflict when another version was published since', async () => {
    const { admin, version } = await withTestAhead();
    const latest = await version();

    const result = await admin.publish(people.kari as Principal, {
      definition: service('Svarer kort', 3),
      files,
      reason: 'på toppen av versjon 1',
      expectedLatest: 1,
    });

    expect(result).toMatchObject({ ok: false, conflict: true });
    expect((await version()).version).toBe(latest.version);
  });
});

describe('rolling one design element back in one environment', () => {
  it('puts back the edition the environment had before its last change of the element', async () => {
    const { putIn, rollBack, editionIn, pointers } = await withTestAhead();
    await putIn('prod', { version: 3 });

    const response = await rollBack('prod');
    const moved = (await response.json()) as Moved;

    expect(response.status).toBe(200);
    expect(moved.block).toEqual({ publisher: digdir, id: 'kort', version: 1, previousVersion: 3 });
    expect(await editionIn(moved.version)).toBe(`${digdir}/kort@1`);
    expect(await pointers()).toEqual([
      expect.objectContaining({ name: 'prod', version: moved.version }),
      expect.objectContaining({
        name: 'test',
        version: moved.latestVersion,
        followsPublishes: true,
      }),
    ]);
  });

  it('changes what a frontend gets as the interface of each environment', async () => {
    const { publish, addEnvironment, putIn, rollBack, send } = await boot({
      policy: () => ({ decide: async () => ({ allow: true }) }),
    });
    await publish('Svarer kort', 1);
    await addEnvironment('test');
    await publish('Svarer kort og vennlig', 2);
    const shown = async (environment: string) => {
      const response = await send('/v1/models/svar__default/interface', 'kari', {
        headers: { 'genai-environment': environment },
      });
      const body = (await response.json()) as {
        layout: { zones: { main: { ref?: string }[] } };
      };
      return body.layout.zones.main[0]?.ref;
    };

    await putIn('prod', { version: 3 });
    const promoted = { prod: await shown('prod'), test: await shown('test') };
    await rollBack('prod');
    const rolledBack = { prod: await shown('prod'), test: await shown('test') };

    expect(promoted).toEqual({ prod: `${digdir}/kort@3`, test: `${digdir}/kort@2` });
    expect(rolledBack).toEqual({ prod: `${digdir}/kort@1`, test: `${digdir}/kort@2` });
  });

  it('rolls back to a named edition', async () => {
    const { putIn, rollBack, editionIn } = await withTestAhead();
    await putIn('prod', { version: 3 });

    const moved = (await (await rollBack('prod', { version: 2 })).json()) as Moved;

    expect(await editionIn(moved.version)).toBe(`${digdir}/kort@2`);
  });

  it('rolls back again and again, each time to the edition named', async () => {
    const { putIn, rollBack, editionIn, pointers } = await withTestAhead();
    await putIn('prod', { version: 3 });

    const first = await rollBack('prod', { version: 2 });
    const second = await rollBack('prod', { version: 1 });
    const third = await rollBack('prod', { version: 3 });

    expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
    const prod = (await pointers()).find((p) => p.name === 'prod');
    expect(prod?.version).toBe(((await third.json()) as Moved).version);
    expect(await editionIn(prod?.version)).toBe(`${digdir}/kort@3`);
    expect(await editionIn()).toBe(`${digdir}/kort@2`);
  });

  it('leaves the test edition where it is when the edition in use goes back', async () => {
    const { putIn, rollBack, version, editionIn, pointers } = await withTestAhead();
    await putIn('prod', { version: 3 });

    const moved = (await (await rollBack('prod')).json()) as Moved;

    const test = (await pointers()).find((p) => p.name === 'test');
    expect(test?.followsPublishes).toBe(true);
    expect((await version(test?.version)).definition.spec.purpose).toBe('Svarer kort og vennlig');
    expect(await editionIn(test?.version)).toBe(`${digdir}/kort@2`);
    expect(moved.latestVersion).toBe(test?.version);
  });

  it('refuses to roll back an element anywhere but the edition in use', async () => {
    const { putIn, rollBack, version } = await withTestAhead();
    await putIn('test', { version: 3 });
    const before = (await version()).version;

    const response = await rollBack('test');

    expect(response.status).toBe(400);
    expect(((await response.json()) as { errors: { path: string }[] }).errors[0]?.path).toBe(
      'environment',
    );
    expect((await version()).version).toBe(before);
  });

  it('refuses a rollback without an edition when prod no longer uses the edition its last change put in', async () => {
    const { putIn, rollBack, send } = await withTestAhead();
    await putIn('prod', { version: 3 });
    expect(
      (
        await send(`/tenants/${digdir}/services/svar/environments/prod/promote`, 'kari', {
          body: { from: 'test' },
          reason,
        })
      ).status,
    ).toBe(200);

    const response = await rollBack('prod');

    expect(response.status).toBe(409);
    expect(((await response.json()) as { errors: { path: string }[] }).errors[0]?.path).toBe(
      'block',
    );
  });

  it('refuses a rollback when the element was never changed in the environment', async () => {
    const { rollBack } = await withTestAhead();

    const response = await rollBack('prod');

    expect(response.status).toBe(409);
    expect(((await response.json()) as { errors: { path: string }[] }).errors[0]?.path).toBe(
      'block',
    );
  });
});

describe('refusing to put one design element into an environment', () => {
  const pathOf = async (response: Response) =>
    ((await response.json()) as { errors: { path: string }[] }).errors.map((e) => e.path);

  it('refuses someone without manage-services', async () => {
    const { putIn, version } = await withTestAhead();

    const response = await putIn('prod', { version: 3 }, { as: 'lise' });

    expect(response.status).toBe(403);
    expect(await pathOf(response)).toEqual(['right']);
    expect((await version()).version).toBe(2);
  });

  it("refuses another organisation's service as not found", async () => {
    const { putIn, version } = await withTestAhead();

    const response = await putIn('prod', { version: 3 }, { as: 'ola' });

    expect(response.status).toBe(404);
    expect((await version()).version).toBe(2);
  });

  it('refuses a credential bound to the service and its test environment', async () => {
    const { putIn, version } = await withTestAhead();

    const response = await putIn('test', { version: 3 }, { as: 'testkey' });

    expect(response.status).toBe(401);
    expect((await version()).version).toBe(2);
  });

  it('refuses an unknown edition of the element', async () => {
    const { putIn } = await withTestAhead();

    const response = await putIn('prod', { version: 9 });

    expect(response.status).toBe(404);
    expect(await pathOf(response)).toEqual(['block']);
  });

  it('refuses an edition another organisation has not shared with everyone', async () => {
    const { putIn, seed, send } = await boot();
    await seed(block(other, 'kort', 'Deres kort', { sharing: 'everyone' }));
    await seed(block(other, 'kort', 'Deres kort', { sharing: 'organisation' }));
    const theirs = service('Svarer kort', 1);
    theirs.spec.interface.layout.zones.main = [{ block: 'chat', ref: `${other}/kort@1` }];
    expect(
      (
        await send('/definitions', 'kari', {
          body: { definition: theirs, files },
          reason: 'deres kort',
        })
      ).status,
    ).toBe(201);

    const response = await putIn('prod', { version: 2 }, { publisher: other });

    expect(response.status).toBe(404);
    expect(await pathOf(response)).toEqual(['block']);
  });

  it('refuses an element the version the environment runs does not use', async () => {
    const { putIn } = await withTestAhead();

    const response = await putIn('prod', { version: 1 }, { id: 'annet' });

    expect(response.status).toBe(409);
    expect(await pathOf(response)).toEqual(['block']);
  });

  it('refuses when the environment no longer runs the version the caller saw', async () => {
    const { putIn, version } = await withTestAhead();

    const response = await putIn('prod', { version: 3, environmentVersion: 2 });

    expect(response.status).toBe(409);
    expect(await pathOf(response)).toEqual(['state']);
    expect((await version()).version).toBe(2);
  });

  it('refuses the edition the environment already runs', async () => {
    const { putIn } = await withTestAhead();

    const response = await putIn('prod', { version: 1 });

    expect(response.status).toBe(409);
    expect(await pathOf(response)).toEqual(['state']);
  });

  it('refuses an environment the service does not have', async () => {
    const { putIn } = await withTestAhead();

    const response = await putIn('demo', { version: 3 });

    expect(response.status).toBe(404);
    expect(await pathOf(response)).toEqual(['environment']);
  });

  it('refuses an archived edition of the element', async () => {
    const { putIn, configEntries } = await withTestAhead();
    await appendVersion(configEntries, {
      kind: blockArchiveKind,
      scope: digdir,
      id: 'kort',
      spec: { version: 3 },
      deleted: false,
      by: 'employee:test:kari',
      reason: 'kortet er lagt bort',
    });

    const response = await putIn('prod', { version: 3 });

    expect(response.status).toBe(404);
    expect(await pathOf(response)).toEqual(['block']);
  });

  it("does not name another organisation's service when the version the environment runs has a public name taken since", async () => {
    const { publish, addEnvironment, putIn, send, platform } = await boot();
    await platform.directory.ensure(
      { orgNumber: other, name: 'Testetaten', status: 'active' },
      'platform:seed',
    );
    await publish('Svarer kort', 1, {
      spec: { variants: [{ id: 'default', publicName: 'felles-svar' }] },
    });
    await addEnvironment('test');
    await publish('Svarer kort og vennlig', 2);
    const theirs = testService('deres', other);
    expect(
      (
        await send('/definitions', 'ola', {
          body: {
            definition: {
              ...theirs,
              spec: { ...theirs.spec, variants: [{ id: 'default', publicName: 'felles-svar' }] },
            },
            files,
          },
          reason: 'tar navnet',
        })
      ).status,
    ).toBe(201);

    const response = await putIn('prod', { version: 3 });
    const body = await response.text();

    expect(response.status).toBe(422);
    expect(body).toContain('is already taken');
    expect(body).not.toContain(other);
  });

  it('refuses a code edition while the block studio is off', async () => {
    const { publish, addEnvironment, putIn, platform } = await boot({
      blockOrigin: 'https://blocks.example.test',
    });
    for (const edition of [1, 2])
      expect(
        (
          await platform.definitions.publish(
            codeBlock(digdir, bundleText),
            'platform:seed',
            `figur ${String(edition)}`,
            { 'block/bundle.js': bundleText },
          )
        ).ok,
      ).toBe(true);
    await publish('Svarer kort', 1, { extra: [{ block: 'ref', ref: `${digdir}/figur@1` }] });
    await addEnvironment('test');

    const response = await putIn('prod', { version: 2 }, { id: 'figur' });

    expect(response.status).toBe(404);
    expect(await pathOf(response)).toEqual(['block']);
  });

  it('refuses as a conflict when the service is published while the element is moved', async () => {
    const { putIn, platform, version } = await withTestAhead();
    const definitions = platform.definitions;
    const get = definitions.get.bind(definitions);
    let raced = false;
    definitions.get = async (...args: Parameters<typeof get>) => {
      if (args[0] === 'Block' && !raced) {
        raced = true;
        await definitions.publish(service('Svarer noe annet', 2), 'platform:seed', 'midt i', files);
      }
      return get(...args);
    };

    const response = await putIn('prod', { version: 3 });
    const body = (await response.json()) as { type: string; errors: { path: string }[] };

    expect(response.status).toBe(409);
    expect(body.type).toBe(environmentBlockProblems.publishedMeanwhile);
    expect(body.errors.map((e) => e.path)).toEqual(['state']);
    expect((await version()).version).toBe(3);
  });

  it('names each refusal by its own problem type', async () => {
    const { putIn, rollBack } = await withTestAhead();
    const typeOf = async (response: Response | Promise<Response>) =>
      ((await (await response).json()) as { type: string }).type;

    expect({
      liveOnly: await typeOf(rollBack('test')),
      moved: await typeOf(putIn('prod', { version: 3, environmentVersion: 2 })),
      notPlaced: await typeOf(putIn('prod', { version: 1 }, { id: 'annet' })),
      noEarlier: await typeOf(rollBack('prod')),
      unchanged: await typeOf(putIn('prod', { version: 1 })),
      unknown: await typeOf(putIn('prod', { version: 9 })),
    }).toEqual({
      liveOnly: environmentBlockProblems.liveOnly,
      moved: environmentBlockProblems.moved,
      notPlaced: environmentBlockProblems.notPlaced,
      noEarlier: environmentBlockProblems.noEarlier,
      unchanged: environmentBlockProblems.unchanged,
      unknown: environmentBlockProblems.unknown,
    });
  });

  it('refuses an archived service and publishes nothing', async () => {
    const { putIn, send, version } = await withTestAhead();
    const archived = await send(`/tenants/${digdir}/services/svar/lifecycle`, 'kari', {
      method: 'PUT',
      body: { state: 'archived' },
      reason: 'tjenesten er lagt ned',
    });
    expect(archived.status).toBe(200);

    const response = await putIn('prod', { version: 3 });

    expect(response.status).toBe(409);
    expect((await version()).version).toBe(2);
  });

  it('refuses a change without a reason', async () => {
    const { putIn } = await withTestAhead();

    const response = await putIn('prod', { version: 3 }, { reason: '' });

    expect(response.status).toBe(400);
    expect(await pathOf(response)).toEqual(['change-reason']);
  });

  it('refuses an environment version that is not a positive whole number', async () => {
    const { putIn } = await withTestAhead();

    const response = await putIn('prod', { version: 3, environmentVersion: 0 });

    expect(response.status).toBe(400);
    expect(await pathOf(response)).toEqual(['environmentVersion']);
  });

  it('refuses an edition that is not a positive whole number', async () => {
    const { putIn } = await withTestAhead();

    const response = await putIn('prod', { version: 'tre' });

    expect(response.status).toBe(400);
    expect(await pathOf(response)).toEqual(['version']);
  });
});
