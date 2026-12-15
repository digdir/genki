import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, platformSettings, SettingsRegistry } from '@genai/definitions';
import { envSecrets, InMemoryTaskStore } from '@genai/kernel';
import { createAdmin } from './admin.js';
import { createApp } from './app.js';
import { createPlatform } from './composition.js';
import { digdir, klarsprak } from './testkit.js';

const other = '889640782';

const member = (subject: string, tenant: string, actions: string[]): Principal => ({
  kind: 'employee',
  issuer: 'test',
  subject,
  tenant,
  authorizedFor: [{ org: tenant, actions }],
});

const both = ['use-services', 'manage-services'];

const people: Record<string, Principal> = {
  kari: member('kari', digdir, ['use-services']),
  per: member('per', digdir, ['use-services']),
  lead: member('lead', digdir, ['manage-services']),
  viewer: member('viewer', digdir, []),
  ola: member('ola', other, ['use-services', 'manage-services']),
  operator: { kind: 'operator', issuer: 'test', subject: 'drift' },
  'agency-system': { ...member('fagsystem', digdir, both), kind: 'agency-system' },
  'vendor-system': { ...member('leverandor', digdir, both), kind: 'vendor-system' },
  workload: { ...member('jobb', digdir, both), kind: 'workload' },
  citizen: { ...member('innbygger', digdir, both), kind: 'citizen' },
  delegated: {
    ...member('vikar', digdir, ['use-services', 'manage-services']),
    actor: { kind: 'employee', issuer: 'test', subject: 'sjef', tenant: digdir },
  },
};

const notPeople = ['agency-system', 'vendor-system', 'workload', 'citizen', 'delegated'];

const flow = {
  apiVersion: 'genai/v1',
  kind: 'StepFlow',
  metadata: { tenant: digdir, id: 'godkjent-svar', name: 'Godkjent svar' },
  spec: {
    purpose: 'Venter på godkjenning før svaret går ut',
    steps: [
      {
        id: 'godkjenn',
        block: 'approval@1',
        params: { reason: 'Svaret sendes ut', prompt: 'Godkjenn svaret?' },
      },
      {
        id: 'svar',
        block: 'template@1',
        input: { text: 'Godkjent: {{steps.godkjenn.output.approved}}' },
      },
    ],
  },
};

