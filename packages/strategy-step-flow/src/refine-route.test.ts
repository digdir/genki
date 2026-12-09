import { join } from 'node:path';
import { textPart, type Input, type Part } from '@genai/contracts';
import { createKernel, type Strategy, type TurnSteering } from '@genai/kernel';
import type { ChatRequest } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import { builtinBlocks } from './builtins.js';
import {
  chunk,
  collect,
  fakeModels,
  kari,
  loadFlow,
  notices,
  run,
  steps,
  stubRetrieval,
  tenant,
  textOf,
  type Reply,
} from './harness.test-utils.js';
import { withRefineTurn } from './runtime.js';

const kaAgent = () => {
  const flow = loadFlow(
    join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      'apps',
      'api',
      'config',
      'local',
      'techniques',
      'ka-agent.yaml',
    ),
  );
  for (const preset of flow.spec.technique?.presets ?? []) delete preset.models;
  return flow;
};

const searchingAgent = () => {
  const calls: unknown[] = [];
  const agent: Strategy<unknown> = {
    id: 'agent-loop',
    version: '1',
    requires: { kernel: 1, ports: ['model'], features: [] },
    run: async function* (_ctx, input) {
      calls.push(input.data);
      yield { type: 'kernel.result', data: [textPart('Nytt søk')] satisfies Part[] };
    },
  };
  return { agent, calls };
};

const previous = {
  text: 'Nav brukte KI i 2023 [1]. Lånekassen brukte KI [2].',
  chunks: [
    chunk('c1', { content: 'Nav tok i bruk KI i 2023.', documentType: 'Årsrapport' }),
    chunk('c2', { content: 'Lånekassen prøvde KI.', documentType: 'Tildelingsbrev' }),
  ],
};

const segmentIds = (request: ChatRequest) =>
  [...String(request.messages[1]?.content).matchAll(/⟨(\d+)⟩/g)].map((m) => Number(m[1]));

const supportsFirstOnly = (request: ChatRequest) =>
  JSON.stringify({
    supported: segmentIds(request)
      .filter((id) => id === 1)
      .map((id) => ({ id, sources: ['c1'] })),
    unsupported: segmentIds(request).filter((id) => id !== 1),
    notClaims: [],
    gaps: [],
  });

const refine: TurnSteering = { refine: { ask: 'shorter', ...previous } };

const question: Input = { data: { query: 'Kortere', history: [] } };

describe('a refine turn on a technique without a refine route', () => {
  it('rewrites from the earlier answer’s cited excerpts, with no search and no agent run', async () => {
    const { agent, calls } = searchingAgent();
    const retrieval = stubRetrieval([chunk('c9')]);
    const out = await run(
      {
        flows: [kaAgent()],
        entry: 'ka-agent@1',
        agent,
        retrieval,
        models: fakeModels({ primary: ['Nav brukte KI [1].', supportsFirstOnly] }),
        steering: refine,
      },
      question,
    );

    expect(calls).toEqual([]);
    expect(retrieval.calls).toEqual([]);
    const prompt = String(out.models.seen[0]?.request.messages[1]?.content);
    expect(prompt).toContain('kind="previous-answer"');
    expect(prompt).toContain('Nav tok i bruk KI i 2023.');
    expect(textOf((out.result as Part[]).filter((p) => p.mime === 'text/plain'))).toBe(
      'Nav brukte KI [1].',
    );
    expect(notices(out.events)).toContainEqual(
      expect.objectContaining({ stage: 'evidence', step: 'check', cited: ['c1'] }),
    );
  });

  it('a plain step flow that is not a technique runs its own steps on a refine turn', async () => {
    const flow = steps('plain', [
      { id: 'say', block: 'template@1', input: { text: 'Kjørte flyten' } },
    ]);
    const out = await run(
      {
        flows: [flow],
        entry: 'plain@1',
        models: fakeModels({ primary: ['Nav brukte KI [1].', supportsFirstOnly] }),
        steering: refine,
      },
      question,
    );

    expect(out.models.seen).toHaveLength(0);
    expect(JSON.stringify(out.result)).toContain('Kjørte flyten');
  });

  it('a turn without refine runs the technique as before', async () => {
    const { agent, calls } = searchingAgent();
    await run({ flows: [kaAgent()], entry: 'ka-agent@1', agent, models: fakeModels({}) }, question);

    expect(calls).toHaveLength(1);
  });
});

