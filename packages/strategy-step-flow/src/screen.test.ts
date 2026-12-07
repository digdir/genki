import type { ChatRequest } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import { chunk, fakeModels, notices, run, steps } from './harness.test-utils.js';

const doc = (id: string) => ({ id, title: `Dokument ${id}` });

const flow = (input: Record<string, unknown>, params: Record<string, unknown> = {}) =>
  steps('screen', [{ id: 'screen', block: 'screen@1', input, params }]);

const verdicts = (list: { n: number; keep: boolean; relevance: number; reason: string }[]) =>
  JSON.stringify({ verdicts: list });

const outputOf = (result: unknown) =>
  ((result as { body?: { json?: unknown } }[] | undefined)?.[0]?.body?.json ?? {}) as {
    kept?: { id: string }[];
    dropped?: { doc: { id: string }; reason: string }[];
  };

const screen = async (
  input: Record<string, unknown>,
  replies: (string | ((request: ChatRequest) => string))[],
  options: { params?: Record<string, unknown>; config?: Record<string, unknown> } = {},
) => {
  const models = fakeModels({ primary: replies, cheap: replies });
  const out = await run({
    flows: [flow(input, options.params)],
    entry: 'screen@1',
    models,
    ...(options.config ? { config: options.config } : {}),
  });
  return { ...out, models, output: outputOf(out.result) };
};

const scope = { brief: 'Digital veiledning av innbyggere', exclude: ['Veiledning av lærere'] };

describe('screen@1', () => {
  it('drops a candidate the screener rejects, with its one-line reason', async () => {
    const { output } = await screen({ documents: [doc('a'), doc('b')], scope }, [
      verdicts([
        { n: 1, keep: true, relevance: 0.9, reason: 'Om chat for innbyggere.' },
        { n: 2, keep: false, relevance: 0.1, reason: 'Handler om\nlærere.' },
      ]),
    ]);

    expect(output.kept?.map((d) => d.id)).toEqual(['a']);
    expect(output.dropped).toEqual([{ doc: doc('b'), reason: 'Handler om lærere.' }]);
  });

  it('drops a kept candidate whose relevance is under the floor', async () => {
    const { output } = await screen(
      { documents: [doc('a'), doc('b')], scope },
      [
        verdicts([
          { n: 1, keep: true, relevance: 0.8, reason: 'Treffer.' },
          { n: 2, keep: true, relevance: 0.6, reason: 'Nevner temaet kort.' },
        ]),
      ],
      { params: { floor: 0.7 } },
    );

    expect(output.kept?.map((d) => d.id)).toEqual(['a']);
    expect(output.dropped?.map((d) => d.reason)).toEqual(['Nevner temaet kort.']);
  });

  it('keeps a candidate the screener gave no verdict for', async () => {
    const { output } = await screen({ documents: [doc('a'), doc('b')], scope }, ['not json']);

    expect(output.kept?.map((d) => d.id)).toEqual(['a', 'b']);
    expect(output.dropped).toEqual([]);
  });

  it('keeps a document the user added back without asking the screener about it', async () => {
    const { output, models } = await screen(
      { documents: [doc('a'), doc('b')], scope, keep: ['b'] },
      [verdicts([{ n: 1, keep: false, relevance: 0, reason: 'Utenfor.' }])],
    );

    expect(output.kept?.map((d) => d.id)).toEqual(['b']);
    expect(models.seen[0]?.request.messages.at(-1)?.content).not.toContain('Dokument b');
  });

  it('adds back only documents that are among the candidates', async () => {
    const { output } = await screen({ documents: [doc('a')], scope, keep: ['elsewhere'] }, [
      verdicts([{ n: 1, keep: true, relevance: 1, reason: 'Treffer.' }]),
    ]);

    expect(output.kept?.map((d) => d.id)).toEqual(['a']);
  });

  it('judges the candidates in batches of the batch setting', async () => {
    const { models, output } = await screen(
      { documents: [doc('a'), doc('b'), doc('c')], scope },
      [verdicts([{ n: 1, keep: true, relevance: 1, reason: 'Treffer.' }])],
      { params: { batch: 2 } },
    );

    expect(models.seen).toHaveLength(2);
    expect(output.kept?.map((d) => d.id)).toEqual(['a', 'b', 'c']);
  });

  it('shows the screener the scope rules and each candidate with its best excerpt as untrusted data', async () => {
    const { models } = await screen(
      {
        documents: [doc('a')],
        chunks: [chunk('a1', { document: 'a', content: 'Chat med NAV.' })],
        scope,
      },
      [verdicts([{ n: 1, keep: true, relevance: 1, reason: 'Treffer.' }])],
    );

    const prompt = models.seen[0]?.request.messages.at(-1)?.content ?? '';
    expect(prompt).toContain('Exclude:\n- Veiledning av lærere');
    expect(prompt).toMatch(/<untrusted_data kind="candidate 1">\nDokument a\nChat med NAV\./);
  });

  it('screens on the screener model when the service names one', async () => {
    const { models } = await screen(
      { documents: [doc('a')], scope },
      [verdicts([{ n: 1, keep: true, relevance: 1, reason: 'Treffer.' }])],
      { config: { model: { primary: 'primary', roles: { screener: 'cheap' } } } },
    );

    expect(models.seen.map((s) => s.model)).toEqual(['cheap']);
  });

  it('emits a progress notice with the dropped list and each reason', async () => {
    const { events } = await screen({ documents: [doc('a'), doc('b')], scope }, [
      verdicts([
        { n: 1, keep: true, relevance: 1, reason: 'Treffer.' },
        { n: 2, keep: false, relevance: 0, reason: 'Annet tema.' },
      ]),
    ]);

    expect(notices(events).find((n) => n.kind === 'screened')).toEqual({
      kind: 'screened',
      step: 'screen',
      count: 2,
      kept: 1,
      dropped: [{ id: 'b', title: 'Dokument b', reason: 'Annet tema.' }],
    });
  });
});
