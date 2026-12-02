import type { Event, Principal, Task } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { readsKeptTurn } from './kept-turns.js';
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
      keptTurns: async (tenant, ids) =>
        new Set(kept && tenant === digdir ? ids.filter((id) => id === task.id) : []),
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

  it('shows a run that read no kept document to colleagues as before', async () => {
    const { timeline } = await boot('hidden', false);

    expect((await timeline('tove')).text).toContain(answer);
  });
});
