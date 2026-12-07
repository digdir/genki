import type { Part } from '@genai/contracts';
import { truncatedNotes } from '@genai/strategy-agent-loop';
import { describe, expect, it } from 'vitest';
import {
  chunk,
  fakeModels,
  notices,
  run,
  steps,
  stubRetrieval,
  type Reply,
} from './harness.test-utils.js';

const flow = steps('rapport', [
  {
    id: 'retrieve',
    block: 'retrieve@1',
    input: { query: '{{input.query}}' },
    params: { plan: false },
  },
  {
    id: 'rerank',
    block: 'rerank@1',
    input: { query: '{{input.query}}', chunks: '{{retrieve.chunks}}' },
  },
  {
    id: 'skriv',
    block: 'synthesize@1',
    input: { query: '{{input.query}}', contextDocs: '{{rerank.contextDocs}}' },
    params: { maxTokens: 4000 },
  },
]);

const written = async (replies: Reply[], config: Record<string, unknown> = {}) => {
  const models = fakeModels({ primary: replies });
  const out = await run({
    flows: [flow],
    entry: 'rapport@1',
    models,
    retrieval: stubRetrieval([chunk('c1')]),
    config,
  });
  const body = (out.result as Part[])[0]?.body;
  const output = (body?.kind === 'json' ? body.json : {}) as Record<string, unknown>;
  return { models, events: out.events, output };
};

describe('synthesize block', () => {
  it('retries once with twice the output budget when the answer is cut off by the token limit', async () => {
    const { models, events, output } = await written([
      { truncated: 'Første del [1], og så' },
      'Hele svaret [1].',
    ]);

    expect(models.seen.map((s) => s.request.maxTokens)).toEqual([4000, 8000]);
    expect(output.response).toBe('Hele svaret [1].');
    expect(output.truncated).toBeUndefined();
    expect(notices(events).filter((n) => n.stage === 'answer-truncated')).toEqual([]);
  });

  it('marks an answer still cut off after the retry as truncated and says so in the answer and the run', async () => {
    const { models, events, output } = await written([
      { truncated: 'Første del [1], og så' },
      { truncated: 'Første del [1], andre del og så' },
    ]);

    expect(models.seen).toHaveLength(2);
    expect(output.truncated).toBe(true);
    expect(output.response).toBe(`Første del [1], andre del og så\n\n${truncatedNotes.nb}`);
    expect(notices(events)).toContainEqual({
      stage: 'answer-truncated',
      step: 'skriv',
      maxTokens: 8000,
    });
  });

  it('says an answer was cut off in English on a service whose first language is English', async () => {
    const { output } = await written(
      [{ truncated: 'First part [1], and then' }, { truncated: 'First part [1], and' }],
      { languages: ['en', 'nb'] },
    );

    expect(output.response).toBe(`First part [1], and\n\n${truncatedNotes.en}`);
  });
});
