import { describe, expect, it } from 'vitest';
import { call, chunk, result, retrieval, run, baseConfig } from './harness.test-utils.js';
import type { AgentLoopRuntimeConfig } from './index.js';
import { truncatedNotes } from './prompts.js';

const store = new Map([
  ['c1', chunk(1, { content: 'Juss er den største hindringen. Mange er usikre på hjemmel.' })],
  ['c2', chunk(2, { content: 'Turnover var 8 prosent. Sykefraværet var 5,1 prosent.' })],
]);

const lenient: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: { ...baseConfig.strategy, citeBy: 'excerpt' as const },
};

const byExcerpt: AgentLoopRuntimeConfig = {
  ...lenient,
  strategy: { ...lenient.strategy, strictAnswers: true },
};

const readAll = [
  () => result('', [call('search', { queries: ['hindringer'] })]),
  () => result('', [call('read_chunks', { chunk_ids: ['c1', 'c2'] })]),
];

const cut = (content: string) => ({ ...result(content), finishReason: 'length' as const });

const answerFrom = (
  synth: NonNullable<Parameters<typeof run>[0]['scripts'][string]['synth']>,
  config: AgentLoopRuntimeConfig = byExcerpt,
) =>
  run({
    retrieval: retrieval({}, store).impl,
    config,
    scripts: { primary: { loop: readAll, synth } },
  });

describe('an answer cut at the output cap', () => {
  it('never presents an answer cut at the output cap as complete: it ends with a note, a notice and a flag', async () => {
    const out = await answerFrom([
      () => cut('Juss er den største hindringen [1:1]. Mange er usik'),
    ]);

    expect(out.text).toBe(
      `Juss er den største hindringen [1]. Mange er usik\n\n${truncatedNotes.nb}`,
    );
    expect(out.meta?.truncated).toBe(true);
    expect(out.notices).toContainEqual({ stage: 'answer-truncated', maxTokens: 4000 });
  });

  it('flags an answer the loop turn wrote itself when that turn stopped at the cap', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: byExcerpt,
      scripts: {
        primary: {
          loop: [...readAll, () => cut('Juss er den største hindringen [1:1]. Mange er usik')],
          synth: [() => 'Juss er den største hindringen [1:1]. Mange er usikre.'],
        },
      },
    });

    expect(out.text?.startsWith('Juss er den største hindringen')).toBe(true);
    expect(out.meta?.truncated).toBe(true);
    expect(out.text?.endsWith(truncatedNotes.nb)).toBe(true);
  });

  it('names the cap the service set when it flags a cut answer', async () => {
    const out = await answerFrom([() => cut('Juss er den største hindringen [1:1]. Mange')], {
      ...byExcerpt,
      strategy: { ...byExcerpt.strategy, synthesisMaxTokens: 12000 },
    });

    expect(out.notices).toContainEqual({ stage: 'answer-truncated', maxTokens: 12000 });
  });

  it('flags a cut answer even when its page citation was rewritten after the cut', async () => {
    const out = await answerFrom([
      () => cut('Juss er den største hindringen [1:1, s. 63]. Mange er usikre på hjem'),
    ]);

    expect(out.meta?.truncated).toBe(true);
    expect(out.text?.endsWith(truncatedNotes.nb)).toBe(true);
  });

  it('caps the fallback answer when the loop runs out at the cap it names when it is cut', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: { ...byExcerpt, strategy: { ...byExcerpt.strategy, maxIterations: 3 } },
      scripts: {
        primary: { loop: readAll, final: cut('Juss er den største hindringen [1:1]. Mange') },
      },
    });

    expect(out.seen.find((s) => s.kind === 'final')?.request.maxTokens).toBe(4000);
    expect(out.notices).toContainEqual(expect.objectContaining({ stage: 'answer-written' }));
    expect(out.notices).toContainEqual({ stage: 'answer-truncated', maxTokens: 4000 });
    expect(out.meta?.truncated).toBe(true);
  });

  it('flags a cut answer even when the final verifier adds its note after it', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: {
        ...byExcerpt,
        strategy: { ...byExcerpt.strategy, verification: 'final' as const },
        model: { ...byExcerpt.model, roles: { verifier: 'fallback' } },
      },
      scripts: {
        primary: {
          loop: [...readAll, () => cut('Juss er den største hindringen [1:1]. Mange er usik')],
          synth: [() => 'Juss er den største hindringen [1:1]. Mange er usikre.'],
        },
        fallback: {
          loop: [],
          verify: (request) =>
            JSON.stringify({
              supported: [...String(request.messages[1]?.content).matchAll(/⟨(\d+)⟩/g)].map(
                (m) => ({
                  id: Number(m[1]),
                  sources: ['c1'],
                }),
              ),
              unsupported: [],
              notClaims: [],
              gaps: ['Hvor mange som er usikre'],
            }),
        },
      },
    });

    expect(out.notices).toContainEqual(
      expect.objectContaining({ stage: 'verifier', outcome: 'partial' }),
    );
    expect(out.meta?.truncated).toBe(true);
    expect(out.notices).toContainEqual({ stage: 'answer-truncated', maxTokens: 4000 });
    expect(out.text?.endsWith(truncatedNotes.nb)).toBe(true);
  });

  it('leaves a complete answer unflagged when only the call that added markers stopped at the cap', async () => {
    const out = await answerFrom([
      () => 'Juss er den største hindringen [1:1].\n\nTurnover var 8 prosent.',
      () => cut('Juss er den største hindringen [1:1].\n\nTurnover var 8 prosent'),
    ]);

    expect(out.meta?.truncated).toBeUndefined();
    expect(out.notices.some((n) => n.stage === 'answer-truncated')).toBe(false);
  });

  it('leaves an answer that ended on its own without the note or the flag', async () => {
    const out = await answerFrom([() => 'Juss er den største hindringen [1:1].']);

    expect(out.text).toBe('Juss er den største hindringen [1].');
    expect(out.meta?.truncated).toBeUndefined();
    expect(out.notices.some((n) => n.stage === 'answer-truncated')).toBe(false);
  });

  it('tells the timeline when the answer has been written, so its call gets a step of its own', async () => {
    const out = await answerFrom([() => 'Juss er den største hindringen [1:1].']);

    expect(out.notices).toContainEqual(expect.objectContaining({ stage: 'answer-written' }));
  });
});