const boot = async () => {
  const settings = new SettingsRegistry(platformSettings);
  const tasks = new InMemoryTaskStore();
  const platform = await createPlatform({
    tasks,
    catalogs: {
      models: {
        endpoints: {
          fake: {
            families: { openai: '' },
            baseURL: 'http://127.0.0.1:9',
            auth: { kind: 'api-key', secret: 'secret://env/fake-key' },
          },
        },
        models: [
          {
            id: 'fake/gpt',
            endpoint: 'fake',
            deployment: 'gpt',
            residency: 'norway',
            capabilities: ['json-schema'],
          },
        ],
      },
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    settings,
    prices: {},
    secrets: envSecrets({ FAKE_KEY: 'k' }),
    definitions: (p) => new InMemoryDefinitionStore(p),
    policy: { decide: async () => ({ allow: true }) },
    authenticate: async (request) => {
      const principal = people[request.headers.get('authorization')?.slice(7) ?? ''];
      return principal ? { principal } : undefined;
    },
  });
  await platform.directory.add({ orgNumber: other, name: 'Testetaten', status: 'active' }, 'test');
  const flowPublished = await platform.definitions.publish(flow, 'test', 'test', {});
  expect(flowPublished).toMatchObject({ ok: true });
  const service = klarsprak({ id: 'godkjenning' });
  const published = await platform.definitions.publish(
    {
      ...service,
      spec: {
        ...service.spec,
        model: { primary: 'fake/gpt', residency: 'norway' },
        strategy: { id: 'step-flow', version: 1, config: { flow: 'godkjent-svar@1' } },
      },
    },
    'test',
    'test',
    {},
  );
  expect(published).toMatchObject({ ok: true });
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
      admin,
      auth: { authenticate: async () => undefined },
      tenantGate: platform.tenantGate,
    },
  });
  platform.mount(app, admin);
  const capability =
    (await platform.definitions.capabilities()).find((c) => c.service.id === 'godkjenning')
      ?.capability.descriptor.id ?? '';
  const statusOf = async (task: string) => (await tasks.get(task))?.task.status;
  const waiting = async (who: string) => {
    const run = await platform.kernel.invoke(
      people[who] as Principal,
      capability,
      { data: { text: 'Hei' } },
      { entryPoint: 'rest' },
    );
    await run.result.catch(() => undefined);
    const stored = await tasks.get(run.task);
    expect(stored?.task.status).toBe('interrupted');
    return { task: run.task, interrupt: stored?.task.pendingInterrupt?.id ?? '' };
  };
  const assign = async (task: string, subject: string) => {
    const stored = await tasks.get(task);
    if (stored?.task.pendingInterrupt)
      await tasks.put({
        ...stored,
        task: {
          ...stored.task,
          pendingInterrupt: {
            ...stored.task.pendingInterrupt,
            assignee: { kind: 'employee', id: JSON.stringify(['test', subject]), tenant: digdir },
          },
        },
      });
  };
  const expire = async (task: string) => {
    const stored = await tasks.get(task);
    if (stored?.task.pendingInterrupt)
      await tasks.put({
        ...stored,
        task: {
          ...stored.task,
          pendingInterrupt: { ...stored.task.pendingInterrupt, expiresAt: '2020-01-01T00:00:00Z' },
        },
      });
  };
  const ask = async (task: string, responseSchema: Record<string, unknown>) => {
    const stored = await tasks.get(task);
    if (stored?.task.pendingInterrupt)
      await tasks.put({
        ...stored,
        task: {
          ...stored.task,
          pendingInterrupt: { ...stored.task.pendingInterrupt, responseSchema },
        },
      });
  };
  const answer = (
    tenant: string,
    run: { task: string; interrupt: string },
    who: string,
    decision: string,
    reason = 'sjekket svaret',
  ) =>
    app.request(`/tenants/${tenant}/tasks/${run.task}/resume`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${who}`,
        'change-reason': reason,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ decision, interrupt: run.interrupt }),
    });
  const audit = async () =>
    (await admin.audit(digdir)).filter((e) => e.action.startsWith('platform.run.'));
  const result = async (task: string) => {
    await expect.poll(() => statusOf(task)).toBe('completed');
    return JSON.stringify((await tasks.get(task))?.task.result);
  };
  const resolved = async (task: string) => {
    const out: unknown[] = [];
    const events = await platform.kernel.events(
      { kind: 'operator', issuer: 'platform', subject: 'test' },
      task,
      { audience: 'audit' },
    );
    for await (const e of events) if (e.type === 'kernel.interrupt.resolved') out.push(e.data);
    return out;
  };
  const rows = async (who: string, tenant = digdir) =>
    (
      (await (
        await app.request(`/tenants/${tenant}/tasks?status=interrupted`, {
          headers: { authorization: `Bearer ${who}` },
        })
      ).json()) as { data: Record<string, unknown>[] }
    ).data;
  return { waiting, answer, audit, statusOf, result, assign, expire, ask, resolved, rows };
};

describe('answering a run that waits for approval', () => {
  it('lets who started the run approve it, continues the flow and audits the decision with the reason', async () => {
    const { waiting, answer, audit, result } = await boot();
    const run = await waiting('kari');

    const res = await answer(digdir, run, 'kari', 'approve');

    expect(res.status).toBe(200);
    expect(res.headers.get('genai-task')).toBeTruthy();
    expect(await res.json()).toMatchObject({ task: run.task, decision: 'approve' });
    expect(await result(run.task)).toContain('Godkjent: true');
    expect(await audit()).toMatchObject([
      {
        action: 'platform.run.approve',
        outcome: 'applied',
        target: `task:${run.task}`,
        reason: 'sjekket svaret',
      },
    ]);
  });

  it('passes a rejection to the flow and audits it as a rejection', async () => {
    const { waiting, answer, audit, result } = await boot();
    const run = await waiting('kari');

    expect((await answer(digdir, run, 'kari', 'reject')).status).toBe(200);

    expect(await result(run.task)).toContain('Godkjent: false');
    expect(await audit()).toMatchObject([{ action: 'platform.run.reject', outcome: 'applied' }]);
  });

  it('records the person who answered as the responder, not the platform', async () => {
    const { waiting, answer, resolved, statusOf } = await boot();
    const run = await waiting('kari');

    await answer(digdir, run, 'lead', 'approve');
    await expect.poll(() => statusOf(run.task)).toBe('completed');

    expect(await resolved(run.task)).toMatchObject([
      { responder: { kind: 'employee', id: JSON.stringify(['test', 'lead']) } },
    ]);
  });

  it("refuses one with only use-services to answer someone else's run, and leaves it waiting", async () => {
    const { waiting, answer, statusOf, audit } = await boot();
    const run = await waiting('kari');

    expect((await answer(digdir, run, 'per', 'approve')).status).toBe(403);
    expect(await statusOf(run.task)).toBe('interrupted');
    expect(await audit()).toEqual([]);
  });

  it("lets one with manage-services answer someone else's run", async () => {
    const { waiting, answer } = await boot();
    const run = await waiting('kari');

    expect((await answer(digdir, run, 'lead', 'approve')).status).toBe(200);
  });

  it('refuses a member without use-services to answer even a run of their own', async () => {
    const { waiting, answer, statusOf } = await boot();
    const run = await waiting('viewer');

    expect((await answer(digdir, run, 'viewer', 'approve')).status).toBe(403);
    expect(await statusOf(run.task)).toBe('interrupted');
  });

  it("answers 404 for another organisation's run, also through the caller's own tenant", async () => {
    const { waiting, answer, statusOf } = await boot();
    const run = await waiting('kari');

    expect((await answer(digdir, run, 'ola', 'approve')).status).toBe(404);
    expect((await answer(other, run, 'ola', 'approve')).status).toBe(404);
    expect(await statusOf(run.task)).toBe('interrupted');
  });

  it('refuses a platform operator who is not a member of the organisation', async () => {
    const { waiting, answer, statusOf } = await boot();
    const run = await waiting('kari');

    const res = await answer(digdir, run, 'operator', 'approve');
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ type: 'urn:genai:problem:approval-people-only' });
    expect(await statusOf(run.task)).toBe('interrupted');
  });

  it('lets only the named assignee, or who started the run, answer an assigned approval', async () => {
    const { waiting, answer, assign } = await boot();
    const run = await waiting('kari');
    await assign(run.task, 'per');

    const refused = await answer(digdir, run, 'lead', 'approve');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ type: 'urn:genai:problem:approval-assigned' });
    expect((await answer(digdir, run, 'per', 'approve')).status).toBe(200);

    const own = await waiting('kari');
    await assign(own.task, 'per');
    expect((await answer(digdir, own, 'kari', 'approve')).status).toBe(200);
  });

  it('refuses an answer to an expired approval, and leaves the run waiting', async () => {
    const { waiting, answer, expire, statusOf, audit } = await boot();
    const run = await waiting('kari');
    await expire(run.task);

    const res = await answer(digdir, run, 'kari', 'approve');

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ type: 'urn:genai:problem:approval-expired' });
    expect(await statusOf(run.task)).toBe('interrupted');
    expect(await audit()).toEqual([]);
  });

  it('refuses an answer without a change reason or with an unknown decision', async () => {
    const { waiting, answer, statusOf } = await boot();
    const run = await waiting('kari');

    expect((await answer(digdir, run, 'kari', 'approve', 'kort')).status).toBe(400);
    expect((await answer(digdir, run, 'kari', 'maybe')).status).toBe(400);
    expect(await statusOf(run.task)).toBe('interrupted');
  });

  it('refuses an answer to an approval the run is not waiting on', async () => {
    const { waiting, answer } = await boot();
    const run = await waiting('kari');

    const res = await answer(digdir, { ...run, interrupt: 'en-annen' }, 'kari', 'approve');

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ type: 'urn:genai:problem:run-not-waiting' });
  });

  it('answers the same decision again with 200 and no second audit entry, and refuses the opposite one', async () => {
    const { waiting, answer, audit, statusOf } = await boot();
    const run = await waiting('kari');
    await answer(digdir, run, 'kari', 'approve');
    await expect.poll(() => statusOf(run.task)).toBe('completed');

    const again = await answer(digdir, run, 'kari', 'approve');
    const opposite = await answer(digdir, run, 'kari', 'reject');

    expect(again.status).toBe(200);
    expect(opposite.status).toBe(409);
    expect(await opposite.json()).toMatchObject({
      type: 'urn:genai:problem:approval-answered',
    });
    expect(await audit()).toHaveLength(1);
  });

  it('takes one of two answers sent at once', async () => {
    const { waiting, answer, resolved, statusOf } = await boot();
    const run = await waiting('kari');

    const both = await Promise.all([
      answer(digdir, run, 'kari', 'approve'),
      answer(digdir, run, 'kari', 'reject'),
    ]);
    await expect.poll(() => statusOf(run.task)).toBe('completed');

    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await resolved(run.task)).toHaveLength(1);
  });

  it('answers a guardrail human approval, which asks for approved', async () => {
    const { waiting, answer, ask, resolved, statusOf } = await boot();
    const run = await waiting('kari');
    await ask(run.task, {
      type: 'object',
      properties: { approved: { type: 'boolean' }, approver: { type: 'string' } },
      required: ['approved'],
    });

    expect((await answer(digdir, run, 'kari', 'reject')).status).toBe(200);
    await expect.poll(() => statusOf(run.task)).toBe('completed');

    expect(await resolved(run.task)).toMatchObject([{ response: { data: { approved: false } } }]);
  });

  it('names the approval a waiting run needs, and that it can be stopped, on its run row', async () => {
    const { waiting, rows } = await boot();
    const run = await waiting('kari');

    expect(await rows('lead')).toEqual([
      expect.objectContaining({
        id: run.task,
        cancellable: true,
        interrupt: { id: run.interrupt, reason: 'Svaret sendes ut' },
      }),
    ]);
  });

  it.each(notPeople)(
    'refuses %s to approve a run it started itself, and leaves the run waiting',
    async (who) => {
      const { waiting, answer, statusOf, audit } = await boot();
      const run = await waiting(who);

      const res = await answer(digdir, run, who, 'approve');

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ type: 'urn:genai:problem:approval-people-only' });
      expect(await statusOf(run.task)).toBe('interrupted');
      expect(await audit()).toEqual([]);
    },
  );

  it.each(notPeople)("refuses %s to approve a person's run", async (who) => {
    const { waiting, answer, statusOf } = await boot();
    const run = await waiting('kari');

    const res = await answer(digdir, run, who, 'reject');

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ type: 'urn:genai:problem:approval-people-only' });
    expect(await statusOf(run.task)).toBe('interrupted');
  });

  it('refuses an answer to a purpose review, which asks whether the question is within the purpose, and leaves it off the run row', async () => {
    const { waiting, answer, ask, audit, statusOf, rows } = await boot();
    const run = await waiting('kari');
    await ask(run.task, {
      type: 'object',
      properties: { within: { type: 'boolean' }, reviewer: { type: 'string' } },
      required: ['within'],
    });

    const res = await answer(digdir, run, 'kari', 'approve');

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ type: 'urn:genai:problem:not-an-approval' });
    expect(await statusOf(run.task)).toBe('interrupted');
    expect(await audit()).toEqual([]);
    expect((await rows('lead'))[0]).not.toHaveProperty('interrupt');
  });
});
