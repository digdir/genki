import { describe, expect, it } from 'vitest';
import { textPart, type Input, type Part } from '@genai/contracts';
import type { Strategy } from '@genai/kernel';
import { verdictSchemaName } from '@genai/strategy-agent-loop';
import { chunk, fakeModels, flowFrom, notices, run, steps, tenant } from './harness.test-utils.js';

const recordingAgent = (
  verifier: Record<string, unknown> = { claims: 3, removed: 1, outcome: 'partial' },
) => {
  const configs: Record<string, unknown>[] = [];
  const inputs: Input[] = [];
  const agent: Strategy<unknown> = {
    id: 'agent-loop',
    version: '1',
    requires: { kernel: 1, ports: ['model'], features: [] },
    run: async function* (_ctx, input, config) {
      configs.push(config as Record<string, unknown>);
      inputs.push(input);
      yield { type: 'kernel.notice', data: { kind: 'read', chunks: [{ id: 'c1' }, { id: 'c2' }] } };
      yield {
        type: 'kernel.notice',
        data: { stage: 'verifier', ...verifier },
      };
      yield {
        type: 'kernel.result',
        data: [
          { ...textPart('Svar [1]'), meta: { citations: [{ index: 1, chunkId: 'c1' }] } },
          {
            mime: 'application/vnd.genai.sources+json',
            body: { kind: 'json', json: { sources: [{ chunkId: 'c1' }] } },
          },
        ] satisfies Part[],
      };
    },
  };
  return { agent, configs, inputs };
};

const agentTechnique = (fills?: Record<string, string>) =>
  flowFrom({
    metadata: { tenant, id: 'agent' },
    spec: {
      purpose: 'Agent',
      technique: {
        purpose: 'answer',
        slots: ['verifier', 'roundCheck'],
        presets: [
          { id: 'thorough', default: true },
          { id: 'fast', settings: { 'agent.stop.maxIterations': 4 } },
        ],
      },
      steps: [
        {
          id: 'agent',
          block: 'agent@2',
          input: { query: '{{input.query}}' },
          params: { stop: { maxIterations: 8 }, advanced: { temperature: 0.3 } },
          ...(fills ? { fills } : {}),
        },
      ],
    },
  });

