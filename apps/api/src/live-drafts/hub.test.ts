import type { LiveEvent } from '@genai/block-live';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryLiveBus, type LiveBus } from './bus.js';
import { createLiveHub, type LiveHub, type LiveLimits } from './hub.js';
import { fakeDraftLog, fakeProposals, reader, type FakeOp } from './live.test-utils.js';

const digdir = '991825827';
const other = '310000001';
const hubs: LiveHub[] = [];

afterEach(() => {
  for (const hub of hubs.splice(0)) hub.close();
});

const setup = (limits: Partial<LiveLimits> = {}, now = () => 1_000_000) => {
  const bus = memoryLiveBus();
  const log = fakeDraftLog();
  const proposals = fakeProposals();
  const replica = (shared: LiveBus = bus) => {
    const hub = createLiveHub({ bus: shared, log, proposals, now, limits });
    hubs.push(hub);
    return hub;
  };
  log.start(digdir, 'kort', 'draft-0001');
  return { bus, log, proposals, replica };
};

const join = async (hub: LiveHub, input: Partial<Parameters<LiveHub['subscribe']>[0]> = {}) => {
  const result = await hub.subscribe({
    tenant: digdir,
    block: 'kort',
    draft: 'draft-0001',
    since: 0,
    peer: 'owner-a.tab-00001',
    owner: 'owner-a',
    ...input,
  });
  if (!result.ok) throw new Error(result.reason);
  return reader(result.subscription);
};

const revisions = (events: LiveEvent[]) =>
  events.flatMap((e) => (e.type === 'entry' ? [e.entry.revision] : []));

const set = (node: string, value: string): FakeOp => ({ op: 'set', node, attr: 'variant', value });

