import { agentLoopConfigOf } from '@genai/definitions';
import { describe, expect, it } from 'vitest';
import {
  baseConfig,
  call,
  chunk,
  readSignal,
  result,
  retrieval,
  run,
} from './harness.test-utils.js';
import { agentLoopConfig, outputCapsOf, type AgentLoopRuntimeConfig } from './index.js';
import { compactNudge, continuedOnce, continueNudge, thinkingReserve } from './output-caps.js';
import { truncatedNotes } from './prompts.js';

const store = new Map([['c1', chunk(1, { content: 'Juss er den største hindringen.' })]]);

const readAll = [
  () => result('', [call('search', { queries: ['hindringer'] })]),
  () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
];

const cut = (content: string) => ({ ...result(content), finishReason: 'length' as const });

const allSupported = (request: { messages: { content: string }[] }) =>
  JSON.stringify({
    supported: [...String(request.messages[1]?.content).matchAll(/⟨(\d+)⟩/g)].map((m) => ({
      id: Number(m[1]),
      sources: ['c1'],
    })),
    unsupported: [],
    notClaims: [],
    gaps: [],
  });

const checkedAtTheEnd: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: { ...baseConfig.strategy, verification: 'final' as const },
  model: { ...baseConfig.model, roles: { verifier: 'fallback' } },
};

const continuing: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: { ...baseConfig.strategy, continueCutAnswers: true },
};

const verified = (verify: (request: never, n: number) => string | ReturnType<typeof cut>) => {
  let n = 0;
  return run({
    retrieval: retrieval({}, store).impl,
    config: checkedAtTheEnd,
    scripts: {
      primary: { loop: readAll, synth: [() => 'Juss er den største hindringen [1].'] },
      fallback: { loop: [], verify: (request) => verify(request as never, (n += 1)) },
    },
  });
};

describe('output caps per role', () => {
  it('gives the agent turns, the writer, the judges and the verifier each their own cap', () => {
    expect(outputCapsOf({})).toEqual({ agent: 4000, writer: 4000, judge: 8000, verifier: 12000 });
    expect(outputCapsOf({ synthesisMaxTokens: 6000, maxOutputTokens: { judge: 3000 } })).toEqual({
      agent: 6000,
      writer: 6000,
      judge: 3000,
      verifier: 12000,
    });
    expect(agentLoopConfig.safeParse({ maxOutputTokens: { verifier: 16000 } }).success).toBe(true);
    expect(agentLoopConfig.safeParse({ maxOutputTokens: { planner: 100 } }).success).toBe(false);
  });

  it('a judge reply cut at the limit is retried, never read as a verdict', async () => {
    const retried = await verified((request, n) =>
      n === 1 ? cut(allSupported(request)) : allSupported(request),
    );
    const verifierCalls = retried.seen.filter((s) => s.kind === 'verifier').map((s) => s.request);

    expect(verifierCalls.map((r) => r.maxTokens)).toEqual([12000, 24000]);
    expect(verifierCalls[1]?.messages.at(-1)?.content).toBe(compactNudge);
    expect(retried.notices).toContainEqual(
      expect.not.objectContaining({ stage: 'verifier', degraded: true }),
    );

    const cutTwice = await verified((request) => cut(allSupported(request)));

    expect(cutTwice.seen.filter((s) => s.kind === 'verifier')).toHaveLength(2);
    expect(cutTwice.notices).toContainEqual(
      expect.objectContaining({ stage: 'verifier', outcome: 'partial', degraded: true }),
    );

    const readCheck = await run({
      retrieval: retrieval({}, store).impl,
      scripts: {
        primary: {
          loop: readAll,
          read: [() => cut(readSignal('support-found'))],
        },
      },
    });
    const reads = readCheck.seen.filter((s) => s.kind === 'read').map((s) => s.request);

    expect(reads.slice(0, 2).map((r) => r.maxTokens)).toEqual([8000, 16000]);
    expect(readCheck.notices).toContainEqual(
      expect.objectContaining({ stage: 'read-signal', degraded: true }),
    );
  });

  it('a cut answer is flagged and continued once', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: continuing,
      scripts: {
        primary: {
          loop: readAll,
          synth: [() => cut('Juss er den største hindringen [1]. Mange er'), () => cut(' usik')],
        },
      },
    });
    const writes = out.seen.filter((s) => s.kind === 'synth').map((s) => s.request);

    expect(writes).toHaveLength(2);
    expect(writes[1]?.messages.slice(-2)).toEqual([
      { role: 'assistant', content: 'Juss er den største hindringen [1]. Mange er' },
      { role: 'user', content: continueNudge },
    ]);
    expect(out.text).toBe(
      `Juss er den største hindringen [1]. Mange er usik\n\n${truncatedNotes.nb}`,
    );
    expect(out.meta?.truncated).toBe(true);
    expect(out.notices).toContainEqual({ stage: 'answer-truncated', maxTokens: 4000 });
  });

  it('an answer whose continuation ends on its own is whole and not flagged', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: continuing,
      scripts: {
        primary: {
          loop: readAll,
          synth: [() => cut('Juss er den største hindringen [1]. Mange er'), () => ' usikre.'],
        },
      },
    });

    expect(out.text).toBe('Juss er den største hindringen [1]. Mange er usikre.');
    expect(out.meta?.truncated).toBeUndefined();
  });

  it('a continuation that calls a tool or stops for another reason leaves the answer cut', async () => {
    const first = cut('Juss er den største hindringen. Mange er');
    for (const rest of [
      result('', [call('search', { queries: ['x'] })]),
      { ...result(' usikre.'), finishReason: 'content_filter' as const },
    ]) {
      const replies = [first, rest];
      const out = await continuedOnce(async () => replies.shift() ?? result(''), {
        messages: [{ role: 'user', content: 'Hva hindrer deling?' }],
      });

      expect(out).toBe(first);
    }

    const turned = await run({
      retrieval: retrieval({}, store).impl,
      config: continuing,
      scripts: {
        primary: {
          loop: [
            ...readAll,
            () => cut('Juss er den største hindringen. Mange er'),
            () => result('', [call('search', { queries: ['x'] })]),
          ],
        },
      },
    });

    expect(turned.meta?.truncated).toBe(true);
    expect(turned.text?.endsWith(truncatedNotes.nb)).toBe(true);
  });

  it('a cut answer reports the cap of the call that was cut, thinking included', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: {
        ...baseConfig,
        strategy: {
          ...baseConfig.strategy,
          maxOutputTokens: { agent: 3000, writer: 5000 },
          effort: 'high' as const,
        },
      },
      scripts: {
        primary: {
          loop: [...readAll, () => cut('Juss er den største hindringen. Mange er')],
          capabilities: ['tools', 'reasoning'],
        },
      },
    });

    expect(out.notices).toContainEqual({
      stage: 'answer-truncated',
      maxTokens: 3000 + thinkingReserve.high,
    });
  });

  it('a cut answer is flagged but not continued unless the service asks for it', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      scripts: {
        primary: {
          loop: readAll,
          synth: [() => cut('Juss er den største hindringen [1]. Mange er'), () => 'Noe annet.'],
        },
      },
    });

    expect(out.seen.filter((s) => s.kind === 'synth')[0]?.request.messages).toHaveLength(2);
    expect(out.seen.some((s) => s.request.messages.at(-1)?.content === continueNudge)).toBe(false);
    expect(out.meta?.truncated).toBe(true);
  });
});

