import { describe, expect, it } from 'vitest';
import { chunk, fakeModels, notices, run, steps, type Reply } from './harness.test-utils.js';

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
  replies: Reply[],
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
    const { output } = await screen({ documents: [doc('a'), doc('b')], scope }, [
      verdicts([{ n: 1, keep: true, relevance: 0.9, reason: 'Treffer.' }]),
    ]);

    expect(output.kept?.map((d) => d.id)).toEqual(['a', 'b']);
    expect(output.dropped).toEqual([]);
  });

  it('fails the step when the screening reply is not JSON, even when asked again in halves, and never lets every candidate through', async () => {
    const { task, models } = await screen({ documents: [doc('a'), doc('b')], scope }, ['not json']);

    expect(task.status).toBe('failed');
    expect(models.seen).toHaveLength(2);
  });

  it('asks again in halves when a screening reply is cut off, and keeps what the halves say', async () => {
    const { output, models } = await screen({ documents: [doc('a'), doc('b')], scope }, [
      { truncated: '{"verdicts":[{"n":1' },
      verdicts([{ n: 1, keep: true, relevance: 0.9, reason: 'Treffer.' }]),
      verdicts([{ n: 1, keep: false, relevance: 0.1, reason: 'Annet tema.' }]),
    ]);

    expect(models.seen).toHaveLength(3);
    expect(output.kept?.map((d) => d.id)).toEqual(['a']);
    expect(output.dropped?.map((d) => d.doc.id)).toEqual(['b']);
  });

  it('judges each candidate on excerpts from the main search as well as the sub-question searches, and logs which it judged', async () => {
    const { models, events } = await screen(
      {
        documents: [doc('a')],
        scope,
        chunks: [chunk('a-sub', { document: 'a', content: 'Om informasjonssikkerhet.' })],
        searched: [chunk('a-main', { document: 'a', content: 'Om kunstig intelligens.' })],
      },
      [verdicts([{ n: 1, keep: false, relevance: 0.2, reason: 'Annet tema.' }])],
      { params: { excerpts: 3 } },
    );

    const asked = models.seen[0]?.request.messages.at(-1)?.content ?? '';
    expect(asked).toContain('Om informasjonssikkerhet.');
    expect(asked).toContain('Om kunstig intelligens.');
    const dropped = notices(events).find((n) => n.kind === 'screened')?.dropped as {
      judged: string[];
    }[];
    expect(dropped[0]?.judged).toEqual(['a-sub', 'a-main']);
  });

  it('when none passes, refills only candidates near the scope and says so, so the honest not-covered answer stays reachable', async () => {
    const { output } = await screen(
      { documents: [doc('a'), doc('b')], scope },
      [
        verdicts([
          { n: 1, keep: false, relevance: 0.05, reason: 'Annet tema.' },
          { n: 2, keep: false, relevance: 0.3, reason: 'Nevner temaet.' },
        ]),
      ],
      { params: { keepWhenNone: 3, keepWhenNoneFloor: 0.25 } },
    );

    expect(output.kept?.map((d) => d.id)).toEqual(['b']);
    expect((output as { note?: string }).note).toContain('cover the question only in part');

    const far = await screen(
      { documents: [doc('a')], scope },
      [verdicts([{ n: 1, keep: false, relevance: 0.05, reason: 'Annet tema.' }])],
      { params: { keepWhenNone: 3, keepWhenNoneFloor: 0.25 } },
    );
    expect(far.output.kept).toEqual([]);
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

  it('keeps the most relevant candidates when screening would drop them all and keepWhenNone is set', async () => {
    const { output, events } = await screen(
      { documents: [doc('a'), doc('b'), doc('c')], scope },
      [
        verdicts([
          { n: 1, keep: false, relevance: 0.2, reason: 'Svak.' },
          { n: 2, keep: false, relevance: 0.1, reason: 'Annet tema.' },
          { n: 3, keep: false, relevance: 0.4, reason: 'Nevner temaet.' },
        ]),
      ],
      { params: { keepWhenNone: 2 } },
    );

    expect(output.kept?.map((d) => d.id)).toEqual(['a', 'c']);
    expect(output.dropped?.map((d) => d.doc.id)).toEqual(['b']);
    expect(notices(events).find((n) => n.kind === 'screened')).toMatchObject({
      kept: 2,
      keptAnyway: ['c', 'a'],
    });
  });

  it('keeps no extra candidate when screening keeps at least one', async () => {
    const { output } = await screen(
      { documents: [doc('a'), doc('b')], scope },
      [
        verdicts([
          { n: 1, keep: true, relevance: 0.9, reason: 'Treffer.' },
          { n: 2, keep: false, relevance: 0.4, reason: 'Annet tema.' },
        ]),
      ],
      { params: { keepWhenNone: 3 } },
    );

    expect(output.kept?.map((d) => d.id)).toEqual(['a']);
  });

  it('can still drop every candidate when keepWhenNone is not set, as older editions do', async () => {
    const { output } = await screen({ documents: [doc('a')], scope }, [
      verdicts([{ n: 1, keep: false, relevance: 0.3, reason: 'Utenfor.' }]),
    ]);

    expect(output.kept).toEqual([]);
  });

  it('judges on the excerpts that name the scope term first, beyond 400 characters, when asked for more than one', async () => {
    const long = `Kunstig intelligens i skatteforvaltningen. ${'Mer om modellene. '.repeat(40)}`;
    const { models } = await screen(
      {
        documents: [doc('a')],
        chunks: [
          chunk('a1', { document: 'a', content: 'Innledning om året som gikk.' }),
          chunk('a2', { document: 'a', content: long }),
        ],
        scope: { ...scope, term: 'kunstig intelligens' },
      },
      [verdicts([{ n: 1, keep: true, relevance: 1, reason: 'Treffer.' }])],
      { params: { excerpts: 2, excerptChars: 1200 } },
    );

    const prompt = models.seen[0]?.request.messages.at(-1)?.content ?? '';
    expect(prompt.indexOf('Kunstig intelligens')).toBeLessThan(prompt.indexOf('Innledning'));
    expect(prompt).toContain(long.trim().slice(0, 600));
  });

  it('shows only the first 400 characters of the first excerpt by default, as older editions do', async () => {
    const { models } = await screen(
      {
        documents: [doc('a')],
        chunks: [
          chunk('a1', { document: 'a', content: 'x'.repeat(500) }),
          chunk('a2', { document: 'a', content: 'Kunstig intelligens.' }),
        ],
        scope: { ...scope, term: 'kunstig intelligens' },
      },
      [verdicts([{ n: 1, keep: true, relevance: 1, reason: 'Treffer.' }])],
    );

    const prompt = models.seen[0]?.request.messages.at(-1)?.content ?? '';
    expect(prompt).toContain('x'.repeat(400));
    expect(prompt).not.toContain('x'.repeat(401));
    expect(prompt).not.toContain('Kunstig intelligens.');
  });

  it('merges versions of the same report before screening and keeps the newest', async () => {
    const version = (id: string, publishedAt: string) => ({
      id,
      title: 'Årsrapport 2024',
      publishedAt,
      fields: { orgs_long: ['Skatteetaten'] },
    });
    const other = { id: 'c', title: 'Årsrapport 2024', fields: { orgs_long: ['Digdir'] } };
    const { output, models, events } = await screen(
      {
        documents: [version('a', '2025-03-01'), version('b', '2025-06-01'), other],
        chunks: [chunk('a1', { document: 'a', content: 'KI-piloter i Skatteetaten.' })],
        scope,
      },
      [
        verdicts([
          { n: 1, keep: true, relevance: 0.9, reason: 'Om KI.' },
          { n: 2, keep: true, relevance: 0.9, reason: 'Om KI.' },
        ]),
      ],
      { params: { mergeVersionsBy: ['orgs_long'] } },
    );

    expect(output.kept?.map((d) => d.id)).toEqual(['b', 'c']);
    expect(models.seen[0]?.request.messages.at(-1)?.content).toContain(
      'KI-piloter i Skatteetaten.',
    );
    expect(notices(events).find((n) => n.kind === 'screened')).toMatchObject({
      count: 2,
      merged: [{ id: 'a', title: 'Årsrapport 2024', into: 'b' }],
    });
  });

  it('merges copies of one report filed under different titles when the merge fields match', async () => {
    const copy = (id: string, title: string) => ({
      id,
      title,
      fields: { orgs_long: ['Norad'], type: 'Årsrapport', concerned_years: [2024] },
    });
    const { output } = await screen(
      {
        documents: [copy('a', 'Norads årsrapport 2024'), copy('b', 'Årsrapport Norad 2024 (UD)')],
        scope,
      },
      [verdicts([{ n: 1, keep: true, relevance: 0.9, reason: 'Om KI.' }])],
      { params: { mergeVersionsBy: ['orgs_long', 'type', 'concerned_years'] } },
    );

    expect(output.kept?.map((d) => d.id)).toEqual(['a']);
  });

  it('keeps two different reports of one agency and year apart though the merge fields match', async () => {
    const report = (id: string, title: string) => ({
      id,
      title,
      fields: { orgs_long: ['Digdir'], type: 'Evaluering', concerned_years: [2024] },
    });
    const { output } = await screen(
      {
        documents: [
          report('a', 'Evaluering av digital veiledning'),
          report('b', 'Evaluering av ID-porten'),
        ],
        scope,
      },
      [
        verdicts([
          { n: 1, keep: true, relevance: 0.9, reason: 'Om KI.' },
          { n: 2, keep: true, relevance: 0.9, reason: 'Om KI.' },
        ]),
      ],
      { params: { mergeVersionsBy: ['orgs_long', 'type', 'concerned_years'] } },
    );

    expect(output.kept?.map((d) => d.id)).toEqual(['a', 'b']);
  });

  it('never merges away a version the user added back', async () => {
    const version = (id: string, publishedAt: string) => ({
      id,
      title: 'Årsrapport 2024',
      publishedAt,
      fields: { orgs_long: ['Skatteetaten'] },
    });
    const { output } = await screen(
      { documents: [version('a', '2025-03-01'), version('b', '2025-06-01')], scope, keep: ['a'] },
      [verdicts([{ n: 1, keep: true, relevance: 1, reason: 'Treffer.' }])],
      { params: { mergeVersionsBy: ['orgs_long'] } },
    );

    expect(output.kept?.map((d) => d.id)).toEqual(['a', 'b']);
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
      dropped: [{ id: 'b', title: 'Dokument b', reason: 'Annet tema.', judged: [] }],
    });
  });
});
