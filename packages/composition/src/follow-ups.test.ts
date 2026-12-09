import { afterEach, describe, expect, it, vi } from 'vitest';
import { FOLLOW_UPS_MIME, followUpsOf, type Part, type Principal } from '@genai/contracts';
import type { Emitted, InvocationContext, Strategy } from '@genai/kernel';
import {
  ModelError,
  type Capability,
  type ChatRequest,
  type ChatResult,
  type ModelPort,
} from '@genai/port-model';
import { followUpBudget, parseFollowUps, withFollowUps } from './follow-ups.js';

const tenant = '991825827';
const person: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant };

const answer = (extra: Part[] = [], meta?: Record<string, unknown>): Part[] => [
  {
    mime: 'text/plain',
    body: { kind: 'text', text: 'Ventetiden på telefon gikk ned i 2024 [1].' },
    ...(meta ? { meta } : {}),
  },
  {
    mime: 'application/vnd.genai.sources+json',
    body: {
      kind: 'json',
      json: { sources: [{ title: 'Årsrapport 2024' }, { title: 'Årsrapport 2023' }] },
    },
  },
  ...extra,
];

const strategy = (parts: Part[], ports = ['model']): Strategy => ({
  id: 'fake',
  version: '1',
  requires: { kernel: 1, ports, features: [] },
  run: async function* () {
    yield { type: 'kernel.part.delta', data: { text: 'Ventetiden' } };
    yield { type: 'kernel.result', data: structuredClone(parts) };
  },
});

const config = (on = true, extra: Record<string, unknown> = {}) => ({
  ...(on ? { followUps: true } : {}),
  output: { kind: 'answer' },
  model: { primary: 'dyr-modell', tenant },
  ...extra,
});

const modelAnswering = (
  content: string,
  delayMs = 0,
  capabilities: Capability[] = ['stream', 'json-schema', 'reasoning'],
  failing: readonly string[] = [],
) => {
  const asked: { model: string; request: ChatRequest }[] = [];
  const use = async (_port: string, ref: { id: string }) =>
    ({
      info: () => ({ id: ref.id, residency: 'eu', capabilities }),
      chat: async (request: ChatRequest) => {
        asked.push({ model: ref.id, request });
        if (failing.includes(ref.id)) throw new ModelError('unavailable', `${ref.id} is down`);
        if (request.reasoning && !capabilities.includes('reasoning'))
          throw new ModelError('unsupported', `model ${ref.id} does not support reasoning`);
        if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
        return {
          content,
          toolCalls: [],
          finishReason: 'stop',
          usage: {},
          servedModel: ref.id,
        } as ChatResult;
      },
    }) as unknown as ModelPort;
  return { asked, use };
};

const run = async (
  inner: Strategy,
  options: {
    steering?: boolean;
    config?: unknown;
    content?: string;
    delayMs?: number;
    timeoutMs?: number;
    heldBack?: boolean;
    capabilities?: Capability[];
    failing?: string[];
  } = {},
) => {
  const model = modelAnswering(
    options.content ?? '{"questions": ["Hva var ventetiden i 2023?", "Hvordan ble den målt?"]}',
    options.delayMs,
    options.capabilities,
    options.failing,
  );
  const ctx = {
    principal: person,
    tenant,
    task: 't-1',
    capability: { id: 'veileder', version: '1' },
    ...(options.steering === false ? {} : { steering: { followUps: true } }),
    use: model.use,
  } as unknown as InvocationContext;
  const events: Emitted[] = [];
  for await (const event of withFollowUps(
    inner,
    options.timeoutMs,
    async () => options.heldBack === true,
  ).run(
    ctx,
    { data: { query: 'Hva sier årsrapportene om ventetid på telefon?' } },
    options.config ?? config(),
  ))
    events.push(event);
  const result = events.find((e) => e.type === 'kernel.result')?.data as Part[];
  return { result, events, asked: model.asked };
};

