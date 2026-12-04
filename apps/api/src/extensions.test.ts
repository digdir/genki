import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Event, Principal, Task } from '@genai/contracts';
import {
  InMemoryCandidateStore,
  InMemoryEvalRunStore,
  InMemoryFeedbackStore,
  InMemoryTestSetStore,
  parseTestSet,
  type FeedbackRecord,
  type TestCaseCandidate,
} from '@genai/eval';
import { KernelError, type Kernel } from '@genai/kernel';
import { InMemoryConnections } from '@genai/providers-mcp-client';
import type { Admin } from './admin.js';
import { contentReasonRequiredType } from './content-reason.js';
import { hidingInternalServicesFrom } from './internal-services.js';
import {
  adminExtensions,
  InMemoryTenantSecrets,
  mountExtensions,
  TenantDirectory,
  TenantSecretVault,
  type ToolAdminDeps,
} from './extensions.js';
import { digdir, other } from './testkit.js';

const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  per: { kind: 'employee', issuer: 'test', subject: 'per', tenant: digdir },
  erik: {
    kind: 'employee',
    issuer: 'test',
    subject: 'erik',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['use-services'] }],
  },
  drift: { kind: 'operator', issuer: 'test', subject: 'drift' },
  nokkel: { kind: 'agency-system', issuer: 'legacy-key', subject: 'key-1', tenant: digdir },
};

const testSet = (id: string) =>
  parseTestSet({
    apiVersion: 'genai/v1',
    kind: 'TestSet',
    metadata: { tenant: digdir, id, name: id, version: 1 },
    spec: {
      service: 'svar',
      cases: [
        { id: 'c1', split: 'validation', input: 'Hei', expected: { referenceAnswer: 'Hei' } },
      ],
    },
  });

const tracked = [
  { task: 'a', tenant: digdir, status: 'running', at: '2026-10-12T10:00:00Z' },
  { task: 'b', tenant: digdir, status: 'failed', at: '2026-10-12T09:00:00Z' },
  { task: 'c', tenant: other, status: 'queued', at: '2026-10-12T11:00:00Z' },
];

