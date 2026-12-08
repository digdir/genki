import { describe, expect, it } from 'vitest';
import {
  baseConfig,
  call,
  chunk,
  decision,
  readSignal,
  rawToolMessages,
  result,
  retrieval,
  run,
  type Script,
} from './harness.test-utils.js';
import { SOURCES_MIME, type AgentLoopRuntimeConfig } from './index.js';

const store = new Map([
  ['c1', chunk(1, { content: 'Digdir hadde 394 ansatte i 2024.', page: 9 })],
  ['c2', chunk(2, { content: 'Turnover var 8 prosent.', page: 4 })],
]);

const kaAgent: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: {
    ...baseConfig.strategy,
    citeBy: 'excerpt',
    strictAnswers: true,
    verification: 'final',
    ablate: ['read-signal-eval', 'sufficiency-gate'],
  },
};

const kaToday: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: { ...baseConfig.strategy, citeBy: 'excerpt' },
};

const sourceList =
  '\n\n**Kilder:**\n[1] Rapport 1, Digdir - https://kudos.dfo.no/d1\n[2] Rapport 2, Digdir - https://kudos.dfo.no/d2';

const allSupported = () =>
  JSON.stringify({
    supported: [
      { id: 1, sources: ['c1'] },
      { id: 2, sources: ['c2'] },
    ],
    unsupported: [],
    notClaims: [],
    gaps: [],
  });

const noneSupported = () =>
  JSON.stringify({ supported: [], unsupported: [1, 2], notClaims: [], gaps: [] });

const answering = (
  answer: string,
  config: AgentLoopRuntimeConfig,
  synth: NonNullable<Script['synth']> = [() => 'Ingen endring.'],
  verify: () => string = allSupported,
) =>
  run({
    retrieval: retrieval({}, store).impl,
    config,
    scripts: {
      primary: {
        loop: [
          () => result('', [call('search', { queries: ['ansatte Digdir 2024'] })]),
          () => result('', [call('read_chunks', { chunk_ids: ['c1', 'c2'] })]),
          () => result(answer),
        ],
        synth,
        verify,
      },
    },
  });

const cited = (out: Awaited<ReturnType<typeof run>>) =>
  ((out.meta?.citations ?? []) as { chunkId: string }[]).map((c) => c.chunkId).sort();

