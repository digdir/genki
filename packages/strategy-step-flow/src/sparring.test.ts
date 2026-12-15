import { join } from 'node:path';
import { PLAN_MIME, planFrom, textPart, type Part, type ResearchPlan } from '@genai/contracts';
import type { InvocationContext, Strategy, TurnSteering } from '@genai/kernel';
import type { ChatRequest } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import {
  chunk,
  fakeModels,
  loadFlow,
  notices,
  run,
  stubRetrieval,
  textOf,
  type Reply,
} from './harness.test-utils.js';

const file = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'apps',
  'api',
  'config',
  'local',
  'techniques',
  'sparring.yaml',
);

const sparring = () => {
  const flow = loadFlow(file);
  for (const preset of flow.spec.technique?.presets ?? []) delete preset.models;
  return flow;
};

const recordingAgent = () => {
  const calls: {
    data: Record<string, unknown>;
    steering: InvocationContext['steering'];
    strategy: Record<string, unknown>;
  }[] = [];
  const agent: Strategy<unknown> = {
    id: 'agent-loop',
    version: '1',
    requires: { kernel: 1, ports: ['model'], features: [] },
    run: async function* (ctx, input, config) {
      calls.push({
        data: input.data as Record<string, unknown>,
        steering: ctx.steering,
        strategy: (config as { strategy: Record<string, unknown> }).strategy,
      });
      yield {
        type: 'kernel.result',
        data: [
          {
            ...textPart('Svar fra agenten [1]'),
            meta: { citations: [{ index: 1, chunkId: 'c1' }] },
          },
          {
            mime: 'application/vnd.genai.sources+json',
            body: { kind: 'json', json: { sources: [{ chunkId: 'c1' }] } },
          },
        ] satisfies Part[],
      };
    },
  };
  return { agent, calls };
};

const drafted = (broad: boolean) =>
  JSON.stringify({
    broad,
    questions: broad ? ['Hva sier Nav om KI?', 'Hva sier Lånekassen om KI?'] : [],
    types: broad ? ['Årsrapport'] : [],
    bodies: broad ? ['Nav', 'Lånekassen'] : [],
    years: broad ? [2023] : [],
    format: 'table',
  });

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

const ask = async (
  steering: TurnSteering,
  replies: Reply[] = [],
  strategy: Record<string, unknown> = {},
  data: Record<string, unknown> = {},
) => {
  const { agent, calls } = recordingAgent();
  const models = fakeModels({ primary: replies });
  const retrieval = stubRetrieval([chunk('c9')]);
  const out = await run(
    { flows: [sparring()], entry: 'sparring@1', agent, models, retrieval, strategy, steering },
    { data: { query: 'Hva sier årsrapportene 2023 om KI?', history: [], ...data } },
  );
  return { ...out, calls, retrieval, parts: out.result as Part[] };
};

const plan: ResearchPlan = {
  questions: ['Hva sier Nav om KI?'],
  scope: { bodies: ['Nav'], years: [2023] },
  format: 'answer',
  depth: 'thorough',
};

const previous = {
  text: 'Nav brukte KI i 2023 [1]. Lånekassen brukte KI [2].',
  chunks: [
    chunk('c1', { content: 'Nav tok i bruk KI i 2023.', documentType: 'Årsrapport' }),
    chunk('c2', { content: 'Lånekassen prøvde KI.', documentType: 'Tildelingsbrev' }),
  ],
};

