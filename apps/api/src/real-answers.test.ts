import type { Event, Principal, Task } from '@genai/contracts';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { DefinitionStore } from '@genai/definitions';
import { tenantAccess } from './access.js';
import { hidingInternalServices, internalServiceViewer } from './internal-services.js';
import type { MountDeps } from './platform-modules.js';
import { createRealAnswersModule } from './real-answers.js';
import { bootPlatform, digdir, other } from './testkit.js';

const now = () => new Date('2026-11-20T12:00:00Z');
const fnr = '15838510075';

const people: Record<string, Principal> = {
  kari: {
    kind: 'employee',
    issuer: 'test',
    subject: 'kari',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['use-services', 'manage-services'] }],
  },
  ola: {
    kind: 'employee',
    issuer: 'test',
    subject: 'ola',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['use-services'] }],
  },
  per: {
    kind: 'employee',
    issuer: 'test',
    subject: 'per',
    tenant: other,
    authorizedFor: [{ org: other, actions: ['use-services', 'manage-services'] }],
  },
};

const capabilityOf = (tenant: string, service: string) => `${tenant}/${service}/default`;

const run = (id: string, overrides: Partial<Task> = {}): Task => ({
  id,
  tenant: digdir,
  owner: digdir,
  status: 'completed',
  principal: { kind: 'employee', id: JSON.stringify(['test', 'kari']) },
  service: {
    capability: { id: `${capabilityOf(digdir, 'svar')}@3`, version: '3' },
    strategy: { id: 'agent-loop', version: '1' },
    configHash: 'abc',
  },
  artifacts: [],
  usage: {},
  createdAt: '2026-11-19T10:00:00.000Z',
  endedAt: '2026-11-19T10:00:04.000Z',
  ...overrides,
});

const event = (task: string, seq: number, type: string, data: unknown): Event => ({
  type,
  v: 1,
  task,
  seq,
  ts: '2026-11-19T10:00:01.000Z',
  data,
  actor: 'kernel',
});

const answered = (task: string, question: string, answer: string, sources: unknown[] = []) => [
  event(task, 0, 'kernel.task.input', { input: { data: { query: question } } }),
  event(task, 1, 'kernel.notice', {
    kind: 'prompt',
    messages: [{ role: 'system', content: 'Du er en hemmelig systeminstruks' }],
  }),
  event(task, 2, 'kernel.result', [
    { mime: 'text/plain', body: { kind: 'text', text: answer } },
    {
      mime: 'application/vnd.genai.sources+json',
      body: { kind: 'json', json: { sources } },
    },
  ]),
];

interface World {
  tasks: Task[];
  events: Record<string, Event[]>;
  studio?: boolean;
  bareStore?: boolean;
  /** Runs that read a person's kept document. */
  kept?: string[];
}

const boot = (world: World) => {
  const services = [
    { tenant: digdir, id: 'svar', name: 'Svartjenesten' },
    { tenant: digdir, id: 'annen', name: 'Annen' },
    { tenant: other, id: 'deres', name: 'Deres' },
    { tenant: digdir, id: 'skjult', name: 'Skjult', internal: true },
  ];
  const deps = {
    platformTenant: digdir,
    flags: { on: async () => world.studio ?? true },
    authenticate: async (request: Request) =>
      people[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''],
    access: tenantAccess,
    definitions: {
      get: async (kind: string, tenant: string, id: string) => {
        const found = services.find((s) => s.tenant === tenant && s.id === id);
        return kind === 'Service' && found
          ? {
              version: 3,
              definition: {
                kind: 'Service',
                metadata: { name: found.name },
                spec: found.internal ? { visibility: 'internal' } : {},
              },
            }
          : undefined;
      },
      capabilities: async () =>
        services.map((s) => ({
          service: { tenant: s.tenant, id: s.id },
          capability: { descriptor: { id: capabilityOf(s.tenant, s.id) } },
        })),
    },
    tasks: {
      all: async () => world.tasks.map((t) => ({ task: t.id, tenant: t.tenant, at: t.createdAt })),
    },
    task: async (id: string) => world.tasks.find((t) => t.id === id),
    events: async function* (task: string) {
      yield* world.events[task] ?? [];
    },
    ...(world.kept
      ? {
          kept: {
            store: {
              keptTurns: async (_tenant: string, tasks: { id: string }[]) =>
                new Set(tasks.map((t) => t.id).filter((id) => world.kept?.includes(id))),
            },
          },
        }
      : {}),
  } as unknown as MountDeps;
  const viewed = {
    ...deps,
    definitions: world.bareStore
      ? deps.definitions
      : hidingInternalServices(deps.definitions as unknown as DefinitionStore),
  } as MountDeps;
  const app = new Hono();
  app.use(internalServiceViewer(deps.authenticate));
  createRealAnswersModule({ now })(viewed).mount(app, viewed);
  return (who: string | undefined, path = `/tenants/${digdir}/services/svar/real-answers`) =>
    app.request(path, { headers: who ? { authorization: `Bearer ${who}` } : {} });
};