const agentLoopKernel = (agent: Strategy<unknown>, replies: Reply[]) => {
  const models = fakeModels({ primary: replies });
  const kernel = createKernel({
    strategies: [withRefineTurn(agent, { blocks: builtinBlocks(), flows: () => undefined })],
    capabilities: [
      {
        descriptor: {
          id: 'agent',
          version: '1',
          tenant,
          title: 'agent',
          description: 'agent',
          input: {},
          interaction: ['unary'],
          accepts: ['text/plain'],
          produces: ['text/plain'],
          emits: [],
          oversight: { interrupts: true, riskClass: 'limited', aiDisclosure: 'KI' },
        },
        strategy: { id: 'agent-loop', version: '1' },
        config: { model: { primary: 'primary', tenant }, temperature: 0.3 },
        grants: [{ port: 'model', ref: { kind: 'model', id: 'primary', tenant } }],
      },
    ],
    ports: { model: models.provider },
    policy: { decide: async () => ({ allow: true }) },
  });
  return { kernel, models };
};

describe('a refine turn on an agent-loop service', () => {
  it('rewrites from the cited excerpts instead of searching again', async () => {
    const { agent, calls } = searchingAgent();
    const { kernel, models } = agentLoopKernel(agent, ['Nav brukte KI [1].', supportsFirstOnly]);
    const started = await kernel.invoke(kari, 'agent', question, { steering: refine });
    const result = (await started.result) as Part[];
    await collect(started.events);

    expect(calls).toEqual([]);
    expect(models.seen).toHaveLength(2);
    expect(textOf(result)).toBe('Nav brukte KI [1].');
  });

  it('a turn without refine runs the agent loop as before', async () => {
    const { agent, calls } = searchingAgent();
    const { kernel } = agentLoopKernel(agent, []);
    const started = await kernel.invoke(kari, 'agent', question);
    await started.result;

    expect(calls).toHaveLength(1);
  });
});

const report = (id: string, page: number, position: number) =>
  chunk(id, {
    document: 'kudos:arsrapport-2024',
    title: 'Årsrapport Digitaliseringsdirektoratet 2024',
    content: `Utdrag ${id} fra side ${page}.`,
    page,
    position,
    fileUrl: 'https://kudos.dfo.no/fil.pdf',
  });

const supportsAll = (request: ChatRequest) =>
  JSON.stringify({
    supported: segmentIds(request).map((id) => ({ id, sources: ['a', 'c', 'n'] })),
    unsupported: [],
    notClaims: [],
    gaps: [],
  });

const refined = async (refine: Record<string, unknown>, reply: string) => {
  const { agent } = searchingAgent();
  const { kernel, models } = agentLoopKernel(agent, [reply, supportsAll]);
  const started = await kernel.invoke(kari, 'agent', question, { steering: { refine } });
  const result = (await started.result) as Part[];
  await collect(started.events);
  const text = result.find((p) => p.mime === 'text/plain');
  const sources = result.find((p) => p.mime !== 'text/plain');
  return {
    text: textOf([text]),
    meta: text?.meta,
    sources: (sources?.body as { json: { sources: Record<string, unknown>[] } }).json.sources,
    prompt: String(models.seen[0]?.request.messages[1]?.content),
  };
};

describe('a refined answer keeps the citation shape of the answer it refines', () => {
  const excerpts = [report('a', 26, 37), report('b', 52, 75), report('c', 16, 21)];

  it('a refined answer keeps one source per document with the excerpts’ pages, its markers numbered by appearance', async () => {
    const out = await refined(
      { ask: 'shorter', citeBy: 'excerpt', text: 'Langt svar [1] [2] [3].', chunks: excerpts },
      'Kort om laben [3]. Om strategien [1]. Igjen laben [3].',
    );

    expect(out.text).toBe('Kort om laben [1]. Om strategien [2]. Igjen laben [1].');
    expect(out.meta).toMatchObject({
      citeBy: 'excerpt',
      citations: [
        { index: 1, chunkId: 'c', document: 'kudos:arsrapport-2024' },
        { index: 2, chunkId: 'a', document: 'kudos:arsrapport-2024' },
      ],
    });
    expect(out.sources.map((s) => [s.chunkId, s.page])).toEqual([
      ['a', 26],
      ['c', 16],
    ]);
  });

  it('a refined answer cited by document numbers each document once, by appearance, and keeps all its excerpts', async () => {
    const other = chunk('n', { document: 'kudos:nav-2023', title: 'Nav årsrapport 2023' });
    const out = await refined(
      {
        ask: 'shorter',
        text: 'Langt svar [1] [2].',
        chunks: [excerpts[0], excerpts[1], other],
      },
      'Nav [2]. Digdir [1]. Nav igjen [2].',
    );

    expect(out.prompt).toContain('Utdrag a fra side 26.\n\nUtdrag b fra side 52.');
    expect(out.text).toBe('Nav [1]. Digdir [2]. Nav igjen [1].');
    expect(out.meta).not.toHaveProperty('citeBy');
    expect(out.meta).toMatchObject({
      citations: [
        { index: 1, chunkId: 'n' },
        { index: 2, chunkId: 'a' },
      ],
    });
    expect(out.sources.map((s) => [s.chunkId, s.page])).toEqual([
      ['a', 26],
      ['b', 52],
      ['n', undefined],
    ]);
  });
});