describe('markers that lead nowhere', () => {
  it('drops superscript footnotes from the answer and counts them, so no marker leads nowhere', async () => {
    const out = await answerFrom([
      () => 'Turnover var 8 prosent [2:1].³ Sykefraværet var 5,1 prosent [2:2].¹² ¹³',
    ]);

    expect(out.text).toBe('Turnover var 8 prosent [1]. Sykefraværet var 5,1 prosent [2].');
    const deltas = out.events.filter((e) => e.type === 'kernel.part.delta');
    expect(String((deltas.at(-1)?.data as { text?: unknown }).text)).not.toMatch(/[¹²³]/);
    expect(out.notices).toContainEqual({
      stage: 'answer-discarded',
      reason: 'dead-markers',
      count: 3,
    });
    expect(out.notices).toContainEqual(
      expect.objectContaining({ stage: 'sentence-citations', located: 2, deadMarkers: 3 }),
    );
    expect(out.meta?.citations).toEqual([
      expect.objectContaining({
        index: 1,
        quote: expect.objectContaining({ exact: 'Turnover var 8 prosent.' }),
      }),
      expect.objectContaining({ index: 2 }),
    ]);
  });
});

describe('claims per sentence', () => {
  it('counts every sentence that states something and the ones without a source in the run', async () => {
    const out = await answerFrom([() => 'Turnover var 8 prosent [2:1]. Sykefraværet var høyt.']);

    expect(out.notices).toContainEqual(
      expect.objectContaining({
        stage: 'sentence-citations',
        claims: 2,
        uncitedClaims: 1,
        uncited: 0,
      }),
    );
  });

  it('reports the claims of an answer that ends with no citation at all', async () => {
    const out = await answerFrom([
      () => 'Turnover var 8 prosent. Sykefraværet var høyt.',
      () => 'Noe helt annet.',
    ]);

    expect(out.notices).toContainEqual(
      expect.objectContaining({
        stage: 'sentence-citations',
        cited: 0,
        claims: 2,
        uncitedClaims: 2,
      }),
    );
  });
});

