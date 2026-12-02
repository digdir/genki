import {
  createLiveDraft,
  type LiveDraft,
  type LiveEntry,
  type LiveSession,
} from '@genai/block-live';
import type { Principal } from '@genai/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { bootPlatform, digdir } from '../testkit.js';
import { fakeDraftLog, type FakeOp } from './live.test-utils.js';

const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir, name: 'Kari' },
  per: { kind: 'employee', issuer: 'test', subject: 'per', tenant: digdir, name: 'Per' },
  drift: { kind: 'operator', issuer: 'test', subject: 'drift', tenant: digdir, name: 'Ola Drift' },
};

type Doc = Record<string, Record<string, unknown>>;

const keyOf = (op: FakeOp) => (op.op === 'set' ? `${op.node}:${op.attr}` : op.node);
const nodeOf = (op: FakeOp) => op.node;

const applyOps = (doc: Doc, ops: FakeOp[]): Doc => {
  let next = structuredClone(doc);
  for (const op of ops)
    next =
      op.op === 'remove'
        ? Object.fromEntries(Object.entries(next).filter(([node]) => node !== op.node))
        : { ...next, [op.node]: { ...(next[op.node] ?? {}), [op.attr]: op.value } };
  return next;
};

const running: LiveDraft<FakeOp>[] = [];
afterEach(() => {
  for (const live of running.splice(0)) live.stop();
});