const boot = async (
  options: { quotaExhausted?: boolean; contentReason?: string; kept?: string[] } = {},
) => {
  const testSets = new InMemoryTestSetStore();
  await testSets.put(testSet('svar-sporsmal'));
  await testSets.put(testSet('annet-sett'));
  const candidates = new InMemoryCandidateStore();
  const feedback = new InMemoryFeedbackStore();
  const app = new Hono();
  const vault = new TenantSecretVault();
  const adminTasks: { action: string; target: string; stored: number }[] = [];
  const contentReads: { tenant: string; reason: string }[] = [];
  const kernel = {
    task: async (principal: Principal, id: string) => {
      if (principal.subject !== 'kari' && principal.kind !== 'operator')
        throw new KernelError('not_found', `task ${id} not found`);
      return {
        id,
        tenant: digdir,
        principal: { kind: 'employee', id: JSON.stringify(['test', 'kari']) },
        service: { capability: { id: `${digdir}/svar/default` } },
      };
    },
    annotate: async () => undefined,
    invoke: async () => {
      if (options.quotaExhausted)
        throw new KernelError('quota_exhausted', 'the monthly token quota is used up');
      throw new KernelError('misconfigured', 'no eval runs in this test');
    },
  } as unknown as Kernel;
  mountExtensions(app, {
    admin: {
      contentReason: () => (options.contentReason ? { reason: options.contentReason } : undefined),
      recordContentRead: async (_operator: Principal, tenant: string, reason: string) => {
        contentReads.push({ tenant, reason });
      },
      within: async (
        _principal: Principal,
        action: string,
        _data: unknown,
        work: () => Promise<{ value: unknown; target: string }>,
      ) => {
        const done = await work();
        adminTasks.push({
          action,
          target: done.target,
          stored: (await candidates.list(digdir)).length,
        });
        return { value: done.value, task: `oppgave-${adminTasks.length}` };
      },
      performThen: async (
        _principal: Principal,
        _action: string,
        _data: unknown,
        then: () => Promise<void>,
      ) => {
        await then();
        return { ok: true, value: {}, task: 'oppgave-1' };
      },
      perform: async () => ({
        ok: false,
        task: 'oppgave-1',
        errors: [{ path: 'principal', message: 'mangler rett' }],
        problem: {
          type: 'about:blank',
          title: 'Du trenger rettigheten «Legge til i katalogen»',
          status: 403,
          errors: [{ path: 'right', message: 'register-building-blocks' }],
        },
      }),
    } as unknown as Admin,
    authenticate: async (request) =>
      people[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''],
    vault,
    connections: new InMemoryConnections(),
    directory: new TenantDirectory(),
    tasks: async () => tracked.filter((t) => t.status === 'queued' || t.status === 'running'),
    allTasks: async () => tracked,
    catalogSkips: [],
    hiddenService: async (_tenant, id) => id === 'intern',
    // The runs that read a person's own kept document, hidden from this viewer (ADR 0077).
    hiddenKept: async (_viewer, runs) =>
      new Set(runs.map((r) => r.id).filter((id) => options.kept?.includes(id))),
    eval: {
      kernel,
      evalCapability: 'platform/eval',
      testSets,
      runs: new InMemoryEvalRunStore(),
      feedback,
      candidates,
      runOf: async (id: string) =>
        ({
          id,
          tenant: id.startsWith('o') ? other : digdir,
          principal: { kind: 'employee', id: JSON.stringify(['test', 'kari']) },
          service: { capability: { id: `${digdir}/svar/default` } },
        }) as Task,
      runEvents: async function* (id: string) {
        yield {
          seq: 1,
          ts: '2026-10-07T08:00:00.000Z',
          task: id,
          type: 'kernel.task.input',
          audience: 'audit',
          data: {
            input: {
              parts: [
                {
                  mime: 'text/plain',
                  body: { kind: 'text', text: `Spørsmål fra Kari Nordmann ${id}` },
                },
              ],
            },
          },
        } as Event;
      },
    },
  });
  const call = async (
    path: string,
    body: unknown,
    who = 'kari',
    headers: Record<string, string> = {},
  ) => {
    const res = await app.request(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return {
      status: res.status,
      headers: res.headers,
      body: (await res.json()) as Record<string, unknown>,
    };
  };
  const read = async (path: string, who = 'kari', headers: Record<string, string> = {}) => {
    const res = await app.request(path, {
      headers: { authorization: `Bearer ${who}`, ...headers },
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const propose = (body: Record<string, unknown>, who = 'kari', headers = {}) =>
    call(
      `/tenants/${digdir}/testcase-candidates`,
      { task: 't1', question: 'Hei', ...body },
      who,
      headers,
    );
  return {
    app,
    vault,
    testSets,
    candidates,
    feedback,
    call,
    read,
    propose,
    adminTasks,
    contentReads,
  };
};

describe('the tenant directory', () => {
  it('registers the platform tenant once and keeps an entry an operator already made', async () => {
    const directory = new TenantDirectory();

    expect(
      await directory.ensure(
        { orgNumber: '213192752', name: '213192752', status: 'active' },
        'platform:seed',
      ),
    ).toBe(true);
    await directory.add(
      { orgNumber: '213192752', name: 'Snill skjør ape', status: 'paused' },
      'employee:test:ola',
    );
    expect(
      await directory.ensure(
        { orgNumber: '213192752', name: '213192752', status: 'active' },
        'platform:seed',
      ),
    ).toBe(false);

    expect(await directory.list()).toEqual([
      { orgNumber: '213192752', name: 'Snill skjør ape', status: 'paused' },
    ]);
  });
});

describe('test-case candidates', () => {
  it('a candidate proposed by the assistant keeps its origin', async () => {
    const { candidates, propose } = await boot();

    const saved = await propose({ testSet: 'svar-sporsmal', origin: 'assistant' });
    const unknown = await propose({ testSet: 'svar-sporsmal', origin: 'noe-annet' });

    expect(saved.status).toBe(201);
    expect(await candidates.get(saved.body.id as string)).toMatchObject({
      origin: 'assistant',
      targetTestSet: 'svar-sporsmal',
    });
    expect(unknown.body).not.toHaveProperty('origin');
  });

  it('proposing and reviewing a test-case candidate are admin tasks that carry the write', async () => {
    const { adminTasks, call, propose } = await boot();

    const proposed = await propose({ testSet: 'svar-sporsmal' });
    await call(
      `/testcase-candidates/${String(proposed.body.id)}/review`,
      { decision: 'accept' },
      'per',
    );

    expect(adminTasks.map((t) => [t.action, t.target])).toEqual([
      ['platform.testcase.propose', `testcase-candidate:${String(proposed.body.id)}`],
      ['platform.testcase.review', `testcase-candidate:${String(proposed.body.id)}`],
    ]);
    expect(adminTasks[0]?.stored).toBe(1);
  });

  it('a candidate for a test set that does not exist is refused when it is proposed', async () => {
    const { propose } = await boot();

    const refused = await propose({ testSet: 'finnes-ikke', origin: 'assistant' });
    const named = await propose({ targetTestSet: 'finnes-ikke' });

    expect(refused.status).toBe(400);
    expect(refused.body.errors).toEqual([
      {
        path: 'testSet',
        message:
          'Testsettet «finnes-ikke» finnes ikke. Opprett testsettet før du foreslår testtilfeller til det.',
      },
    ]);
    expect(named.status).toBe(400);
  });

  it('reviewing a candidate without a test set uses the one chosen when it was proposed', async () => {
    const { testSets, call, propose } = await boot();
    const proposed = await propose({ targetTestSet: 'svar-sporsmal', origin: 'playground' });

    const reviewed = await call(
      `/testcase-candidates/${String(proposed.body.id)}/review`,
      { decision: 'accept' },
      'per',
    );

    expect(reviewed.status).toBe(200);
    expect((reviewed.body as unknown as TestCaseCandidate).testSet).toMatchObject({
      id: 'svar-sporsmal',
      version: 2,
    });
    expect((await testSets.get(digdir, 'svar-sporsmal'))?.spec.cases).toHaveLength(2);
  });

  it('a test set named at review wins over the one chosen when it was proposed', async () => {
    const { testSets, call, propose } = await boot();
    const proposed = await propose({ testSet: 'svar-sporsmal' });

    const reviewed = await call(
      `/testcase-candidates/${String(proposed.body.id)}/review`,
      { decision: 'accept', testSet: 'annet-sett' },
      'per',
    );

    expect(reviewed.status).toBe(200);
    expect((await testSets.get(digdir, 'annet-sett'))?.spec.cases).toHaveLength(2);
    expect((await testSets.get(digdir, 'svar-sporsmal'))?.spec.cases).toHaveLength(1);
  });
});

describe('tenant secrets', () => {
  it('the in-memory store lists the names of one tenant only', async () => {
    const store = new InMemoryTenantSecrets();
    await store.set(digdir, 'lovdata-token', 'hemmelig');
    await store.set(digdir, 'api-key', 'hemmelig');
    await store.set(other, 'annen', 'hemmelig');

    expect(await store.list(digdir)).toEqual(['api-key', 'lovdata-token']);
    expect(await new TenantSecretVault(store).names(other)).toEqual(['annen']);
  });
});

describe('tenant access', () => {
  it('a member without manage-services cannot propose test-case candidates', async () => {
    const { propose } = await boot();

    const refused = await propose({ testSet: 'svar-sporsmal' }, 'erik');

    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ errors: [{ path: 'right', message: 'manage-services' }] });
  });

  it('a refused admin action answers with the named right, not a bare Forbidden', async () => {
    const { call } = await boot();

    const refused = await call(`/tenants/${digdir}/tool-connections`, { id: 'arkiv' }, 'kari', {
      'change-reason': 'Nytt verktøy',
    });

    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      title: 'Du trenger rettigheten «Legge til i katalogen»',
      errors: [{ path: 'right', message: 'register-building-blocks' }],
    });
  });

  it("lets an operator read an agency's eval data and change it on the agency's behalf directly", async () => {
    const { propose, read, call } = await boot({ contentReason: 'Saken om feil svar i KA-12' });
    const proposed = await propose({ testSet: 'svar-sporsmal' });

    expect((await read(`/tenants/${digdir}/test-sets`, 'drift')).status).toBe(200);
    expect((await read(`/tenants/${digdir}/feedback`, 'drift')).status).toBe(200);
    expect((await read(`/tenants/${digdir}/tool-connections`, 'drift')).status).toBe(200);
    expect((await propose({}, 'drift')).status).toBe(201);
    expect(
      (
        await call(
          `/testcase-candidates/${String(proposed.body.id)}/review`,
          { decision: 'reject' },
          'drift',
        )
      ).status,
    ).toBe(200);
  });

  it("refuses an operator's review of a test-case candidate until a reason is given for that organisation today", async () => {
    const { propose, call } = await boot();
    const proposed = await propose({ testSet: 'svar-sporsmal' });

    const refused = await call(
      `/testcase-candidates/${String(proposed.body.id)}/review`,
      { decision: 'reject' },
      'drift',
    );

    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ type: contentReasonRequiredType, tenant: digdir });
  });

  it("records the operator's reason as a content read once a test-case candidate is reviewed", async () => {
    const { propose, call, contentReads } = await boot({
      contentReason: 'Saken om feil svar i KA-12',
    });
    const proposed = await propose({ testSet: 'svar-sporsmal' });

    await call(
      `/testcase-candidates/${String(proposed.body.id)}/review`,
      { decision: 'reject' },
      'drift',
    );

    expect(contentReads).toEqual([{ tenant: digdir, reason: 'Saken om feil svar i KA-12' }]);
  });

  it("lets an operator set an agency's secret directly", async () => {
    const { app, vault } = await boot();

    const res = await app.request(`/tenants/${digdir}/secrets/lovdata`, {
      method: 'PUT',
      headers: {
        authorization: 'Bearer drift',
        'content-type': 'application/json',
        'change-reason': 'Ny nøkkel til Lovdata',
      },
      body: JSON.stringify({ value: 'hemmelig', allowedHosts: ['api.lovdata.no'] }),
    });

    expect(res.status).toBe(200);
    expect(await vault.names(digdir)).toEqual(['lovdata']);
  });
});