describe('an answer the agent writes itself', () => {
  it('shows each read excerpt with the number to cite it by when the service cites excerpts', async () => {
    const out = await answering('Digdir hadde 394 ansatte [1].', kaAgent);
    const read = rawToolMessages(out.loops[2]).at(-1) ?? '';

    expect(read).toContain('--- chunk_id=c1 cite_as=[1] ');
    expect(read).toContain('--- chunk_id=c2 cite_as=[2] ');
  });

  it("keeps a ka-agent answer's excerpt citations, so a supported answer is not withheld", async () => {
    const out = await answering(
      `Digdir hadde 394 ansatte i 2024 [1] (s. 9). Turnover var 8 prosent [2] (s. 4).${sourceList}`,
      kaAgent,
    );

    expect(out.text).toBe(
      'Digdir hadde 394 ansatte i 2024 [1] (s. 9). Turnover var 8 prosent [2] (s. 4).',
    );
    expect(cited(out)).toEqual(['c1', 'c2']);
    expect(out.sources.map((s) => s.chunkId).sort()).toEqual(['c1', 'c2']);
    expect(out.notices).toContainEqual(
      expect.objectContaining({ stage: 'sentence-citations', uncitedClaims: 0 }),
    );
  });

  it('keeps the excerpt citations a KA-today answer writes itself, without a rewrite', async () => {
    const out = await answering(
      'Digdir hadde 394 ansatte i 2024 [1] (s. 9). Turnover var 8 prosent [2] (s. 4).',
      kaToday,
    );

    expect(out.text).toBe(
      'Digdir hadde 394 ansatte i 2024 [1] (s. 9). Turnover var 8 prosent [2] (s. 4).',
    );
    expect(cited(out)).toEqual(['c1', 'c2']);
    expect(out.notices).toContainEqual({ stage: 'citations', action: 'keep', reason: 'cited' });
  });

  it('re-cites a draft that ends with its own source list, so the rewrite is not refused for leaving the list out', async () => {
    const out = await answering(
      `Digdir hadde 394 ansatte i 2024 [5] (s. 9). Turnover var 8 prosent [6] (s. 4).${sourceList}`,
      kaToday,
      [() => 'Digdir hadde 394 ansatte i 2024 [1:1] (s. 9). Turnover var 8 prosent [2:1] (s. 4).'],
    );

    expect(out.notices).toContainEqual(
      expect.objectContaining({ stage: 'citations', action: 'backfill', adopted: true }),
    );
    expect(out.text).toBe(
      'Digdir hadde 394 ansatte i 2024 [1] (s. 9). Turnover var 8 prosent [2] (s. 4).',
    );
    expect(cited(out)).toEqual(['c1', 'c2']);
  });

  it('gives the citation rewrite of a long draft room beyond the default output cap', async () => {
    const long = `${'Digdir hadde 394 ansatte i 2024 [7]. '.repeat(400)}`.trim();
    const out = await answering(long, kaToday, [(request) => request.messages[1]?.content ?? '']);
    const rewrite = out.seen.find((s) => s.kind === 'synth')?.request;

    expect(rewrite?.maxTokens).toBeGreaterThan(4000);
  });

  it('still cites nothing when the markers point past the excerpts read and no check supports the claims', async () => {
    const out = await answering(
      'Digdir hadde 394 ansatte i 2024 [8]. Turnover var 8 prosent [9].',
      kaAgent,
      undefined,
      noneSupported,
    );

    expect(cited(out)).toEqual([]);
    expect(out.text ?? '').not.toMatch(/\[\d+\]/);
    expect(out.notices).toContainEqual(
      expect.objectContaining({ stage: 'sentence-citations', cited: 0 }),
    );
  });

  it('an answer whose claims the final check supported is delivered with citations, not held back', async () => {
    const out = await answering(
      'Digdir hadde 394 ansatte i 2024 (s. 9). Turnover var 8 prosent.',
      kaAgent,
    );

    expect(out.text).toBe(
      'Digdir hadde 394 ansatte i 2024 [1] (s. 9). Turnover var 8 prosent [2].',
    );
    expect(cited(out)).toEqual(['c1', 'c2']);
    expect(out.notices).toContainEqual(
      expect.objectContaining({ stage: 'verifier', outcome: 'answer', marked: 2 }),
    );
  });

  it('places no citation for claims the final check could not support', async () => {
    const out = await answering(
      'Digdir hadde 394 ansatte i 2024. Turnover var 8 prosent.',
      kaAgent,
      undefined,
      noneSupported,
    );

    expect(cited(out)).toEqual([]);
    expect(out.text ?? '').not.toMatch(/\[\d+\]/);
  });

  it('tells the answer guarantee how many excerpts the agent read', async () => {
    const out = await answering('Digdir hadde 394 ansatte i 2024.', kaAgent);
    const sources = out.parts.find((p) => p.mime === SOURCES_MIME);

    expect(sources?.body).toMatchObject({ json: { excerptsRead: 2 } });
  });

  it('an answer the agent writes after generate_response cites the excerpt it read under that cite_as number', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: kaToday,
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['turnover Digdir 2024'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c2', 'c1'] })]),
            () => result('', [call('generate_response', { query: 'turnover' })]),
            () => result('Digdir hadde 394 ansatte i 2024 [2]. Turnover var 8 prosent [1].'),
          ],
          synth: [() => 'Digdir hadde 394 ansatte [2:1].'],
          read: [() => readSignal('gap-remaining', { scope_assessment: 'ambiguous' })],
          sufficiency: [() => decision('insufficient', 're-search')],
        },
      },
    });
    const generated = out.seen.find((s) => s.kind === 'synth')?.request.messages[1]?.content ?? '';

    expect(rawToolMessages(out.loops[2]).at(-1)).toContain('--- chunk_id=c2 cite_as=[1] ');
    expect(generated).toMatch(/\[1\] <untrusted_data kind="source" id="d2"/);
    expect(out.text).toBe('Digdir hadde 394 ansatte i 2024 [1]. Turnover var 8 prosent [2].');
    expect(out.meta?.citations).toEqual([
      expect.objectContaining({ index: 1, chunkId: 'c1' }),
      expect.objectContaining({ index: 2, chunkId: 'c2' }),
    ]);
  });
});