const boot = async () => {
  const log = fakeDraftLog();
  log.start(digdir, 'kort', 'draft-0001');
  const booted = await bootPlatform({ people, envFlags: ['blockStudio'], liveDrafts: { log } });
  const hub = booted.platform.liveDrafts?.hub;
  if (!hub) throw new Error('no live drafts');
  const write = async (input: { baseRevision: number; ops: FakeOp[]; client: string }) => {
    const missed = (await log.since(
      digdir,
      'kort',
      'draft-0001',
      input.baseRevision,
    )) as LiveEntry<FakeOp>[];
    const theirs = new Set(missed.flatMap((e) => e.ops.flatMap((op) => [keyOf(op), nodeOf(op)])));
    const clashes = input.ops.filter((op) => theirs.has(keyOf(op)) || theirs.has(nodeOf(op)));
    if (clashes.length > 0) return { ok: false as const, nodes: clashes.map(nodeOf) };
    const entry = log.advance(digdir, 'kort', input.ops, { client: input.client });
    await hub.announce(digdir, 'kort');
    return { ok: true as const, revision: entry.revision };
  };
  const person = (who: string) => {
    let confirmed: Doc = {};
    let revision = 0;
    let pending: { client: string; ops: FakeOp[] } | undefined;
    const conflicts: string[] = [];
    let sent = 0;
    const session: LiveSession<FakeOp> & {
      doc(): Doc;
      conflicts: string[];
      edit(ops: FakeOp[]): Promise<void>;
    } = {
      get revision() {
        return revision;
      },
      receive: (entries: LiveEntry<FakeOp>[]) => {
        for (const entry of entries) {
          confirmed = applyOps(confirmed, entry.ops);
          revision = entry.revision;
          if (pending && entry.client === pending.client) pending = undefined;
        }
      },
      applyAt: async (baseRevision, ops) => {
        const result = await write({ baseRevision, ops, client: `${who}-proposal` });
        return result.ok ? { ok: true } : { ok: false, conflicts: result.nodes };
      },
      doc: () => (pending ? applyOps(confirmed, pending.ops) : confirmed),
      conflicts,
      edit: async (ops) => {
        sent += 1;
        pending = { client: `${who}-change-${sent}`, ops };
        const result = await write({ baseRevision: revision, ops, client: pending.client });
        if (!result.ok) {
          conflicts.push(...result.nodes);
          pending = undefined;
        }
      },
    };
    const live = createLiveDraft<FakeOp>({
      tenant: digdir,
      block: 'kort',
      draft: 'draft-0001',
      session,
      fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        booted.app.request(String(input), {
          ...init,
          headers: { ...(init?.headers as Record<string, string>), authorization: `Bearer ${who}` },
        })) as typeof fetch,
      id: () => `${who}-tab-0001`,
    });
    running.push(live);
    return { session, live };
  };
  const propose = async (who: string, baseRevision: number, ops: FakeOp[]) => {
    const response = await booted.app.request(
      `/tenants/${digdir}/blocks/${digdir}/kort/draft/proposals`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${who}`,
          'content-type': 'application/json',
          'change-reason': 'Foreslår et roligere kort',
        },
        body: JSON.stringify({ baseRevision, ops }),
      },
    );
    expect(response.status).toBe(201);
  };
  return { person, log, propose, app: booted.app };
};

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((r) => setTimeout(r, 10));
  expect(check()).toBe(true);
};

describe('co-editing one draft', () => {
  it('merges edits two people make at once on different nodes, for both of them', async () => {
    const { person } = await boot();
    const kari = person('kari');
    const per = person('per');
    kari.live.start();
    per.live.start();
    await until(
      () => kari.live.getState().status === 'live' && per.live.getState().status === 'live',
    );
    await Promise.all([
      kari.session.edit([{ op: 'set', node: 'card-1', attr: 'variant', value: 'tinted' }]),
      per.session.edit([{ op: 'set', node: 'heading-1', attr: 'level', value: 2 }]),
    ]);
    const merged = { 'card-1': { variant: 'tinted' }, 'heading-1': { level: 2 } };
    await until(() => kari.session.revision === 2 && per.session.revision === 2);
    expect(kari.session.doc()).toEqual(merged);
    expect(per.session.doc()).toEqual(merged);
    expect([...kari.session.conflicts, ...per.session.conflicts]).toEqual([]);
  });

  it('delivers the first of two edits to one node to both people, so the second is sent from a stale revision', async () => {
    const { person } = await boot();
    const kari = person('kari');
    const per = person('per');
    kari.live.start();
    per.live.start();
    await until(
      () => kari.live.getState().status === 'live' && per.live.getState().status === 'live',
    );
    await kari.session.edit([{ op: 'set', node: 'card-1', attr: 'variant', value: 'tinted' }]);
    const stale = per.session.revision;
    expect(stale).toBe(0);
    await per.session.edit([{ op: 'set', node: 'card-1', attr: 'variant', value: 'plain' }]);
    await until(() => per.session.revision === 1 && kari.session.revision === 1);
    expect(per.session.conflicts).toEqual(['card-1']);
    expect(per.session.doc()).toEqual({ 'card-1': { variant: 'tinted' } });
    expect(kari.session.doc()).toEqual({ 'card-1': { variant: 'tinted' } });
  });

  it('refuses as a conflict a proposal based on revision N that changes a field another person edited after N', async () => {
    const { person, propose } = await boot();
    const kari = person('kari');
    const per = person('per');
    kari.live.start();
    per.live.start();
    await until(
      () => kari.live.getState().status === 'live' && per.live.getState().status === 'live',
    );
    await propose('kari', 0, [{ op: 'set', node: 'card-1', attr: 'variant', value: 'plain' }]);
    await until(() => per.live.getState().proposals.length === 1);
    await kari.session.edit([{ op: 'set', node: 'card-1', attr: 'variant', value: 'tinted' }]);
    await until(() => per.session.revision === 1);
    const [proposal] = per.live.getState().proposals;
    const taken = await per.live.accept(proposal?.id ?? '', 'Tok forslaget fra Claude');
    expect(taken).toEqual({ ok: false, conflicts: ['card-1'] });
    expect(per.live.getState().proposals.map((p) => p.id)).toEqual([proposal?.id]);
    expect(per.session.doc()).toEqual({ 'card-1': { variant: 'tinted' } });
    expect(kari.session.doc()).toEqual({ 'card-1': { variant: 'tinted' } });
  });

  it('catches up on what was done before a person connected', async () => {
    const { person } = await boot();
    const kari = person('kari');
    const per = person('per');
    kari.live.start();
    await until(() => kari.live.getState().status === 'live');
    await kari.session.edit([{ op: 'set', node: 'card-1', attr: 'variant', value: 'tinted' }]);
    await kari.session.edit([{ op: 'remove', node: 'heading-1' }]);
    await until(() => kari.session.revision === 2);
    per.live.start();
    await until(() => per.session.revision === 2);
    expect(per.session.doc()).toEqual({ 'card-1': { variant: 'tinted' } });
  });

  it('shows each person where the other is', async () => {
    const { person } = await boot();
    const kari = person('kari');
    const per = person('per');
    kari.live.start();
    per.live.start();
    await until(
      () => kari.live.getState().status === 'live' && per.live.getState().status === 'live',
    );
    kari.live.select(['card-1']);
    await until(() => per.live.getState().others.some((p) => p.selection.includes('card-1')));
    expect(per.live.getState().others).toMatchObject([{ name: 'Kari', selection: ['card-1'] }]);
  });

  it("never shows an operator's name to the organisation's people editing beside them", async () => {
    const { person, app } = await boot();
    const reason = await app.request(`/operator/tenants/${digdir}/content-reason`, {
      method: 'POST',
      headers: { authorization: 'Bearer drift', 'content-type': 'application/json' },
      body: JSON.stringify({ reason: 'hjelper med kortet etter avtale' }),
    });
    expect(reason.status).toBe(201);
    const drift = person('drift');
    const per = person('per');
    drift.live.start();
    per.live.start();
    await until(
      () => drift.live.getState().status === 'live' && per.live.getState().status === 'live',
    );
    drift.live.select(['card-1']);
    await until(() => per.live.getState().others.some((p) => p.selection.includes('card-1')));
    expect(JSON.stringify(per.live.getState().others)).not.toContain('Ola Drift');
  });
});