describe('feedback privacy', () => {
  const given = (i: number, rating: 'up' | 'down', comment = `kommentar ${i}`): FeedbackRecord => ({
    task: `t${i}`,
    rating,
    comment,
    by: { kind: 'employee', id: `test:ansatt-${i}` },
    at: `2026-10-07T08:1${i}:00.000Z`,
    tenant: digdir,
    capability: `${digdir}/svar/default`,
  });

  it('redacts the comment when feedback is given and never lists who gave it', async () => {
    const { call, read, feedback } = await boot();

    const saved = await call('/tasks/t1/feedback', {
      rating: 'down',
      comment: 'Ring Ola på 912 34 567, svaret var feil',
    });
    const [stored] = await feedback.list(digdir);
    const listed = await read(`/tenants/${digdir}/feedback?service=svar`);

    expect(saved.status).toBe(201);
    expect(stored?.comment).toBe('[name] på [phone], svaret var feil');
    expect(JSON.stringify(listed.body)).not.toContain('kari');
    expect(listed.body).toEqual({
      data: [
        {
          rating: 'down',
          at: stored?.at.slice(0, 10),
          question: 'Spørsmål fra [name] t1',
          comment: stored?.comment,
        },
      ],
    });
  });

  it('the feedback list never gives a way back to the run or the person', async () => {
    const { read, feedback } = await boot();
    await feedback.save(given(1, 'down', 'Feil svar'));
    await feedback.save(given(2, 'up'));

    const body = (await read(`/tenants/${digdir}/feedback?service=svar`)).body as {
      data: Record<string, unknown>[];
    };
    const text = JSON.stringify(body);

    expect(body.data.flatMap((f) => Object.keys(f))).not.toContain('task');
    expect(body.data.flatMap((f) => Object.keys(f))).not.toContain('by');
    expect(text).not.toMatch(/"t[12]"/);
    expect(text).not.toContain('ansatt');
    expect(body.data.map((f) => f.question).sort()).toEqual([
      'Spørsmål fra [name] t1',
      'Spørsmål fra [name] t2',
    ]);
  });

  it('lists feedback with the day only, never the time, so it cannot be matched to a run', async () => {
    const { read, feedback } = await boot();
    await feedback.save({ ...given(1, 'up'), at: '2026-10-07T23:59:00.000Z' });
    await feedback.save({ ...given(2, 'down'), at: '2026-10-07T00:01:00.000Z' });
    await feedback.save({ ...given(3, 'up', 'b'), at: '2026-10-08T12:00:00.000Z' });
    await feedback.save({ ...given(4, 'up', 'a'), at: '2026-10-08T03:00:00.000Z' });

    const listed = (
      (await read(`/tenants/${digdir}/feedback?service=svar`)).body as {
        data: { at: string; rating: string; comment?: string }[];
      }
    ).data;

    expect(listed.map((f) => [f.at, f.rating, f.comment])).toEqual([
      ['2026-10-08', 'up', 'a'],
      ['2026-10-08', 'up', 'b'],
      ['2026-10-07', 'down', 'kommentar 2'],
      ['2026-10-07', 'up', 'kommentar 1'],
    ]);
    expect(JSON.stringify(listed)).not.toMatch(/T\d{2}:\d{2}/);
  });

  it('lists every feedback whatever the count, with names removed from comments written before removal existed', async () => {
    const { read, feedback } = await boot();
    await feedback.save(given(1, 'down', 'Per Hansen fikk feil svar'));
    await feedback.save(given(2, 'down'));

    const listed = (
      (await read(`/tenants/${digdir}/feedback?service=svar`)).body as {
        data: { rating: string; comment?: string; by?: unknown }[];
      }
    ).data;

    expect(listed.map((f) => f.comment).sort()).toEqual(['[name] fikk feil svar', 'kommentar 2']);
    expect(JSON.stringify(listed)).not.toContain('Per Hansen');
    expect(listed.some((f) => 'by' in f)).toBe(false);
  });

  it('a manager of the service sees the question on feedback for runs someone else made', async () => {
    const { read, feedback } = await boot();
    await feedback.save(given(1, 'down'));

    const asManager = (await read(`/tenants/${digdir}/feedback?service=svar`, 'per')).body as {
      data: { question?: string }[];
    };

    expect(asManager.data.map((f) => f.question)).toEqual(['Spørsmål fra [name] t1']);
  });

  it('refuses a member who holds only use-services to read the feedback', async () => {
    const { read, feedback } = await boot();
    await feedback.save(given(1, 'down'));

    expect((await read(`/tenants/${digdir}/feedback?service=svar`, 'erik')).status).toBe(403);
  });

  it("never shows a kept turn's question in the feedback list while kept turns are hidden", async () => {
    const { read, feedback } = await boot({ kept: ['t1'] });
    await feedback.save(given(1, 'down'));
    await feedback.save(given(2, 'up'));

    const listed = (await read(`/tenants/${digdir}/feedback?service=svar`, 'per')).body as {
      data: { question?: string; rating: string }[];
    };

    expect(listed.data.map((f) => [f.rating, f.question]).sort()).toEqual([
      ['down', undefined],
      ['up', 'Spørsmål fra [name] t2'],
    ]);
    expect(JSON.stringify(listed)).not.toContain('t1');
  });

  it('a manager still sees old feedback without a capability when internal services are hidden', async () => {
    const { app, feedback } = await boot();
    const old = given(1, 'down');
    delete old.capability;
    await feedback.save(old);
    await feedback.save({ ...old, task: 'o2' });
    const listed = async (path: string) => {
      const res = await hidingInternalServicesFrom(
        people.per,
        () => app.request(path, { headers: { authorization: 'Bearer per' } }),
        'portal',
      );
      return ((await res.json()) as { data: { question?: string }[] }).data;
    };

    expect((await listed(`/tenants/${digdir}/feedback`)).map((f) => f.question)).toEqual([
      'Spørsmål fra [name] t1',
    ]);
    expect(
      (await listed(`/tenants/${digdir}/feedback?service=svar`)).map((f) => f.question),
    ).toEqual(['Spørsmål fra [name] t1']);
  });

  it('a manager of another organisation never sees the question', async () => {
    const { read, feedback } = await boot();
    await feedback.save(given(1, 'down'));
    await feedback.save({ ...given(2, 'up'), task: 'o2', tenant: digdir });
    await feedback.save({ ...given(3, 'up'), task: 't3', tenant: other });

    const elsewhere = await read(`/tenants/${digdir}/feedback`, 'ola');
    const own = (await read(`/tenants/${other}/feedback`, 'ola')).body as {
      data: { question?: string }[];
    };
    const here = (await read(`/tenants/${digdir}/feedback`, 'per')).body as {
      data: { question?: string }[];
    };

    expect(elsewhere.status).toBe(404);
    expect(own.data.map((f) => f.question)).toEqual([undefined]);
    expect(here.data.map((f) => f.question).sort()).toEqual(['Spørsmål fra [name] t1', undefined]);
  });

  it("refuses an operator's feedback on an organisation's run until a reason is given for it today", async () => {
    const refused = await (await boot()).call('/tasks/t1/feedback', { rating: 'up' }, 'drift');
    const given = await (
      await boot({ contentReason: 'Saken om feil svar i KA-12' })
    ).call('/api/feedback', { task: 't1', rating: 'up' }, 'drift');

    expect(refused.status).toBe(404);
    expect(given.status).toBe(201);
  });

  it('tells an API key why it cannot give feedback on a run instead of answering not found', async () => {
    const { call } = await boot();

    const refused = await call('/api/feedback', { task: 't1', rating: 'up' }, 'nokkel');
    const stranger = await call('/tasks/t1/feedback', { rating: 'up' }, 'per');

    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ title: 'Feedback is not available for this run' });
    expect(stranger.status).toBe(404);
  });
});

