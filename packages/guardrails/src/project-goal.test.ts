import { describe, expect, it } from 'vitest';
import type { Input } from '@genai/contracts';
import type { Emitted, InvocationContext, Strategy, UseOptions } from '@genai/kernel';
import type { ChatRequest, ChatResult, ModelPort } from '@genai/port-model';
import { gatedFake } from '@genai/port-model/testing';
import { guardStrategy, projectGoalInstruction, type GuardStrategyOptions } from './index.js';

const result = (content: string): ChatResult => ({
  content,
  toolCalls: [],
  finishReason: 'stop',
  usage: { inputTokens: 1, outputTokens: 1, requests: 1 },
  servedModel: 'm',
});

const planningAndAnswering = (): Strategy<unknown> => ({
  id: 'fake',
  version: '1',
  requires: { kernel: 1, ports: ['model'], features: [] },
  run: async function* (ctx: InvocationContext, input: Input, config: unknown) {
    const model = await ctx.use<ModelPort>('model', { kind: 'model', id: 'm', tenant: 't' });
    await model.chat({ messages: [{ role: 'system', content: 'Plan the search.' }] });
    const system = (config as { strategy: { instructions: string } }).strategy.instructions;
    const answer = await model.chat({
      purpose: 'answer',
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: (input.data as { query: string }).query },
      ],
    });
    yield {
      type: 'kernel.result',
      data: [{ mime: 'text/plain', body: { kind: 'text', text: answer.content } }],
    };
  },
});

const run = async (
  goal: string | undefined,
  options: GuardStrategyOptions = {},
  guardrails?: Record<string, unknown>,
) => {
  const seen: ChatRequest[] = [];
  const port: ModelPort = {
    info: () => ({ id: 'm', residency: 'eu', capabilities: [] }),
    chat: async (request) => {
      seen.push(request);
      return result('Svar.');
    },
    chatStream: async function* () {
      yield { kind: 'done', result: result('Svar.') };
    },
  };
  const ctx = {
    task: 'task-1',
    tenant: 't',
    thread: 'th1',
    ...(goal === undefined ? {} : { userInstructions: goal }),
    service: {
      capability: { id: 't/s/default', version: '1' },
      strategy: { id: 'fake', version: '1' },
      configHash: 'h',
    },
    capability: { oversight: { aiDisclosure: 'Svaret er laget med kunstig intelligens.' } },
    use: async (_port: string, _ref: unknown, use?: UseOptions) => gatedFake(port, use),
    state: { checkpoint: async () => {} },
  } as unknown as InvocationContext;
  const events: Emitted[] = [];
  for await (const e of guardStrategy(planningAndAnswering(), options).run(
    ctx,
    {
      data: { query: 'Hva er fristen for å søke om tilskudd, og hvordan skal virksomheten søke?' },
    },
    {
      model: { primary: 'm' },
      strategy: { instructions: 'Du svarer om tilskudd.' },
      ...(guardrails ? { guardrails } : {}),
    },
  ))
    events.push(e);
  return { planner: seen[0], answer: seen[1], calls: seen.length };
};

const goal = 'Svar alltid med en punktliste på høyst fem punkter.';
const houseStyle = () => ({ text: 'Skriv klart og kort.', layer: 'tenant' as const });

describe('a project’s goal in the answer call', () => {
  it('the service’s instructions come before the project’s goal', async () => {
    const { answer } = await run(goal);
    const system = answer?.messages[0]?.content ?? '';
    expect(system.startsWith('Du svarer om tilskudd.')).toBe(true);
    expect(system).toContain(projectGoalInstruction(goal));
    expect(system.indexOf('Du svarer om tilskudd.')).toBeLessThan(system.indexOf(goal));
  });

  it('the house style and answer language come after the project’s goal', async () => {
    const { answer } = await run(goal, { houseStyle });
    expect(answer?.messages[0]?.content).toBe(
      `Du svarer om tilskudd.\n\n${projectGoalInstruction(goal)}\n\nSkriv klart og kort.`,
    );
  });

  it('the goal adds no model call', async () => {
    const without = await run(undefined, { houseStyle });
    const withGoal = await run(goal, { houseStyle });
    expect(withGoal.calls).toBe(without.calls);
    expect(withGoal.planner).toEqual(without.planner);
    expect(without.answer?.messages[0]?.content).toBe(
      'Du svarer om tilskudd.\n\nSkriv klart og kort.',
    );
  });

  it('leaves a blank goal out of the answer call', async () => {
    const { answer } = await run('   ', { houseStyle });
    expect(answer?.messages[0]?.content).toBe('Du svarer om tilskudd.\n\nSkriv klart og kort.');
  });

  it('masks personal data in the goal before the model, as in the question', async () => {
    const fnr = ['158385', '10075'].join('');
    const { answer } = await run(
      `Saken gjelder ${fnr}.`,
      {},
      {
        'pii-before-model': { categories: ['national-id'] },
      },
    );
    const sent = JSON.stringify(answer?.messages);
    expect(sent).not.toContain(fnr);
    expect(sent).toContain('Saken gjelder «NATIONAL_ID_');
  });
});
