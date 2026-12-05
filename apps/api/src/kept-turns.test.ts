import type { Event, Principal, Task } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { MemoryKeptDocuments } from '@genai/jobs';
import { hiddenKeptTurns, keptTurnsIn, readsKeptTurn, withoutTurnContent } from './kept-turns.js';
import { mapRun } from './run-steps.js';
import type { TaskTimeline } from './timeline.js';
import { auth, digdir, files, klarsprak, plugins, principals, setup } from './testkit.js';

const answer = 'Ferien din er i uke 28 og 29';

Object.assign(principals, {
  ingrid: {
    kind: 'employee',
    issuer: 'test',
    subject: 'ingrid',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['use-services'] }],
  },
  tove: {
    kind: 'employee',
    issuer: 'test',
    subject: 'tove',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['use-services', 'manage-services'] }],
  },
});

const events = [
  {
    seq: 1,
    ts: '2026-10-07T12:32:01.000Z',
    type: 'kernel.result',
    data: [{ mime: 'text/plain', body: { kind: 'text', text: answer } }],
  },
] as unknown as Event[];

/** A run by Kari of a service that does or does not show kept turns, which read her own document. */
const boot = async (keptTurns: 'hidden' | 'visible' | undefined, kept = true) => {
  const { store, admin, settings } = setup();
  const service = klarsprak();
  await store.publish(
    {
      ...service,
      spec: {
        ...service.spec,
        ...(keptTurns ? { uploads: { kept: true, keptTurns } } : {}),
      },
    },
    'test',
    'seed',
    files,
  );
  const capability = (await store.capabilities())[0]?.capability.descriptor.id ?? '';
  const task = {
    id: 't1',
    tenant: digdir,
    service: { capability: { id: capability, version: '1' } },
    status: 'completed',
    principal: { kind: 'employee', id: JSON.stringify(['test', 'kari']) },
    createdAt: '2026-10-07T12:32:00.000Z',
    endedAt: '2026-10-07T12:32:02.000Z',
    usage: {},
  } as unknown as Task;
  const app = createApp('test', {
    platform: {
      store,
      plugins,
      settings,
      auth,
      admin,
      tasks: {
        task: async (id) => (id === task.id ? task : undefined),
        events: async () => events,
      },
      keptTurns: async (tenant, tasks) =>
        new Set(
          kept && tenant === digdir ? tasks.map((t) => t.id).filter((id) => id === task.id) : [],
        ),
    },
  });
  const timeline = async (as: string) => {
    const res = await app.request(`/tenants/${digdir}/tasks/t1/timeline`, {
      headers: { authorization: `Bearer ${as}` },
    });
    return { status: res.status, text: await res.text() };
  };
  return { app, timeline };
};

describe('a run that read a kept document', () => {
  it("hides a kept turn's question, answer and model text from colleagues unless the service shows kept turns", async () => {
    const { timeline } = await boot('hidden');

    const own = await timeline('kari');
    const colleague = await timeline('tove');

    expect(own.text).toContain(answer);
    expect(own.text).not.toContain('contentHidden');
    expect(colleague.status).toBe(200);
    expect(colleague.text).not.toContain(answer);
    expect(JSON.parse(colleague.text)).toMatchObject({ id: 't1', contentHidden: 'kept-document' });
  });

  it("shows a kept turn's question and answer to colleagues with Administrere tjenester when uploads.keptTurns is visible", async () => {
    const { timeline } = await boot('visible');

    expect((await timeline('tove')).text).toContain(answer);
    // Without Administrere tjenester a colleague gets no other person's run at all.
    expect((await timeline('ingrid')).status).toBe(403);
  });

  it('a hidden kept turn shows no evidence of the chunks it read or cited', () => {
    const timeline = {
      steps: [],
      evidence: [{ step: 'svar', read: ['kept:doc#1'], cited: ['kept:doc#1'] }],
    } as unknown as TaskTimeline;

    const hidden = withoutTurnContent(timeline);

    expect(hidden.contentHidden).toBe('kept-document');
    expect(JSON.stringify(hidden)).not.toContain('kept:doc#1');
  });

  it('a hidden kept turn that read a file sent with its question does not show the file’s name', () => {
    const name = ['kari', 'sin', 'sykemelding.pdf'].join('-');
    const events = [
      {
        seq: 1,
        ts: '2026-12-04T10:00:00.000Z',
        type: 'kernel.task.status',
        kind: 'status',
        data: { status: 'queued' },
      },
      {
        seq: 2,
        ts: '2026-12-04T10:00:00.005Z',
        type: 'kernel.task.input',
        kind: 'audit',
        data: {
          input: { data: { query: 'Hva står her?', history: [] } },
          reading: {
            waitedMs: 9_000,
            files: [{ name, by: 'docling', queuedMs: 0, readMs: 9_000, busyWaits: 0 }],
          },
        },
      },
      {
        seq: 3,
        ts: '2026-12-04T10:00:00.010Z',
        type: 'kernel.task.status',
        kind: 'status',
        data: { status: 'running' },
      },
    ] as unknown as Event[];
    const timeline = { steps: mapRun(events).steps, evidence: [] } as unknown as TaskTimeline;
    expect(JSON.stringify(timeline)).toContain(name);

    const hidden = withoutTurnContent(timeline);

    expect(hidden.steps.find((s) => s.type === 'reading')).toBeTruthy();
    expect(JSON.stringify(hidden)).not.toContain(name);
  });

  it('never shows the content of a kept turn to an operator, also with a content reason', async () => {
    const { app, timeline } = await boot('visible');
    const given = await app.request(`/operator/tenants/${digdir}/content-reason`, {
      method: 'POST',
      headers: { authorization: 'Bearer operator', 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'feilsøking av sak 4711' }),
    });

    expect(given.status).toBe(201);
    const operator = await timeline('operator');
    expect(operator.status).toBe(200);
    expect(operator.text).not.toContain(answer);
    expect(
      readsKeptTurn(principals.operator as Principal, { principal: { id: 'x' } } as Task, {
        shown: true,
        managesServices: true,
      }),
    ).toBe(false);
  });

  it('hides a later turn of a conversation that read a kept document, also one that read none', async () => {
    const store = new MemoryKeptDocuments();
    const run = (id: string, thread?: string) =>
      ({
        id,
        tenant: digdir,
        ...(thread ? { thread } : {}),
        principal: { kind: 'employee', id: JSON.stringify(['test', 'kari']) },
        service: { capability: { id: `${digdir}/assistent/default`, version: '1' } },
      }) as Task;
    // t1 read Kari's document; t2 in the same conversation said "takk" and read nothing.
    await store.markTurn(digdir, 't1', 'conv-1');

    const hidden = await hiddenKeptTurns(
      keptTurnsIn({ store }),
      principals.tove as Principal,
      [run('t1', 'conv-1'), run('t2', 'conv-1'), run('t3', 'conv-2'), run('t4')],
      { managesServices: true, configOf: () => ({}) },
    );

    expect(hidden).toEqual(new Set(['t1', 't2']));
  });

  it('shows a run that read no kept document to colleagues as before', async () => {
    const { timeline } = await boot('hidden', false);

    expect((await timeline('tove')).text).toContain(answer);
  });
});