describe('suggested follow-up questions', () => {
  afterEach(() => vi.useRealTimers());

  it('asks for follow-ups in the language the answer is written in, by name', async () => {
    const english = (): Part[] => [
      {
        mime: 'text/plain',
        body: {
          kind: 'text',
          text: 'The waiting time on the phone went down in 2024, and it was the lowest of the decade.',
        },
      },
    ];
    const { asked } = await run(strategy(english()), {
      content: '{"questions": ["What was the waiting time in 2023?", "How was it measured?"]}',
    });

    expect(JSON.stringify(asked[0]?.request.messages)).toContain(
      'Write every question in English.',
    );
  });

  it('drops follow-ups written in another language than the answer', () => {
    const answerText =
      'The waiting time on the phone went down in 2024, and it was the lowest of the decade.';

    expect(
      parseFollowUps(
        '{"questions": ["Hva var ventetiden i 2023 og hvordan ble den målt?", "What was the waiting time in 2023?", "How was it measured over the year?"]}',
        'x',
        answerText,
      ),
    ).toEqual(['What was the waiting time in 2023?', 'How was it measured over the year?']);
    expect(
      parseFollowUps(
        '{"questions": ["What was the waiting time in 2023 and how was it measured?", "Hva var ventetiden i 2023 og hvordan ble den målt?"]}',
        'x',
        answerText,
      ),
    ).toEqual([]);
  });

  it('tells the follow-up model never to ask what the answer already says', async () => {
    const { asked } = await run(strategy(answer()));

    expect(asked[0]?.request.messages[0]?.content).toContain(
      'Never ask for something the answer already says',
    );
  });

  it('adds the follow-up questions to the answer when the owner turned them on and the caller asked', async () => {
    const { result } = await run(strategy(answer()));

    expect(followUpsOf(result)).toEqual(['Hva var ventetiden i 2023?', 'Hvordan ble den målt?']);
  });

  it('calls no follow-up model when the answer is held back, and passes the answer on unchanged', async () => {
    const { result, asked, events } = await run(strategy(answer()), { heldBack: true });

    expect(asked).toEqual([]);
    expect(followUpsOf(result)).toEqual([]);
    expect(events.some((e) => (e.data as { stage?: unknown }).stage === 'follow-ups')).toBe(false);
  });

  it('writes them with the follow-up model role, not the primary model, when the service names one', async () => {
    const { asked } = await run(strategy(answer()), {
      config: config(true, {
        model: { primary: 'dyr-modell', roles: { followUps: 'billig-modell' }, tenant },
      }),
    });

    expect(asked.map((a) => a.model)).toEqual(['billig-modell']);
  });

  it('keeps the follow-up call to a small token budget and grounds it in the answer and its source titles', async () => {
    const { asked } = await run(strategy(answer()));
    const request = asked[0]?.request;
    const user = request?.messages.find((m) => m.role === 'user')?.content;

    expect(request?.maxTokens).toBe(followUpBudget.maxTokens);
    expect(user).toContain('Ventetiden på telefon gikk ned i 2024');
    expect(user).toContain('- Årsrapport 2024');
  });

  it('asks for the questions in the language the answer is written in', async () => {
    const { asked } = await run(strategy(answer()));
    const system = asked[0]?.request.messages.find((m) => m.role === 'system')?.content;

    expect(system).toContain('language the answer is written in');
  });

  it('makes no model call when the owner has not turned follow-ups on', async () => {
    const { result, asked } = await run(strategy(answer()), { config: config(false) });

    expect(asked).toEqual([]);
    expect(result.some((p) => p.mime === FOLLOW_UPS_MIME)).toBe(false);
  });

  it('makes no model call when the caller did not ask for follow-ups', async () => {
    const { asked } = await run(strategy(answer()), { steering: false });

    expect(asked).toEqual([]);
  });

  it('skips a not-covered answer', async () => {
    const { asked } = await run(strategy(answer([], { noAnswer: true })));

    expect(asked).toEqual([]);
  });

  it('skips an empty answer, as a refusal leaves', async () => {
    const empty: Part[] = [{ mime: 'text/plain', body: { kind: 'text', text: '' } }];
    const { asked } = await run(strategy(empty));

    expect(asked).toEqual([]);
  });

  it('skips a clarifying question', async () => {
    const clarifying: Part[] = [
      { mime: 'text/plain', body: { kind: 'text', text: 'Hvilket år mener du?' } },
      {
        mime: 'application/vnd.genai.sources+json',
        body: { kind: 'json', json: { sources: [], clarification: { question: 'Hvilket år?' } } },
      },
    ];
    const { asked } = await run(strategy(clarifying));

    expect(asked).toEqual([]);
  });

  it('skips a service whose output is not an answer', async () => {
    const { asked } = await run(strategy(answer()), {
      config: config(true, { output: { kind: 'fields' } }),
    });

    expect(asked).toEqual([]);
  });

  it('leaves a strategy that uses no model as it is', () => {
    const inner = strategy(answer(), []);

    expect(withFollowUps(inner)).toBe(inner);
  });

  it('gives the answer without follow-ups when the model is too slow', async () => {
    const { result } = await run(strategy(answer()), { delayMs: 50, timeoutMs: 5 });

    expect(result).toEqual(answer());
  });

  it('gives the answer without follow-ups when the model fails', async () => {
    const inner = strategy(answer());
    const ctx = {
      principal: person,
      tenant,
      task: 't-1',
      steering: { followUps: true },
      use: async () => {
        throw new Error('no grant');
      },
    } as unknown as InvocationContext;
    const events: Emitted[] = [];
    for await (const event of withFollowUps(inner).run(ctx, { data: { query: 'Hei' } }, config()))
      events.push(event);

    expect(events.find((e) => e.type === 'kernel.result')?.data).toEqual(answer());
  });

  it('writes them with a role model that takes no reasoning setting, as gpt-5 models on Foundry do', async () => {
    const { result, asked } = await run(strategy(answer()), {
      config: config(true, {
        model: { primary: 'dyr-modell', roles: { followUps: 'billig-modell' }, tenant },
      }),
      capabilities: ['stream', 'json-schema'],
    });

    expect(asked[0]?.request.reasoning).toBeUndefined();
    expect(followUpsOf(result)).toEqual(['Hva var ventetiden i 2023?', 'Hvordan ble den målt?']);
  });

  it('writes them with the primary model when the follow-up role model fails', async () => {
    const { result, asked } = await run(strategy(answer()), {
      config: config(true, {
        model: { primary: 'dyr-modell', roles: { followUps: 'billig-modell' }, tenant },
      }),
      failing: ['billig-modell'],
    });

    expect(asked.map((a) => a.model)).toEqual(['billig-modell', 'dyr-modell']);
    expect(followUpsOf(result)).toEqual(['Hva var ventetiden i 2023?', 'Hvordan ble den målt?']);
  });

  it('notes a failed follow-up model in the run log instead of dropping the questions silently', async () => {
    const { events } = await run(strategy(answer()), {
      config: config(true, {
        model: { primary: 'dyr-modell', roles: { followUps: 'billig-modell' }, tenant },
      }),
      failing: ['billig-modell', 'dyr-modell'],
    });
    const notice = events.find((e) => e.type === 'kernel.notice');

    expect(notice?.data).toMatchObject({
      stage: 'follow-ups',
      questions: 0,
      failed: [
        { model: 'billig-modell', error: 'billig-modell is down' },
        { model: 'dyr-modell', error: 'dyr-modell is down' },
      ],
    });
  });

  it('measures how long the sources wait for the follow-up questions', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    const quick = run(strategy(answer()), { delayMs: 1200 });
    await vi.advanceTimersByTimeAsync(1200);
    const slow = run(strategy(answer()), { delayMs: 60_000, timeoutMs: 8000 });
    await vi.advanceTimersByTimeAsync(8000);

    const held = async (pending: ReturnType<typeof run>) =>
      (
        (await pending).events.find((e) => e.type === 'kernel.notice')?.data as Record<
          string,
          unknown
        >
      )['sources-held-ms'];
    expect(await held(quick)).toBe(1200);
    expect(await held(slow)).toBe(8000);
  });

  it('notes the follow-up call in the audit timeline only, never as a step the reader sees', async () => {
    const { events } = await run(strategy(answer()));
    const notice = events.find((e) => e.type === 'kernel.notice');

    expect(notice?.audience).toBe('audit');
    expect(notice?.data).toMatchObject({ stage: 'follow-ups', questions: 2 });
  });
});

describe('reading the follow-up model reply', () => {
  it('keeps at most three questions', () => {
    expect(parseFollowUps('{"questions": ["a?", "b?", "c?", "d?"]}', 'x')).toEqual([
      'a?',
      'b?',
      'c?',
    ]);
  });

  it('drops the question that was asked', () => {
    expect(parseFollowUps('{"questions": ["Hva?", "Hvem?", "Når?"]}', 'hva?')).toEqual([
      'Hvem?',
      'Når?',
    ]);
  });

  it('gives none when fewer than two questions are left', () => {
    expect(parseFollowUps('{"questions": ["Hva?"]}', 'x')).toEqual([]);
  });

  it('gives none for a reply that is not JSON', () => {
    expect(parseFollowUps('Er det noe annet jeg kan hjelpe deg med?', 'x')).toEqual([]);
  });

  it('drops a question too long for a chip', () => {
    expect(parseFollowUps(`{"questions": ["${'a'.repeat(200)}", "b?", "c?"]}`, 'x')).toEqual([
      'b?',
      'c?',
    ]);
  });
});