describe('the time budget', () => {
  const clock = { started: Date.parse('2026-10-06T10:00:00Z'), now: 0 };
  const slow = <T>(value: T) => {
    clock.now += 50_000;
    return value;
  };
  const timed = (answerSeconds?: number) => {
    clock.now = clock.started;
    return run({
      now: () => new Date(clock.now),
      retrieval: retrieval({}, store).impl,
      config: {
        ...checkedAtTheEnd,
        strategy: {
          ...checkedAtTheEnd.strategy,
          maxIterations: 10,
          budget: {
            searches: 10,
            reads: 10,
            readChars: 12000,
            seconds: 150,
            ...(answerSeconds === undefined ? {} : { answerSeconds }),
          },
        },
      },
      scripts: {
        primary: {
          loop: [() => slow(result('', [call('search', { queries: ['x'] })]))],
          final: 'Juss er den største hindringen.',
        },
        fallback: { loop: [], verify: (request) => slow(allSupported(request)) },
      },
    });
  };

  it('a run with seconds 150 ends by 150 s plus one call, and says why', async () => {
    const out = await timed(30);

    expect((clock.now - clock.started) / 1000).toBeLessThanOrEqual(150 + 50);
    expect(out.seen.filter((s) => s.kind === 'loop')).toHaveLength(3);
    expect(out.notices).toContainEqual(
      expect.objectContaining({ stage: 'time-budget', reason: 'loop', answerSeconds: 30 }),
    );
    expect(out.seen.some((s) => s.kind === 'verifier')).toBe(false);
    expect(out.notices).toContainEqual(
      expect.objectContaining({
        stage: 'time-budget',
        reason: 'finalize',
        skipped: expect.arrayContaining(['verifier']),
      }),
    );
    expect(out.notices).toContainEqual(
      expect.objectContaining({ stage: 'verifier', degraded: true }),
    );
  });

  it('without time kept for the answer, a timed run keeps its rounds and finishes every step as before', async () => {
    const out = await timed();

    expect(out.seen.filter((s) => s.kind === 'loop')).toHaveLength(3);
    expect(out.notices).toContainEqual({
      stage: 'time-budget',
      reason: 'loop',
      seconds: 150,
      answerSeconds: 0,
      iteration: 3,
    });
    expect(out.seen.some((s) => s.kind === 'verifier')).toBe(true);
    expect(out.notices).not.toContainEqual(expect.objectContaining({ reason: 'finalize' }));
  });
});

describe('thinking on agent turns', () => {
  it('an agent step with effort deep sends reasoning effort and counts thinking against its cap', async () => {
    const strategy = agentLoopConfig.parse({
      ...agentLoopConfigOf({ effort: 'deep' }),
      budget: { searches: 4, reads: 6, readChars: 12000 },
    });
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: { ...baseConfig, strategy },
      scripts: { primary: { loop: readAll, capabilities: ['tools', 'reasoning'] } },
    });

    expect(out.loops[0]?.reasoning).toBe('high');
    expect(out.loops[0]?.maxTokens).toBe(4000 + thinkingReserve.high);
    expect(out.seen.find((s) => s.kind === 'synth')?.request.reasoning).toBeUndefined();
  });

  it('sends no reasoning effort to a model that cannot reason, or when effort is not set', async () => {
    const strategy = agentLoopConfig.parse({
      ...agentLoopConfigOf({ effort: 'deep' }),
      budget: { searches: 4, reads: 6, readChars: 12000 },
    });
    const plain = await run({
      retrieval: retrieval({}, store).impl,
      config: { ...baseConfig, strategy },
      scripts: { primary: { loop: readAll } },
    });
    const unset = await run({
      retrieval: retrieval({}, store).impl,
      scripts: { primary: { loop: readAll, capabilities: ['tools', 'reasoning'] } },
    });

    expect(plain.loops[0]?.reasoning).toBeUndefined();
    expect(unset.loops[0]?.reasoning).toBeUndefined();
    expect(unset.loops[0]?.maxTokens).toBe(4000);
  });
});
