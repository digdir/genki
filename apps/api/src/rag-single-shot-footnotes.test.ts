import { describe, expect, it } from 'vitest';
import { createOpenAiAdapter, type CapabilityResolver } from '@genai/adapter-openai';
import { createClient } from '@genai/client';
import type { Principal } from '@genai/contracts';
import { createKernel, type Capability, type PortProvider } from '@genai/kernel';
import type { ChatResult, ModelPort } from '@genai/port-model';
import type { Chunk } from '@genai/strategy-agent-loop';
import { createRagSingleShot, type RagRetrieval, type RagRuntimeConfig } from '@genai/strategy-rag';
import { readFootnotes } from '@genai/ui-blocks';

// One rag-single-shot answer from the strategy, through /v1 and the client, to the footnotes drawn.
const tenant = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant };

const excerpt = (id: string, document: string, content: string): Chunk => ({
  chunkId: id,
  document,
  title: `Innspill ${document}`,
  content,
  score: 1,
});

// Two excerpts of one document, so excerpt and document numbering differ.
const chunks = [
  excerpt('c1', 'd1', 'Språkmodellen bør eies av staten. Den må trenes på norsk.'),
  excerpt('c2', 'd1', 'Digital suverenitet krever egne data.'),
  excerpt('c3', 'd2', 'Leverandører utenfor EØS gir risiko.'),
];

const retrieval: RagRetrieval = {
  plan: async (query) => ({ queries: [query] }),
  retrieve: async () => ({ chunks }),
  rerank: async (_query, found) => found,
  reranks: false,
};

const modelAnswering = (answer: string): PortProvider<ModelPort> => ({
  open: (ref) => {
    const result: ChatResult = {
      content: answer,
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1, requests: 1 },
      servedModel: ref.id,
    };
    return {
      info: () => ({ id: ref.id, residency: 'norway', capabilities: [] }),
      chat: async () => result,
      chatStream: async function* () {
        yield { kind: 'done' as const, result };
      },
    };
  },
});

const answerOf = async (strategy: RagRuntimeConfig['strategy'], modelAnswer: string) => {
  const capability: Capability = {
    descriptor: {
      id: 'innspill',
      version: '1',
      tenant,
      title: 'Innspill',
      description: 'Innspill',
      input: {},
      interaction: ['unary', 'stream'],
      accepts: [],
      produces: [],
      emits: [],
      oversight: { interrupts: false, riskClass: 'limited', aiDisclosure: 'KI' },
    },
    strategy: { id: 'rag-single-shot', version: '1' },
    config: { strategy, model: { primary: 'primary', tenant } },
    grants: [{ port: 'model', ref: { kind: 'model', id: 'primary', tenant } }],
  };
  const kernel = createKernel({
    strategies: [createRagSingleShot({ retrieval: () => retrieval })],
    capabilities: [capability],
    ports: { model: modelAnswering(modelAnswer) },
    policy: { decide: async () => ({ allow: true }) },
  });
  const resolver: CapabilityResolver = {
    list: async () => [],
    resolve: async () => ({
      ok: true,
      entry: { id: 'innspill', capability: 'innspill', agentId: 'innspill', datasets: [] },
    }),
  };
  const app = createOpenAiAdapter({
    kernel,
    resolver,
    auth: { authenticate: async () => kari },
    overridePolicy: { check: () => ({ ok: true }) },
  });
  const client = createClient({
    baseUrl: 'http://genki.test',
    apiKey: 'test',
    fetch: (input, init) => Promise.resolve(app.request(String(input), init)),
  });
  const answer = await client.ask({ service: 'innspill', question: 'Hva mener innspillene?' });
  return { answer, footnotes: readFootnotes(answer.text, answer.sources, answer.markers) };
};

describe('rag-single-shot footnotes from the strategy to the drawn answer', () => {
  it('gives a marker for every [N] in a rag-single-shot excerpt answer, one number per excerpt, each naming a chunk in its sources', async () => {
    const { answer, footnotes } = await answerOf(
      { generate: true, citeBy: 'excerpt' },
      'Staten bør eie modellen [1:1] og trene den på norsk [1:2]. Data trengs [2] [3].',
    );

    const written = [...answer.text.matchAll(/\[(\d+)\]/g)].map((m) => m[1]);
    expect(written).toEqual(['1', '1', '2', '3']);
    const shown = new Set(answer.sources.flatMap((s) => s.excerpts.map((e) => e.chunkId)));
    expect(answer.markers?.map((m) => [m.marker, m.chunkId])).toEqual([
      ['1', 'c1'],
      ['2', 'c2'],
      ['3', 'c3'],
    ]);
    for (const m of answer.markers ?? []) expect(shown.has(m.chunkId)).toBe(true);
    expect(answer.markers?.[0]?.quote?.exact).toBe('Språkmodellen bør eies av staten.');
    expect(footnotes.pairing.mode).toBe('excerpt');
    expect(footnotes.met.filter((m) => m.citation === undefined)).toEqual([]);
  });

  it('draws every [N] of a rag-single-shot document answer as a footnote, from the strategy through the API and client to the answer', async () => {
    const { answer, footnotes } = await answerOf(
      { generate: true },
      'Staten bør eie modellen [1]. Risiko utenfor EØS [2]. Igjen [1].',
    );

    expect(answer.markers).toBeUndefined();
    expect(answer.sources.map((s) => [s.index, s.documentId])).toEqual([
      [1, 'd1'],
      [2, 'd2'],
    ]);
    expect(footnotes.pairing.mode).toBe('document');
    expect(footnotes.met.map((m) => [m.n, m.dropped, m.citation !== undefined])).toEqual([
      [1, false, true],
      [2, false, true],
      [1, false, true],
    ]);
  });
});
