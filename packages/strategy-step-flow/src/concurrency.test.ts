import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Block } from './blocks.js';
import { builtinBlocks } from './builtins.js';
import { flowFrom, notices, run, steps, tenant } from './harness.test-utils.js';
import { defaultConcurrency } from './runtime.js';

const tracker = () => {
  const seen = { running: 0, most: 0, order: [] as number[] };
  const block: Block<{ n: number }, { delays: number[] }> = {
    name: 'slow',
    version: '1',
    description: 'Wait, then give the number back',
    input: z.looseObject({ n: z.number() }),
    params: z.strictObject({ delays: z.array(z.number()).default([]) }),
    output: z.looseObject({ n: z.number() }),
    run: async function* (_ctx, input, params) {
      seen.running += 1;
      seen.most = Math.max(seen.most, seen.running);
      yield { type: 'kernel.notice', data: { kind: 'slow', n: input.n } };
      await new Promise((resolve) => setTimeout(resolve, params.delays[input.n] ?? 5));
      seen.running -= 1;
      seen.order.push(input.n);
      if (input.n === 99) throw new Error('nine and ninety');
      return { n: input.n };
    },
  };
  return { seen, blocks: builtinBlocks().register(block) };
};

const loop = (delays: number[], extra: Record<string, unknown> = {}) =>
  steps('loop', [
    {
      id: 'each',
      ...extra,
      forEach: {
        in: 'input.numbers',
        as: 'number',
        steps: [
          { id: 'wait', block: 'slow@1', input: { n: '{{number}}' }, params: { delays } },
          { id: 'line', block: 'template@1', input: { text: 'nr {{wait.n}}' } },
        ],
      },
    },
  ]);

const outputOf = (result: unknown) =>
  (result as { body: { json: unknown } }[])[0]?.body.json as { text: string }[];

