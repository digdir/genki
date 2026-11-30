import { describe, expect, it, vi } from 'vitest';
import { createLiveDraft, type LiveApplied, type LiveSession } from './live-draft.js';
import type { LiveEntry, LiveEvent } from './protocol.js';

type Op = { op: 'set'; node: string; value: string };

const encoder = new TextEncoder();

const fakeServer = () => {
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const calls: { url: string; method: string; body?: unknown; headers?: Record<string, string> }[] =
    [];
  const statuses: number[] = [];
  const failures: number[] = [];
  const closeStatus: number[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({
      url,
      method,
      ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as unknown } : {}),
      ...(init?.headers ? { headers: init.headers as Record<string, string> } : {}),
    });
    if (method === 'DELETE') return new Response(null, { status: closeStatus.at(0) ?? 204 });
    if (method !== 'GET') return new Response(null, { status: 204 });
    if (failures.length > 0) {
      failures.shift();
      throw new TypeError('network down');
    }
    const status = statuses.shift();
    if (status) return new Response('{}', { status });
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    });
    init?.signal?.addEventListener('abort', () => {
      try {
        controller.error(new DOMException('aborted', 'AbortError'));
      } catch {
        return;
      }
    });
    streams.push(controller);
    return new Response(body, { status: 200 });
  });
  const send = (event: LiveEvent<Op>, at = streams.length - 1) =>
    streams[at]?.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  const end = (at = streams.length - 1) => streams[at]?.close();
  const streamsOpened = () =>
    calls.filter((c) => c.method === 'GET').map((c) => new URL(c.url, 'http://x'));
  return { fetch, send, end, calls, statuses, failures, closeStatus, streamsOpened };
};

const fakeSession = (revision = 0) => {
  const received: LiveEntry<Op>[] = [];
  const applied: { baseRevision: number; ops: Op[] }[] = [];
  const answers: LiveApplied[] = [];
  const session: LiveSession<Op> & {
    received: LiveEntry<Op>[];
    applied: { baseRevision: number; ops: Op[] }[];
    answers: LiveApplied[];
  } = {
    get revision() {
      return revision;
    },
    receive: (entries) => {
      for (const entry of entries) {
        received.push(entry);
        revision = entry.revision;
      }
    },
    applyAt: async (baseRevision, ops) => {
      applied.push({ baseRevision, ops });
      return answers.shift() ?? { ok: true };
    },
    received,
    applied,
    answers,
  };
  return session;
};

const entry = (revision: number): LiveEntry<Op> => ({
  revision,
  ops: [{ op: 'set', node: 'card-1', value: `v${revision}` }],
  sourceReplaced: false,
  by: 'employee:test:kari',
  at: '2026-11-29T10:00:00.000Z',
});

