import { describe, expect, it } from 'vitest';
import type { Event } from '@genai/contracts';
import {
  createGate,
  envSecrets,
  InMemoryEventLog,
  outsideRunTask,
  type GateOptions,
  type PortContext,
} from '@genai/kernel';
import { EmbeddingRouter } from '@genai/port-embedding';
import { fakeEmbeddingAdapter } from '@genai/port-embedding/testing';
import { outsideRun } from './outside-run.js';

const tenant = '999888777';
const at = new Date('2026-11-03T10:00:00Z');

const embedders = (
  log: InMemoryEventLog,
  gate: Partial<GateOptions> = {},
  adapter = fakeEmbeddingAdapter(),
) =>
  new EmbeddingRouter({
    gate: createGate({ outside: outsideRun(log, () => at), ...gate }),
    catalog: {
      endpoints: {
        local: {
          baseURL: 'https://embed.example',
          auth: { kind: 'api-key', secret: 'secret://env/k' },
          families: { fake: '' },
        },
      },
      models: [
        {
          id: 'local/small',
          endpoint: 'local',
          deployment: 'd',
          residency: 'norway',
          apis: { embed: 'fake/embeddings@1' },
          embed: { dimensions: 4 },
        },
      ],
    },
    adapters: [adapter],
    secrets: envSecrets({ K: 'k' }),
  });

const read = async (log: InMemoryEventLog, task: string) => {
  const events: Event[] = [];
  for await (const event of log.read(task, 0, () => false)) events.push(event);
  return events;
};

describe('calls outside a run', () => {
  it("writes kernel.gate.call and kernel.usage for a search embedding to the tenant's log for the day", async () => {
    const log = new InMemoryEventLog();
    const ctx: PortContext = {
      tenant,
      principal: { kind: 'agency-system', issuer: 'platform', subject: 'search' },
      task: 'search',
      signal: new AbortController().signal,
      meter: async () => undefined,
    };

    await embedders(log)
      .open({ kind: 'embedder', id: 'local/small' }, ctx)
      .embed(['Hva er fristen?']);

    const events = await read(log, outsideRunTask(tenant, at));
    expect(events.map((e) => [e.type, e.audience])).toEqual([
      ['kernel.usage', 'audit'],
      ['kernel.gate.call', 'audit'],
    ]);
    expect(events[0]?.data).toMatchObject({
      task: 'search',
      model: { kind: 'embedder', id: 'local/small' },
      usage: { requests: 1 },
    });
    expect(events[1]?.data).toMatchObject({ port: 'embedding', outcome: 'ok', task: 'search' });
    expect(JSON.stringify(events)).not.toContain('fristen');
  });

  it("names the principal on every kernel.gate.call outside a run, as a run's task does", async () => {
    const log = new InMemoryEventLog();
    const ctx: PortContext = {
      tenant,
      principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant },
      task: 'dataset-search',
      signal: new AbortController().signal,
      meter: async () => undefined,
    };
    const model = { kind: 'embedder', id: 'local/small' };
    const call = (gate: Partial<GateOptions>, adapter = fakeEmbeddingAdapter()) =>
      embedders(log, gate, adapter).open(model, ctx).embed(['hei']);
    const down = fakeEmbeddingAdapter(undefined, () => {
      throw new Error('down');
    });

    await call({});
    await expect(call({}, down)).rejects.toThrow();
    await expect(call({ quota: async () => 'spent' })).rejects.toThrow('spent');

    const calls = (await read(log, outsideRunTask(tenant, at))).filter(
      (e) => e.type === 'kernel.gate.call',
    );
    const principal = { kind: 'employee', id: '["test","kari"]', tenant };
    expect(calls.map((e) => e.data)).toMatchObject([
      { outcome: 'ok', principal },
      { outcome: 'failed', principal },
      { outcome: 'refused', principal },
    ]);
  });

  it('names the person behind a platform principal beside it', async () => {
    const log = new InMemoryEventLog();
    const ctx: PortContext = {
      tenant,
      principal: {
        kind: 'agency-system',
        issuer: 'platform',
        subject: 'capability-check',
        tenant,
        actor: { kind: 'operator', issuer: 'test', subject: 'drift' },
      },
      task: 'capability-check',
      signal: new AbortController().signal,
      meter: async () => undefined,
    };

    await embedders(log).open({ kind: 'embedder', id: 'local/small' }, ctx).embed(['hei']);

    const [, call] = await read(log, outsideRunTask(tenant, at));
    expect(call?.data).toMatchObject({
      principal: { kind: 'agency-system', id: '["platform","capability-check"]', tenant },
      actor: { kind: 'operator', id: '["test","drift"]' },
    });
  });

  it("keeps the principal's and its actor's name, email and roles out of the outside-run log", async () => {
    const log = new InMemoryEventLog();
    const ctx: PortContext = {
      tenant,
      principal: {
        kind: 'employee',
        issuer: 'test',
        subject: 'kari',
        tenant,
        name: 'Kari Nordmann',
        email: 'kari@example.no',
        roles: ['tenant-admin'],
        actor: {
          kind: 'operator',
          issuer: 'test',
          subject: 'drift',
          name: 'Ola Hansen',
          email: 'ola@example.no',
          roles: ['platform-admin'],
        },
      },
      task: 'dataset-search',
      signal: new AbortController().signal,
      meter: async () => undefined,
    };

    await embedders(log).open({ kind: 'embedder', id: 'local/small' }, ctx).embed(['hei']);

    const events = await read(log, outsideRunTask(tenant, at));
    expect(events.map((e) => e.type)).toEqual(['kernel.usage', 'kernel.gate.call']);
    const { principal, actor } = events[1]?.data as { principal?: unknown; actor?: unknown };
    expect(principal).toEqual({ kind: 'employee', id: '["test","kari"]', tenant });
    expect(actor).toEqual({ kind: 'operator', id: '["test","drift"]' });
    expect(JSON.stringify(events)).not.toMatch(
      /Nordmann|Hansen|example\.no|tenant-admin|platform-admin/,
    );
  });

  it('leaves a call inside a run to the run', async () => {
    const log = new InMemoryEventLog();
    const audit: unknown[] = [];
    const ctx: PortContext = {
      tenant,
      principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant },
      task: 't1',
      signal: new AbortController().signal,
      meter: async () => undefined,
      audit: async (record) => {
        audit.push(record);
      },
    };

    await embedders(log).open({ kind: 'embedder', id: 'local/small' }, ctx).embed(['hei']);

    expect(audit).toHaveLength(1);
    expect(await read(log, outsideRunTask(tenant, at))).toEqual([]);
  });
});

describe('usage outside a run', () => {
  it('keeps how a model call ended on its usage event', async () => {
    const log = new InMemoryEventLog();
    const ctx = {
      tenant,
      task: 'search',
      principal: { kind: 'service', id: 'search', tenant },
      signal: new AbortController().signal,
      meter: async () => undefined,
    } as unknown as PortContext;

    await outsideRun(log, () => at).meter(
      ctx,
      { inputTokens: 3 },
      { kind: 'model', id: 'claude' },
      { finishReason: 'content_filter', refusalCategory: 'cyber' },
    );

    const events: Event[] = [];
    for await (const e of log.read(outsideRunTask(tenant, at), 0, () => false)) events.push(e);
    expect(events[0]?.data).toMatchObject({
      finishReason: 'content_filter',
      refusalCategory: 'cyber',
    });
  });
});
