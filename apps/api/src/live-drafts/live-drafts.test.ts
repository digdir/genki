import { parseLiveEvent, type LiveEvent } from '@genai/block-live';
import type { Principal } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { actAsConnector, connectorHeader } from '../design-connector/acting.js';
import { bootPlatform, digdir, other } from '../testkit.js';
import type { LiveLimits } from './hub.js';
import { fakeDraftLog } from './live.test-utils.js';

const people: Record<string, Principal> = {
  kari: {
    kind: 'employee',
    issuer: 'test',
    subject: 'kari',
    tenant: digdir,
    name: 'Kari Nordmann',
  },
  per: { kind: 'employee', issuer: 'test', subject: 'per', tenant: digdir, name: 'Per Hansen' },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
  drift: { kind: 'operator', issuer: 'test', subject: 'drift' },
  erik: {
    kind: 'employee',
    issuer: 'test',
    subject: 'erik',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['read', 'use-services'] }],
  },
};

const reason = 'Foreslår et roligere kort';
const draftPath = (tenant = digdir, publisher = tenant, block = 'kort') =>
  `/tenants/${tenant}/blocks/${publisher}/${block}/draft`;

const boot = async (
  options: {
    studio?: boolean;
    streamMs?: number;
    heartbeatMs?: number;
    limits?: Partial<LiveLimits>;
    lockdown?: boolean;
  } = {},
) => {
  const log = fakeDraftLog();
  log.start(digdir, 'kort', 'draft-0001');
  const booted = await bootPlatform({
    people,
    ...(options.lockdown ? { appLockdown: true } : {}),
    ...(options.studio === false ? {} : { envFlags: ['blockStudio' as const] }),
    liveDrafts: {
      log,
      ...(options.streamMs ? { streamMs: options.streamMs } : {}),
      ...(options.heartbeatMs ? { heartbeatMs: options.heartbeatMs } : {}),
      ...(options.limits ? { limits: options.limits } : {}),
    },
  });
  const request = (path: string, who: string | undefined, init: RequestInit = {}) =>
    booted.app.request(path, {
      ...init,
      headers: {
        ...(who ? { authorization: `Bearer ${who}` } : {}),
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  const live = booted.platform as unknown as Record<string, unknown>;
  return { ...booted, log, request, live };
};

const stream = async (response: Response) => {
  if (!response.body) throw new Error('no body');
  const body = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
  const frame = (): string | undefined => {
    for (;;) {
      const end = buffer.indexOf('\n\n');
      if (end < 0) return undefined;
      const chunk = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = chunk
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data) return data;
    }
  };
  const next = async (ms = 1500): Promise<LiveEvent | 'timeout' | 'done'> => {
    const limit = Date.now() + ms;
    for (;;) {
      const ready = frame();
      if (ready !== undefined) return parseLiveEvent(ready) ?? 'done';
      pending ??= body.read();
      const result = await Promise.race([
        pending,
        new Promise<'timeout'>((resolve) =>
          setTimeout(() => resolve('timeout'), Math.max(0, limit - Date.now())),
        ),
      ]);
      if (result === 'timeout') return 'timeout';
      pending = undefined;
      if (result.done) return 'done';
      buffer += decoder.decode(result.value, { stream: true });
    }
  };
  const until = async (type: LiveEvent['type'], ms = 1500) => {
    for (;;) {
      const event = await next(ms);
      if (event === 'timeout' || event === 'done' || event.type === type) return event;
    }
  };
  return { next, until, stop: () => body.cancel() };
};

const subscribe = (
  request: Awaited<ReturnType<typeof boot>>['request'],
  who = 'kari',
  tab = 'tab-00001',
) => request(`${draftPath()}/live?draft=draft-0001&since=0&tab=${tab}`, who);

describe('live draft routes', () => {
  it('streams the draft to a person with manage-services, starting with who is here', async () => {
    const { request } = await boot();
    const response = await subscribe(request);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const events = await stream(response);
    expect(await events.next()).toMatchObject({ type: 'hello', revision: 0, presence: [] });
    await events.stop();
  });

  it('answers 404 to the stream without a login', async () => {
    const { request } = await boot();
    expect((await subscribe(request, '')).status).toBe(404);
  });

  it('answers 404 to every live route while blockStudio is off', async () => {
    const { request } = await boot({ studio: false });
    expect((await subscribe(request, 'kari')).status).toBe(404);
    const calls: [string, RequestInit][] = [
      [
        `${draftPath()}/presence`,
        { method: 'PUT', body: JSON.stringify({ tab: 'tab-00001', selection: [] }) },
      ],
      [
        `${draftPath()}/proposals`,
        {
          method: 'POST',
          body: JSON.stringify({ baseRevision: 0, ops: [{ op: 'remove', node: 'card-1' }] }),
          headers: { 'change-reason': reason },
        },
      ],
      [
        `${draftPath()}/proposals/any-proposal-1`,
        {
          method: 'DELETE',
          body: JSON.stringify({ outcome: 'dismissed' }),
          headers: { 'change-reason': reason },
        },
      ],
    ];
    for (const [url, init] of calls) expect((await request(url, 'kari', init)).status).toBe(404);
  });

  it('answers 404 to someone in another organisation, and to a block published by another', async () => {
    const { request } = await boot();
    expect((await subscribe(request, 'ola')).status).toBe(404);
    expect(
      (
        await request(
          `${draftPath(digdir, other)}/live?draft=draft-0001&since=0&tab=tab-00001`,
          'kari',
        )
      ).status,
    ).toBe(404);
  });

  it('refuses the live stream to an operator without a content reason', async () => {
    const { request } = await boot();
    const refused = await subscribe(request, 'drift');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      type: 'urn:genai:problem:content-reason-required',
    });
  });

  it('refuses the stream to someone without manage-services', async () => {
    const { request } = await boot();
    expect((await subscribe(request, 'erik')).status).toBe(403);
  });

  it('refuses a stream with a malformed draft, revision or tab', async () => {
    const { request } = await boot();
    for (const query of [
      'draft=draft-0001&since=-1&tab=tab-00001',
      'draft=draft-0001&since=x&tab=tab-00001',
      'draft=draft-0001&since=0&tab=short',
      'draft=../x&since=0&tab=tab-00001',
    ])
      expect((await request(`${draftPath()}/live?${query}`, 'kari')).status).toBe(400);
  });

  it('answers 404 when the block has no draft', async () => {
    const { request } = await boot();
    expect(
      (
        await request(
          `${draftPath(digdir, digdir, 'ukjent')}/live?draft=draft-0001&since=0&tab=tab-00001`,
          'kari',
        )
      ).status,
    ).toBe(404);
  });

  it('refuses a person more streams than the limit with a problem type', async () => {
    const { request } = await boot({ limits: { perOwner: 1 } });
    const first = await subscribe(request, 'kari', 'tab-00001');
    const second = await subscribe(request, 'kari', 'tab-00002');
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ type: 'urn:genai:problem:live-full' });
    await first.body?.cancel();
  });

  it('frees a stream slot as soon as the client goes away', async () => {
    const { request } = await boot({ limits: { perOwner: 1 } });
    const first = await subscribe(request, 'kari', 'tab-00001');
    await first.body?.cancel();
    const second = await subscribe(request, 'kari', 'tab-00002');
    expect(second.status).toBe(200);
    await second.body?.cancel();
  });

  it('ends a stream after the longest time so the client signs in again on reconnect', async () => {
    const { request } = await boot({ streamMs: 100 });
    const events = await stream(await subscribe(request));
    expect(await events.until('end')).toEqual({ type: 'end', reason: 'longest' });
    expect(await events.next()).toBe('done');
  });

  it('ends a stream whose client does not read instead of holding its events without bound', async () => {
    const { request, log, platform } = await boot({ limits: { queue: 3 } });
    const response = await subscribe(request);
    for (const node of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
      log.advance(digdir, 'kort', [{ op: 'set', node: `card-${node}`, attr: 'x', value: 1 }]);
      await platform.liveDrafts?.hub.announce(digdir, 'kort');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const events = await stream(response);
    expect(await events.until('end')).toEqual({ type: 'end', reason: 'slow' });
  });

  it('sends a comment line now and then so proxies keep the stream open', async () => {
    const { request } = await boot({ heartbeatMs: 20 });
    const response = await subscribe(request);
    const reader = response.body?.getReader();
    let text = '';
    for (let i = 0; i < 10 && !text.includes(': ping'); i += 1) {
      const chunk = await reader?.read();
      text += new TextDecoder().decode(chunk?.value);
    }
    expect(text).toContain(': ping');
    await reader?.cancel();
  });

  it('shows where a person is to the others, under the name from their login', async () => {
    const { request } = await boot();
    const watcher = await stream(await subscribe(request, 'per', 'tab-00002'));
    await watcher.next();
    const put = await request(`${draftPath()}/presence`, 'kari', {
      method: 'PUT',
      body: JSON.stringify({ tab: 'tab-00001', selection: ['heading-1'] }),
    });
    expect(put.status).toBe(204);
    const seen = await watcher.until('presence');
    expect(seen).toMatchObject({
      presence: { name: 'Kari Nordmann', kind: 'person', selection: ['heading-1'] },
    });
    const peer =
      seen !== 'timeout' && seen !== 'done' && seen.type === 'presence' ? seen.presence.peer : '';
    expect(peer.endsWith('.tab-00001')).toBe(true);
    await watcher.stop();
  });

  it('never lets one person speak for another tab: the peer is bound to the login', async () => {
    const { request } = await boot();
    const watcher = await stream(await subscribe(request, 'per', 'tab-00009'));
    await watcher.next();
    for (const [who, selection] of [
      ['kari', ['card-1']],
      ['per', ['heading-1']],
    ] as const)
      await request(`${draftPath()}/presence`, who, {
        method: 'PUT',
        body: JSON.stringify({ tab: 'tab-00001', selection }),
      });
    const peers: string[] = [];
    while (peers.length < 2) {
      const seen = await watcher.until('presence');
      if (seen === 'timeout' || seen === 'done' || seen.type !== 'presence') break;
      peers.push(seen.presence.peer);
    }
    expect(peers).toHaveLength(2);
    expect(new Set(peers).size).toBe(2);
    await watcher.stop();
  });

  it('refuses presence with more than 20 parts or a part that is not a node id', async () => {
    const { request } = await boot();
    for (const selection of [Array.from({ length: 21 }, (_, i) => `node-${i}`), ['Not An Id']]) {
      const put = await request(`${draftPath()}/presence`, 'kari', {
        method: 'PUT',
        body: JSON.stringify({ tab: 'tab-00001', selection }),
      });
      expect(put.status).toBe(400);
    }
  });

  it('refuses presence from someone without manage-services', async () => {
    const { request } = await boot();
    const put = await request(`${draftPath()}/presence`, 'erik', {
      method: 'PUT',
      body: JSON.stringify({ tab: 'tab-00001', selection: [] }),
    });
    expect(put.status).toBe(403);
  });

  it('delivers a committed draft revision to every stream once it is announced', async () => {
    const booted = await boot();
    const a = await stream(await subscribe(booted.request, 'kari', 'tab-00001'));
    const b = await stream(await subscribe(booted.request, 'per', 'tab-00002'));
    booted.log.advance(digdir, 'kort', [
      { op: 'set', node: 'card-1', attr: 'variant', value: 'tinted' },
    ]);
    await booted.platform.liveDrafts?.hub.announce(digdir, 'kort');
    for (const events of [a, b])
      expect(await events.until('entry')).toMatchObject({ entry: { revision: 1 } });
    await a.stop();
    await b.stop();
  });

  it('takes a proposal only with a change reason and shows it to everyone on the draft', async () => {
    const { request } = await boot();
    const events = await stream(await subscribe(request, 'per', 'tab-00002'));
    await events.next();
    const body = JSON.stringify({
      baseRevision: 0,
      ops: [{ op: 'set', node: 'card-1', attr: 'variant', value: 'plain' }],
      summary: 'Roligere kort',
    });
    const unreasoned = await request(`${draftPath()}/proposals`, 'kari', { method: 'POST', body });
    expect(unreasoned.status).toBe(400);
    const made = await request(`${draftPath()}/proposals`, 'kari', {
      method: 'POST',
      body,
      headers: { 'change-reason': reason },
    });
    expect(made.status).toBe(201);
    expect(made.headers.get('genai-task')).toBeTruthy();
    expect(await events.until('proposal')).toMatchObject({
      proposal: { kind: 'person', name: 'Kari Nordmann', summary: 'Roligere kort' },
    });
    await events.stop();
  });

  it('marks a proposal sent through the design connector as from Claude', async () => {
    const booted = await boot();
    const events = await stream(await subscribe(booted.request, 'per', 'tab-00002'));
    await events.next();
    const made = await actAsConnector(people.kari as Principal, (nonce) =>
      booted.app.request(`${draftPath()}/proposals`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'change-reason': reason,
          [connectorHeader]: nonce,
        },
        body: JSON.stringify({
          baseRevision: 0,
          ops: [{ op: 'remove', node: 'card-1' }],
        }),
      }),
    );
    expect(made.status).toBe(201);
    expect(await events.until('proposal')).toMatchObject({ proposal: { kind: 'claude' } });
    await events.stop();
  });

  it('refuses a proposal with no ops, too many ops or an op it does not know', async () => {
    const { request } = await boot();
    for (const ops of [
      [],
      Array.from({ length: 201 }, () => ({ op: 'remove', node: 'card-1' })),
      [{ op: 'eval', code: 'x' }],
    ]) {
      const made = await request(`${draftPath()}/proposals`, 'kari', {
        method: 'POST',
        body: JSON.stringify({ baseRevision: 0, ops }),
        headers: { 'change-reason': reason },
      });
      expect(made.status).toBe(400);
    }
  });

  it('closes a proposal once it is taken or dismissed, for everyone, and only in its organisation', async () => {
    const { request } = await boot();
    const made = await request(`${draftPath()}/proposals`, 'kari', {
      method: 'POST',
      body: JSON.stringify({ baseRevision: 0, ops: [{ op: 'remove', node: 'card-1' }] }),
      headers: { 'change-reason': reason },
    });
    const { id } = (await made.json()) as { id: string };
    const events = await stream(await subscribe(request, 'per', 'tab-00002'));
    expect(await events.next()).toMatchObject({ proposals: [{ id }] });
    const foreign = await request(
      `/tenants/${other}/blocks/${other}/kort/draft/proposals/${id}`,
      'ola',
      {
        method: 'DELETE',
        body: JSON.stringify({ outcome: 'dismissed' }),
        headers: { 'change-reason': reason },
      },
    );
    expect(foreign.status).not.toBe(204);
    const closed = await request(`${draftPath()}/proposals/${id}`, 'per', {
      method: 'DELETE',
      body: JSON.stringify({ outcome: 'accepted' }),
      headers: { 'change-reason': reason },
    });
    expect(closed.status).toBe(204);
    expect(closed.headers.get('genai-task')).toBeTruthy();
    expect(await events.until('proposal-closed')).toEqual({ type: 'proposal-closed', id });
    const again = await request(`${draftPath()}/proposals/${id}`, 'per', {
      method: 'DELETE',
      body: JSON.stringify({ outcome: 'accepted' }),
      headers: { 'change-reason': reason },
    });
    expect(again.status).toBe(404);
    await events.stop();
  });

  const propose = (request: Awaited<ReturnType<typeof boot>>['request']) =>
    request(`${draftPath()}/proposals`, 'kari', {
      method: 'POST',
      body: JSON.stringify({ baseRevision: 0, ops: [{ op: 'remove', node: 'card-1' }] }),
      headers: { 'change-reason': reason },
    });

  it('closes a proposal only with a change reason', async () => {
    const { request } = await boot();
    const { id } = (await (await propose(request)).json()) as { id: string };
    const unreasoned = await request(`${draftPath()}/proposals/${id}`, 'per', {
      method: 'DELETE',
      body: JSON.stringify({ outcome: 'dismissed' }),
    });
    expect(unreasoned.status).toBe(400);
  });

  it('answers 404, never 500, to the second of two people closing one proposal at once', async () => {
    const { request } = await boot();
    const { id } = (await (await propose(request)).json()) as { id: string };
    const close = (who: string) =>
      request(`${draftPath()}/proposals/${id}`, who, {
        method: 'DELETE',
        body: JSON.stringify({ outcome: 'dismissed' }),
        headers: { 'change-reason': reason },
      });
    const statuses = (await Promise.all([close('kari'), close('per')])).map((r) => r.status);
    expect(statuses.sort()).toEqual([204, 404]);
  });

  it('refuses proposing and closing in lockdown to someone who may only read then', async () => {
    const { request } = await boot({ lockdown: true });
    expect((await propose(request)).status).toBe(403);
    const closed = await request(`${draftPath()}/proposals/any-proposal-1`, 'per', {
      method: 'DELETE',
      body: JSON.stringify({ outcome: 'dismissed' }),
      headers: { 'change-reason': reason },
    });
    expect(closed.status).toBe(403);
  });

  it('answers 404 to presence, proposals and closing when the block has no draft', async () => {
    const { request } = await boot();
    const path = draftPath(digdir, digdir, 'ukjent');
    const calls: [string, RequestInit][] = [
      [
        `${path}/presence`,
        { method: 'PUT', body: JSON.stringify({ tab: 'tab-00001', selection: [] }) },
      ],
      [
        `${path}/proposals`,
        {
          method: 'POST',
          body: JSON.stringify({ baseRevision: 0, ops: [{ op: 'remove', node: 'card-1' }] }),
          headers: { 'change-reason': reason },
        },
      ],
      [
        `${path}/proposals/any-proposal-1`,
        {
          method: 'DELETE',
          body: JSON.stringify({ outcome: 'dismissed' }),
          headers: { 'change-reason': reason },
        },
      ],
    ];
    for (const [url, init] of calls) expect((await request(url, 'kari', init)).status).toBe(404);
  });

  it('refuses a 21st open proposal on one block with a problem type', async () => {
    const { request } = await boot();
    for (let i = 0; i < 20; i += 1) expect((await propose(request)).status).toBe(201);
    const full = await propose(request);
    expect(full.status).toBe(429);
    expect(await full.json()).toMatchObject({ type: 'urn:genai:problem:proposals-full' });
  });

  it('refuses presence over 4 KiB and a proposal over 64 KiB', async () => {
    const { request } = await boot();
    const presence = await request(`${draftPath()}/presence`, 'kari', {
      method: 'PUT',
      body: JSON.stringify({ tab: 'tab-00001', selection: [], pad: 'x'.repeat(5000) }),
    });
    expect(presence.status).toBe(413);
    const proposal = await request(`${draftPath()}/proposals`, 'kari', {
      method: 'POST',
      body: JSON.stringify({
        baseRevision: 0,
        ops: [{ op: 'setText', node: 'card-1', value: 'x'.repeat(70_000) }],
      }),
      headers: { 'change-reason': reason },
    });
    expect(proposal.status).toBe(413);
  });

  it('refuses a second proposal with an id already taken on the block', async () => {
    const { request } = await boot();
    const send = () =>
      request(`${draftPath()}/proposals`, 'kari', {
        method: 'POST',
        body: JSON.stringify({
          id: 'proposal-same',
          baseRevision: 0,
          ops: [{ op: 'remove', node: 'card-1' }],
        }),
        headers: { 'change-reason': reason },
      });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(409);
  });

  it('shows a proposal only on its own block', async () => {
    const { request, log } = await boot();
    log.start(digdir, 'liste', 'draft-0002');
    await propose(request);
    const elsewhere = await stream(
      await request(
        `${draftPath(digdir, digdir, 'liste')}/live?draft=draft-0002&since=0&tab=tab-00001`,
        'kari',
      ),
    );
    expect(await elsewhere.next()).toMatchObject({ type: 'hello', proposals: [] });
    await elsewhere.stop();
  });

  it('never marks a proposal from Claude on a connector header that is not the connector', async () => {
    const booted = await boot();
    const events = await stream(await subscribe(booted.request, 'per', 'tab-00002'));
    await events.next();
    const made = await booted.request(`${draftPath()}/proposals`, 'kari', {
      method: 'POST',
      body: JSON.stringify({ baseRevision: 0, ops: [{ op: 'remove', node: 'card-1' }] }),
      headers: { 'change-reason': reason, [connectorHeader]: 'forged-nonce' },
    });
    expect(made.status).toBe(201);
    expect(await events.until('proposal')).toMatchObject({ proposal: { kind: 'person' } });
    await events.stop();
  });

  it('lets a person say where they are in lockdown, since it changes nothing stored', async () => {
    const { request } = await boot({ lockdown: true });
    const put = await request(`${draftPath()}/presence`, 'kari', {
      method: 'PUT',
      body: JSON.stringify({ tab: 'tab-00001', selection: ['card-1'] }),
    });
    expect(put.status).toBe(204);
  });
});