describe('sources with strict answers', () => {
  it('publishes no source for an answer that cites nothing, so every source listed is one the answer cites', async () => {
    const out = await answerFrom([() => 'Rapporten har to avsnitt.', () => 'Noe annet.']);

    expect(out.meta?.citations ?? []).toEqual([]);
    expect(out.sources).toEqual([]);
  });

  it('publishes no source for an answer citing documents that cites nothing', async () => {
    const out = await answerFrom([() => 'Rapporten har to avsnitt.'], {
      ...baseConfig,
      strategy: { ...baseConfig.strategy, strictAnswers: true },
    });

    expect(out.sources).toEqual([]);
  });

  it('publishes exactly the excerpts the answer cites, and every marker in it leads to one of them', async () => {
    const out = await answerFrom([
      () => 'Turnover var 8 prosent [2:1].³ Juss er hindringen [1:1].',
    ]);
    const cited = (out.meta?.citations ?? []) as { index: number; chunkId: string }[];
    const markers = [...(out.text ?? '').matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));

    expect(out.text).not.toContain('³');
    expect(markers.every((n) => cited.some((c) => c.index === n))).toBe(true);
    expect(out.sources.map((s) => s.chunkId).sort()).toEqual(
      [...new Set(cited.map((c) => c.chunkId))].sort(),
    );
  });

  it('keeps the read sources for an uncited answer when the service asks for everything read', async () => {
    const out = await answerFrom([() => 'Rapporten har to avsnitt.', () => 'Noe annet.'], {
      ...byExcerpt,
      strategy: { ...byExcerpt.strategy, sources: 'read' as const },
    });

    expect(out.sources.map((s) => s.chunkId).sort()).toEqual(['c1', 'c2']);
  });
});

describe('without strict answers', () => {
  it('flags a cut answer and leaves its footnotes, its sources and its other notices as they were', async () => {
    const out = await answerFrom(
      [() => cut('Turnover var 8 prosent.³ Mange er usik'), () => 'Noe annet.'],
      lenient,
    );

    expect(out.text).toBe(`Turnover var 8 prosent.³ Mange er usik\n\n${truncatedNotes.nb}`);
    expect(out.meta?.truncated).toBe(true);
    expect(out.sources.map((s) => s.chunkId).sort()).toEqual(['c1', 'c2']);
    expect(
      out.notices.filter((n) =>
        ['answer-written', 'answer-truncated', 'sentence-citations'].includes(String(n.stage)),
      ),
    ).toEqual([{ stage: 'answer-truncated', maxTokens: 4000 }]);
    expect(out.notices).not.toContainEqual(expect.objectContaining({ reason: 'dead-markers' }));
  });

  it('sends the fallback answer call without a cap, as before', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: { ...lenient, strategy: { ...lenient.strategy, maxIterations: 3 } },
      scripts: { primary: { loop: readAll } },
    });

    expect(out.seen.find((s) => s.kind === 'final')?.request.maxTokens).toBeUndefined();
  });
});

describe('a decline with strict answers', () => {
  it('sends no sentence count for an answer that declines', async () => {
    const out = await answerFrom([
      () => 'Kildene dekker ikke dette.',
      () => 'Kildene dekker ikke dette.',
    ]);

    expect(out.notices.some((n) => n.stage === 'sentence-citations')).toBe(false);
  });
});