describe('test-case candidates for review', () => {
  const ola: Principal = { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other };
  people.ola = ola;

  it('keeps the reasons chosen with feedback, redacted', async () => {
    const { call, feedback } = await boot();

    await call('/tasks/t1/feedback', {
      rating: 'down',
      reasons: ['Feil svar', 'Ring 912 34 567', 3],
    });

    expect((await feedback.list(digdir))[0]?.reasons).toEqual(['Feil svar', 'Ring [phone]']);
  });

  it('saves a candidate from feedback without a task and lists it without person ids', async () => {
    const { call, read } = await boot();

    const saved = await call(`/tenants/${digdir}/testcase-candidates`, {
      service: 'svar',
      input: 'Kan Ola på 912 34 567 få svar?',
      expected: 'Ja',
      testSet: 'svar-sporsmal',
      origin: 'feedback',
    });
    const listed = await read(`/tenants/${digdir}/testcase-candidates?service=svar`);
    const elsewhere = await read(`/tenants/${digdir}/testcase-candidates?service=annen`);

    expect(saved.status).toBe(201);
    expect(listed.body).toEqual({
      data: [
        {
          id: saved.body.id,
          input: 'Kan Ola på [phone] få svar?',
          expected: 'Ja',
          origin: 'feedback',
          status: 'new',
          createdAt: expect.any(String),
          service: 'svar',
          testSet: 'svar-sporsmal',
        },
      ],
    });
    expect(JSON.stringify([saved.body, listed.body])).not.toMatch(/kari|proposedBy/);
    expect(elsewhere.body).toEqual({ data: [] });
  });

  it('the person who proposed a case can accept it, which adds it with its type to the test set', async () => {
    const { call, testSets } = await boot();
    const saved = await call(`/tenants/${digdir}/testcase-candidates`, {
      service: 'svar',
      input: 'Hva koster det?',
      testSet: 'svar-sporsmal',
      origin: 'playground',
    });

    const reviewed = await call(
      `/tenants/${digdir}/testcase-candidates/${String(saved.body.id)}/review`,
      { decision: 'accept', expected: 'gratis', type: 'exact' },
    );

    expect(reviewed.status).toBe(200);
    expect(reviewed.body).toMatchObject({
      status: 'accepted',
      case: { id: saved.body.id, input: 'Hva koster det?', expected: 'gratis', type: 'exact' },
    });
    expect(JSON.stringify(reviewed.body)).not.toMatch(/kari|per|reviewedBy/);
    expect((await testSets.get(digdir, 'svar-sporsmal'))?.spec.cases).toHaveLength(2);
  });

  it('another tenant cannot list or review the candidates', async () => {
    const { call, read } = await boot();
    const saved = await call(`/tenants/${digdir}/testcase-candidates`, {
      service: 'svar',
      input: 'Hei',
      testSet: 'svar-sporsmal',
    });

    expect((await read(`/tenants/${digdir}/testcase-candidates`, 'ola')).status).toBe(404);
    expect(
      (
        await call(
          `/tenants/${other}/testcase-candidates/${String(saved.body.id)}/review`,
          { decision: 'reject' },
          'ola',
        )
      ).status,
    ).toBe(404);
  });

  it('lets an operator with a content reason read and review candidates', async () => {
    const { call, read } = await boot({ contentReason: 'Saken om feil svar i KA-12' });
    const saved = await call(`/tenants/${digdir}/testcase-candidates`, {
      service: 'svar',
      input: 'Hei',
      testSet: 'svar-sporsmal',
    });

    expect((await read(`/tenants/${digdir}/testcase-candidates`, 'drift')).status).toBe(200);
    expect(
      (
        await call(
          `/tenants/${digdir}/testcase-candidates/${String(saved.body.id)}/review`,
          { decision: 'reject' },
          'drift',
        )
      ).status,
    ).toBe(200);
  });
});

