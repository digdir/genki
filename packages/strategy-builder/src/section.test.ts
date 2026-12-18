import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { PluginSchemas } from '@genai/definitions';
import type { ChatRequest, ChatResult, ModelPort } from '@genai/port-model';
import { runTurn, type BuilderEvent, type BuilderTurnInput } from './index.js';
import { builderTurnInput } from './strategy.js';

const tenant = '991825827';

const plugins: PluginSchemas = {
  strategies: new Map<string, z.ZodType>([
    ['single-call@1', z.strictObject({ instructions: z.string().min(1) })],
  ]),
  tools: new Map(),
  guardrails: new Map(),
  blocks: new Set(),
  models: new Map([['norsk-modell', { residency: 'norway' as const, capabilities: ['tools'] }]]),
};

const draft = () => ({
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant, id: 'soknad', name: 'Søknad' },
  spec: {
    purpose: 'Svar på spørsmål om søknader',
    riskClass: 'limited',
    input: { accepts: ['text/plain'] },
    output: { kind: 'answer' },
    strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar kort.' } },
    model: { primary: 'norsk-modell', residency: 'norway' },
  },
});

const input = (overrides: Partial<BuilderTurnInput> = {}): BuilderTurnInput => ({
  target: 'service',
  tenant,
  message: 'Om: Instruksjoner\n\nGjør det tydeligere hva tjenesten er til for.',
  intent: 'chat',
  draft: draft(),
  model: 'norsk-modell',
  systemPrompt: 'Du er byggeassistenten.',
  stream: false,
  context: {
    tenantName: 'Testetaten',
    available: [{ kind: 'model', id: 'norsk-modell', name: 'Norsk modell' }],
    refused: [],
    blockedResidencies: [],
  },
  ...overrides,
});

const scripted = (steps: Partial<ChatResult>[]) => {
  const seen: ChatRequest[] = [];
  const result = (request: ChatRequest): ChatResult => {
    seen.push(structuredClone(request));
    const step = steps[seen.length - 1] ?? { content: 'Ferdig.' };
    return {
      content: step.content ?? '',
      toolCalls: step.toolCalls ?? [],
      finishReason: step.toolCalls?.length ? 'tool_calls' : 'stop',
      usage: { inputTokens: 10, outputTokens: 5 },
      servedModel: 'norsk-modell',
    };
  };
  const model: ModelPort = {
    info: () => ({ id: 'norsk-modell', residency: 'norway', capabilities: ['tools'] }),
    chat: async (request) => result(request),
    chatStream: async function* (request) {
      yield { kind: 'done' as const, result: result(request) };
    },
  };
  return { model, seen };
};

const run = async (turn: BuilderTurnInput, model: ModelPort) => {
  let n = 0;
  const generator = runTurn({ input: turn, plugins, ports: { model }, newId: () => `p${++n}` });
  const events: BuilderEvent[] = [];
  for (;;) {
    const next = await generator.next();
    if (next.done) return { result: next.value, events };
    events.push(next.value);
  }
};

const change = (path: string, value: unknown) => ({
  id: `call-${path}`,
  name: 'propose_change',
  arguments: JSON.stringify({
    title: 'Tydeligere',
    detail: 'Tydeligere',
    patch: [{ op: 'replace', path, value }],
  }),
});

const toolMessages = (request: ChatRequest | undefined) =>
  (request?.messages ?? []).filter((m) => m.role === 'tool').map((m) => m.content);

const userText = (request: ChatRequest | undefined) =>
  (request?.messages ?? [])
    .filter((m) => m.role === 'user')
    .map((m) => m.content)
    .join('\n');

describe('a turn asked about one setup section', () => {
  it('a change to Formål under Instruksjoner is refused, never proposed, and the model is told why', async () => {
    const { model, seen } = scripted([
      { toolCalls: [change('/spec/purpose', 'Hjelp søkere med søknaden')] },
      { content: 'Formål er en annen del. Spør om den delen.' },
    ]);

    const { result, events } = await run(input({ section: 'instructions' }), model);

    expect(result.proposals).toEqual([]);
    expect(result.rejected).toEqual([
      expect.objectContaining({ code: 'OUTSIDE_SECTION', attempted: expect.any(String) }),
    ]);
    expect(events.map((e) => e.type)).toContain('rejected');
    expect(events.map((e) => e.type)).not.toContain('proposal');
    const told = toolMessages(seen[1])[0] ?? '';
    expect(told).toContain('OUTSIDE_SECTION');
    expect(told).toContain('/spec/purpose');
    expect(told).toContain('/spec/strategy/config/instructions');
  });

  it('a change inside the section is proposed as before', async () => {
    const { model } = scripted([
      { toolCalls: [change('/spec/strategy/config/instructions', 'Svar kort og tydelig.')] },
      { content: 'Her er et forslag.' },
    ]);

    const { result } = await run(input({ section: 'instructions' }), model);

    expect(result.rejected ?? []).toEqual([]);
    expect(result.proposals).toHaveLength(1);
  });

  it('tells the model the fields of the section before it proposes', async () => {
    const { model, seen } = scripted([{ content: 'Ok.' }]);

    await run(input({ section: 'model' }), model);

    expect(userText(seen[0])).toContain('Foreslå bare endringer i disse feltene: /spec/model');
  });

  it('a turn without a section may change any part, as before', async () => {
    const { model, seen } = scripted([
      { toolCalls: [change('/spec/purpose', 'Hjelp søkere med søknaden')] },
      { content: 'Her er et forslag.' },
    ]);

    const { result } = await run(input(), model);

    expect(result.proposals).toHaveLength(1);
    expect(userText(seen[0])).not.toContain('Foreslå bare endringer i disse feltene');
  });

  it('the strategy keeps the section from the turn it is given, and refuses one it does not know', () => {
    const data: Record<string, unknown> = { ...input({ section: 'sources' }) };
    delete data.model;
    delete data.systemPrompt;
    expect(builderTurnInput.parse(data).section).toBe('sources');
    expect(builderTurnInput.safeParse({ ...data, section: 'purpose' }).success).toBe(false);
  });
});
