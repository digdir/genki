import { describe, expect, it } from 'vitest';
import type { CapabilityDescriptor, Input, Principal } from '@genai/contracts';
import { createKernel, type Emitted, type Strategy } from '@genai/kernel';
import { FlowProgress, maxDroppedListed } from './app.js';
import { createOpenAiAdapter } from './index.js';
import { readKeep } from './keep.js';

const TENANT = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: TENANT };

const askWith = async (body: Record<string, unknown>) => {
  const inputs: Input[] = [];
  const strategy: Strategy = {
    id: 'echo',
    version: '1',
    requires: { kernel: 1, ports: [], features: [] },
    run: async function* (_ctx, input): AsyncIterable<Emitted> {
      inputs.push(input);
      yield { type: 'kernel.result', data: [] };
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
  const app = createOpenAiAdapter({
    kernel: createKernel({
      strategies: [strategy],
      capabilities: [
        { descriptor, strategy: { id: 'echo', version: '1' }, config: {}, grants: [] },
      ],
      ports: {},
      policy: { decide: async () => ({ allow: true }) },
    }),
    resolver: {
      list: async () => [],
      resolve: async () => ({ ok: true, entry: { id: 'ka__default', capability: 'echo' } }),
    },
    auth: { authenticate: async () => kari },
    newId: () => 'fixed',
  });
  const response = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'ka__default',
      messages: [{ role: 'user', content: 'Hva?' }],
      ...body,
    }),
  });
  await response.text();
  return { status: response.status, inputs };
};

const dropped = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `d${i}`,
    title: `Dokument ${i}`,
    reason: 'Annet tema.',
  }));

describe('screening progress on /v1', () => {
  it('names the screening step in plain words', () => {
    expect(
      new FlowProgress('nb').step({ kind: 'step', block: 'screen@1', status: 'started' }),
    ).toEqual({ stage: 'screen', label: 'Siler dokumentene' });
  });

  it('passes the dropped documents on with their reasons and says how many were set aside', () => {
    const frame = new FlowProgress('en').step({
      kind: 'screened',
      count: 5,
      kept: 3,
      dropped: [
        { id: 'a', title: 'Lærerveiledning', url: 'https://example.org/a', reason: 'Om lærere.' },
        { id: 'b', reason: 'Utenfor årene.' },
      ],
    });

    expect(frame).toEqual({
      stage: 'screen',
      label: 'Set aside 2 of 5 documents',
      count: 5,
      dropped: [
        { id: 'a', title: 'Lærerveiledning', url: 'https://example.org/a', reason: 'Om lærere.' },
        { id: 'b', title: 'b', reason: 'Utenfor årene.' },
      ],
    });
  });

  it('never passes on a dropped link that is not http or https', () => {
    const frame = new FlowProgress('nb').step({
      kind: 'screened',
      dropped: [{ id: 'a', url: 'javascript:alert(1)', reason: 'x' }],
    });

    expect((frame?.dropped as Record<string, unknown>[])[0]).not.toHaveProperty('url');
  });

  it('lists at most sixty dropped documents in a frame', () => {
    const frame = new FlowProgress('nb').step({
      kind: 'screened',
      count: 100,
      kept: 20,
      dropped: dropped(80),
    });

    expect(frame?.dropped).toHaveLength(maxDroppedListed);
    expect(frame?.label).toBe('Valgte bort 80 av 100 dokumenter');
  });
});

describe('genai_keep', () => {
  it('takes a list of document ids the user added back, once each', () => {
    expect(readKeep({ genai_keep: ['a', 'b', 'a'] })).toEqual({ keep: ['a', 'b'] });
    expect(readKeep({})).toEqual({});
  });

  it('refuses anything but a short list of document ids', () => {
    expect(readKeep({ genai_keep: 'a' })).toHaveProperty('error');
    expect(readKeep({ genai_keep: [''] })).toHaveProperty('error');
    expect(readKeep({ genai_keep: Array.from({ length: 61 }, (_, i) => `d${i}`) })).toHaveProperty(
      'error',
    );
  });

  it('gives the added-back ids to the run as keep', async () => {
    const { inputs } = await askWith({ genai_keep: ['a', 'b'] });

    expect(inputs[0]?.data).toMatchObject({ keep: ['a', 'b'] });
  });

  it('answers 400 to a genai_keep that is not a list of ids, before any run', async () => {
    const { status, inputs } = await askWith({ genai_keep: 'a' });

    expect(status).toBe(400);
    expect(inputs).toEqual([]);
  });
});