describe('eval runs and the monthly token quota', () => {
  it('answers an eval run the kernel refuses at the monthly token quota with 429 and Retry-After', async () => {
    const { call } = await boot({ quotaExhausted: true });

    const res = await call(`/tenants/${digdir}/eval-runs`, {
      capability: `${digdir}/svar/default`,
      testSet: { id: 'svar-sporsmal', version: 1 },
      evaluators: ['exact'],
      provenance: { commit: 'abc', data: 'v1' },
    });

    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(res.body).toMatchObject({ type: 'urn:genai:problem:quota-exhausted', status: 429 });
  });
});

describe('lists and statuses', () => {
  it('answers test sets, eval runs and feedback as an object holding data', async () => {
    const { read } = await boot();

    for (const list of ['test-sets', 'eval-runs', 'feedback'])
      expect((await read(`/tenants/${digdir}/${list}`)).body).toEqual({
        data: expect.any(Array),
      });
  });

  it('filters operator tasks on any task status and refuses an unknown status with 400', async () => {
    const { read } = await boot();
    const ids = async (query: string) =>
      (
        (await read(`/operator/tasks${query}`, 'drift')).body as { data: { task: string }[] }
      ).data.map((t) => t.task);

    expect(await ids('')).toEqual(['a', 'c']);
    expect(await ids('?status=running')).toEqual(['a', 'c']);
    expect(await ids('?status=failed')).toEqual(['b']);
    expect(await ids('?status=completed')).toEqual([]);
    expect((await read('/operator/tasks?status=ferdig', 'drift')).status).toBe(400);
  });

  it('refuses to start an eval run without capability, test set, evaluators and provenance with 400', async () => {
    const { call } = await boot();

    const res = await call(`/tenants/${digdir}/eval-runs`, {}, 'kari');

    expect(res.status).toBe(400);
    expect((res.body.errors as { path: string }[]).map((e) => e.path)).toEqual([
      'capability',
      'testSet',
      'evaluators',
      'provenance',
    ]);
  });
});

