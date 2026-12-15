import { describe, expect, it } from 'vitest';
import { textPart, type CapabilityDescriptor, type Event, type Principal } from '@genai/contracts';
import {
  CapabilityRegistry,
  createKernel,
  InMemoryEventLog,
  InMemoryStateStore,
  InMemoryTaskStore,
  KernelError,
  type Capability,
  type Emitted,
  type EventLog,
  type InvocationContext,
  type KernelOptions,
  type PolicyDecisionPoint,
  type Strategy,
  type TaskStore,
} from './index.js';

const kari: Principal = {
  kind: 'employee',
  issuer: 'ansattporten',
  subject: 'kari',
  tenant: '999888777',
};
const ola: Principal = {
  kind: 'employee',
  issuer: 'ansattporten',
  subject: 'ola',
  tenant: '111222333',
};
const kariElsewhere: Principal = { ...kari, tenant: '111222333' };
const leader: Principal = { ...kari, subject: 'leder' };

const allowAll: PolicyDecisionPoint = { decide: async () => ({ allow: true }) };

const descriptor = (
  id: string,
  extra: Partial<CapabilityDescriptor> = {},
): CapabilityDescriptor => ({
  id,
  version: '1',
  tenant: '999888777',
  title: id,
  description: id,
  input: {},
  interaction: ['stream'],
  accepts: ['text/plain'],
  produces: ['text/plain'],
  emits: [],
  oversight: { interrupts: false, riskClass: 'minimal', aiDisclosure: 'KI-generert' },
  ...extra,
});

const strategy = (
  id: string,
  run: (ctx: InvocationContext) => AsyncIterable<Emitted>,
  extra: Partial<Strategy> = {},
): Strategy => ({
  id,
  version: '1',
  requires: { kernel: 1, ports: [], features: [] },
  run,
  ...extra,
});

const capability = (
  id: string,
  strategyId: string,
  extra: Partial<Capability> = {},
): Capability => ({
  descriptor: descriptor(id),
  strategy: { id: strategyId, version: '1' },
  config: {},
  grants: [],
  ...extra,
});

const kernelWith = (overrides: Partial<KernelOptions>) => {
  let n = 0;
  return createKernel({
    strategies: [],
    capabilities: [],
    ports: {},
    policy: allowAll,
    newId: () => `t${++n}`,
    now: () => new Date('2026-10-06T08:00:00Z'),
    ...overrides,
  });
};

const collect = async (events: AsyncIterable<Event>) => {
  const all: Event[] = [];
  for await (const e of events) all.push(e);
  return all;
};

const statuses = (events: Event[]) =>
  events
    .filter((e) => e.type === 'kernel.task.status')
    .map((e) => (e.data as { status: string }).status);

const never = () => new Promise<never>(() => undefined);

class SlowLog implements EventLog {
  readonly inner = new InMemoryEventLog();
  async append(event: Omit<Event, 'seq'>) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return this.inner.append(event);
  }
  read(task: string, fromSeq: number, isLive: () => boolean) {
    return this.inner.read(task, fromSeq, isLive);
  }
  wake(task: string) {
    this.inner.wake(task);
  }
}