describe('techniques in the step-flow runtime', () => {
  it('agent@2 turns its typed params and slot fills into the agent-loop config', async () => {
    const { agent, configs } = recordingAgent();
    await run(
      {
        flows: [agentTechnique()],
        entry: 'agent@1',
        agent,
        strategy: { fills: { verifier: 'verify-claims-final@1', roundCheck: 'empty@1' } },
      },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(configs[0]?.strategy).toEqual({
      maxIterations: 8,
      temperature: 0.3,
      ablate: ['read-signal-eval', 'sufficiency-gate'],
      verification: 'final',
    });
  });

  it('a preset sets the step params it names', async () => {
    const { agent, configs } = recordingAgent();
    await run(
      { flows: [agentTechnique()], entry: 'agent@1', agent, strategy: { preset: 'fast' } },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(configs[0]?.strategy).toMatchObject({ maxIterations: 4 });
  });

  it('a preset puts its models on the service model roles', async () => {
    const { agent, configs } = recordingAgent();
    const flow = agentTechnique();
    flow.spec.technique?.presets.push({
      id: 'mini',
      models: { primary: 'mini', judge: 'judge' },
    });
    await run(
      { flows: [flow], entry: 'agent@1', agent, strategy: { preset: 'mini' } },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(configs[0]?.model).toMatchObject({ primary: 'mini', roles: { judge: 'judge' } });
  });

  it('agent@2 searches with the filters the person chose in the app', async () => {
    const { agent, inputs } = recordingAgent();
    const overrides = {
      'retrieve-filter-by': { fields: [{ field: 'type', 'selected-options': ['Årsrapport'] }] },
    };
    await run(
      { flows: [agentTechnique()], entry: 'agent@1', agent },
      { data: { query: 'Hva er fristen?', overrides } },
    );
    expect(inputs[0]?.data).toMatchObject({ query: 'Hva er fristen?', overrides });
  });

  it('agent@2 reads the files sent with the question, and only those parts', async () => {
    const { agent, inputs } = recordingAgent();
    const attached: Part = {
      ...textPart('Vedlagt rapport'),
      meta: { attached: true, name: 'rapport.txt', sha256: 'abc' },
    };
    const searched: Part = { ...textPart(''), meta: { searched: true, name: 'stor.pdf' } };
    await run(
      { flows: [agentTechnique()], entry: 'agent@1', agent },
      {
        data: { query: 'Hva sier rapporten?' },
        parts: [textPart('Hva sier rapporten?'), attached, searched],
      },
    );
    expect(inputs[0]?.parts).toEqual([textPart('Hva sier rapporten?'), attached, searched]);
  });

  it("agent@2 with no-reranker searches without the service's reranker", async () => {
    const kept = recordingAgent();
    const dropped = recordingAgent();
    const config = {
      knowledge: { datasets: [{ dataset: 'digdir/kudos' }], reranker: 'cohere' },
    };
    await run(
      { flows: [agentTechnique()], entry: 'agent@1', agent: kept.agent, config },
      { data: { query: 'Hva er fristen?' } },
    );
    await run(
      {
        flows: [agentTechnique({ reranker: 'no-reranker@1' })],
        entry: 'agent@1',
        agent: dropped.agent,
        config,
      },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(kept.configs[0]?.knowledge).toMatchObject({ reranker: 'cohere' });
    expect(dropped.configs[0]?.knowledge).toEqual({ datasets: [{ dataset: 'digdir/kudos' }] });
    expect(dropped.configs[0]?.strategy).toEqual(kept.configs[0]?.strategy);
  });

  it('a service binding gives every agent turn its instructions, answer settings and model roles', async () => {
    const { agent, configs } = recordingAgent();
    const flow = agentTechnique();
    if (flow.spec.technique) flow.spec.technique.limits = { maxTokens: 12000, sayWhenCut: true };
    await run(
      {
        flows: [flow],
        entry: 'agent@1',
        agent,
        strategy: {
          serviceInstructions: 'Svar som Kunnskapsassistenten.',
          answer: { maxTokens: 12000, sayWhenCut: true },
          models: { verifier: 'mini' },
        },
      },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(configs[0]?.strategy).toMatchObject({
      instructions: 'Svar som Kunnskapsassistenten.',
      instructionsInAnswer: true,
      synthesisMaxTokens: 12000,
      strictAnswers: true,
    });
    expect(configs[0]?.model).toMatchObject({ roles: { verifier: 'mini' } });
  });

  it('a service binding over the technique limits refuses the run', async () => {
    const { agent, configs } = recordingAgent();
    const { result } = await run(
      {
        flows: [agentTechnique()],
        entry: 'agent@1',
        agent,
        strategy: { answer: { maxTokens: 12000 } },
      },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(result).toBeInstanceOf(Error);
    expect(configs).toHaveLength(0);
  });

  it('agent@2 reports what it read, cited and checked as evidence', async () => {
    const { agent } = recordingAgent();
    const { events } = await run(
      { flows: [agentTechnique()], entry: 'agent@1', agent },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(notices(events)).toContainEqual({
      stage: 'evidence',
      step: 'agent',
      read: ['c1', 'c2'],
      cited: ['c1'],
      claims: { checked: 3, supported: 2 },
    });
  });

  it('agent@2 counts only the claims a cut check covered as checked, out of all of them', async () => {
    const { agent } = recordingAgent({ claims: 34, checked: 30, removed: 2, outcome: 'partial' });
    const { events } = await run(
      { flows: [agentTechnique()], entry: 'agent@1', agent },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(notices(events)).toContainEqual(
      expect.objectContaining({
        stage: 'evidence',
        claims: { checked: 30, supported: 28, total: 34 },
      }),
    );
  });

  it('a fill the runtime cannot run yet refuses the run', async () => {
    const { agent, configs } = recordingAgent();
    const { result } = await run(
      {
        flows: [agentTechnique()],
        entry: 'agent@1',
        agent,
        strategy: { fills: { verifier: 'nothing@1' } },
      },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(result).toBeInstanceOf(Error);
    expect(configs).toHaveLength(0);
  });

  it('a flow that is not a technique takes no preset', async () => {
    const plain = steps('plain', [{ id: 'say', block: 'template@1', input: { text: 'Hei' } }]);
    const { result } = await run({ flows: [plain], entry: 'plain@1', strategy: { preset: 'x' } });
    expect((result as Error).message).toMatch(/not a technique/);
  });

  it('a flow without a technique runs exactly as before', async () => {
    const plain = steps('plain', [{ id: 'say', block: 'template@1', input: { text: 'Hei' } }]);
    const { events } = await run({ flows: [plain], entry: 'plain@1' });
    expect(notices(events)).toEqual([
      {
        kind: 'step',
        step: 'say',
        path: 'say',
        action: 'block',
        block: 'template@1',
        status: 'started',
      },
      {
        kind: 'step',
        step: 'say',
        path: 'say',
        action: 'block',
        block: 'template@1',
        status: 'done',
        ms: expect.any(Number),
      },
    ]);
  });

  it('says which technique ran and names each step by the name the technique gives it', async () => {
    const named = flowFrom({
      metadata: { tenant, id: 'named', name: 'Dyp research' },
      spec: {
        purpose: 'Named',
        technique: {
          purpose: 'answer',
          presets: [{ id: 'kort', default: true, off: ['extra'] }],
        },
        steps: [
          { id: 'say', name: 'Si hei', block: 'template@1', input: { text: 'Hei' } },
          { id: 'extra', name: 'Si mer', block: 'template@1', input: { text: 'Mer' } },
        ],
      },
    });
    const { events } = await run({ flows: [named], entry: 'named@1' });
    expect(notices(events)).toEqual([
      { kind: 'technique', technique: 'named@1', name: 'Dyp research', preset: 'kort' },
      {
        kind: 'step',
        step: 'extra',
        name: 'Si mer',
        path: 'extra',
        status: 'skipped',
        reason: 'preset',
      },
      expect.objectContaining({ step: 'say', name: 'Si hei', status: 'started' }),
      expect.objectContaining({ step: 'say', name: 'Si hei', status: 'done' }),
    ]);
  });

  it('a technique used as a subflow runs with the fills of the calling step', async () => {
    const { agent, configs } = recordingAgent();
    const outer = flowFrom({
      metadata: { tenant, id: 'outer' },
      spec: {
        purpose: 'Outer',
        technique: { purpose: 'answer', presets: [{ id: 'standard' }] },
        steps: [
          { id: 'research', subflow: 'agent@1', fills: { verifier: 'verify-claims-final@1' } },
        ],
      },
    });
    await run(
      { flows: [outer, agentTechnique()], entry: 'outer@1', agent },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(configs[0]?.strategy).toMatchObject({ verification: 'final' });
  });

  it('a service binding reaches the agent turns of a technique run as a subflow, within its limits', async () => {
    const { agent, configs } = recordingAgent();
    const inner = agentTechnique();
    if (inner.spec.technique) inner.spec.technique.limits = { maxTokens: 8000 };
    const outer = flowFrom({
      metadata: { tenant, id: 'outer' },
      spec: {
        purpose: 'Outer',
        technique: {
          purpose: 'answer',
          presets: [{ id: 'standard' }],
          limits: { maxTokens: 12000, sayWhenCut: true },
        },
        steps: [{ id: 'research', subflow: 'agent@1' }],
      },
    });
    await run(
      {
        flows: [outer, inner],
        entry: 'outer@1',
        agent,
        strategy: {
          serviceInstructions: 'Svar som Kunnskapsassistenten.',
          answer: { maxTokens: 12000, sayWhenCut: true },
        },
      },
      { data: { query: 'Hva er fristen?' } },
    );
    expect(configs[0]?.strategy).toMatchObject({
      instructions: 'Svar som Kunnskapsassistenten.',
      instructionsInAnswer: true,
      synthesisMaxTokens: 8000,
    });
    expect(configs[0]?.strategy).not.toHaveProperty('strictAnswers', true);
  });

  it('a plain flow cannot run a technique as a subflow, where its guarantees would not hold', async () => {
    const { agent, configs } = recordingAgent();
    const outer = flowFrom({
      metadata: { tenant, id: 'outer' },
      spec: { purpose: 'Outer', steps: [{ id: 'research', subflow: 'agent@1' }] },
    });
    const { result } = await run(
      { flows: [outer, agentTechnique()], entry: 'outer@1', agent },
      { data: { query: 'Hva?' } },
    );
    expect(String(result)).toMatch(/runs only inside a technique/);
    expect(configs).toEqual([]);
  });

  it('source-check keeps only the claims the sources support, cites them and says how many it removed', async () => {
    const models = fakeModels({
      primary: [
        (request) => {
          expect(request.jsonSchema?.name).toBe(verdictSchemaName);
          return JSON.stringify({
            supported: [{ id: 1, sources: ['c2'] }],
            unsupported: [2],
            notClaims: [],
            gaps: ['månen'],
          });
        },
      ],
    });
    const flow = steps('check', [
      {
        id: 'check',
        block: 'source-check@1',
        input: { text: 'Fristen er i mars. Månen er grønn.', chunks: '{{input.chunks}}' },
      },
    ]);
    const { result, events } = await run(
      { flows: [flow], entry: 'check@1', models },
      { data: { query: 'Stemmer dette?', chunks: [chunk('c1'), chunk('c2')] } },
    );
    const output = (result as Part[])[0]?.body as { json: Record<string, unknown> };
    expect(output.json).toMatchObject({
      text: 'Fristen er i mars.\n\nÉn påstand uten støtte i kildene er tatt ut av svaret.',
      outcome: 'partial',
      citations: [{ index: 2, chunkId: 'c2' }],
      claims: 2,
      removed: 1,
    });
    expect(notices(events)).toContainEqual({
      stage: 'evidence',
      step: 'check',
      read: ['c1', 'c2'],
      cited: ['c2'],
      claims: { checked: 2, supported: 1 },
    });
    expect(notices(events)).toContainEqual(
      expect.objectContaining({ stage: 'answer-discarded', reason: 'unsupported-claims' }),
    );
  });

  it('source-check keeps a gap the question asks about, even when its claim was removed', async () => {
    const models = fakeModels({
      primary: [
        () =>
          JSON.stringify({
            supported: [{ id: 1, sources: ['c2'] }],
            unsupported: [2],
            notClaims: [],
            gaps: ['månen er grønn'],
          }),
      ],
    });
    const flow = steps('check', [
      {
        id: 'check',
        block: 'source-check@1',
        input: {
          text: 'Fristen er i mars. Månen er grønn.',
          chunks: '{{input.chunks}}',
          query: '{{input.query}}',
        },
      },
    ]);
    const { result } = await run(
      { flows: [flow], entry: 'check@1', models },
      {
        data: {
          query: 'Når er fristen, og er månen grønn?',
          chunks: [chunk('c1'), chunk('c2')],
        },
      },
    );
    const output = (result as Part[])[0]?.body as { json: Record<string, unknown> };
    expect(output.json).toMatchObject({ gaps: ['månen er grønn'] });
  });
});