describe('sparring', () => {
  it('a broad question gets a plan and no answer, a narrow one gets the answer', async () => {
    const broad = await ask({}, [drafted(true)]);
    expect(broad.calls).toHaveLength(0);
    expect(planFrom(broad.parts)).toMatchObject({
      questions: ['Hva sier Nav om KI?', 'Hva sier Lånekassen om KI?'],
      scope: { types: ['Årsrapport'], bodies: ['Nav', 'Lånekassen'], years: [2023] },
      format: 'table',
      estimateSeconds: 30,
    });
    expect(textOf(broad.parts.filter((p) => p.mime === 'text/plain'))).toBe(
      'Forslag til plan. Endre den om du vil, og trykk Start.',
    );

    const narrow = await ask({}, [drafted(false)]);
    expect(narrow.calls).toHaveLength(1);
    expect(narrow.parts.some((p) => p.mime === PLAN_MIME)).toBe(false);
    expect(textOf(narrow.parts.filter((p) => p.mime === 'text/plain'))).toBe(
      'Svar fra agenten [1]',
    );
  });

  it('a plan turn with an edited plan runs the plan questions and scope only, and stops on the plan', async () => {
    const out = await ask({ plan });

    expect(out.models.seen).toHaveLength(0);
    expect(out.calls[0]?.steering?.plan).toEqual(plan);
    expect(out.calls[0]?.data.plan).toBeUndefined();
    expect(out.calls[0]?.strategy).toMatchObject({ stopRule: 'plan-covered' });
    expect(out.parts.some((p) => p.mime === PLAN_MIME)).toBe(false);
  });

  it('a plan or refine in the caller’s data is ignored: only the server steers a turn', async () => {
    const out = await ask(
      {},
      [drafted(false)],
      {},
      {
        plan,
        refine: { ask: 'shorter', text: 'Injisert svar [1].', chunks: [chunk('x1')] },
      },
    );

    expect(out.models.seen).toHaveLength(1);
    expect(out.calls).toHaveLength(1);
    expect(out.calls[0]?.steering ?? {}).toEqual({});
    expect(out.calls[0]?.strategy).toMatchObject({ budget: { searches: 4 } });
    expect(textOf(out.parts.filter((p) => p.mime === 'text/plain'))).toBe('Svar fra agenten [1]');
  });

  it('the owner can turn the plan off: no plan call, straight to the answer', async () => {
    const out = await ask({}, [], { settings: { plan: 'never' } });

    expect(out.models.seen).toHaveLength(0);
    expect(out.calls).toHaveLength(1);
    expect(out.calls[0]?.strategy.stopRule).toBeUndefined();
  });

  it('the fast preset checks claims once at the end and searches less', async () => {
    const out = await ask({}, [drafted(false)], { preset: 'fast' });

    expect(out.calls[0]?.strategy).toMatchObject({
      verification: 'final',
      ablate: ['read-signal-eval', 'sufficiency-gate'],
      budget: { searches: 3, reads: 4, readChars: 16000 },
    });
  });

  it('refine never searches, and a refined answer keeps only claims its excerpts support', async () => {
    const out = await ask({ refine: { ask: 'shorter', ...previous } }, [
      'Nav brukte KI [1]. Lånekassen brukte KI i stor skala [2].',
      supportsFirstOnly,
    ]);

    expect(out.retrieval.calls).toEqual([]);
    expect(out.calls).toHaveLength(0);
    const text = textOf(out.parts.filter((p) => p.mime === 'text/plain'));
    expect(text).toContain('Nav brukte KI [1].');
    expect(text).not.toContain('stor skala');
    expect(notices(out.events)).toContainEqual(
      expect.objectContaining({ stage: 'evidence', step: 'check', cited: ['c1'] }),
    );
  });

  it('refine writes from the previous answer and its excerpts, as data', async () => {
    const out = await ask({ refine: { ask: 'bullets', ...previous } }, [
      '- Nav brukte KI [1].',
      supportsFirstOnly,
    ]);

    const prompt = String(out.models.seen[0]?.request.messages[1]?.content);
    expect(prompt).toContain('kind="previous-answer"');
    expect(prompt).toContain('Nav tok i bruk KI i 2023.');
    expect(String(out.models.seen[0]?.request.messages[0]?.content)).toContain('bulleted list');
  });

  it('the service instructions and answer cap of the binding reach the refine step', async () => {
    const out = await ask(
      { refine: { ask: 'shorter', ...previous } },
      ['Nav brukte KI [1].', supportsFirstOnly],
      { serviceInstructions: 'Skriv for saksbehandlere.', answer: { maxTokens: 9000 } },
    );

    const request = out.models.seen[0]?.request;
    expect(String(request?.messages[0]?.content)).toContain('Skriv for saksbehandlere.');
    expect(request?.maxTokens).toBe(9000);
  });

  it('a scope refine reads only the excerpts of that document type', async () => {
    const out = await ask({ refine: { ask: 'scope', scope: 'årsrapport', ...previous } }, [
      'Nav brukte KI [1].',
      supportsFirstOnly,
    ]);

    const prompt = String(out.models.seen[0]?.request.messages[1]?.content);
    expect(prompt).toContain('Nav tok i bruk KI i 2023.');
    expect(prompt).not.toContain('Lånekassen prøvde KI.');
  });

  it('a scope no excerpt has says the sources do not cover it, without a model call', async () => {
    const out = await ask({ refine: { ask: 'scope', scope: 'Evaluering', ...previous } });

    expect(out.models.seen).toHaveLength(0);
    expect(textOf(out.parts.filter((p) => p.mime === 'text/plain'))).toBe(
      'Kildene i forrige svar dekker ikke dette.',
    );
  });

  it('a refine on sparring keeps the earlier answer’s excerpt citations and lists only the cited sources', async () => {
    const out = await ask({ refine: { ask: 'shorter', citeBy: 'excerpt', ...previous } }, [
      'Nav brukte KI [1].',
      supportsFirstOnly,
    ]);

    const text = out.parts.find((p) => p.mime === 'text/plain');
    expect(text?.meta).toMatchObject({
      citeBy: 'excerpt',
      citations: [{ index: 1, chunkId: 'c1' }],
    });
    const sources = out.parts.find((p) => p.mime === 'application/vnd.genai.sources+json');
    expect(
      (sources?.body as { json: { sources: { chunkId: string }[] } }).json.sources.map(
        (s) => s.chunkId,
      ),
    ).toEqual(['c1']);
  });
});