describe('adding an organisation', () => {
  it('renames an organisation that is added again, and keeps its status', async () => {
    const directory = new TenantDirectory();
    await directory.add({ orgNumber: '312521172', name: '312521172', status: 'active' }, 'seed');
    const operator: Principal = { kind: 'operator', issuer: 'test', subject: 'drift' };
    const create = adminExtensions({ tools: {} as ToolAdminDeps, directory })[
      'platform.tenant.create'
    ];

    const outcome = await create?.(
      { tenant: '312521172', orgNumber: '312521172', name: 'Testetaten', reason: 'Navnet manglet' },
      operator,
    );

    expect(outcome).toMatchObject({ ok: true });
    expect(await directory.list()).toEqual([
      { orgNumber: '312521172', name: 'Testetaten', status: 'active' },
    ]);
  });
});

describe('deleting a platform secret without its uses', () => {
  it('a platform secret is not deleted when its uses cannot be checked', async () => {
    const { app, vault, adminTasks } = await boot();
    await vault.set('platform', 'nimbrel-api-key', 'verdi-som-aldri-skal-vises');

    const refused = await app.request('/operator/secrets/nimbrel-api-key', {
      method: 'DELETE',
      headers: { authorization: 'Bearer drift', 'change-reason': 'Rydder bort en ubrukt nøkkel' },
    });

    expect(refused.status).toBe(503);
    expect(await vault.names('platform')).toEqual(['nimbrel-api-key']);
    expect(adminTasks).toEqual([]);
  });
});