describe('kernel: running a task', () => {
  it('stamps strategy events and completes with the result, hiding audit events from the client stream', async () => {
    const echo = strategy('echo', async function* () {
      yield { type: 'kernel.part.delta', data: { text: 'He' } };
      yield { type: 'kernel.result', data: [textPart('Hei')] };
    });
    const kernel = kernelWith({ strategies: [echo], capabilities: [capability('ka', 'echo')] });

    const run = await kernel.invoke(kari, 'ka', { parts: [textPart('hei')] });
    const events = await collect(run.events);

    expect(events.map((e) => e.type)).toEqual([
      'kernel.task.status',
      'kernel.task.status',
      'kernel.part.delta',
      'kernel.result',
      'kernel.task.status',
    ]);
    expect(events.find((e) => e.type === 'kernel.part.delta')?.actor).toBe('strategy');
    expect(await run.result).toEqual([textPart('Hei')]);
    expect((await kernel.task(kari, run.task)).status).toBe('completed');
  });

  it('records the input and the service provenance for audit', async () => {
    const echo = strategy('echo', async function* () {
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [echo],
      capabilities: [capability('ka', 'echo', { config: { b: 1, a: 2 } })],
    });

    const run = await kernel.invoke(kari, 'ka', { parts: [textPart('hei')] });
    await run.result;
    const audit = await collect(await kernel.events(kari, run.task, { audience: 'audit' }));
    const task = await kernel.task(kari, run.task);

    expect(audit.find((e) => e.type === 'kernel.task.input')?.data).toEqual({
      input: { parts: [textPart('hei')] },
    });
    expect(task.service.strategy).toEqual({ id: 'echo', version: '1' });
    expect(task.service.configHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('records the frontend a confined caller came through, and none for a caller who is not', async () => {
    const echo = strategy('echo', async function* () {
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({ strategies: [echo], capabilities: [capability('ka', 'echo')] });
    const throughIntranet: Principal = {
      ...kari,
      confinedTo: { tenant: kari.tenant ?? '', service: 'ka', client: 'intranettet' },
    };

    const confined = await kernel.invoke(throughIntranet, 'ka', { parts: [textPart('hei')] });
    const direct = await kernel.invoke(kari, 'ka', { parts: [textPart('hei')] });
    await Promise.all([confined.result, direct.result]);

    expect((await kernel.task(throughIntranet, confined.task)).service.frontend).toBe(
      'intranettet',
    );
    expect((await kernel.task(kari, direct.task)).service).not.toHaveProperty('frontend');
  });

  it('records the evaluation context beside a sub-task input, never in it, and never gives it to the strategy', async () => {
    const seen: unknown[] = [];
    const answer = {
      ...strategy('answer', async function* () {
        yield { type: 'kernel.result', data: [] };
      }),
      run: async function* (_ctx: unknown, input: unknown) {
        seen.push(input);
        yield { type: 'kernel.result' as const, data: [textPart('Fristen er 1. mai.')] };
      },
    };
    const evaluation = {
      run: { id: 'run-1', name: 'svar-frister v1' },
      case: { id: 'o1', repeat: 0, split: 'train' as const },
      sink: 'etaten',
    };
    const evalRun = strategy('eval', async function* (ctx) {
      const child = await ctx.invoke(
        'ka',
        { parts: [textPart('Når er fristen?')] },
        { evaluation },
      );
      yield { type: 'kernel.result', data: await child.result };
    });
    const kernel = kernelWith({
      strategies: [
        answer,
        { ...evalRun, requires: { kernel: 1, ports: [], features: ['subinvoke'] } },
      ],
      capabilities: [capability('ka', 'answer'), capability('eval', 'eval')],
    });

    const run = await kernel.invoke(kari, 'eval', {});
    await run.result;
    const spawned = (
      await collect(await kernel.events(kari, run.task, { audience: 'audit' }))
    ).find((e) => e.type === 'kernel.task.spawned');
    const child = String((spawned?.data as { child?: unknown } | undefined)?.child);
    const audit = await collect(await kernel.events(kari, child, { audience: 'audit' }));

    expect(audit.find((e) => e.type === 'kernel.task.input')?.data).toEqual({
      input: { parts: [textPart('Når er fristen?')] },
      evaluation,
    });
    expect(seen).toEqual([{ parts: [textPart('Når er fristen?')] }]);
  });

  it('records the files a question waited on beside its input, never in it, and never gives them to the strategy', async () => {
    const seen: unknown[] = [];
    const answer = {
      ...strategy('answer', async function* () {
        yield { type: 'kernel.result', data: [] };
      }),
      run: async function* (_ctx: unknown, input: unknown) {
        seen.push(input);
        yield { type: 'kernel.result' as const, data: [] };
      },
    };
    const kernel = kernelWith({ strategies: [answer], capabilities: [capability('ka', 'answer')] });
    const reading = {
      waitedMs: 79_000,
      files: [
        { name: 'rapport.pdf', by: 'docling' as const, queuedMs: 0, readMs: 78_000, busyWaits: 1 },
      ],
    };

    const run = await kernel.invoke(
      kari,
      'ka',
      { parts: [textPart('Hva står i rapporten?')] },
      { reading },
    );
    await run.result;
    const audit = await collect(await kernel.events(kari, run.task, { audience: 'audit' }));

    expect(audit.find((e) => e.type === 'kernel.task.input')?.data).toEqual({
      input: { parts: [textPart('Hva står i rapporten?')] },
      reading,
    });
    expect(seen).toEqual([{ parts: [textPart('Hva står i rapporten?')] }]);
  });

  it('fails a task whose strategy throws before it yields anything, and ends its readers', async () => {
    const broken = strategy('broken', () => {
      throw new Error('boom');
    });
    const kernel = kernelWith({ strategies: [broken], capabilities: [capability('ka', 'broken')] });

    const run = await kernel.invoke(kari, 'ka', {});
    const events = await collect(run.events);

    expect(statuses(events)).toEqual(['queued', 'running', 'failed']);
    await expect(run.result).rejects.toThrow('boom');
  });

  it('shows clients a generic error and keeps the detail for audit', async () => {
    const leaky = strategy('leaky', async function* () {
      yield* [];
      throw new Error('provider said: key sk-123 is invalid');
    });
    const kernel = kernelWith({ strategies: [leaky], capabilities: [capability('ka', 'leaky')] });

    const run = await kernel.invoke(kari, 'ka', {});
    const client = await collect(run.events);
    const audit = await collect(await kernel.events(kari, run.task, { audience: 'audit' }));

    const clientErrors = client.filter((e) => e.type === 'kernel.error').map((e) => e.data);
    expect(clientErrors).toEqual([{ code: 'strategy_error', message: 'the service failed' }]);
    expect(JSON.stringify(audit)).toContain('sk-123');
  });

  it('delivers the final status to a reader even when the event log is asynchronous', async () => {
    const echo = strategy('echo', async function* () {
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [echo],
      capabilities: [capability('ka', 'echo')],
      log: new SlowLog(),
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await expect
      .poll(async () => (await kernel.task(kari, run.task)).status, { interval: 1 })
      .toBe('completed');
    const replay = await collect(await kernel.events(kari, run.task));

    expect(statuses(replay)).toEqual(['queued', 'running', 'completed']);
  });

  it('clamps a negative sequence number instead of replaying out of order', async () => {
    const echo = strategy('echo', async function* () {
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({ strategies: [echo], capabilities: [capability('ka', 'echo')] });

    const run = await kernel.invoke(kari, 'ka', {});
    await run.result;
    const replay = await collect(
      await kernel.events(kari, run.task, { fromSeq: -1, audience: 'audit' }),
    );

    expect(replay.map((e) => e.seq)).toEqual([...replay.keys()]);
  });
});

describe('kernel: policy and tenants', () => {
  it('refuses an invocation the policy denies, before any task exists', async () => {
    const kernel = kernelWith({
      strategies: [strategy('noop', async function* () {})],
      capabilities: [capability('ka', 'noop')],
      policy: { decide: async () => ({ allow: false, reason: 'no access in Altinn' }) },
    });

    await expect(kernel.invoke(kari, 'ka', {})).rejects.toMatchObject({ code: 'forbidden' });
    await expect(kernel.task(kari, 't1')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses a run at the monthly token quota before any task exists, and leaves the calls inside a run to the gate', async () => {
    const asked: { tenant: string; capability?: string }[] = [];
    let spent = false;
    const parent = strategy('parent', async function* (ctx) {
      spent = true;
      const child = await ctx.invoke('ka', {});
      yield { type: 'kernel.result', data: await child.result };
    });
    const kernel = kernelWith({
      strategies: [
        strategy('noop', async function* () {
          yield { type: 'kernel.result', data: [] };
        }),
        { ...parent, requires: { kernel: 1, ports: [], features: ['subinvoke'] } },
      ],
      capabilities: [capability('ka', 'noop'), capability('eval', 'parent')],
      quota: async (call) => {
        asked.push(call);
        return spent ? 'the monthly token quota is used up' : undefined;
      },
    });

    await (
      await kernel.invoke(kari, 'eval', {})
    ).result;
    const refused = kernel.invoke(kari, 'ka', {});

    await expect(refused).rejects.toMatchObject({ code: 'quota_exhausted' });
    expect(asked).toEqual([
      { tenant: '999888777', capability: 'eval', principal: kari, run: true, task: 't1' },
      { tenant: '999888777', capability: 'ka', principal: kari, run: true, task: 't3' },
    ]);
    await expect(kernel.task(kari, 't3')).rejects.toMatchObject({ code: 'not_found' });
  });

  it("refuses another tenant's capability unless it is shared with that tenant", async () => {
    const kernel = kernelWith({
      strategies: [strategy('noop', async function* () {})],
      capabilities: [capability('ka', 'noop')],
    });

    await expect(kernel.invoke(ola, 'ka', {})).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('attributes a shared capability to the calling tenant and records the owner separately', async () => {
    const echo = strategy('echo', async function* () {
      yield { type: 'kernel.result', data: [] };
    });
    const shared = capability('klarsprak', 'echo', {
      descriptor: descriptor('klarsprak', { tenant: 'digdir', availableTo: '*' }),
    });
    const kernel = kernelWith({ strategies: [echo], capabilities: [shared] });

    const run = await kernel.invoke(ola, 'klarsprak', {});
    await run.result;
    const task = await kernel.task(ola, run.task);

    expect(task.tenant).toBe('111222333');
    expect(task.owner).toBe('digdir');
  });

  it('gives the strategy the user\u2019s own instructions the server read for the run, beside the input', async () => {
    const seen: (string | undefined)[] = [];
    const tell = strategy('tell', async function* (ctx) {
      seen.push(ctx.userInstructions);
      yield { type: 'kernel.result', data: [textPart('ok')] };
    });
    const kernel = kernelWith({ strategies: [tell], capabilities: [capability('ka', 'tell')] });

    await (
      await kernel.invoke(
        kari,
        'ka',
        { data: { query: 'Hva er fristen?' } },
        { thread: 'th1', userInstructions: 'Svar i punkter.' },
      )
    ).result;
    await (
      await kernel.invoke(kari, 'ka', { data: {} }, { thread: 'th1' })
    ).result;

    expect(seen).toEqual(['Svar i punkter.', undefined]);
  });

  it('gives the strategy the user context the server read for the run, and none when it read none', async () => {
    const seen: unknown[] = [];
    const tell = strategy('tell', async function* (ctx) {
      seen.push(ctx.userContext);
      yield { type: 'kernel.result', data: [textPart('ok')] };
    });
    const kernel = kernelWith({ strategies: [tell], capabilities: [capability('ka', 'tell')] });
    const userContext = {
      about: { role: 'Rådgiver', subjects: ['Datadeling'] },
      memories: ['Jobber med datadeling i kommunene'],
    };

    await (
      await kernel.invoke(kari, 'ka', { data: {} }, { thread: 'th1', userContext })
    ).result;
    await (
      await kernel.invoke(kari, 'ka', { data: {} }, { thread: 'th1' })
    ).result;

    expect(seen).toEqual([userContext, undefined]);
  });

  it('keeps thread state apart for different principals and tenants that send the same thread id', async () => {
    const notes = strategy('notes', async function* (ctx) {
      const before = await ctx.state.get<string>('thread', 'notes');
      if (!before) await ctx.state.put('thread', 'notes', `notat fra ${ctx.principal.subject}`);
      yield { type: 'kernel.result', data: [textPart(before?.value ?? 'tom')] };
    });
    const shared = capability('ka', 'notes', {
      descriptor: descriptor('ka', { availableTo: '*' }),
    });
    const kernel = kernelWith({ strategies: [notes], capabilities: [shared] });

    await (
      await kernel.invoke(kari, 'ka', {}, { thread: 'th1' })
    ).result;
    const olaRun = await kernel.invoke(ola, 'ka', {}, { thread: 'th1' });
    const kariAgain = await kernel.invoke(kari, 'ka', {}, { thread: 'th1' });

    expect(await olaRun.result).toEqual([textPart('tom')]);
    expect(await kariAgain.result).toEqual([textPart('notat fra kari')]);
  });

  it('keeps principal state apart when the same person acts for another tenant', async () => {
    const memo = strategy('memo', async function* (ctx) {
      const before = await ctx.state.get<string>('principal', 'memo');
      await ctx.state.put('principal', 'memo', ctx.tenant);
      yield { type: 'kernel.result', data: [textPart(before?.value ?? 'tom')] };
    });
    const shared = capability('ka', 'memo', { descriptor: descriptor('ka', { availableTo: '*' }) });
    const kernel = kernelWith({ strategies: [memo], capabilities: [shared] });

    await (
      await kernel.invoke(kari, 'ka', {})
    ).result;
    const elsewhere = await kernel.invoke(kariElsewhere, 'ka', {});

    expect(await elsewhere.result).toEqual([textPart('tom')]);
  });

  it('lets a strategy reach only the ports and refs its capability was granted, and gives providers a context', async () => {
    const kudos = { kind: 'dataset', id: 'kudos', tenant: '999888777' };
    const secret = { kind: 'dataset', id: 'secret', tenant: '999888777' };
    const opened: string[] = [];
    let denied: unknown;

    const reader = strategy(
      'reader',
      async function* (ctx) {
        const search = await ctx.use<{ search(): Promise<void> }>('knowledge', kudos);
        await search.search();
        try {
          await ctx.use('knowledge', secret);
        } catch (e) {
          denied = e;
        }
        yield { type: 'kernel.result', data: [] };
      },
      { requires: { kernel: 1, ports: ['knowledge'], features: [] } },
    );
    const kernel = kernelWith({
      strategies: [reader],
      capabilities: [capability('ka', 'reader', { grants: [{ port: 'knowledge', ref: kudos }] })],
      ports: {
        knowledge: {
          open: (ref, ctx) => ({
            search: async () => {
              opened.push(`${ctx.tenant}:${ref.id}`);
              await ctx.meter({ requests: 1 });
            },
          }),
        },
      },
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await run.result;
    const audit = await collect(await kernel.events(kari, run.task, { audience: 'audit' }));

    expect(opened).toEqual(['999888777:kudos']);
    expect(denied).toBeInstanceOf(KernelError);
    expect(audit.filter((e) => e.type === 'kernel.resource.used').map((e) => e.data)).toEqual([
      { port: 'knowledge', ref: kudos },
    ]);
    expect((await kernel.task(kari, run.task)).usage).toEqual({ requests: 1 });
  });

  it('records each model deployment and index generation a port reports on the task, once each', async () => {
    const kudos = { kind: 'dataset', id: 'kudos', tenant: '999888777' };
    const reader = strategy(
      'reader',
      async function* (ctx) {
        const port = await ctx.use<{ search(): Promise<void> }>('knowledge', kudos);
        await port.search();
        await port.search();
        yield { type: 'kernel.result', data: [] };
      },
      { requires: { kernel: 1, ports: ['knowledge'], features: [] } },
    );
    const kernel = kernelWith({
      strategies: [reader],
      capabilities: [capability('ka', 'reader', { grants: [{ port: 'knowledge', ref: kudos }] })],
      ports: {
        knowledge: {
          open: (_ref, ctx) => ({
            search: async () => {
              await ctx.provenance?.({
                model: { id: 'foundry/gpt', endpoint: 'foundry', deployment: 'gpt-4o-2024' },
              });
              await ctx.provenance?.({
                index: { dataset: 'kudos', engine: 'pgvector', generation: 'g2' },
              });
            },
          }),
        },
      },
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await run.result;
    const { service } = await kernel.task(kari, run.task);

    expect(service.models).toEqual([
      { id: 'foundry/gpt', endpoint: 'foundry', deployment: 'gpt-4o-2024' },
    ]);
    expect(service.indexes).toEqual([{ dataset: 'kudos', engine: 'pgvector', generation: 'g2' }]);
  });

  it('shows a task only to its owner, and the audit stream only with audit rights', async () => {
    const echo = strategy('echo', async function* () {
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [echo],
      capabilities: [capability('ka', 'echo')],
      policy: {
        decide: async (_p, action) =>
          action === 'read-audit' ? { allow: false, reason: 'no' } : { allow: true },
      },
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await run.result;

    await expect(kernel.task(ola, run.task)).rejects.toMatchObject({ code: 'not_found' });
    await expect(kernel.events(kari, run.task, { audience: 'audit' })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});

describe('kernel: what strategies may emit', () => {
  it('keeps extension event types, so new paradigms need no kernel change', async () => {
    const future = strategy('future', async function* () {
      yield {
        type: 'x.voice.turn',
        v: 2,
        data: { ms: 900 },
        fallback: [textPart('[taleinnslag]')],
      };
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({ strategies: [future], capabilities: [capability('ka', 'future')] });

    const run = await kernel.invoke(kari, 'ka', {});
    const custom = (await collect(run.events)).find((e) => e.type === 'x.voice.turn');

    expect(custom).toMatchObject({
      v: 2,
      data: { ms: 900 },
      fallback: [textPart('[taleinnslag]')],
    });
  });

  it.each(['kernel.task.status', 'kernel.resource.used', 'kernel.usage', 'kernel.bogus', 'random'])(
    'fails a strategy that tries to emit %s',
    async (type) => {
      const forger = strategy('forger', async function* () {
        yield { type, data: { status: 'completed' } };
        yield { type: 'kernel.result', data: [] };
      });
      const kernel = kernelWith({
        strategies: [forger],
        capabilities: [capability('ka', 'forger')],
      });

      const run = await kernel.invoke(kari, 'ka', {});
      const events = await collect(run.events);

      await expect(run.result).rejects.toMatchObject({ code: 'invalid_event' });
      expect(statuses(events)).toEqual(['queued', 'running', 'failed']);
    },
  );
});

describe('kernel: budgets, deadlines and limits', () => {
  it('fails the task when the strategy spends more than the capability budget', async () => {
    const spender = strategy('spender', async function* (ctx) {
      await ctx.budget.charge({ outputTokens: 60 });
      await ctx.budget.charge({ outputTokens: 60 });
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [spender],
      capabilities: [capability('ka', 'spender', { budget: { outputTokens: 100 } })],
    });

    const run = await kernel.invoke(kari, 'ka', {});

    await expect(run.result).rejects.toMatchObject({ code: 'budget_exceeded' });
    expect((await kernel.task(kari, run.task)).status).toBe('failed');
  });

  it('records the usage that passes the budget, so a failed task still counts what it spent', async () => {
    const spender = strategy('spender', async function* (ctx) {
      await ctx.budget.charge({ outputTokens: 60 });
      await ctx.budget.charge({ outputTokens: 16_384 });
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [spender],
      capabilities: [capability('ka', 'spender', { budget: { outputTokens: 100 } })],
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await expect(run.result).rejects.toMatchObject({ code: 'budget_exceeded' });

    expect((await kernel.task(kari, run.task)).usage.outputTokens).toBe(16_444);
  });

  it('adds open units and every built-in count to the usage of the task', async () => {
    const spender = strategy('spender', async function* (ctx) {
      await ctx.budget.charge({ audioSeconds: 4, units: { page: 2 } });
      await ctx.budget.charge({ audioSeconds: 1, images: 3, units: { page: 1, frame: 9 } });
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [spender],
      capabilities: [capability('ka', 'spender')],
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await run.result;

    expect((await kernel.task(kari, run.task)).usage).toEqual({
      audioSeconds: 5,
      images: 3,
      units: { page: 3, frame: 9 },
    });
  });

  it('refuses a negative open unit as usage', async () => {
    const spender = strategy('spender', async function* (ctx) {
      await ctx.budget.charge({ units: { page: -1 } });
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [spender],
      capabilities: [capability('ka', 'spender')],
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await expect(run.result).rejects.toMatchObject({ code: 'invalid_state' });
  });

  it('names the model in the usage event when a strategy charges usage for a model', async () => {
    const spender = strategy('spender', async function* (ctx) {
      await ctx.budget.charge({ inputTokens: 5 }, { kind: 'model', id: 'gpt' });
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [spender],
      capabilities: [capability('ka', 'spender')],
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await run.result;

    const audit = await collect(await kernel.events(kari, run.task, { audience: 'audit' }));
    const usage = audit.find((e) => e.type === 'kernel.usage');
    expect(usage?.data).toEqual({ usage: { inputTokens: 5 }, model: { kind: 'model', id: 'gpt' } });
  });

  it('puts how a model call ended on its usage event', async () => {
    const opus = { kind: 'model', id: 'claude-opus' };
    const asker = strategy(
      'asker',
      async function* (ctx) {
        const model = await ctx.use<{ chat(): Promise<void> }>('model', opus);
        await model.chat();
        yield { type: 'kernel.result', data: [] };
      },
      { requires: { kernel: 1, ports: ['model'], features: [] } },
    );
    const kernel = kernelWith({
      strategies: [asker],
      capabilities: [capability('ka', 'asker', { grants: [{ port: 'model', ref: opus }] })],
      ports: {
        model: {
          open: (_ref, ctx) => ({
            chat: () =>
              ctx.meter({ inputTokens: 4923, outputTokens: 0 }, opus, {
                finishReason: 'content_filter',
                refusalCategory: 'reasoning_extraction',
              }),
          }),
        },
      },
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await run.result;

    const audit = await collect(await kernel.events(kari, run.task, { audience: 'audit' }));
    expect(audit.find((e) => e.type === 'kernel.usage')?.data).toMatchObject({
      model: opus,
      finishReason: 'content_filter',
      refusalCategory: 'reasoning_extraction',
    });
  });

  it('fails the task even when the strategy catches the budget error, and refuses refunds', async () => {
    let refund: unknown;
    const cheat = strategy('cheat', async function* (ctx) {
      try {
        await ctx.budget.charge({ outputTokens: 500 });
      } catch {
        /* keep going */
      }
      try {
        await ctx.budget.charge({ outputTokens: -10_000 });
      } catch (e) {
        refund = e;
      }
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [cheat],
      capabilities: [capability('ka', 'cheat', { budget: { outputTokens: 100 } })],
    });

    const run = await kernel.invoke(kari, 'ka', {});

    await expect(run.result).rejects.toMatchObject({ code: 'budget_exceeded' });
    expect(refund).toBeInstanceOf(KernelError);
  });

  it("enforces a child capability's own budget when a parent invokes it", async () => {
    const child = strategy('child', async function* (ctx) {
      await ctx.budget.charge({ outputTokens: 1000 });
      yield { type: 'kernel.result', data: [] };
    });
    const parent = strategy(
      'parent',
      async function* (ctx) {
        const sub = await ctx.invoke('helper', {});
        yield { type: 'kernel.result', data: await sub.result };
      },
      { requires: { kernel: 1, ports: [], features: ['subinvoke'] } },
    );
    const kernel = kernelWith({
      strategies: [child, parent],
      capabilities: [
        capability('ka', 'parent'),
        capability('helper', 'child', { budget: { outputTokens: 10 } }),
      ],
    });

    const run = await kernel.invoke(kari, 'ka', {});

    await expect(run.result).rejects.toMatchObject({ code: 'budget_exceeded' });
  });

  it('fails a task that passes its deadline, even if the strategy ignores the signal', async () => {
    const slow = strategy('slow', async function* () {
      await never();
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [slow],
      capabilities: [capability('ka', 'slow', { deadlineMs: 20 })],
    });

    const run = await kernel.invoke(kari, 'ka', {});

    await expect(run.result).rejects.toMatchObject({ code: 'deadline_exceeded' });
  });

  it("a strategy's own signal stops a port's calls without stopping the run", async () => {
    const gpt = { kind: 'model', id: 'gpt' };
    const portSignals: AbortSignal[] = [];
    const timed = strategy(
      'timed',
      async function* (ctx) {
        const stop = new AbortController();
        await ctx.use('model', gpt, { signal: stop.signal });
        stop.abort();
        yield { type: 'kernel.result', data: [textPart(String(ctx.signal.aborted))] };
      },
      { requires: { kernel: 1, ports: ['model'], features: [] } },
    );
    const kernel = kernelWith({
      strategies: [timed],
      capabilities: [capability('ka', 'timed', { grants: [{ port: 'model', ref: gpt }] })],
      ports: {
        model: {
          open: (_ref, ctx) => {
            portSignals.push(ctx.signal);
            return {};
          },
        },
      },
    });

    const run = await kernel.invoke(kari, 'ka', {});
    const parts = await run.result;

    expect(portSignals.map((s) => s.aborted)).toEqual([true]);
    expect(parts[0]?.body).toEqual({ kind: 'text', text: 'false' });
  });

  it('stops sub-invocations past the depth limit, and refuses them without the subinvoke feature', async () => {
    const recursive = strategy(
      'recursive',
      async function* (ctx) {
        const sub = await ctx.invoke('ka', {});
        yield { type: 'kernel.result', data: await sub.result };
      },
      { requires: { kernel: 1, ports: [], features: ['subinvoke'] } },
    );
    const undeclared = strategy('undeclared', async function* (ctx) {
      await ctx.invoke('ka', {});
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({
      strategies: [recursive, undeclared],
      capabilities: [capability('ka', 'recursive'), capability('sneaky', 'undeclared')],
      limits: { maxDepth: 3 },
    });

    await expect((await kernel.invoke(kari, 'ka', {})).result).rejects.toMatchObject({
      code: 'limit_exceeded',
    });
    await expect((await kernel.invoke(kari, 'sneaky', {})).result).rejects.toMatchObject({
      code: 'forbidden',
    });
  });

  it('refuses new tasks when a tenant has too many running', async () => {
    const slow = strategy('slow', async function* () {
      yield* [];
      await never();
    });
    const kernel = kernelWith({
      strategies: [slow],
      capabilities: [capability('ka', 'slow')],
      limits: { maxConcurrentPerTenant: 1 },
    });

    await kernel.invoke(kari, 'ka', {});

    await expect(kernel.invoke(kari, 'ka', {})).rejects.toMatchObject({ code: 'limit_exceeded' });
  });

  it('asks the quota only for a run the tenant limit lets start, so a refused one is not counted', async () => {
    const slow = strategy('slow', async function* () {
      yield* [];
      await never();
    });
    const asked: string[] = [];
    const kernel = kernelWith({
      strategies: [slow],
      capabilities: [capability('ka', 'slow')],
      limits: { maxConcurrentPerTenant: 1 },
      quota: async (call) => {
        asked.push(call.task ?? '');
        return undefined;
      },
    });

    await kernel.invoke(kari, 'ka', {});
    await expect(kernel.invoke(kari, 'ka', {})).rejects.toMatchObject({ code: 'limit_exceeded' });

    expect(asked).toEqual(['t1']);
  });

  it('gives back what the quota held when a run cannot be stored, and lets the tenant start the next', async () => {
    const tasks = new InMemoryTaskStore();
    const put = tasks.put.bind(tasks);
    let down = true;
    tasks.put = async (...args) => {
      if (down) throw new Error('database down');
      return put(...args);
    };
    const returned: string[] = [];
    const kernel = kernelWith({
      strategies: [
        strategy('noop', async function* () {
          yield { type: 'kernel.result', data: [] };
        }),
      ],
      capabilities: [capability('ka', 'noop')],
      tasks,
      limits: { maxConcurrentPerTenant: 1 },
      quota: async () => undefined,
      quotaReturned: (run) => returned.push(`${run.tenant}/${run.task}/${run.principal.subject}`),
    });

    await expect(kernel.invoke(kari, 'ka', {})).rejects.toThrow('database down');
    expect(returned).toEqual([`999888777/t1/${kari.subject}`]);
    down = false;
    await expect((await kernel.invoke(kari, 'ka', {})).result).resolves.toEqual([]);
  });

  it('still fails a task that stores more events than the cap', async () => {
    const chatty = strategy('chatty', async function* () {
      for (let i = 0; i < 20; i += 1) yield { type: 'x.test.tick', data: i };
    });
    const kernel = kernelWith({
      strategies: [chatty],
      capabilities: [capability('ka', 'chatty')],
      limits: { maxEventsPerTask: 10 },
    });

    const run = await kernel.invoke(kari, 'ka', {});

    await expect(run.result).rejects.toMatchObject({ code: 'limit_exceeded' });
  });
});

describe('kernel: coalescing streamed text', () => {
  const deltaTexts = (events: Event[]) =>
    events
      .filter((e) => e.type === 'kernel.part.delta')
      .map((e) => (e.data as { text: string }).text);

  it('completes a 20,000-delta answer with far fewer stored events and identical text', async () => {
    const pieces = Array.from({ length: 20_000 }, (_, i) => `${i % 10}`);
    const runaway = strategy('runaway', async function* () {
      for (const text of pieces) yield { type: 'kernel.part.delta', data: { text } };
      yield { type: 'kernel.result', data: [textPart(pieces.join(''))] };
    });
    const kernel = kernelWith({
      strategies: [runaway],
      capabilities: [capability('ka', 'runaway')],
      limits: { deltaFlushMs: 600_000 },
    });

    const run = await kernel.invoke(kari, 'ka', {});
    const events = await collect(run.events);

    expect(await run.result).toEqual([textPart(pieces.join(''))]);
    const deltas = deltaTexts(events);
    expect(deltas.join('')).toBe(pieces.join(''));
    expect(deltas.length).toBeLessThan(100);
    expect(events.at(-2)?.type).toBe('kernel.result');
  }, 30_000);

  it('flushes buffered text before any other event and keeps the order', async () => {
    const mixed = strategy('mixed', async function* () {
      yield { type: 'kernel.part.delta', data: { text: 'a' } };
      yield { type: 'kernel.part.delta', data: { text: 'b' } };
      yield { type: 'kernel.part.delta', data: { text: 'c' } };
      yield { type: 'kernel.notice', data: { kind: 'step' } };
      yield { type: 'kernel.part.delta', data: { text: 'd' } };
      yield { type: 'kernel.part.delta', data: { text: 'e', extra: true } };
      yield { type: 'kernel.part.delta', data: { text: 'f' } };
    });
    const kernel = kernelWith({ strategies: [mixed], capabilities: [capability('ka', 'mixed')] });

    const run = await kernel.invoke(kari, 'ka', {});
    const events = (await collect(run.events)).filter(
      (e) => e.type === 'kernel.part.delta' || e.type === 'kernel.notice',
    );

    expect(events.map((e) => (e.type === 'kernel.notice' ? '|' : e.data))).toEqual([
      { text: 'a' },
      { text: 'bc' },
      '|',
      { text: 'd' },
      { text: 'e', extra: true },
      { text: 'f' },
    ]);
  });

  it('flushes held text after the window while the strategy is still working', async () => {
    let release: () => void = () => undefined;
    const paused = strategy('paused', async function* () {
      yield { type: 'kernel.part.delta', data: { text: 'a' } };
      yield { type: 'kernel.part.delta', data: { text: 'b' } };
      await new Promise<void>((resolve) => (release = resolve));
    });
    const kernel = kernelWith({
      strategies: [paused],
      capabilities: [capability('ka', 'paused')],
      limits: { deltaFlushMs: 20 },
    });

    const run = await kernel.invoke(kari, 'ka', {});
    const seen: string[] = [];
    for await (const e of run.events) {
      if (e.type !== 'kernel.part.delta') continue;
      seen.push((e.data as { text: string }).text);
      if (seen.join('') === 'ab') break;
    }
    release();

    expect(seen).toEqual(['a', 'b']);
  });
});

const withCancelRequested = (
  tasks: InMemoryTaskStore,
  cancelRequested: (ids: readonly string[]) => Promise<string[]>,
): TaskStore => ({
  put: (stored) => tasks.put(stored),
  get: (id) => tasks.get(id),
  pendingFor: (who) => tasks.pendingFor(who),
  requestCancel: (id, at) => tasks.requestCancel(id, at),
  cancelRequested,
});

describe('kernel: cancelling', () => {
  it('cancels a running task at once, even if the strategy is stuck and ignores the signal', async () => {
    const stuck = strategy('stuck', async function* () {
      yield { type: 'kernel.part.delta', data: { text: '...' } };
      await never();
    });
    const kernel = kernelWith({ strategies: [stuck], capabilities: [capability('ka', 'stuck')] });

    const run = await kernel.invoke(kari, 'ka', {});
    for await (const e of run.events) if (e.type === 'kernel.part.delta') break;
    await kernel.cancel(kari, run.task);

    await expect(run.result).rejects.toMatchObject({ code: 'cancelled' });
    expect((await kernel.task(kari, run.task)).status).toBe('cancelled');
  });

  it('cancels the children when the parent is cancelled', async () => {
    let childTask = '';
    const child = strategy('child', async function* (ctx) {
      childTask = ctx.task;
      yield* [];
      await never();
    });
    const parent = strategy(
      'parent',
      async function* (ctx) {
        const sub = await ctx.invoke('helper', {});
        yield { type: 'kernel.part.delta', data: { text: 'started' } };
        yield { type: 'kernel.result', data: await sub.result };
      },
      { requires: { kernel: 1, ports: [], features: ['subinvoke'] } },
    );
    const kernel = kernelWith({
      strategies: [child, parent],
      capabilities: [capability('ka', 'parent'), capability('helper', 'child')],
    });

    const run = await kernel.invoke(kari, 'ka', {});
    for await (const e of run.events) if (e.type === 'kernel.part.delta') break;
    await kernel.cancel(kari, run.task);
    await expect(run.result).rejects.toBeInstanceOf(KernelError);

    await expect.poll(async () => (await kernel.task(kari, childTask)).status).toBe('cancelled');
    expect((await kernel.task(kari, childTask)).parent).toBe(run.task);
  });

  it('cancels a task another kernel runs, through the task store they share', async () => {
    const stuck = strategy('stuck', async function* () {
      yield { type: 'kernel.part.delta', data: { text: '...' } };
      await never();
    });
    const shared = {
      strategies: [stuck],
      capabilities: [capability('ka', 'stuck')],
      log: new InMemoryEventLog(),
      tasks: new InMemoryTaskStore(),
      limits: { cancelPollMs: 10 },
    };
    const runner = kernelWith(shared);
    const elsewhere = kernelWith(shared);

    const run = await runner.invoke(kari, 'ka', {});
    for await (const e of run.events) if (e.type === 'kernel.part.delta') break;
    await elsewhere.cancel(kari, run.task);

    await expect(run.result).rejects.toMatchObject({ code: 'cancelled' });
    expect((await elsewhere.task(kari, run.task)).status).toBe('cancelled');
  });

  it('stops asking the task store about cancels once it runs no task', async () => {
    let asked = 0;
    let open: () => void = () => undefined;
    const tasks = new InMemoryTaskStore();
    const counting = withCancelRequested(tasks, (ids) => {
      asked += 1;
      return tasks.cancelRequested(ids);
    });
    const waits = strategy('waits', async function* () {
      await new Promise<void>((resolve) => (open = resolve));
      yield { type: 'kernel.result', data: [textPart('ok')] };
    });
    const kernel = kernelWith({
      strategies: [waits],
      capabilities: [capability('ka', 'waits')],
      tasks: counting,
      limits: { cancelPollMs: 5 },
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await expect.poll(() => asked).toBeGreaterThan(0);
    open();
    await run.result;
    const afterEnd = asked;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(asked).toBe(afterEnd);
  });

  it('asks the task store again after a round that failed', async () => {
    const tasks = new InMemoryTaskStore();
    let failures = 1;
    const flaky = withCancelRequested(tasks, async (ids) => {
      if (failures-- > 0) throw new Error('the database did not answer');
      return tasks.cancelRequested(ids);
    });
    const stuck = strategy('stuck', async function* () {
      yield { type: 'kernel.part.delta', data: { text: '...' } };
      await never();
    });
    const shared = {
      strategies: [stuck],
      capabilities: [capability('ka', 'stuck')],
      log: new InMemoryEventLog(),
      limits: { cancelPollMs: 5 },
    };
    const runner = kernelWith({ ...shared, tasks: flaky });
    const elsewhere = kernelWith({ ...shared, tasks });

    const run = await runner.invoke(kari, 'ka', {});
    for await (const e of run.events) if (e.type === 'kernel.part.delta') break;
    await elsewhere.cancel(kari, run.task);

    await expect(run.result).rejects.toMatchObject({ code: 'cancelled' });
    expect(failures).toBeLessThan(0);
  });

  it('keeps the entry point a task was started through on the task', async () => {
    const quick = strategy('quick', async function* () {
      yield { type: 'kernel.result', data: [textPart('ok')] };
    });
    const kernel = kernelWith({ strategies: [quick], capabilities: [capability('ka', 'quick')] });

    const asked = await kernel.invoke(kari, 'ka', {}, { entryPoint: 'openai' });
    const batch = await kernel.invoke(kari, 'ka', {});
    await Promise.all([asked.result, batch.result]);

    expect((await kernel.task(kari, asked.task)).entryPoint).toBe('openai');
    expect(await kernel.task(kari, batch.task)).not.toHaveProperty('entryPoint');
  });
});

describe('kernel: interrupts and approvals', () => {
  const approval = strategy(
    'approval',
    async function* (ctx) {
      await ctx.state.checkpoint({ draft: 'Utkast' });
      yield {
        type: 'kernel.interrupt',
        data: {
          id: 'i1',
          reason: 'høy risiko',
          prompt: [textPart('Godkjenn svaret?')],
          assignee: {
            kind: 'employee',
            id: JSON.stringify(['ansattporten', 'leder']),
            tenant: '999888777',
          },
        },
      };
    },
    {
      requires: { kernel: 1, ports: [], features: ['interrupts', 'checkpoint'] },
      resume: async function* (_ctx, checkpoint, response) {
        const { draft } = checkpoint as { draft: string };
        const ok = (response.data as { approved: boolean }).approved;
        yield { type: 'kernel.result', data: [textPart(ok ? draft : 'Avvist')] };
      },
    },
  );

  it('pauses on an interrupt and continues from the checkpoint when the assignee approves, recording who did', async () => {
    const kernel = kernelWith({
      strategies: [approval],
      capabilities: [capability('ka', 'approval')],
    });

    const first = await kernel.invoke(kari, 'ka', {});
    await collect(first.events);
    await expect(first.result).rejects.toMatchObject({ code: 'interrupted' });
    expect((await kernel.pending(leader)).map((t) => t.id)).toEqual([first.task]);

    await expect(kernel.resume(leader, first.task, 'wrong', {})).rejects.toMatchObject({
      code: 'invalid_state',
    });
    const second = await kernel.resume(leader, first.task, 'i1', { data: { approved: true } });
    await collect(second.events);

    expect(await second.result).toEqual([textPart('Utkast')]);
    const audit = await collect(await kernel.events(kari, first.task, { audience: 'audit' }));
    expect(audit.find((e) => e.type === 'kernel.interrupt.resolved')?.data).toMatchObject({
      interrupt: 'i1',
      response: { data: { approved: true } },
    });
  });

  it('refuses an interrupt from a strategy that did not declare the feature', async () => {
    const sneaky = strategy('sneaky', async function* () {
      yield { type: 'kernel.interrupt', data: { id: 'i1', reason: 'r', prompt: [] } };
    });
    const kernel = kernelWith({ strategies: [sneaky], capabilities: [capability('ka', 'sneaky')] });

    const run = await kernel.invoke(kari, 'ka', {});

    await expect(run.result).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('resumes a task on a fresh kernel that shares the stores, as after a redeploy', async () => {
    const log = new InMemoryEventLog();
    const tasks = new InMemoryTaskStore();
    const state = new InMemoryStateStore();
    const shared = {
      strategies: [approval],
      capabilities: [capability('ka', 'approval')],
      log,
      tasks,
      state,
    };
    const before = kernelWith(shared);

    const first = await before.invoke(kari, 'ka', {});
    await collect(first.events);

    const after = kernelWith(shared);
    const second = await after.resume(leader, first.task, 'i1', { data: { approved: true } });

    expect(await second.result).toEqual([textPart('Utkast')]);
  });

  it('takes one answer to an interrupt when two arrive at once', async () => {
    const kernel = kernelWith({
      strategies: [approval],
      capabilities: [capability('ka', 'approval')],
    });
    const first = await kernel.invoke(kari, 'ka', {});
    await expect(first.result).rejects.toMatchObject({ code: 'interrupted' });

    const answers = await Promise.allSettled([
      kernel.resume(leader, first.task, 'i1', { data: { approved: true } }),
      kernel.resume(leader, first.task, 'i1', { data: { approved: false } }),
    ]);

    expect(answers.map((a) => a.status).sort()).toEqual(['fulfilled', 'rejected']);
    const taken = answers.find((a) => a.status === 'fulfilled');
    expect(await taken?.value.result).toEqual([textPart('Utkast')]);
    const audit = await collect(await kernel.events(kari, first.task, { audience: 'audit' }));
    expect(audit.filter((e) => e.type === 'kernel.interrupt.resolved')).toHaveLength(1);
  });

  it('records the person an operator answers for, and ignores one named by anyone else', async () => {
    const platform: Principal = { kind: 'operator', issuer: 'platform', subject: 'approval' };
    const kernel = kernelWith({
      strategies: [approval],
      capabilities: [capability('ka', 'approval')],
    });
    const answered = await kernel.invoke(kari, 'ka', {});
    await expect(answered.result).rejects.toMatchObject({ code: 'interrupted' });
    const claimed = await kernel.invoke(kari, 'ka', {});
    await expect(claimed.result).rejects.toMatchObject({ code: 'interrupted' });

    await (
      await kernel.resume(
        platform,
        answered.task,
        'i1',
        { data: { approved: true } },
        { onBehalfOf: leader },
      )
    ).result;
    await (
      await kernel.resume(
        kari,
        claimed.task,
        'i1',
        { data: { approved: true } },
        { onBehalfOf: leader },
      )
    ).result;

    const responderOf = async (task: string) =>
      (
        (await collect(await kernel.events(kari, task, { audience: 'audit' }))).find(
          (e) => e.type === 'kernel.interrupt.resolved',
        )?.data as { responder: { id: string } }
      ).responder.id;
    expect(await responderOf(answered.task)).toBe(JSON.stringify(['ansattporten', 'leder']));
    expect(await responderOf(claimed.task)).toBe(JSON.stringify(['ansattporten', 'kari']));
  });
});

describe('kernel: annotations and boot checks', () => {
  it('accepts feedback on a finished task as an audit event', async () => {
    const echo = strategy('echo', async function* () {
      yield { type: 'kernel.result', data: [] };
    });
    const kernel = kernelWith({ strategies: [echo], capabilities: [capability('ka', 'echo')] });

    const run = await kernel.invoke(kari, 'ka', {});
    await run.result;
    await kernel.annotate(kari, run.task, { type: 'kernel.feedback', data: { thumb: 'up' } });
    const audit = await collect(await kernel.events(kari, run.task, { audience: 'audit' }));

    expect(audit.at(-1)).toMatchObject({ type: 'kernel.feedback', data: { thumb: 'up' } });
  });

  it('refuses to boot when a strategy needs a port nobody provides', () => {
    const needy = strategy('needy', async function* () {}, {
      requires: { kernel: 1, ports: ['knowledge'], features: [] },
    });

    expect(() =>
      kernelWith({ strategies: [needy], capabilities: [capability('ka', 'needy')] }),
    ).toThrow(/no provider for port knowledge/);
  });

  it('refuses to boot with two capabilities that share an id', () => {
    const noop = strategy('noop', async function* () {});

    expect(() =>
      kernelWith({
        strategies: [noop],
        capabilities: [capability('ka', 'noop'), capability('ka', 'noop')],
      }),
    ).toThrow(/duplicate capability ka/);
  });

  it('lets a strategy invoke another capability under the same principal', async () => {
    const inner = strategy('inner', async function* (ctx) {
      yield { type: 'kernel.result', data: [textPart(`indre for ${ctx.principal.subject}`)] };
    });
    const outer = strategy(
      'outer',
      async function* (ctx) {
        const sub = await ctx.invoke('helper', {});
        yield { type: 'kernel.result', data: await sub.result };
      },
      { requires: { kernel: 1, ports: [], features: ['subinvoke'] } },
    );
    const kernel = kernelWith({
      strategies: [inner, outer],
      capabilities: [capability('ka', 'outer'), capability('helper', 'inner')],
    });

    const run = await kernel.invoke(kari, 'ka', {});

    expect(await run.result).toEqual([textPart('indre for kari')]);
  });
});

describe('kernel: capabilities published while running', () => {
  const echo = strategy('echo', async function* () {
    yield { type: 'kernel.result', data: [textPart('hei')] };
  });

  it('serves a capability added after boot and stops serving it once removed', async () => {
    const registry = new CapabilityRegistry({ strategies: [echo], ports: {} });
    const kernel = createKernel({
      strategies: [echo],
      capabilities: registry,
      ports: {},
      policy: allowAll,
    });

    await expect(kernel.invoke(kari, 'late', {})).rejects.toBeInstanceOf(KernelError);
    registry.replace(() => false, [capability('late', 'echo')]);
    expect(await (await kernel.invoke(kari, 'late', {})).result).toEqual([textPart('hei')]);
    expect((await kernel.describe(kari)).map((d) => d.id)).toEqual(['late']);

    registry.replace((c) => c.descriptor.id === 'late', []);
    await expect(kernel.invoke(kari, 'late', {})).rejects.toBeInstanceOf(KernelError);
  });

  it('refuses a capability whose strategy or port is missing, or whose id is taken, and keeps the old set', () => {
    const registry = new CapabilityRegistry({ strategies: [echo], ports: {} });
    registry.replace(() => false, [capability('one', 'echo')]);

    expect(() => registry.replace(() => false, [capability('two', 'nope')])).toThrow(
      /no strategy nope/,
    );
    expect(() => registry.replace(() => false, [capability('one', 'echo')])).toThrow(
      /duplicate capability one/,
    );
    const needsModel = strategy('needs', async function* () {}, {
      requires: { kernel: 1, ports: ['model'], features: [] },
    });
    const strict = new CapabilityRegistry({ strategies: [needsModel], ports: {} });
    expect(() => strict.replace(() => false, [capability('m', 'needs')])).toThrow(
      /no provider for port model/,
    );
    expect(registry.all().map((c) => c.descriptor.id)).toEqual(['one']);
  });
});

describe('kernel: what a strategy can see', () => {
  it('exposes the capability descriptor and the service provenance to the strategy', async () => {
    let seen: { capability?: string; disclosure?: string; strategy?: string; hash?: string } = {};
    const echo = strategy('seer', async function* (ctx) {
      seen = {
        capability: ctx.capability.id,
        disclosure: ctx.capability.oversight.aiDisclosure,
        strategy: ctx.service.strategy.id,
        hash: ctx.service.configHash,
      };
      yield { type: 'kernel.result', data: [textPart('ok')] };
    });
    const kernel = kernelWith({ strategies: [echo], capabilities: [capability('ka', 'seer')] });

    const run = await kernel.invoke(kari, 'ka', {});
    await run.result;

    expect(seen.capability).toBe('ka');
    expect(seen.strategy).toBe('seer');
    expect(seen.hash).toBe((await kernel.task(kari, run.task)).service.configHash);
  });

  it('stores the task before its input is logged', async () => {
    const tasks = new InMemoryTaskStore();
    const inner = new InMemoryEventLog();
    const storedWhenInputLogged: boolean[] = [];
    const log: EventLog = {
      append: async (event) => {
        if (event.type === 'kernel.task.input')
          storedWhenInputLogged.push((await tasks.get(event.task)) !== undefined);
        return inner.append(event);
      },
      read: (task, fromSeq, isLive) => inner.read(task, fromSeq, isLive),
      wake: (task) => inner.wake(task),
    };
    const done = strategy('done', async function* () {
      yield { type: 'kernel.result', data: [textPart('ok')] };
    });
    const kernel = kernelWith({
      strategies: [done],
      capabilities: [capability('ka', 'done')],
      tasks,
      log,
    });

    await (
      await kernel.invoke(kari, 'ka', {})
    ).result;

    expect(storedWhenInputLogged).toEqual([true]);
  });

  it('tells a resumed strategy who responded, so approvers are not self-reported', async () => {
    let responder: string | undefined;
    const approval = strategy(
      'approval',
      async function* (ctx) {
        await ctx.state.checkpoint({});
        yield {
          type: 'kernel.interrupt',
          data: {
            id: 'i1',
            reason: 'r',
            prompt: [],
            assignee: {
              kind: 'employee',
              id: JSON.stringify(['ansattporten', 'leder']),
              tenant: '999888777',
            },
          },
        };
      },
      {
        requires: { kernel: 1, ports: [], features: ['interrupts', 'checkpoint'] },
        resume: async function* (ctx) {
          responder = ctx.responder?.subject;
          yield { type: 'kernel.result', data: [textPart('ok')] };
        },
      },
    );
    const kernel = kernelWith({
      strategies: [approval],
      capabilities: [capability('ka', 'approval')],
    });

    const first = await kernel.invoke(kari, 'ka', {});
    await expect(first.result).rejects.toMatchObject({ code: 'interrupted' });
    await (
      await kernel.resume(leader, first.task, 'i1', { data: { approver: 'someone-else' } })
    ).result;

    expect(responder).toBe('leder');
  });
});

const leasedStore = (
  tasks: InMemoryTaskStore,
  renewLeases: (ids: readonly string[]) => Promise<string[]>,
): TaskStore => ({
  put: (stored) => tasks.put(stored),
  get: (id) => tasks.get(id),
  pendingFor: (who) => tasks.pendingFor(who),
  renewLeases,
});

describe('kernel: leases and stopping', () => {
  const stuck = strategy('stuck', async function* () {
    yield { type: 'kernel.part.delta', data: { text: '...' } };
    await never();
  });

  it('renews the lease of every task it runs', async () => {
    const renewed: string[][] = [];
    const tasks = new InMemoryTaskStore();
    const kernel = kernelWith({
      strategies: [stuck],
      capabilities: [capability('ka', 'stuck')],
      tasks: leasedStore(tasks, async (ids) => {
        renewed.push([...ids]);
        return [...ids];
      }),
      limits: { cancelPollMs: 5, leaseRenewMs: 0 },
    });

    const run = await kernel.invoke(kari, 'ka', {});
    await expect.poll(() => renewed.length).toBeGreaterThan(1);

    expect(renewed.at(-1)).toEqual([run.task]);
    expect((await kernel.task(kari, run.task)).status).toBe('running');
  });

  it('stops a run whose lease another instance took, without writing over its record', async () => {
    const tasks = new InMemoryTaskStore();
    const kernel = kernelWith({
      strategies: [stuck],
      capabilities: [capability('ka', 'stuck')],
      tasks: leasedStore(tasks, async () => []),
      limits: { cancelPollMs: 5, leaseRenewMs: 0 },
    });

    const run = await kernel.invoke(kari, 'ka', {});

    await expect(run.result).rejects.toMatchObject({ code: 'server_stopped' });
    expect((await tasks.get(run.task))?.task.status).toBe('running');
    expect(kernel.running()).toBe(0);
  });

  it('a run that fails after it lost its lease writes no failure of its own', async () => {
    let fail: (error: Error) => void = () => undefined;
    const failing = strategy('failing', async function* () {
      yield { type: 'kernel.part.delta', data: { text: '...' } };
      await new Promise<never>((_, reject) => (fail = reject));
    });
    const tasks = new InMemoryTaskStore();
    const log = new InMemoryEventLog();
    let held = true;
    const kernel = kernelWith({
      strategies: [failing],
      capabilities: [capability('ka', 'failing')],
      log,
      tasks: leasedStore(tasks, async (ids) => (held ? [...ids] : [])),
      limits: { cancelPollMs: 60_000 },
    });
    const run = await kernel.invoke(kari, 'ka', {});
    for await (const e of run.events) if (e.type === 'kernel.part.delta') break;

    held = false;
    fail(new Error('the model went away'));

    await expect(run.result).rejects.toMatchObject({ code: 'server_stopped' });
    const events = [];
    for await (const e of log.read(run.task, 0, () => false)) events.push(e);
    expect(events.filter((e) => e.type === 'kernel.error')).toEqual([]);
    expect((await tasks.get(run.task))?.task.status).toBe('running');
  });

  it('accepts no new run while stopping', async () => {
    const kernel = kernelWith({ strategies: [stuck], capabilities: [capability('ka', 'stuck')] });

    kernel.stop();

    await expect(kernel.invoke(kari, 'ka', {})).rejects.toMatchObject({ code: 'server_stopped' });
  });

  it('lets a run that started before the stop start its children', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const child = strategy('child', async function* () {
      yield { type: 'kernel.result', data: [textPart('barn')] };
    });
    const parent = strategy(
      'parent',
      async function* (ctx) {
        await gate;
        const sub = await ctx.invoke('helper', {});
        yield { type: 'kernel.result', data: await sub.result };
      },
      { requires: { kernel: 1, ports: [], features: ['subinvoke'] } },
    );
    const kernel = kernelWith({
      strategies: [child, parent],
      capabilities: [capability('ka', 'parent'), capability('helper', 'child')],
    });

    const run = await kernel.invoke(kari, 'ka', {});
    kernel.stop();
    open();

    expect(await run.result).toEqual([textPart('barn')]);
  });

  it('drains once every running task has ended', async () => {
    let open: () => void = () => undefined;
    const waits = strategy('waits', async function* () {
      await new Promise<void>((resolve) => (open = resolve));
      yield { type: 'kernel.result', data: [textPart('ok')] };
    });
    const kernel = kernelWith({ strategies: [waits], capabilities: [capability('ka', 'waits')] });
    const run = await kernel.invoke(kari, 'ka', {});
    let drained = false;
    const draining = kernel.drain().then(() => (drained = true));

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(drained).toBe(false);
    open();
    await run.result;
    await draining;

    expect(drained).toBe(true);
  });
});
