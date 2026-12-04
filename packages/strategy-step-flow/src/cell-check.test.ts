import type { ChatRequest } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import { chunk, fakeModels, run, steps } from './harness.test-utils.js';

const read = [
  chunk('goal', { document: 'nav', content: 'Målet er mer deling.' }),
  chunk('result', { document: 'nav', position: 1, content: 'Resultatet er 90.' }),
];

const source = (chunkId: string, excerpt = 'Utdrag.') => ({ chunkId, document: 'nav', excerpt });

const flow = (check: Record<string, unknown>) =>
  steps('check', [{ id: 'check', block: 'cell-check@1', input: check }]);

/** A verifier that supports every segment and names the excerpt ids it is told to. */
const verifier =
  (names: (prompt: string) => string[]) =>
  (request: ChatRequest): string => {
    const prompt = request.messages.at(-1)?.content ?? '';
    const segments = [...prompt.matchAll(/⟨(\d+)⟩/g)].map((m) => ({
      id: Number(m[1]),
      claim: true,
      supported: true,
      excerpts: names(prompt),
    }));
    return JSON.stringify({ segments, gaps: [] });
  };

const outputOf = (result: unknown) =>
  ((result as { body?: { json?: unknown } }[] | undefined)?.[0]?.body?.json ?? {}) as Record<
    string,
    unknown
  >;

describe('cell-check', () => {
  it('never supports a cite whose chunk is not among the read chunks', async () => {
    const models = fakeModels({ primary: [verifier(() => ['elsewhere'])] });
    const out = await run({
      flows: [
        flow({
          row: {
            values: ['Mer deling'],
            citations: { 'values.0': [source('elsewhere', 'Målet er mer deling.')] },
          },
          chunks: read,
          labels: ['Mål'],
        }),
      ],
      entry: 'check@1',
      models,
    });

    expect(models.seen).toHaveLength(0);
    expect(outputOf(out.result)).toMatchObject({ values: [null], checked: { supported: 0 } });
  });

  it('caps the columns at eight and shortens a long label instead of emptying the row', async () => {
    const models = fakeModels({ primary: [verifier(() => ['goal'])] });
    const labels = ['x'.repeat(500), ...Array.from({ length: 9 }, (_, i) => `K${i}`)];
    const values = Array.from({ length: 10 }, () => 'Mer deling');
    const out = await run({
      flows: [
        flow({
          row: {
            values,
            citations: Object.fromEntries(values.map((_, i) => [`values.${i}`, [source('goal')]])),
          },
          chunks: read,
          labels,
        }),
      ],
      entry: 'check@1',
      models,
    });

    const prompt = models.seen[0]?.request.messages.at(-1)?.content ?? '';
    expect(prompt).toContain(`${'x'.repeat(80)}: Mer deling`);
    expect(prompt).not.toContain('x'.repeat(81));
    const output = outputOf(out.result);
    expect((output.values as unknown[]).slice(0, 8)).toEqual(Array(8).fill('Mer deling'));
    expect((output.values as unknown[]).slice(8)).toEqual([null, null]);
    expect(output.checked).toEqual({ cells: 8, supported: 8 });
  });

  it('keeps an excerpt the verifier names only if it was sent to the verifier', async () => {
    const long = Array.from({ length: 8 }, (_, i) =>
      chunk(`long${i}`, { document: 'nav', position: i, content: 'Lang tekst. '.repeat(700) }),
    );
    const late = chunk('late', { document: 'nav', position: 9, content: 'Resultatet er 90.' });
    const models = fakeModels({ primary: [verifier(() => ['long0', 'late'])] });
    const out = await run({
      flows: [
        flow({
          row: {
            values: ['Lang', '90'],
            citations: {
              'values.0': long.map((c) => source(c.chunkId)),
              'values.1': [source('late')],
            },
          },
          chunks: [...long, late],
          labels: ['Tekst', 'Resultat'],
        }),
      ],
      entry: 'check@1',
      models,
    });

    const prompt = models.seen[0]?.request.messages.at(-1)?.content ?? '';
    expect(prompt).not.toContain('id="late"');
    expect(outputOf(out.result)).toMatchObject({ values: ['Lang', null] });
  });
});
