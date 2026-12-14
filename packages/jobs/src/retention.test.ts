import { MemoryKeptDocuments } from './kept-documents-memory.js';
import { describe, expect, it } from 'vitest';
import { textPart, type Event, type RiskClass, type Task } from '@genai/contracts';
import { platformSettings, SettingsRegistry, type CompiledCapability } from '@genai/definitions';
import {
  InMemoryEventLog,
  InMemoryOutsideRunRetention,
  InMemoryRetentionStore,
  InMemoryTaskStore,
  outsideRunTask,
  retentionPolicy,
} from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import { runDocumentFolder, serviceDocumentFolder } from './run-documents.js';
import { retentionFor } from './retention-policy.js';
import { purgeExpired, scheduleRetention } from './retention.js';
import { InMemoryTraceDeliveries } from './trace-deliveries.js';
import type { Clock } from './scheduler.js';

const tenant = '991825827';
const now = new Date('2026-10-12T03:17:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

const capability = (
  service: string,
  riskClass: RiskClass,
  settings: Record<string, unknown> = {},
) =>
  ({
    capability: {
      descriptor: { id: `${tenant}/${service}/default`, version: '1', oversight: { riskClass } },
      config: { settings },
    },
    service: { tenant, id: service, version: 1 },
    publicName: `${tenant}/${service}`,
    aliases: [],
  }) as unknown as CompiledCapability;

const taskOf = (id: string, service: string, endedDaysAgo?: number): Task => ({
  id,
  tenant,
  owner: 'kernel',
  status: endedDaysAgo === undefined ? 'running' : 'completed',
  principal: { kind: 'employee', id: 'kari' },
  service: {
    capability: { id: `${tenant}/${service}/default`, version: '1' },
    strategy: { id: 'single-call', version: '1' },
    configHash: 'x',
  },
  result: [textPart('hemmelig svar')],
  artifacts: [],
  usage: {},
  createdAt: daysAgo((endedDaysAgo ?? 0) + 1),
  ...(endedDaysAgo === undefined ? {} : { endedAt: daysAgo(endedDaysAgo) }),
});

const event = (task: string, type: string, data: unknown): Omit<Event, 'seq'> => ({
  type,
  v: 1,
  task,
  ts: now.toISOString(),
  data,
  actor: 'kernel',
});

const collect = async (log: InMemoryEventLog, task: string) => {
  const all: Event[] = [];
  for await (const e of log.read(task, 0, () => false)) all.push(e);
  return all;
};

const setup = async (tasks: Task[], capabilities: CompiledCapability[]) => {
  const log = new InMemoryEventLog();
  const store = new InMemoryTaskStore();
  for (const task of tasks) {
    await store.put({
      task,
      principal: { kind: 'employee', issuer: 'test', subject: 'kari' },
      lastSeq: 1,
    });
    await log.append(event(task.id, 'kernel.task.status', { status: 'completed' }));
    await log.append(event(task.id, 'kernel.result', [textPart('hemmelig svar')]));
  }
  const settings = new SettingsRegistry(platformSettings);
  const deps = {
    store: new InMemoryRetentionStore(log, store),
    settings,
    capabilities: async () => capabilities,
    now: () => now,
  };
  return { log, store, settings, deps };
};

describe('retention policy', () => {
  it('a high-risk service keeps content at least 183 days even when it chooses the transient class', () => {
    expect(
      retentionPolicy({ retentionClass: 'transient', riskClass: 'high', auditDays: 730 }),
    ).toMatchObject({ payloadDays: 183, envelopeDays: 730 });
    expect(
      retentionPolicy({ retentionClass: 'transient', riskClass: 'limited', auditDays: 730 }),
    ).toMatchObject({ payloadDays: 30 });
    expect(
      retentionPolicy({ retentionClass: 'transient', riskClass: 'minimal', auditDays: 730 }),
    ).toMatchObject({ payloadDays: 7 });
  });

  it('never keeps the audit envelope shorter than the content', () => {
    expect(
      retentionPolicy({ retentionClass: 'case', riskClass: 'minimal', auditDays: 200 }),
    ).toMatchObject({ payloadDays: 365, envelopeDays: 365 });
  });

  it('takes the retention class from the service settings over the tenant and the platform default', () => {
    const settings = new SettingsRegistry(platformSettings);
    settings.setTenant(tenant, 'retention.class', 'case');

    expect(retentionFor(settings, tenant, capability('svar', 'minimal'))).toMatchObject({
      retentionClass: 'case',
      payloadDays: 365,
    });
    expect(
      retentionFor(
        settings,
        tenant,
        capability('svar', 'minimal', { 'retention.class': 'transient' }),
      ),
    ).toMatchObject({ retentionClass: 'transient', payloadDays: 7 });
    expect(retentionFor(new SettingsRegistry(platformSettings), tenant, undefined)).toMatchObject({
      retentionClass: 'standard',
      payloadDays: 183,
      envelopeDays: 730,
    });
  });
});

describe('purging content that went to a trace sink', () => {
  it("marks a purged task's traces in the sink for deletion, and no other task's", async () => {
    const { deps } = await setup(
      [taskOf('fresh', 'svar', 10), taskOf('old', 'svar', 100)],
      [capability('svar', 'minimal')],
    );
    const deliveries = new InMemoryTraceDeliveries();
    await deliveries.record(
      [
        { tenant, sink: 'etaten', task: 'old', trace: 'trace-old' },
        { tenant, sink: 'etaten', task: 'fresh', trace: 'trace-fresh' },
      ],
      now.toISOString(),
    );

    const run = await purgeExpired({ ...deps, deliveries });

    expect(run.traceDeletes).toBe(1);
    expect((await deliveries.pending(10)).map((d) => d.trace)).toEqual(['trace-old']);
  });
});

describe('purging expired tasks', () => {
  it('drops the content after the retention class and keeps the envelope until the audit period ends', async () => {
    const { log, store, deps } = await setup(
      [taskOf('fresh', 'svar', 10), taskOf('old', 'svar', 100), taskOf('ancient', 'svar', 800)],
      [capability('svar', 'minimal')],
    );

    const run = await purgeExpired(deps);

    expect(run).toMatchObject({ payloads: 1, envelopes: 1 });
    expect((await collect(log, 'fresh')).map((e) => e.data)).toEqual([
      { status: 'completed' },
      [textPart('hemmelig svar')],
    ]);
    expect((await collect(log, 'old')).map((e) => e.data)).toEqual([
      { status: 'completed' },
      { erased: true },
    ]);
    expect((await store.get('old'))?.task.result).toBeUndefined();
    expect((await store.get('old'))?.principal.subject).toBe('erased');
    expect(await collect(log, 'ancient')).toEqual([]);
    expect(await store.get('ancient')).toBeUndefined();
  });

  it('purging twice changes nothing the second time', async () => {
    const { deps } = await setup(
      [taskOf('old', 'svar', 100), taskOf('ancient', 'svar', 800)],
      [capability('svar', 'minimal')],
    );

    await purgeExpired(deps);
    const again = await purgeExpired(deps);

    expect(again).toMatchObject({ payloads: 0, envelopes: 0 });
  });

  it('never purges a task that has not ended', async () => {
    const { log, deps } = await setup([taskOf('running', 'svar')], [capability('svar', 'minimal')]);

    await purgeExpired({ ...deps, now: () => new Date('2030-01-01T00:00:00Z') });

    expect(await collect(log, 'running')).toHaveLength(2);
  });

  it('keeps the content of a task whose service is gone as long as a high-risk one', async () => {
    const { log, deps } = await setup([taskOf('orphan', 'borte', 100)], []);

    const run = await purgeExpired(deps);

    expect(run.groups).toMatchObject([{ capability: `${tenant}/borte/default`, payloadDays: 183 }]);
    expect((await collect(log, 'orphan')).at(-1)?.data).toEqual([textPart('hemmelig svar')]);
  });
});

describe('purging expired conversations', () => {
  it('purges conversations by the retention period of the service they talk to', async () => {
    const { deps } = await setup([], [capability('svar', 'minimal'), capability('vedtak', 'high')]);
    const cutoffs: Record<string, string> = {};
    const threads = {
      agents: async () => ['svar', 'vedtak', 'borte'],
      purge: async (cutoff: { agent: string; before: Date }) => {
        cutoffs[cutoff.agent] = cutoff.before.toISOString();
        return 1;
      },
    };

    const run = await purgeExpired({ ...deps, threads });

    expect(run.conversations).toBe(3);
    expect(cutoffs).toEqual({
      svar: daysAgo(90),
      vedtak: daysAgo(183),
      borte: daysAgo(183),
    });
  });
});

describe("purging a purged conversation's files", () => {
  it("the retention purge deletes a purged conversation's file index", async () => {
    const { deps } = await setup([], [capability('svar', 'minimal')]);
    const store = new MemoryKeptDocuments(() => now);
    const file = await store.addConversationFile(tenant, {
      id: '55555555-5555-4555-8555-555555555555',
      conversation: 'gammel-samtale',
      folder: 'run-documents/x/conversations/c-gammel-samtale/u1',
      name: 'arsrapport.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });
    const kept = await store.addConversationFile(tenant, {
      id: '66666666-6666-4666-8666-666666666666',
      conversation: 'ny-samtale',
      folder: 'run-documents/x/conversations/c-ny-samtale/u2',
      name: 'notat.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });
    const sent: unknown[] = [];
    const threads = {
      agents: async () => ['svar'],
      purge: async (cutoff: { onRemoved?: (ids: string[]) => Promise<void> }) => {
        await cutoff.onRemoved?.(['gammel-samtale']);
        return 1;
      },
    };

    await purgeExpired({
      ...deps,
      threads,
      kept: {
        store,
        blobs: new InMemoryBlobStore(),
        sendDelete: async (job) => void sent.push(job),
      },
    });

    expect((await store.find(tenant, file.id))?.status).toBe('deleting');
    expect((await store.find(tenant, kept.id))?.status).toBe('reading');
    expect(sent).toContainEqual({ tenant, document: file.id });
  });

  it("a searched file is deleted once the service's retention period has passed since upload, also in a conversation still in use", async () => {
    const svar = capability('svar', 'minimal');
    const { deps, settings } = await setup([], [svar]);
    const days = retentionFor(settings, tenant, svar).payloadDays;
    const folder = runDocumentFolder(svar.capability.descriptor.id);
    let at = new Date(daysAgo(days + 1));
    const store = new MemoryKeptDocuments(() => at);
    const old = await store.addConversationFile(tenant, {
      id: '77777777-7777-4777-8777-777777777777',
      conversation: 'levende-samtale',
      folder: `${folder}/conversations/c-levende-samtale/u1`,
      name: 'arsrapport.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });
    at = new Date(daysAgo(days - 1));
    const recent = await store.addConversationFile(tenant, {
      id: '88888888-8888-4888-8888-888888888888',
      conversation: 'levende-samtale',
      folder: `${folder}/conversations/c-levende-samtale/u2`,
      name: 'notat.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });
    const sent: unknown[] = [];
    // The conversation has had a message today, so the thread purge removes nothing.
    const threads = { agents: async () => ['svar'], purge: async () => 0 };

    const run = await purgeExpired({
      ...deps,
      threads,
      kept: {
        store,
        blobs: new InMemoryBlobStore(),
        sendDelete: async (job) => void sent.push(job),
      },
    });

    expect((await store.find(tenant, old.id))?.status).toBe('deleting');
    expect((await store.find(tenant, old.id))?.deletedBy).toBe('retention');
    expect((await store.find(tenant, recent.id))?.status).toBe('reading');
    expect(sent).toEqual([{ tenant, document: old.id }]);
    expect(run.keptExpired).toBe(1);
  });
});

describe('purging the outside-run audit log', () => {
  const other = '889640782';
  const logDay = (owner: string, days: number) =>
    outsideRunTask(owner, new Date(now.getTime() - days * 86_400_000));

  const seedLog = async (log: InMemoryEventLog, owner: string, days: number[]) => {
    for (const d of days)
      await log.append({
        ...event(logDay(owner, d), 'kernel.gate.call', { operation: 'embed' }),
        audience: 'audit',
      });
  };

  const purgeLog = async (days: number[], auditDays?: number) => {
    const { log, settings, deps } = await setup([], [capability('svar', 'minimal')]);
    if (auditDays !== undefined) settings.setTenant(tenant, 'retention.auditDays', auditDays);
    await seedLog(log, tenant, days);
    await seedLog(log, other, [1000]);
    const outsideRun = new InMemoryOutsideRunRetention(log);
    const run = await purgeExpired({ ...deps, outsideRun });
    return { log, run, outsideRun, deps };
  };

  it("removes outside-run audit events after the tenant's audit retention", async () => {
    const { log, run } = await purgeLog([201, 400], 200);

    expect(run.outsideRunDays).toBe(2);
    expect(await collect(log, logDay(tenant, 201))).toEqual([]);
    expect(await collect(log, logDay(tenant, 400))).toEqual([]);
  });

  it("keeps outside-run audit events within the tenant's audit retention", async () => {
    const { log, run } = await purgeLog([0, 199, 200], 200);

    expect(run.outsideRunDays).toBe(0);
    for (const d of [0, 199, 200]) expect(await collect(log, logDay(tenant, d))).toHaveLength(1);
  });

  it("never removes another tenant's outside-run events", async () => {
    const { log } = await purgeLog([201], 200);

    expect(await collect(log, logDay(other, 1000))).toHaveLength(1);
  });

  it('uses the platform audit retention when a tenant sets none', async () => {
    const { log, run } = await purgeLog([729, 731]);

    expect(run.outsideRunDays).toBe(1);
    expect(await collect(log, logDay(tenant, 729))).toHaveLength(1);
    expect(await collect(log, logDay(tenant, 731))).toEqual([]);
  });

  it('purging the outside-run log twice changes nothing the second time', async () => {
    const { log, outsideRun, deps } = await purgeLog([0, 201], 200);

    const again = await purgeExpired({ ...deps, outsideRun });

    expect(again.outsideRunDays).toBe(0);
    expect(await collect(log, logDay(tenant, 0))).toHaveLength(1);
  });
});

describe('purging uploaded documents', () => {
  const upload = async (blobs: InMemoryBlobStore, service: string, name: string) => {
    const path = `${runDocumentFolder(`${tenant}/${service}/default`)}/${name}/brev.txt`;
    await blobs.put({ tenant, path }, new Uint8Array([1]), 'text/plain');
    return { tenant, path };
  };
  const blobsFrom = (ageDays: number) =>
    new InMemoryBlobStore(() => new Date(now.getTime() - ageDays * 86_400_000));

  it('deletes an uploaded document after the retention period of the service it was uploaded to', async () => {
    const { deps } = await setup([], [capability('svar', 'minimal')]);
    const blobs = blobsFrom(91);
    const key = await upload(blobs, 'svar', 'a');

    const run = await purgeExpired({ ...deps, documents: blobs });

    expect(run.documents).toBe(1);
    expect(await blobs.head(key)).toBeUndefined();
  });

  it('keeps an uploaded document that is still inside the retention period', async () => {
    const { deps } = await setup([], [capability('svar', 'minimal')]);
    const blobs = blobsFrom(89);
    const key = await upload(blobs, 'svar', 'a');

    const run = await purgeExpired({ ...deps, documents: blobs });

    expect(run.documents).toBe(0);
    expect(await blobs.head(key)).toBeDefined();
  });

  it('keeps an uploaded document of a high-risk service for at least 183 days', async () => {
    const { deps } = await setup(
      [],
      [capability('vedtak', 'high', { 'retention.class': 'transient' })],
    );
    const blobs = blobsFrom(100);
    const key = await upload(blobs, 'vedtak', 'a');

    await purgeExpired({ ...deps, documents: blobs });

    expect(await blobs.head(key)).toBeDefined();
  });

  it("keeps a pinned version's, a variant's and a service folder's upload by the service's own retention, never the tenant default", async () => {
    const { deps } = await setup(
      [],
      [capability('vedtak', 'high', { 'retention.class': 'transient' })],
    );
    const blobs = blobsFrom(100);
    const keys = [];
    for (const folder of [
      runDocumentFolder(`${tenant}/vedtak/default@3`),
      runDocumentFolder(`${tenant}/vedtak/kort`),
      serviceDocumentFolder(`${tenant}/vedtak/default.research@3`),
    ]) {
      const key = { tenant, path: `${folder}/a/brev.txt` };
      await blobs.put(key, new Uint8Array([1]), 'text/plain');
      keys.push(key);
    }

    await purgeExpired({ ...deps, documents: blobs });

    for (const key of keys) expect(await blobs.head(key)).toBeDefined();
  });

  it("purges a service folder's upload by the shortest retention among the service's variants", async () => {
    const short = capability('svar', 'minimal');
    const long = capability('svar', 'high');
    const variant = {
      ...long,
      capability: {
        ...long.capability,
        descriptor: { ...long.capability.descriptor, id: `${tenant}/svar/lang` },
      },
    } as CompiledCapability;
    const { deps } = await setup([], [variant, short]);
    const blobs = blobsFrom(91);
    const key = { tenant, path: `${serviceDocumentFolder(`${tenant}/svar/lang`)}/a/brev.txt` };
    await blobs.put(key, new Uint8Array([1]), 'text/plain');

    await purgeExpired({ ...deps, documents: blobs });

    expect(await blobs.head(key)).toBeUndefined();
  });

  it('documents of a conversation erased as idle are deleted in the same run', async () => {
    const { deps } = await setup([], [capability('svar', 'minimal')]);
    const blobs = blobsFrom(91);
    const key = await upload(blobs, 'svar', 'conversations/samtale-1/a');
    const erased: string[] = [];
    const threads = {
      agents: async () => ['svar'],
      purge: async (cutoff: { agent: string; before: Date }) => {
        erased.push(cutoff.before.toISOString());
        return 1;
      },
    };

    const run = await purgeExpired({ ...deps, threads, documents: blobs });

    expect(erased).toEqual([daysAgo(90)]);
    expect(run.documents).toBe(1);
    expect(await blobs.head(key)).toBeUndefined();
  });

  it('purging uploaded documents twice changes nothing the second time', async () => {
    const { deps } = await setup([], [capability('svar', 'minimal')]);
    const blobs = blobsFrom(91);
    await upload(blobs, 'svar', 'a');
    await purgeExpired({ ...deps, documents: blobs });

    expect((await purgeExpired({ ...deps, documents: blobs })).documents).toBe(0);
  });
});

describe('the scheduled purge', () => {
  const manualClock = () => {
    const timers: (() => void)[] = [];
    const clock: Clock = {
      now: () => now,
      setTimer: (_at, run) => {
        timers.push(run);
        return () => undefined;
      },
    };
    return { clock, fire: () => timers.shift()?.() };
  };

  it('purges only on the worker that holds the lease', async () => {
    const { deps } = await setup([taskOf('old', 'svar', 100)], [capability('svar', 'minimal')]);
    const runs: number[] = [];
    const follower = manualClock();
    const leader = manualClock();
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

    const idle = scheduleRetention({
      ...deps,
      clock: follower.clock,
      active: async () => false,
      onRun: (run) => runs.push(run.payloads),
    });
    const active = scheduleRetention({
      ...deps,
      clock: leader.clock,
      active: async () => true,
      onRun: (run) => runs.push(run.payloads),
    });
    follower.fire();
    leader.fire();
    await settle();
    idle.stop();
    active.stop();

    expect(runs).toEqual([1]);
  });

  it('works through the deletes owed to trace sinks after every purge, also one that failed', async () => {
    const { deps } = await setup([taskOf('old', 'svar', 100)], [capability('svar', 'minimal')]);
    const afterPurge: string[] = [];
    const leader = manualClock();
    const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

    const failing = scheduleRetention({
      ...deps,
      store: {
        groups: () => deps.store.groups(),
        purge: () => Promise.reject(new Error('the database is down')),
      },
      clock: leader.clock,
      afterPurge: async () => {
        afterPurge.push('deletes');
      },
      onError: () => undefined,
    });
    leader.fire();
    await settle();
    failing.stop();

    expect(afterPurge).toEqual(['deletes']);
  });
});
