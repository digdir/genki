import { describe, expect, it } from 'vitest';
import {
  followUpsPart,
  textPart,
  type CapabilityDescriptor,
  type Part,
  type Principal,
  type ResearchPlan,
} from '@genai/contracts';
import {
  createKernel,
  type Emitted,
  type InvocationContext,
  type Strategy,
  type TurnSteering,
} from '@genai/kernel';
import { createOpenAiAdapter, type CapabilityResolver } from './index.js';

const TENANT = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: TENANT };
const questions = ['Hva var ventetiden i 2023?', 'Hvordan ble den målt?'];

const setup = (parts: Part[]) => {
  const steered: (TurnSteering | undefined)[] = [];
  const kept: Record<string, unknown>[] = [];
  const strategy: Strategy = {
    id: 'echo',
    version: '1',
    requires: { kernel: 1, ports: [], features: [] },
    run: async function* (ctx: InvocationContext): AsyncIterable<Emitted> {
      steered.push(ctx.steering);
      yield { type: 'kernel.part.delta', data: { text: 'Ventetiden gikk ned.' } };
      yield { type: 'kernel.result', data: parts };
    },
  };
  const descriptor: CapabilityDescriptor = {
    id: 'echo',
    version: '1',
    tenant: TENANT,
    title: 'echo',
    description: 'echo',
    input: { type: 'object', properties: { query: { type: 'string' } } },
    interaction: ['unary', 'stream'],
    accepts: [],
    produces: [],
    emits: [],
    oversight: { interrupts: false, riskClass: 'limited', aiDisclosure: 'KI' },
  };
  const kernel = createKernel({
    strategies: [strategy],
    capabilities: [{ descriptor, strategy: { id: 'echo', version: '1' }, config: {}, grants: [] }],
    ports: {},
    policy: { decide: async () => ({ allow: true }) },
  });
  const resolver: CapabilityResolver = {
    list: async () => [],
    resolve: async () => ({ ok: true, entry: { id: 'ka__default', capability: 'echo' } }),
  };
  const app = createOpenAiAdapter({
    kernel,
    resolver,
    auth: { authenticate: async () => kari },
    newId: () => 'fixed',
    conversations: {
      open: async (_request, input) => ({
        ok: true,
        id: input.conversationId ?? 'ny',
        history: [],
      }),
      append: async (_request, _conversation, turn) => {
        kept.push(turn as unknown as Record<string, unknown>);
      },
    },
  });
  const ask = (body: Record<string, unknown>) =>
    app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'ka__default',
        messages: [{ role: 'user', content: 'Hva?' }],
        ...body,
      }),
    });
  return { ask, steered, kept };
};

const frames = (text: string) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice('data: '.length)) as Record<string, unknown>);

const answered = [textPart('Ventetiden gikk ned.'), followUpsPart(questions)];

describe('/v1 follow-up questions', () => {
  it('passes genai_follow_ups to the run as steering the server sets', async () => {
    const { ask, steered } = setup(answered);
    await (await ask({ genai_follow_ups: true })).json();

    expect(steered).toEqual([{ followUps: true }]);
  });

  it('asks the run for no follow-ups unless the caller sends genai_follow_ups', async () => {
    const { ask, steered } = setup(answered);
    await (await ask({})).json();

    expect(steered).toEqual([undefined]);
  });

  it('suggests follow-ups after a research answer started from a plan', async () => {
    const plan: ResearchPlan = {
      questions: ['Hva sier Nav?'],
      scope: {},
      format: 'answer',
      depth: 'fast',
    };
    const { ask, steered } = setup(answered);
    const body = (await (await ask({ genai_follow_ups: true, genai_plan: plan })).json()) as Record<
      string,
      unknown
    >;

    expect(steered[0]?.followUps).toBe(true);
    expect(body.follow_ups).toEqual(questions);
  });

  it('gives the follow-up questions as top-level follow_ups beside the answer', async () => {
    const { ask } = setup(answered);
    const body = (await (await ask({ genai_follow_ups: true })).json()) as Record<string, unknown>;

    expect(body.follow_ups).toEqual(questions);
  });

  it('sends the follow-up questions in a frame of their own after the answer and before the stop', async () => {
    const { ask } = setup(answered);
    const sent = frames(
      await (await ask({ genai_follow_ups: true, stream: true, genai_stream: 'live' })).text(),
    );
    const at = sent.findIndex((f) => 'follow_ups' in f);
    const text = sent.findIndex((f) => JSON.stringify(f).includes('Ventetiden'));
    const stop = sent.findIndex((f) => JSON.stringify(f).includes('"finish_reason":"stop"'));

    expect(sent[at]?.follow_ups).toEqual(questions);
    expect(text).toBeLessThan(at);
    expect(at).toBeLessThan(stop);
  });

  it('an answer without follow-ups has no follow_ups field', async () => {
    const { ask } = setup([textPart('Ventetiden gikk ned.')]);
    const body = (await (await ask({ genai_follow_ups: true })).json()) as Record<string, unknown>;

    expect('follow_ups' in body).toBe(false);
  });

  it('stores the follow-up questions with the answer, so a reopened thread shows them', async () => {
    const { ask, kept } = setup(answered);
    await (await ask({ genai_follow_ups: true, conversation_id: 'tråd' })).json();

    expect(kept.find((turn) => turn.role === 'assistant')?.followUps).toEqual(questions);
  });
});
