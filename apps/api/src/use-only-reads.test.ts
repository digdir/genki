import type { Principal } from '@genai/contracts';
import type { PolicyDecisionPoint } from '@genai/kernel';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { bootPlatform, digdir, fakeModels, readJson } from './testkit.js';

const resource = 'urn:altinn:resource:digdir-genai-platform';

const person = (subject: string, actions: string[]): Principal => ({
  kind: 'employee',
  issuer: 'test',
  subject,
  name: subject,
  tenant: digdir,
  authorizedFor: [{ org: digdir, resource, actions }],
});

const people = {
  user: person('Ingrid Bruker', ['use-services']),
  none: person('Nils Ingen', []),
  usage: person('Una Forbruk', ['use-services', 'view-usage']),
  manager: person('Per Forvalter', ['use-services', 'manage-services']),
};

const answer = {
  status: 200,
  json: {
    id: 'c',
    object: 'chat.completion',
    created: 0,
    model: 'gpt',
    choices: [
      { index: 0, message: { role: 'assistant', content: 'Svar.' }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  },
};

const allowed: PolicyDecisionPoint = { decide: async () => ({ allow: true }) };

const models: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(models.splice(0).map((m) => m.close()));
});

const boot = async () => {
  const model = await fakeHttp(() => answer);
  models.push(model);
  const booted = await bootPlatform({
    models: {
      ...fakeModels,
      endpoints: { fake: { ...fakeModels.endpoints.fake, baseURL: `${model.url}/v1` } },
    },
    people,
    services: ['rapport'],
    policy: () => allowed,
  });
  const { send } = booted;
  const runAs = async (as: string) => {
    const ran = await send('/v1/chat/completions', as, {
      body: { model: 'rapport__default', messages: [{ role: 'user', content: 'Hei' }] },
    });
    expect(ran.status).toBe(200);
    const mine = await readJson<{ data: { id: string }[] }>(
      await send(`/tenants/${digdir}/tasks/mine`, as),
    );
    return mine.data[0]?.id ?? '';
  };
  return { ...booted, runAs };
};

const tenant = `/tenants/${digdir}`;

describe('what a member who holds only use-services may read in the portal routes', () => {
  it('refuses a member who holds only use-services to read a service definition', async () => {
    const { send } = await boot();

    const latest = await send(`${tenant}/definitions/services/rapport`, 'user');
    const version = await send(`${tenant}/definitions/services/rapport/versions/1`, 'user');
    const draft = await send(`${tenant}/services/rapport/draft`, 'user');

    expect([latest.status, version.status, draft.status]).toEqual([403, 403, 403]);
    expect(await latest.json()).toMatchObject({
      status: 403,
      errors: [{ path: 'right', message: 'manage-services' }],
    });
  });

  it('refuses a member with no right to read a service definition', async () => {
    const { send } = await boot();

    expect((await send(`${tenant}/definitions/services/rapport`, 'none')).status).toBe(403);
  });

  it('lets a member who manages services read a service definition', async () => {
    const { send } = await boot();

    const latest = await send(`${tenant}/definitions/services/rapport`, 'manager');
    const version = await send(`${tenant}/definitions/services/rapport/versions/1`, 'manager');

    expect([latest.status, version.status]).toEqual([200, 200]);
  });

  it('answers 404, not 403, for a service definition in an organisation the caller cannot reach', async () => {
    const { send } = await boot();

    expect((await send('/tenants/889640782/definitions/services/rapport', 'manager')).status).toBe(
      404,
    );
  });

  it('refuses a member who holds only use-services to read the run log', async () => {
    const { send, runAs } = await boot();
    const theirs = await runAs('manager');

    const list = await send(`${tenant}/tasks`, 'user');
    const detail = await send(`${tenant}/tasks/${theirs}`, 'user');
    const timeline = await send(`${tenant}/tasks/${theirs}/timeline`, 'user');
    const failures = await send(`${tenant}/service-failures`, 'user');

    expect([list.status, detail.status, timeline.status, failures.status]).toEqual([
      403, 403, 403, 403,
    ]);
  });

  it('leaves the recent runs out of the overview for a member who holds only use-services', async () => {
    const { send, runAs } = await boot();
    await runAs('manager');

    const overview = await readJson<{ recentTasks: unknown[] }>(
      await send(`${tenant}/overview`, 'user'),
    );
    const managed = await readJson<{ recentTasks: unknown[] }>(
      await send(`${tenant}/overview`, 'manager'),
    );

    expect(overview.recentTasks).toEqual([]);
    expect(managed.recentTasks).toHaveLength(1);
  });

  it('still shows a member who holds only use-services their own runs', async () => {
    const { send, runAs } = await boot();
    const own = await runAs('user');
    await runAs('manager');

    const mine = await readJson<{ data: { id: string }[] }>(
      await send(`${tenant}/tasks?actor=me`, 'user'),
    );
    const detail = await send(`${tenant}/tasks/${own}`, 'user');
    const timeline = await send(`${tenant}/tasks/${own}/timeline`, 'user');

    expect(mine.data.map((t) => t.id)).toEqual([own]);
    expect([detail.status, timeline.status]).toEqual([200, 200]);
  });

  it('lets a member who manages services or views usage read the run log', async () => {
    const { send, runAs } = await boot();
    const theirs = await runAs('user');

    for (const who of ['manager', 'usage']) {
      const list = await readJson<{ data: { id: string }[] }>(await send(`${tenant}/tasks`, who));
      const detail = await send(`${tenant}/tasks/${theirs}`, who);
      const failures = await send(`${tenant}/service-failures`, who);
      expect(
        list.data.map((t) => t.id),
        who,
      ).toEqual([theirs]);
      expect([detail.status, failures.status], who).toEqual([200, 200]);
    }
  });

  it("refuses a member who holds only use-services to read the feedback on a service's answers", async () => {
    const { send } = await boot();

    expect((await send(`${tenant}/feedback`, 'user')).status).toBe(403);
    expect((await send(`${tenant}/feedback`, 'manager')).status).toBe(200);
  });

  it("refuses a member who holds only use-services to read a service's batch runs", async () => {
    const { send } = await boot();

    const list = await send(`${tenant}/services/rapport/batch-runs`, 'user');
    const detail = await send(`${tenant}/services/rapport/batch-runs/finnes-ikke`, 'user');

    expect([list.status, detail.status]).toEqual([403, 403]);
    expect((await send(`${tenant}/services/rapport/batch-runs`, 'manager')).status).toBe(200);
  });
});

describe('the quality area and dataset files for a member who holds only use-services', () => {
  it("refuses a member who holds only use-services to read a service's improvements, test sets and evaluation runs", async () => {
    const { send } = await boot();

    for (const path of [
      `${tenant}/services/rapport/improvements`,
      `${tenant}/services/rapport/test-sets`,
      `${tenant}/test-sets/x/cases`,
      `${tenant}/services/rapport/eval-runs`,
      `${tenant}/services/rapport/eval-runs/sending`,
      `${tenant}/services/rapport/eval-runs/compare`,
      `${tenant}/eval-runs/x`,
      `${tenant}/test-sets`,
      `${tenant}/test-sets/x`,
      `${tenant}/eval-runs`,
    ])
      expect([path, (await send(path, 'user')).status]).toEqual([path, 403]);
  });

  it("lets a member who manages services read a service's improvements and test sets", async () => {
    const { send } = await boot();

    expect((await send(`${tenant}/services/rapport/improvements`, 'manager')).status).toBe(200);
    expect((await send(`${tenant}/services/rapport/test-sets`, 'manager')).status).toBe(200);
  });
});