describe('forEach concurrency', () => {
  it('runs at most four items at once by default', async () => {
    const { seen, blocks } = tracker();
    const numbers = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

    await run({ flows: [loop([])], entry: 'loop@1', blocks }, { data: { numbers } });

    expect(defaultConcurrency).toBe(4);
    expect(seen.most).toBe(4);
  });

  it('keeps the outputs in the order of the list when later items finish first', async () => {
    const { seen, blocks } = tracker();

    const out = await run(
      { flows: [loop([40, 20, 1])], entry: 'loop@1', blocks },
      { data: { numbers: [0, 1, 2] } },
    );

    expect(seen.order).toEqual([2, 1, 0]);
    expect(outputOf(out.result).map((o) => o.text)).toEqual(['nr 0', 'nr 1', 'nr 2']);
  });

  it('each item reads its own earlier steps, never another item running beside it', async () => {
    const { blocks } = tracker();

    const out = await run(
      { flows: [loop([30, 1, 15, 5])], entry: 'loop@1', blocks },
      { data: { numbers: [0, 1, 2, 3] } },
    );

    expect(outputOf(out.result).map((o) => o.text)).toEqual(['nr 0', 'nr 1', 'nr 2', 'nr 3']);
  });

  it('the service setting concurrency sets how many items run at once', async () => {
    const { seen, blocks } = tracker();

    await run(
      { flows: [loop([])], entry: 'loop@1', blocks, strategy: { concurrency: 1 } },
      { data: { numbers: [0, 1, 2, 3] } },
    );

    expect(seen.most).toBe(1);
  });

  it('runs one item at a time when a step in the loop can pause for a person', async () => {
    const { seen, blocks } = tracker();
    const flow = steps('ask', [
      {
        id: 'each',
        forEach: {
          in: 'input.numbers',
          as: 'number',
          steps: [
            { id: 'wait', block: 'slow@1', input: { n: '{{number}}' } },
            {
              id: 'ok',
              block: 'approval@1',
              params: { reason: 'sjekk', prompt: 'Ser dette riktig ut?' },
            },
          ],
        },
      },
    ]);

    await run({ flows: [flow], entry: 'ask@1', blocks }, { data: { numbers: [0, 1, 2] } });

    expect(seen.most).toBe(1);
  });

  it('a failed item with onError skip leaves the other items as they are', async () => {
    const { blocks } = tracker();

    const out = await run(
      { flows: [loop([], { onError: 'skip' })], entry: 'loop@1', blocks },
      { data: { numbers: [0, 99, 2] } },
    );

    const output = outputOf(out.result) as unknown[];
    expect(output[0]).toEqual({ text: 'nr 0' });
    expect(output[1]).toMatchObject({ skipped: true });
    expect(output[2]).toEqual({ text: 'nr 2' });
  });

  it('notices from inside a loop say which item of how many they belong to', async () => {
    const { blocks } = tracker();

    const out = await run(
      { flows: [loop([])], entry: 'loop@1', blocks },
      { data: { numbers: [0, 1, 2] } },
    );

    const started = notices(out.events).filter(
      (n) => n.kind === 'step' && n.step === 'wait' && n.status === 'started',
    );
    expect(started.map((n) => [n.item, n.items])).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
    ]);
    const own = notices(out.events).filter((n) => n.kind === 'slow');
    expect(own.every((n) => n.items === 3)).toBe(true);
  });

  const capped = (budget: Record<string, number>) =>
    flowFrom({
      metadata: { tenant, id: 'capped' },
      spec: {
        purpose: 'Test',
        technique: { purpose: 'answer', presets: [{ id: 'standard', default: true, budget }] },
        steps: loop([]).spec.steps,
      },
    });

  it('runs items together when the preset caps kroner, since the cost meter reserves each call before it is sent', async () => {
    const { seen, blocks } = tracker();

    await run(
      { flows: [capped({ kr: 5 })], entry: 'capped@1', blocks },
      { data: { numbers: [0, 1, 2, 3] } },
    );

    expect(seen.most).toBe(4);
  });

  const paced = (onEach: (ctx: Parameters<Block['run']>[0]) => Promise<void>) => {
    const block: Block<{ n: number }, Record<string, never>> = {
      name: 'paced',
      version: '1',
      description: 'Take time or kroner, then give the number back',
      input: z.looseObject({ n: z.number() }),
      params: z.strictObject({}),
      output: z.looseObject({ n: z.number() }),
      run: async function* (ctx, input) {
        yield* [];
        await onEach(ctx);
        return { n: input.n };
      },
    };
    const tail: Block<Record<string, unknown>, Record<string, never>> = {
      name: 'tail',
      version: '1',
      description: 'A step after the loop that typically takes 30 seconds',
      seconds: () => 30,
      input: z.looseObject({}),
      params: z.strictObject({}),
      output: z.looseObject({}),
      run: async function* () {
        yield* [];
        return {};
      },
    };
    const untimed: Block<Record<string, unknown>, Record<string, never>> = {
      name: 'untimed',
      version: '1',
      description: 'A step after the loop that declares no typical time',
      input: z.looseObject({}),
      params: z.strictObject({}),
      output: z.looseObject({}),
      run: async function* () {
        yield* [];
        return {};
      },
    };
    return builtinBlocks().register(block).register(tail).register(untimed);
  };

  const pacedLoop = (budget: Record<string, number>, after: string[] = []) =>
    flowFrom({
      metadata: { tenant, id: 'paced' },
      spec: {
        purpose: 'Test',
        technique: { purpose: 'answer', presets: [{ id: 'standard', default: true, budget }] },
        steps: [
          {
            id: 'each',
            onError: 'skip',
            forEach: {
              in: 'input.numbers',
              as: 'number',
              steps: [{ id: 'take', block: 'paced@1', input: { n: '{{number}}' } }],
            },
          },
          ...after.map((block, i) => ({ id: `after-${i}`, block })),
        ],
      },
    });

  const skippedBy = (events: Parameters<typeof notices>[0]) =>
    notices(events)
      .filter((n) => n.kind === 'step' && n.status === 'skipped' && typeof n.item === 'number')
      .map((n) => [n.item, n.reason]);

  it('stops starting items when the time left would not cover one more and the typical time of the steps after the loop, and keeps the finished ones', async () => {
    let at = Date.parse('2026-12-09T10:00:00Z');
    const blocks = paced(async () => {
      at += 30_000;
    });

    const out = await run(
      {
        flows: [pacedLoop({ seconds: 120 }, ['tail@1'])],
        entry: 'paced@1',
        blocks,
        now: () => new Date(at),
        strategy: { concurrency: 1 },
      },
      { data: { numbers: [0, 1, 2, 3, 4] } },
    );

    expect(out.task.status).toBe('completed');
    expect(skippedBy(out.events)).toEqual([
      [3, 'deadline'],
      [4, 'deadline'],
    ]);
  });

  it('a forEach followed by a block without seconds still stops early enough for that block', async () => {
    let at = Date.parse('2026-12-09T10:00:00Z');
    const blocks = paced(async () => {
      at += 30_000;
    });

    const out = await run(
      {
        flows: [pacedLoop({ seconds: 120 }, ['untimed@1'])],
        entry: 'paced@1',
        blocks,
        now: () => new Date(at),
        strategy: { concurrency: 1 },
      },
      { data: { numbers: [0, 1, 2, 3, 4] } },
    );

    expect(skippedBy(out.events)).toEqual([
      [3, 'deadline'],
      [4, 'deadline'],
    ]);
  });

  it('reads items up to the deadline when no step follows the loop', async () => {
    let at = Date.parse('2026-12-09T10:00:00Z');
    const blocks = paced(async () => {
      at += 30_000;
    });

    const out = await run(
      {
        flows: [pacedLoop({ seconds: 120 })],
        entry: 'paced@1',
        blocks,
        now: () => new Date(at),
        strategy: { concurrency: 1 },
      },
      { data: { numbers: [0, 1, 2, 3, 4] } },
    );

    expect(skippedBy(out.events)).toEqual([[4, 'deadline']]);
  });

  it('stops starting items when the kroner left would not cover one more and the steps after the loop', async () => {
    const blocks = paced(async (ctx) => {
      await ctx.invocation.budget.charge({ costMicroNok: 2_000_000 });
    });

    const out = await run(
      {
        flows: [pacedLoop({ kr: 10 })],
        entry: 'paced@1',
        blocks,
        budget: { costMicroNok: 10_000_000 },
        strategy: { concurrency: 1 },
      },
      { data: { numbers: [0, 1, 2, 3, 4] } },
    );

    expect(out.task.status).toBe('completed');
    expect(skippedBy(out.events)).toEqual([
      [3, 'budget'],
      [4, 'budget'],
    ]);
  });

  it('keeps running items together when the preset caps only seconds', async () => {
    const { seen, blocks } = tracker();

    await run(
      { flows: [capped({ seconds: 60 })], entry: 'capped@1', blocks },
      { data: { numbers: [0, 1, 2, 3] } },
    );

    expect(seen.most).toBe(4);
  });
});