const hello: LiveEvent<Op> = {
  type: 'hello',
  peer: 'owner-a.tab-00001',
  revision: 0,
  presence: [],
  proposals: [],
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

const setup = (
  revision = 0,
  extra: { onResync?: () => Promise<void>; onGone?: () => void } = {},
) => {
  const server = fakeServer();
  const session = fakeSession(revision);
  const timers: { fn: () => void; ms: number }[] = [];
  const live = createLiveDraft<Op>({
    tenant: '991825827',
    block: 'kort',
    draft: 'draft-0001',
    session,
    fetch: server.fetch as unknown as typeof fetch,
    id: () => 'tab-00001',
    setTimer: (fn, ms) => {
      const timer = { fn, ms };
      timers.push(timer);
      return () => {
        const at = timers.indexOf(timer);
        if (at >= 0) timers.splice(at, 1);
      };
    },
    ...extra,
  });
  const fire = (ms?: number) => {
    const due = timers.filter((t) => ms === undefined || t.ms === ms);
    for (const timer of due) timers.splice(timers.indexOf(timer), 1);
    for (const timer of due) timer.fn();
  };
  return { server, session, live, timers, fire };
};

describe('live draft client', () => {
  it('opens the stream with the draft, the revision it has and its tab', async () => {
    const { server, live } = setup(4);
    live.start();
    await settle();
    const [opened] = server.streamsOpened();
    expect(opened?.pathname).toBe('/tenants/991825827/blocks/991825827/kort/draft/live');
    expect(Object.fromEntries(opened?.searchParams ?? [])).toEqual({
      draft: 'draft-0001',
      since: '4',
      tab: 'tab-00001',
    });
    live.stop();
  });

  it('hands entries to the session in order and skips ones it already has', async () => {
    const { server, session, live } = setup(1);
    live.start();
    await settle();
    server.send(hello);
    for (const revision of [1, 2, 3]) server.send({ type: 'entry', entry: entry(revision) });
    await settle();
    expect(session.received.map((e) => e.revision)).toEqual([2, 3]);
    expect(live.getState().status).toBe('live');
    live.stop();
  });

  it('reconnects from the revision it has when an entry skips ahead', async () => {
    const { server, session, live } = setup(0);
    live.start();
    await settle();
    server.send(hello);
    server.send({ type: 'entry', entry: entry(1) });
    server.send({ type: 'entry', entry: entry(3) });
    await settle();
    expect(session.received.map((e) => e.revision)).toEqual([1]);
    expect(server.streamsOpened().map((u) => u.searchParams.get('since'))).toEqual(['0', '1']);
    live.stop();
  });

  it('keeps entries a busy session cannot take yet and hands them over once it is free', async () => {
    const { server, live } = setup(0);
    let busy = true;
    let revision = 0;
    const taken: number[] = [];
    const listeners = new Set<() => void>();
    const session: LiveSession<Op> = {
      get revision() {
        return revision;
      },
      receive: (entries) => {
        if (busy) return;
        for (const e of entries)
          if (e.revision === revision + 1) {
            taken.push(e.revision);
            revision = e.revision;
          }
      },
      applyAt: async () => ({ ok: true }),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const busyLive = createLiveDraft<Op>({
      tenant: '991825827',
      block: 'kort',
      draft: 'draft-0001',
      session,
      fetch: server.fetch as unknown as typeof fetch,
      id: () => 'tab-00001',
      setTimer: () => () => undefined,
    });
    live.stop();
    busyLive.start();
    await settle();
    server.send(hello);
    server.send({ type: 'entry', entry: entry(1) });
    server.send({ type: 'entry', entry: entry(2) });
    await settle();
    expect(taken).toEqual([]);
    busy = false;
    for (const listener of listeners) listener();
    expect(taken).toEqual([1, 2]);
    expect(server.streamsOpened()).toHaveLength(1);
    busyLive.stop();
    expect(listeners.size).toBe(0);
  });

  it('reconnects at once when the server ends the stream, from the revision it has', async () => {
    const { server, live } = setup(0);
    live.start();
    await settle();
    server.send(hello);
    server.send({ type: 'entry', entry: entry(1) });
    server.send({ type: 'end', reason: 'longest' });
    server.end();
    await settle();
    expect(server.streamsOpened().map((u) => u.searchParams.get('since'))).toEqual(['0', '1']);
    live.stop();
  });

  it('waits longer after each failed connection and starts over once one holds', async () => {
    const { server, live, timers, fire } = setup(0);
    server.failures.push(1, 2);
    live.start();
    await settle();
    expect(live.getState().status).toBe('offline');
    expect(timers.map((t) => t.ms)).toEqual([1000]);
    fire(1000);
    await settle();
    expect(timers.map((t) => t.ms)).toEqual([2000]);
    fire(2000);
    await settle();
    server.send(hello);
    await settle();
    expect(live.getState().status).toBe('live');
    expect(server.streamsOpened()).toHaveLength(3);
    live.stop();
  });

  it.each([401, 403, 404])('stops for good when the server refuses with %i', async (status) => {
    const { server, live, timers } = setup(0);
    server.statuses.push(status);
    live.start();
    await settle();
    expect(live.getState()).toMatchObject({ status: 'refused', refusal: status });
    expect(server.streamsOpened()).toHaveLength(1);
    expect(timers).toEqual([]);
  });

  it('loads the draft again on resync before it reconnects', async () => {
    const order: string[] = [];
    const { server, live } = setup(0, {
      onResync: async () => {
        order.push('reload');
      },
    });
    live.start();
    await settle();
    server.send(hello);
    server.send({ type: 'resync' });
    await settle();
    order.push(`streams ${server.streamsOpened().length}`);
    expect(order).toEqual(['reload', 'streams 2']);
    live.stop();
  });

  it('stops and says so when the draft is gone', async () => {
    const gone = vi.fn();
    const { server, live } = setup(0, { onGone: gone });
    live.start();
    await settle();
    server.send(hello);
    server.send({ type: 'gone' });
    await settle();
    expect(live.getState().status).toBe('gone');
    expect(gone).toHaveBeenCalledOnce();
    expect(server.streamsOpened()).toHaveLength(1);
  });

  it('says where it is when the stream opens, again on every new selection and on a timer', async () => {
    const { server, live, fire } = setup(0);
    live.start();
    await settle();
    server.send(hello);
    await settle();
    live.select(['heading-1']);
    await settle();
    fire(10_000);
    await settle();
    const puts = server.calls.filter((c) => c.method === 'PUT');
    expect(puts.map((p) => p.url)).toEqual(
      Array(3).fill('/tenants/991825827/blocks/991825827/kort/draft/presence'),
    );
    expect(puts.map((p) => p.body)).toEqual([
      { tab: 'tab-00001', selection: [] },
      { tab: 'tab-00001', selection: ['heading-1'] },
      { tab: 'tab-00001', selection: ['heading-1'] },
    ]);
    live.stop();
  });

  it('lists the others who are here, never itself, and drops those who left', async () => {
    const { server, live } = setup(0);
    live.start();
    await settle();
    server.send({
      ...hello,
      presence: [
        { peer: 'owner-a.tab-00001', kind: 'person', selection: [], at: 1 },
        { peer: 'owner-b.tab-00002', name: 'Per', kind: 'person', selection: ['card-1'], at: 1 },
      ],
    } as LiveEvent<Op>);
    server.send({
      type: 'presence',
      presence: { peer: 'owner-a.tab-00001', kind: 'person', selection: ['x'], at: 2 },
    });
    await settle();
    expect(live.getState().others.map((p) => p.peer)).toEqual(['owner-b.tab-00002']);
    server.send({ type: 'left', peer: 'owner-b.tab-00002' });
    await settle();
    expect(live.getState().others).toEqual([]);
    live.stop();
  });

  it("writes Claude's proposal against its own base revision and closes it as taken", async () => {
    const { server, session, live } = setup(3);
    live.start();
    await settle();
    const ops: Op[] = [{ op: 'set', node: 'card-1', value: 'plain' }];
    server.send({
      type: 'proposal',
      proposal: { id: 'proposal-1', baseRevision: 1, ops, kind: 'claude', at: 'now' },
    });
    await settle();
    expect(await live.accept('proposal-1', 'Tok forslaget fra Claude')).toEqual({ ok: true });
    expect(session.applied).toEqual([{ baseRevision: 1, ops }]);
    expect(live.getState().proposals).toEqual([]);
    expect(server.calls.find((c) => c.method === 'DELETE')).toMatchObject({
      url: '/tenants/991825827/blocks/991825827/kort/draft/proposals/proposal-1',
      body: { outcome: 'accepted' },
      headers: { 'change-reason': encodeURIComponent('Tok forslaget fra Claude') },
    });
    live.stop();
  });

  it('keeps a proposal open, unclosed, when its write conflicts', async () => {
    const { server, session, live } = setup(0);
    session.answers.push({ ok: false, conflicts: ['card-1'] });
    live.start();
    await settle();
    server.send({
      type: 'proposal',
      proposal: {
        id: 'proposal-1',
        baseRevision: 0,
        ops: [{ op: 'set', node: 'card-1', value: 'plain' }],
        kind: 'claude',
        at: 'now',
      },
    });
    await settle();
    expect(await live.accept('proposal-1', 'Tok forslaget fra Claude')).toEqual({
      ok: false,
      conflicts: ['card-1'],
    });
    expect(server.calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(live.getState().proposals.map((p) => p.id)).toEqual(['proposal-1']);
    live.stop();
  });

  it('shows a written proposal again when it could not be closed', async () => {
    const { server, session, live } = setup(0);
    server.closeStatus.push(403);
    live.start();
    await settle();
    const proposal = {
      id: 'proposal-1',
      baseRevision: 0,
      ops: [{ op: 'set', node: 'card-1', value: 'plain' }] as Op[],
      kind: 'claude' as const,
      at: 'now',
    };
    server.send({ type: 'proposal', proposal });
    await settle();
    expect(await live.accept('proposal-1', 'Tok forslaget fra Claude')).toEqual({ ok: true });
    expect(session.applied).toHaveLength(1);
    expect(live.getState().proposals.map((p) => p.id)).toEqual(['proposal-1']);
    live.stop();
  });

  it('keeps a dismissed proposal hidden even when the server shows it again', async () => {
    const { server, session, live } = setup(0);
    live.start();
    await settle();
    const proposal = {
      id: 'proposal-1',
      baseRevision: 0,
      ops: [{ op: 'set', node: 'card-1', value: 'plain' }] as Op[],
      kind: 'claude' as const,
      at: 'now',
    };
    server.send({ type: 'proposal', proposal });
    await settle();
    await live.dismiss('proposal-1', 'Passer ikke her nå');
    server.send({ type: 'proposal', proposal });
    await settle();
    expect(live.getState().proposals).toEqual([]);
    expect(session.applied).toEqual([]);
    expect(server.calls.find((c) => c.method === 'DELETE')?.body).toEqual({ outcome: 'dismissed' });
    live.stop();
  });

  it('ignores frames that are not events it knows', async () => {
    const { server, session, live } = setup(0);
    live.start();
    await settle();
    server.send({ type: 'entry', entry: { revision: 'x' } } as unknown as LiveEvent<Op>);
    server.send({ type: 'unknown' } as unknown as LiveEvent<Op>);
    await settle();
    expect(session.received).toEqual([]);
    live.stop();
  });
});