describe('live hub', () => {
  it('greets a subscriber with the draft revision, who is here and the open proposals', async () => {
    const { replica, log, proposals } = setup();
    log.advance(digdir, 'kort', [set('card-1', 'tinted')]);
    proposals.list.push({
      id: 'proposal-1',
      baseRevision: 1,
      ops: [set('card-1', 'plain')],
      kind: 'claude',
      at: '2026-11-29T10:00:00.000Z',
    });
    const events = await join(replica(), { since: 1 });
    expect(await events.next()).toMatchObject({
      type: 'hello',
      peer: 'owner-a.tab-00001',
      revision: 1,
      presence: [],
      proposals: [{ id: 'proposal-1', kind: 'claude' }],
    });
  });

  it('delivers every committed revision in order to subscribers on every replica', async () => {
    const { replica, log } = setup();
    const a = replica();
    const b = replica();
    const onA = await join(a);
    const onB = await join(b, { peer: 'owner-b.tab-00002', owner: 'owner-b' });
    log.advance(digdir, 'kort', [set('card-1', 'tinted')]);
    await a.announce(digdir, 'kort');
    log.advance(digdir, 'kort', [set('heading-1', 'large')]);
    await b.announce(digdir, 'kort');
    log.advance(digdir, 'kort', [set('card-1', 'plain')]);
    await a.announce(digdir, 'kort');
    for (const events of [onA, onB]) {
      await events.until('entry');
      await events.until('entry');
      await events.until('entry');
      expect(revisions(events.seen)).toEqual([1, 2, 3]);
    }
  });

  it('keeps edits on different nodes and on the same node, in commit order, for everyone', async () => {
    const { replica, log } = setup();
    const hub = replica();
    const events = await join(hub);
    log.advance(digdir, 'kort', [set('card-1', 'tinted')], { client: 'client-aaaa' });
    log.advance(digdir, 'kort', [set('heading-1', 'large')], { client: 'client-bbbb' });
    log.advance(digdir, 'kort', [set('card-1', 'plain')], { client: 'client-bbbb' });
    await hub.announce(digdir, 'kort');
    await hub.announce(digdir, 'kort');
    await events.until('entry');
    await events.until('entry');
    await events.until('entry');
    expect(
      events.seen.flatMap((e) => (e.type === 'entry' ? [[e.entry.client, e.entry.ops]] : [])),
    ).toEqual([
      ['client-aaaa', [set('card-1', 'tinted')]],
      ['client-bbbb', [set('heading-1', 'large')]],
      ['client-bbbb', [set('card-1', 'plain')]],
    ]);
  });

  it('never sends the inverse ops the store keeps for rebasing', async () => {
    const { replica, log } = setup();
    log.advance(digdir, 'kort', [set('card-1', 'tinted')], {
      inverse: [set('card-1', 'plain')],
    } as never);
    const events = await join(replica());
    const entry = await events.until('entry');
    expect(entry).toMatchObject({ entry: { revision: 1 } });
    expect(
      entry !== 'timeout' && entry !== 'done' && entry.type === 'entry' && 'inverse' in entry.entry,
    ).toBe(false);
  });

  it('replays what a reconnecting subscriber missed, from the revision it has', async () => {
    const { replica, log } = setup();
    const hub = replica();
    for (const node of ['a', 'b', 'c', 'd'])
      log.advance(digdir, 'kort', [set(`card-${node}`, 'x')]);
    const events = await join(hub, { since: 2 });
    await events.until('entry');
    await events.until('entry');
    expect(revisions(events.seen)).toEqual([3, 4]);
  });

  it('tells a subscriber to load the draft again when the log has a gap, and ends the stream', async () => {
    const { replica, log } = setup();
    const hub = replica();
    for (const node of ['a', 'b', 'c']) log.advance(digdir, 'kort', [set(`card-${node}`, 'x')]);
    log.drop(digdir, 'kort', 2);
    const events = await join(hub);
    expect(await events.until('resync')).toMatchObject({ type: 'resync' });
    expect(revisions(events.seen)).toEqual([1]);
    expect(await events.next()).toBe('done');
  });

  it('says the draft is gone when it was published or discarded and another one started', async () => {
    const { replica, log } = setup();
    const hub = replica();
    const events = await join(hub);
    await events.next();
    log.start(digdir, 'kort', 'draft-0002');
    await hub.announce(digdir, 'kort');
    expect(await events.until('gone')).toMatchObject({ type: 'gone' });
    expect(await events.next()).toBe('done');
  });

  it('says the draft is gone when it was removed', async () => {
    const { replica, log } = setup();
    const hub = replica();
    const events = await join(hub);
    await events.next();
    log.remove(digdir, 'kort');
    await hub.announce(digdir, 'kort');
    expect(await events.until('gone')).toMatchObject({ type: 'gone' });
  });

  it('refuses a subscription to a block without a draft', async () => {
    const { replica } = setup();
    const result = await replica().subscribe({
      tenant: digdir,
      block: 'ukjent',
      draft: 'draft-0001',
      since: 0,
      peer: 'owner-a.tab-00001',
      owner: 'owner-a',
    });
    expect(result).toEqual({ ok: false, reason: 'no-draft' });
  });

  it('never sends one organisation the changes or presence of a block with the same id in another', async () => {
    const { replica, log } = setup();
    log.start(other, 'kort', 'draft-0001');
    const hub = replica();
    const theirs = await join(hub, { tenant: other, peer: 'owner-z.tab-00009', owner: 'owner-z' });
    await theirs.next();
    log.advance(digdir, 'kort', [set('card-1', 'secret')]);
    await hub.announce(digdir, 'kort');
    await hub.present(digdir, 'kort', {
      peer: 'owner-a.tab-00001',
      name: 'Kari',
      kind: 'person',
      selection: ['card-1'],
      at: 1_000_000,
    });
    expect(await theirs.next(200)).toBe('timeout');
  });

  it('shows where others are and drops them when they stop saying so', async () => {
    let clock = 1_000_000;
    const { replica } = setup({ presenceMs: 300 }, () => clock);
    const a = replica();
    const b = replica();
    const watcher = await join(b, { peer: 'owner-b.tab-00002', owner: 'owner-b' });
    await watcher.next();
    await a.present(digdir, 'kort', {
      peer: 'owner-a.tab-00001',
      name: 'Kari',
      kind: 'person',
      selection: ['heading-1'],
      at: clock,
    });
    expect(await watcher.until('presence')).toMatchObject({
      presence: { peer: 'owner-a.tab-00001', name: 'Kari', selection: ['heading-1'] },
    });
    clock += 400;
    expect(await watcher.until('left', 1000)).toEqual({ type: 'left', peer: 'owner-a.tab-00001' });
  });

  it('limits how often one tab may say where it is', async () => {
    const { replica } = setup({ presencePerWindow: 2 });
    const hub = replica();
    const entry = {
      peer: 'owner-a.tab-00001',
      kind: 'person' as const,
      selection: [],
      at: 1_000_000,
    };
    expect(await hub.present(digdir, 'kort', entry)).toBe(true);
    expect(await hub.present(digdir, 'kort', entry)).toBe(true);
    expect(await hub.present(digdir, 'kort', entry)).toBe(false);
  });

  it('refuses more subscriptions than one person, one draft or one replica may hold', async () => {
    const { replica } = setup({ perOwner: 2, perDraft: 3, total: 4 });
    const hub = replica();
    await join(hub);
    await join(hub, { peer: 'owner-a.tab-00002' });
    await expect(join(hub, { peer: 'owner-a.tab-00003' })).rejects.toThrow('full');
    await join(hub, { peer: 'owner-b.tab-00001', owner: 'owner-b' });
    await expect(join(hub, { peer: 'owner-c.tab-00001', owner: 'owner-c' })).rejects.toThrow(
      'full',
    );
  });

  it('ends a subscriber that does not keep up instead of holding its events without bound', async () => {
    const { replica, log } = setup({ queue: 3 });
    const hub = replica();
    const result = await hub.subscribe({
      tenant: digdir,
      block: 'kort',
      draft: 'draft-0001',
      since: 0,
      peer: 'owner-a.tab-00001',
      owner: 'owner-a',
    });
    if (!result.ok) throw new Error('refused');
    for (const node of ['a', 'b', 'c', 'd', 'e'])
      log.advance(digdir, 'kort', [set(`card-${node}`, 'x')]);
    await hub.announce(digdir, 'kort');
    const events = reader(result.subscription);
    expect(await events.until('end')).toEqual({ type: 'end', reason: 'slow' });
    expect(await events.next()).toBe('done');
  });

  it('catches up on its own when a notification was lost', async () => {
    const { replica, log } = setup({ pollMs: 50 });
    const hub = replica();
    const events = await join(hub);
    log.advance(digdir, 'kort', [set('card-1', 'tinted')]);
    expect(await events.until('entry')).toMatchObject({ entry: { revision: 1 } });
  });

  it('catches up when the bus connection comes back', async () => {
    const { log, proposals } = setup();
    const reconnects = new Set<() => void>();
    const bus: LiveBus = {
      publish: async () => undefined,
      subscribe: () => () => undefined,
      onReconnect: (listener) => {
        reconnects.add(listener);
        return () => reconnects.delete(listener);
      },
    };
    const hub = createLiveHub({ bus, log, proposals });
    hubs.push(hub);
    const events = await join(hub);
    await events.next();
    log.advance(digdir, 'kort', [set('card-1', 'tinted')]);
    for (const listener of reconnects) listener();
    expect(await events.until('entry')).toMatchObject({ entry: { revision: 1 } });
  });

  it('shows a new proposal and closes it once it is taken or dismissed', async () => {
    const { replica, proposals } = setup();
    const hub = replica();
    const events = await join(hub);
    await events.next();
    proposals.list.push({
      id: 'proposal-1',
      baseRevision: 0,
      ops: [set('card-1', 'plain')],
      kind: 'claude',
      at: '2026-11-29T10:00:00.000Z',
    });
    await hub.proposalsChanged(digdir, 'kort');
    expect(await events.until('proposal')).toMatchObject({ proposal: { id: 'proposal-1' } });
    proposals.list.splice(0);
    await hub.proposalsChanged(digdir, 'kort');
    expect(await events.until('proposal-closed')).toEqual({
      type: 'proposal-closed',
      id: 'proposal-1',
    });
  });
});
