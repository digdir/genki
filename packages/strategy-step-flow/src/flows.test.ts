import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { textPart, type Part } from '@genai/contracts';
import type { Strategy } from '@genai/kernel';
import type { StepFlowDefinition } from '@genai/definitions';
import { untrustedDataNotes } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import { builtinBlocks } from './builtins.js';
import {
  chunk,
  fakeModels,
  loadDefinition,
  loadFlow,
  notices,
  run,
  stubRetrieval,
  tenant,
} from './harness.test-utils.js';
import { checkFlow } from './validate.js';

const examples = join(import.meta.dirname, '..', 'examples');
const allFlows = () =>
  readdirSync(join(examples, 'flows')).map((f) => loadFlow(join(examples, 'flows', f)));

const sourcesOf = (parts: unknown) =>
  (
    (parts as Part[]).find((p) => p.mime === 'application/vnd.genai.sources+json')?.body as {
      json: { sources: { chunkId: string }[] };
    }
  ).json.sources;

const answerOf = (parts: unknown) => (parts as Part[])[0];

describe('ported headless-rag flows', () => {
  it('fact-checker: retrieves on the claim itself, reranks, and verifies with the evidence prompt', async () => {
    const retrieval = stubRetrieval(
      [chunk('c1'), chunk('c2'), chunk('c3')],
      [chunk('c3'), chunk('c1')],
    );
    const models = fakeModels({ primary: ['Påstanden stemmer, se [2] og [1].'] });

    const out = await run(
      { flows: allFlows(), entry: 'fact-checker@1', models, retrieval },
      { data: { claim: 'Digdir har fått økt bevilgning i 2025' } },
    );

    expect(out.task.status).toBe('completed');
    expect(retrieval.calls.map((c) => c.method)).toEqual(['retrieve', 'rerank']);
    expect(retrieval.calls[0]?.args[0]).toEqual(['Digdir har fått økt bevilgning i 2025']);
    const prompt = models.seen[0]?.request.messages[1]?.content ?? '';
    expect(
      prompt.startsWith(
        'Based on the evidence, verify if the following claim is true, false, or uncertain.',
      ),
    ).toBe(true);
    expect(prompt).toContain(
      'Evidence:\n[1] <untrusted_data kind="source" id="c3">\n\n```\nTitle: Dokument c3\n### Kapittel\n```\n\nTekst for c3.\n</untrusted_data>',
    );
    expect(prompt).toContain('Claim: Digdir har fått økt bevilgning i 2025');
    expect(models.seen[0]?.request.messages[0]?.content).toBe(
      `Answer the question from the sources you are given. The date this conversation was created at is 6. oktober 2026 (Norwegian time).\n\n${untrustedDataNotes.nb}`,
    );
    expect(answerOf(out.result)).toEqual({
      mime: 'text/plain',
      body: { kind: 'text', text: 'Påstanden stemmer, se [2] og [1].' },
      meta: {
        citations: [
          { index: 1, chunkId: 'c3' },
          { index: 2, chunkId: 'c1' },
        ],
      },
    });
    expect(sourcesOf(out.result).map((s) => s.chunkId)).toEqual(['c3', 'c1']);
    expect(notices(out.events)).toContainEqual(expect.objectContaining({ kind: 'retrieval' }));
  });

  it("a source carries its chunk's page, page range, PDF address, element id and heading path", async () => {
    const pdf = 'https://kudos.dfo.no/dokument/d1/filer/f1.pdf';
    const paged = chunk('c3', { page: 12, pageEnd: 13, fileUrl: pdf, headers: ['3 Funn'] });
    const anchored = chunk('c1', { elementId: 'art_26' });
    const retrieval = stubRetrieval([anchored, paged], [paged, anchored]);
    const models = fakeModels({ primary: ['Påstanden stemmer, se [1] og [2].'] });

    const out = await run(
      { flows: allFlows(), entry: 'fact-checker@1', models, retrieval },
      { data: { claim: 'Digdir har fått økt bevilgning i 2025' } },
    );

    const sources = sourcesOf(out.result) as Record<string, unknown>[];
    expect(
      sources.map((s) => [s.chunkId, s.page, s.pageEnd, s.fileUrl, s.elementId, s.headers]),
    ).toEqual([
      ['c3', 12, 13, pdf, undefined, ['3 Funn']],
      ['c1', undefined, undefined, undefined, 'art_26', ['Kapittel']],
    ]);
  });

  it("the retrieve block's retrieval notice carries each hit's pages", async () => {
    const paged = chunk('c3', { page: 12, pageEnd: 13 });
    const retrieval = stubRetrieval([chunk('c1'), paged], [paged, chunk('c1')]);
    const models = fakeModels({ primary: ['Påstanden stemmer, se [1].'] });

    const out = await run(
      { flows: allFlows(), entry: 'fact-checker@1', models, retrieval },
      { data: { claim: 'Digdir har fått økt bevilgning i 2025' } },
    );

    const notice = notices(out.events).find((n) => n.kind === 'retrieval');
    expect(notice?.hits).toContainEqual(
      expect.objectContaining({ id: 'c3', page: 12, pageEnd: 13 }),
    );
  });

  it('records what the search detected in the retrieval notice', async () => {
    const detections = [
      { kind: 'year', field: 'title', values: ['2025'], queries: ['q'], use: 'boost' },
    ];
    const retrieval = stubRetrieval([chunk('c1')], undefined, { detections });
    const models = fakeModels({ primary: ['Påstanden stemmer [1].'] });

    const out = await run(
      { flows: allFlows(), entry: 'fact-checker@1', models, retrieval },
      { data: { claim: 'Digdir har fått økt bevilgning i 2025' } },
    );

    expect(notices(out.events)).toContainEqual(
      expect.objectContaining({ kind: 'retrieval', detections }),
    );
  });

  it('fact-checker: reads OpenAI file-search markers as citations', async () => {
    const retrieval = stubRetrieval([chunk('c1'), chunk('c2')]);
    const models = fakeModels({ primary: ['Påstanden stemmer 【2†L1-L4】 og 【1†source】.'] });

    const out = await run(
      { flows: allFlows(), entry: 'fact-checker@1', models, retrieval },
      { data: { claim: 'Digdir har fått økt bevilgning i 2025' } },
    );

    expect(answerOf(out.result)).toEqual({
      mime: 'text/plain',
      body: { kind: 'text', text: 'Påstanden stemmer [2] og [1].' },
      meta: {
        citations: [
          { index: 1, chunkId: 'c1' },
          { index: 2, chunkId: 'c2' },
        ],
      },
    });
  });

  it('fact-checker: reads a page inside the citation bracket as the citation, and leaves a non-source number alone', async () => {
    const retrieval = stubRetrieval([chunk('c1'), chunk('c2')]);
    const models = fakeModels({ primary: ['Påstanden stemmer [2, s. 63] men ikke [7, s. 4].'] });

    const out = await run(
      { flows: allFlows(), entry: 'fact-checker@1', models, retrieval },
      { data: { claim: 'Digdir har fått økt bevilgning i 2025' } },
    );

    expect(answerOf(out.result)).toEqual({
      mime: 'text/plain',
      body: { kind: 'text', text: 'Påstanden stemmer [1] s. 63 men ikke [7, s. 4].' },
      meta: { citations: [{ index: 1, chunkId: 'c2' }] },
    });
  });

  it('ai-overview: plans, reranks, passes the evidence gate and keeps a cited overview', async () => {
    const strong = [
      chunk('c1', { rerankScore: 0.9, document: 'd1' }),
      chunk('c2', { rerankScore: 0.8, document: 'd2' }),
      chunk('c3', { rerankScore: 0.2, document: 'd3' }),
    ];
    const retrieval = stubRetrieval(strong);
    const models = fakeModels({ primary: ['Digdir skal samordne digitaliseringen [1][2].'] });

    const out = await run({ flows: allFlows(), entry: 'ai-overview@1', models, retrieval });

    expect(retrieval.calls.map((c) => c.method)).toEqual(['plan', 'retrieve', 'rerank']);
    expect(models.seen[0]?.request.maxTokens).toBe(400);
    expect(models.seen[0]?.request.messages[1]?.content).toContain(
      'Write an AI overview: a direct answer',
    );
    expect(answerOf(out.result)).toMatchObject({
      body: { kind: 'text', text: 'Digdir skal samordne digitaliseringen [1][2].' },
      meta: { overviewDeclined: false, overviewDeclineReason: null },
    });
  });

  it('ai-overview: declines before any model call when retrieval is thin', async () => {
    const retrieval = stubRetrieval([chunk('c1', { rerankScore: 0.9 })]);
    const models = fakeModels({});

    const out = await run({ flows: allFlows(), entry: 'ai-overview@1', models, retrieval });

    expect(out.task.status).toBe('completed');
    expect(models.seen).toHaveLength(0);
    expect(answerOf(out.result)).toMatchObject({
      body: { kind: 'text', text: '' },
      meta: { overviewDeclined: true, overviewDeclineReason: 'too-few-sources' },
    });
  });

  it('ai-overview: throws the answer away when the model declines or cites nothing', async () => {
    const strong = () =>
      stubRetrieval([chunk('c1', { rerankScore: 0.9 }), chunk('c2', { rerankScore: 0.85 })]);

    const sentinel = await run({
      flows: allFlows(),
      entry: 'ai-overview@1',
      models: fakeModels({ primary: ['INSUFFICIENT.'] }),
      retrieval: strong(),
    });
    const uncited = await run({
      flows: allFlows(),
      entry: 'ai-overview@1',
      models: fakeModels({ primary: ['Et svar uten kilder.'] }),
      retrieval: strong(),
    });

    expect(answerOf(sentinel.result)).toMatchObject({
      meta: { overviewDeclineReason: 'model-declined' },
    });
    expect(answerOf(uncited.result)).toMatchObject({ meta: { overviewDeclineReason: 'uncited' } });
  });

  it('retrieve-only: plans, retrieves and reranks without calling a model', async () => {
    const retrieval = stubRetrieval([chunk('c1'), chunk('c2')]);
    const models = fakeModels({});

    const out = await run({ flows: allFlows(), entry: 'retrieve-only@1', models, retrieval });

    expect(models.seen).toHaveLength(0);
    expect(sourcesOf(out.result).map((s) => s.chunkId)).toEqual(['c1', 'c2']);
  });

  describe('agent flows', () => {
    const recordingAgent = () => {
      const configs: Record<string, unknown>[] = [];
      const agent: Strategy<unknown> = {
        id: 'agent-loop',
        version: '1',
        requires: { kernel: 1, ports: ['model'], features: [] },
        run: async function* (_ctx, input, config) {
          configs.push(config as Record<string, unknown>);
          yield { type: 'kernel.part.delta', data: { text: 'Svar ' } };
          yield {
            type: 'kernel.result',
            data: [
              textPart(`Svar på ${String((input.data as { query: string }).query)} [1]`),
              {
                mime: 'application/vnd.genai.sources+json',
                body: { kind: 'json', json: { sources: [{ chunkId: 'c9' }] } },
              },
            ],
          };
        },
      };
      return { agent, configs };
    };

    it("an agent step gets the service's agent settings only when it asks for them", async () => {
      const agentFlow = (serviceSettings?: boolean) =>
        ({
          apiVersion: 'genai/v1',
          kind: 'StepFlow',
          metadata: { tenant, id: 'eget-agentsteg' },
          spec: {
            purpose: 'Agent',
            steps: [
              {
                id: 'agent',
                block: 'agent@1',
                input: { query: '{{input.query}}' },
                params: {
                  agent: { maxIterations: 4 },
                  ...(serviceSettings ? { serviceSettings } : {}),
                },
              },
            ],
          },
        }) as unknown as StepFlowDefinition;
      const agentSettings = (_ctx: unknown, config: Record<string, unknown>) => ({
        ...config,
        strategy: { ...(config.strategy as object), synthesisMaxTokens: 2000 },
      });
      const strategyOf = async (serviceSettings?: boolean) => {
        const { agent, configs } = recordingAgent();
        await run(
          { flows: [agentFlow(serviceSettings)], entry: 'eget-agentsteg@1', agent, agentSettings },
          { data: { query: 'Hva er Altinn?' } },
        );
        return configs[0]?.strategy;
      };

      expect(await strategyOf()).toEqual({ maxIterations: 4 });
      expect(await strategyOf(true)).toEqual({ maxIterations: 4, synthesisMaxTokens: 2000 });
    });

    it.each([
      ['agent-rag@1', {}, undefined],
      [
        'research-assistant@1',
        { vars: { variant: 'bundled' } },
        { retrieveTopK: 150, rerank: { candidateK: 60 } },
      ],
      [
        'altinn-docs-tuned@1',
        {},
        {
          retrieveTopK: 100,
          strategies: [{ name: 'phrase', profiles: ['phrase'] }],
          merge: { weights: { phrase: 1, content: 0, metadata: 0 }, caps: { phrase: 5 } },
          rerank: { candidateK: 20 },
        },
      ],
    ])(
      "%s runs the agent loop with the agent's retrieval settings",
      async (entry, strategy, retrieval) => {
        const { agent, configs } = recordingAgent();

        const out = await run(
          { flows: allFlows(), entry, agent, strategy },
          { data: { query: 'Hva er Altinn?' } },
        );

        expect(out.task.status).toBe('completed');
        expect(out.events.filter((e) => e.type === 'kernel.part.delta')).toHaveLength(1);
        expect((out.result as Part[])[0]).toEqual(textPart('Svar på Hva er Altinn? [1]'));
        expect(configs[0]?.knowledge).toEqual({
          datasets: [{ dataset: 'digdir/kudos' }],
          retrieval: { maxPerDocument: 10, ...retrieval },
        });
        expect(notices(out.events)).toContainEqual(
          expect.objectContaining({
            stage: 'agent',
            variant: (strategy as { vars?: { variant?: string } }).vars?.variant ?? 'faithful',
          }),
        );
      },
    );
  });
});

describe('examples', () => {
  it.each(readdirSync(join(examples, 'flows')))(
    'flow %s validates and has no dangling references',
    (file) => {
      const definition = loadFlow(join(examples, 'flows', file));
      expect(checkFlow(definition, builtinBlocks())).toEqual([]);
    },
  );

  it.each(readdirSync(join(examples, 'services')))(
    'service %s validates against the definitions schema',
    (file) => {
      const definition = loadDefinition(join(examples, 'services', file));
      expect(definition.kind).toBe('Service');
    },
  );

  it('every service points at a flow that exists', () => {
    const flows = new Set(allFlows().map((f) => `${f.metadata.id}@1`));
    for (const file of readdirSync(join(examples, 'services'))) {
      const service = loadDefinition(join(examples, 'services', file));
      if (service.kind !== 'Service') continue;
      expect(flows.has((service.spec.strategy.config as { flow: string }).flow)).toBe(true);
    }
  });
});