const read = async (response: Response) =>
  (await response.json()) as { data: { task: string; data: Record<string, unknown> }[] };

describe('real answers as stage data', () => {
  it("gives a block a finished run's question, answer and sources in the shape of its stage data", async () => {
    const send = boot({
      tasks: [run('t1')],
      events: {
        t1: answered('t1', 'Hva er klarspråk?', 'Klarspråk er tydelig språk [1].', [
          {
            chunkId: 'c1',
            title: '## Klarspråk i staten',
            url: 'https://www.digdir.no/klarsprak',
            publisher: 'Digdir',
            documentType: 'Veileder',
            text: 'Klarspråk er korrekt, klar og brukertilpasset kommunikasjon.',
          },
        ]),
      },
    });

    const response = await send('kari');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      service: { id: 'svar', name: 'Svartjenesten' },
      days: 30,
      data: [
        {
          task: 't1',
          at: '2026-11-19T10:00:04.000Z',
          data: {
            service: { name: 'Svartjenesten' },
            question: { text: 'Hva er klarspråk?' },
            answer: {
              status: 'done',
              text: 'Klarspråk er tydelig språk [1].',
              createdAt: '2026-11-19T10:00:04.000Z',
            },
            sources: [
              {
                index: 1,
                title: 'Klarspråk i staten',
                url: 'https://www.digdir.no/klarsprak',
                documentType: 'Veileder',
                publisher: 'Digdir',
                excerpt: 'Klarspråk er korrekt, klar og brukertilpasset kommunikasjon.',
              },
            ],
          },
        },
      ],
    });
  });

  it('scrubs national identity numbers, emails and phone numbers from the question, the answer and the sources', async () => {
    const send = boot({
      tasks: [run('t1')],
      events: {
        t1: answered(
          't1',
          `Jeg har fødselsnummer ${fnr}`,
          'Ring 41234567 eller skriv til ola@example.no',
          [{ chunkId: 'c1', title: 'Brev', text: `Saken gjelder ${fnr}` }],
        ),
      },
    });

    const body = JSON.stringify(await read(await send('kari')));

    expect(body).not.toContain(fnr);
    expect(body).not.toContain('41234567');
    expect(body).not.toContain('ola@example.no');
    expect(body).toContain('[REDACTED:national-id]');
    expect(body).toContain('[REDACTED:email]');
  });

  it('marks a run the service found no answer for, and leaves out a run that asked back', async () => {
    const asked = answered('t2', 'Spørsmål', 'Mener du A eller B?');
    const send = boot({
      tasks: [run('t1'), run('t2', { createdAt: '2026-11-19T09:00:00.000Z' })],
      events: {
        t1: [
          ...answered('t1', 'Spørsmål', 'Jeg fant ikke noe svar.').slice(0, 2),
          event('t1', 2, 'kernel.result', [
            { mime: 'text/plain', body: { kind: 'text', text: 'Jeg fant ikke noe svar.' } },
            {
              mime: 'application/vnd.genai.sources+json',
              body: { kind: 'json', json: { sources: [], insufficient: true } },
            },
          ]),
        ],
        t2: [
          ...asked.slice(0, 2),
          event('t2', 2, 'kernel.result', [
            { mime: 'text/plain', body: { kind: 'text', text: 'Mener du A eller B?' } },
            {
              mime: 'application/vnd.genai.sources+json',
              body: { kind: 'json', json: { clarification: { question: 'A eller B?' } } },
            },
          ]),
        ],
      },
    });

    const { data } = await read(await send('kari'));

    expect(data.map((r) => r.task)).toEqual(['t1']);
    expect(data[0]?.data.answer).toMatchObject({ noAnswer: true });
  });

  it('keeps a scrubbed answer within the stage data limits, and a publishing date only when it is a date', async () => {
    const send = boot({
      tasks: [run('t1')],
      events: {
        t1: answered('t1', 'S', `${fnr} `.repeat(2000), [
          { chunkId: 'c1', title: 'Kilde', publishedAt: 'våren 2025' },
        ]),
      },
    });

    const [first] = (await read(await send('kari'))).data;
    const answer = first?.data.answer as { text: string };

    expect(answer.text.length).toBeLessThanOrEqual(20_000);
    expect(answer.text).not.toMatch(/\d{6}/);
    expect(first?.data.sources).toEqual([{ index: 1, title: 'Kilde' }]);
  });

  it('never returns prompts or other events than the question and the answer', async () => {
    const send = boot({ tasks: [run('t1')], events: { t1: answered('t1', 'Spørsmål', 'Svar') } });

    const body = JSON.stringify(await read(await send('kari')));

    expect(body).not.toContain('systeminstruks');
    expect(body).not.toContain('system');
  });

  it("leaves out a colleague's run that read their kept document, and keeps the viewer's own", async () => {
    const byIngrid = { principal: { kind: 'employee', id: JSON.stringify(['test', 'ingrid']) } };
    const send = boot({
      tasks: [run('t1', byIngrid), run('t2', byIngrid), run('t3')],
      events: {
        t1: answered('t1', 'Hva står i budsjettet mitt?', 'Det står 14 millioner'),
        t2: answered('t2', 'Spørsmål', 'Svar'),
        t3: answered('t3', 'Hva står i notatet mitt?', 'Svar fra notatet'),
      },
      kept: ['t1', 't3'],
    });

    expect((await read(await send('kari'))).data.map((r) => r.task).sort()).toEqual(['t2', 't3']);
  });

  it('leaves out runs whose content is erased', async () => {
    const send = boot({
      tasks: [run('t1'), run('t2'), run('t3'), run('t4')],
      events: {
        t1: [
          event('t1', 0, 'kernel.task.input', { erased: true }),
          event('t1', 1, 'kernel.result', { erased: true }),
        ],
        t2: answered('t2', 'Spørsmål', 'Svar'),
        t3: [
          event('t3', 0, 'kernel.task.input', { erased: true }),
          ...answered('t3', 'Spørsmål', 'Svar').slice(2),
        ],
        t4: [
          ...answered('t4', 'Spørsmål', 'Svar'),
          event('t4', 3, 'kernel.notice', { erased: true }),
        ],
      },
    });

    expect((await read(await send('kari'))).data.map((r) => r.task)).toEqual(['t2']);
  });

  it('leaves out runs another organisation made with the service, even though the organisation owns it', async () => {
    const send = boot({
      tasks: [run('t1', { tenant: other }), run('t2')],
      events: { t1: answered('t1', 'Deres', 'Deres svar'), t2: answered('t2', 'Vår', 'Vårt svar') },
    });

    expect((await read(await send('kari'))).data.map((r) => r.task)).toEqual(['t2']);
  });

  it('leaves out a run whose owner is another organisation', async () => {
    const send = boot({
      tasks: [run('t1', { owner: other })],
      events: { t1: answered('t1', 'Spørsmål', 'Svar') },
    });

    expect((await read(await send('kari'))).data).toEqual([]);
  });

  it("leaves out runs of another organisation's service that the organisation used", async () => {
    const send = boot({
      tasks: [
        run('t1', {
          owner: other,
          service: {
            ...run('t1').service,
            capability: { id: capabilityOf(other, 'svar'), version: '1' },
          },
        }),
      ],
      events: { t1: answered('t1', 'Spørsmål', 'Svar') },
    });

    expect((await read(await send('kari'))).data).toEqual([]);
  });

  it('leaves out playground runs, unfinished runs, other services and runs older than 30 days', async () => {
    const send = boot({
      tasks: [
        run('trial', {
          service: {
            ...run('trial').service,
            capability: { id: `platform/draft/trial/svar/${digdir}`, version: '1' },
          },
        }),
        run('failed', { status: 'failed' }),
        run('running', { status: 'running' }),
        run('annen', {
          service: {
            ...run('annen').service,
            capability: { id: capabilityOf(digdir, 'annen'), version: '1' },
          },
        }),
        run('old', { createdAt: '2026-10-01T10:00:00.000Z', endedAt: '2026-10-01T10:00:02.000Z' }),
        run('kept'),
      ],
      events: Object.fromEntries(
        ['trial', 'failed', 'running', 'annen', 'old', 'kept'].map((id) => [
          id,
          answered(id, 'Spørsmål', 'Svar'),
        ]),
      ),
    });

    expect((await read(await send('kari'))).data.map((r) => r.task)).toEqual(['kept']);
  });

  it("looks only at the organisation's 500 newest runs of the window", async () => {
    const busy = Array.from({ length: 500 }, (_, i) =>
      run(`n${i}`, {
        createdAt: new Date(Date.parse('2026-11-19T12:00:00.000Z') + i * 1000).toISOString(),
        service: {
          ...run('n').service,
          capability: { id: capabilityOf(digdir, 'annen'), version: '1' },
        },
      }),
    );
    const send = boot({
      tasks: [...busy, run('older', { createdAt: '2026-11-19T10:00:00.000Z' })],
      events: { older: answered('older', 'S', 'Svar') },
    });

    expect((await read(await send('kari'))).data).toEqual([]);
  });

  it('gives the newest runs first, as many as the limit asks for', async () => {
    const send = boot({
      tasks: [
        run('a', { createdAt: '2026-11-18T10:00:00.000Z' }),
        run('b', { createdAt: '2026-11-19T10:00:00.000Z' }),
        run('c', { createdAt: '2026-11-17T10:00:00.000Z' }),
      ],
      events: Object.fromEntries(['a', 'b', 'c'].map((id) => [id, answered(id, 'S', 'Svar')])),
    });

    const response = await send('kari', `/tenants/${digdir}/services/svar/real-answers?limit=2`);

    expect((await read(response)).data.map((r) => r.task)).toEqual(['b', 'a']);
  });

  it('refuses a limit outside 1 to 20 with 400', async () => {
    const send = boot({ tasks: [], events: {} });

    for (const limit of ['0', '21', 'mange', '2.5'])
      expect(
        (await send('kari', `/tenants/${digdir}/services/svar/real-answers?limit=${limit}`)).status,
      ).toBe(400);
  });

  it('refuses a member without manage-services with 403', async () => {
    const send = boot({ tasks: [run('t1')], events: { t1: answered('t1', 'S', 'Svar') } });

    expect((await send('ola')).status).toBe(403);
  });

  it('answers 404 to a person of another organisation, and never shows its runs', async () => {
    const send = boot({ tasks: [run('t1')], events: { t1: answered('t1', 'S', 'Svar') } });

    const response = await send('per');

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('Svar');
  });

  it('answers 404 for a hidden internal service and never shows its runs', async () => {
    const send = boot({
      tasks: [
        run('t1', {
          service: {
            ...run('t1').service,
            capability: { id: capabilityOf(digdir, 'skjult'), version: '1' },
          },
        }),
      ],
      events: { t1: answered('t1', 'S', 'Hemmelig svar') },
    });

    const response = await send('kari', `/tenants/${digdir}/services/skjult/real-answers`);

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('Hemmelig');
  });

  it('answers 404 for a hidden internal service even when the definition store does not hide it', async () => {
    const send = boot({
      tasks: [
        run('t1', {
          service: {
            ...run('t1').service,
            capability: { id: capabilityOf(digdir, 'skjult'), version: '1' },
          },
        }),
      ],
      events: { t1: answered('t1', 'S', 'Hemmelig svar') },
      bareStore: true,
    });

    const response = await send('kari', `/tenants/${digdir}/services/skjult/real-answers`);

    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('Hemmelig');
  });

  it("answers 404 for another organisation's service asked for under the own organisation", async () => {
    const send = boot({ tasks: [], events: {} });

    expect((await send('kari', `/tenants/${digdir}/services/deres/real-answers`)).status).toBe(404);
  });

  it('answers 404 to someone not signed in and while blockStudio is off', async () => {
    expect((await boot({ tasks: [], events: {} })(undefined)).status).toBe(404);
    expect((await boot({ tasks: [], events: {}, studio: false })('kari')).status).toBe(404);
  });
});

describe('real answers through the platform', () => {
  it("refuses an operator without today's content reason for the tenant", async () => {
    const { send } = await bootPlatform({
      people: { drift: { kind: 'operator', issuer: 'test', subject: 'drift' } },
      envFlags: ['blockStudio'],
      services: ['klarsprak'],
    });

    const response = await send(`/tenants/${digdir}/services/klarsprak/real-answers`, 'drift');

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      type: 'urn:genai:problem:content-reason-required',
    });
  });

  it('answers an empty list for a published service without runs', async () => {
    const { send } = await bootPlatform({
      people: { kari: people.kari as Principal },
      envFlags: ['blockStudio'],
      services: ['klarsprak'],
    });

    const response = await send(`/tenants/${digdir}/services/klarsprak/real-answers`, 'kari');

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ service: { id: 'klarsprak' }, data: [] });
  });
});
