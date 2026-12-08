import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '@genai/port-model';
import {
  baseConfig,
  call,
  chunk,
  decision,
  readSignal,
  result,
  retrieval,
  run,
  toolMessages,
  type Script,
} from './harness.test-utils.js';
import { chunkIdsToMarkers, dropChunkIds } from './citations.js';
import type { AgentLoopRuntimeConfig } from './index.js';
import { gateSystemHint, type SufficiencyDecision } from './sufficiency.js';
import type { Chunk } from './workspace.js';

const byExcerpt: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: { ...baseConfig.strategy, citeBy: 'excerpt' as const },
};

const report = { document: 'd1', title: 'KI i staten', url: 'https://kudos.dfo.no/d1' };
const share = chunk(1, {
  ...report,
  position: 9,
  page: 10,
  content: 'Fra 2021 til 2024 hadde bare én av tre virksomheter erfaring med KI.',
});
const skills = chunk(2, {
  ...report,
  position: 8,
  page: 9,
  content: 'Mangel på kompetanse var det største hinderet.',
});
const data = chunk(3, {
  document: 'd3',
  title: 'Data i staten',
  url: 'https://kudos.dfo.no/d3',
  position: 10,
  page: 11,
  content: 'Tilgang til data var det nest største hinderet.',
});
const store = new Map([share, skills, data].map((c) => [c.chunkId, c]));

const shareClaim = 'Fra 2021 til 2024 hadde bare én av tre virksomheter erfaring med KI';
const skillsClaim = 'Mangel på kompetanse var det største hinderet';
const dataClaim = 'Tilgang til data var det nest største hinderet';

const pageExample = /as in "(\[[^\]]+\]) \(s\. 67\)"/;

// The agent cites as read_chunks' description shows; it numbers what it read in read order.
const citeAsTold = () => {
  let description = '';
  const read: string[] = [];
  const learn = (request: ChatRequest) => {
    description = request.tools?.find((t) => t.name === 'read_chunks')?.description ?? description;
  };
  const marker = (id: string) => {
    const example = pageExample.exec(description)?.[1] ?? '';
    return example.includes('chunk_id')
      ? example.replace('chunk_id', id)
      : `[${read.indexOf(id) + 1}]`;
  };
  return {
    reading: (ids: string[]) => (request: ChatRequest) => {
      learn(request);
      read.push(...ids);
      return result('', [call('read_chunks', { chunk_ids: ids })]);
    },
    answering: (claims: [string, string][]) => (request: ChatRequest) => {
      learn(request);
      return result(
        claims
          .map(([claim, id]) => `${claim} ${marker(id)} (s. ${(store.get(id) as Chunk).page}).`)
          .join('\n\n'),
      );
    },
  };
};

const search = () => result('', [call('search', { queries: ['KI i staten'] })]);

const deltas = (out: Awaited<ReturnType<typeof run>>) =>
  out.events
    .filter((e) => e.type === 'kernel.part.delta')
    .map((e) => (e.data as { text: string }).text);

// The gate asks for more, so the agent writes the answer itself instead of finalizing a draft.
const answerOwnTurn = (loop: Script['loop'], synth: string[] = [], config = byExcerpt) =>
  run({
    retrieval: retrieval({}, store).impl,
    config,
    scripts: {
      primary: {
        loop,
        read: [() => readSignal('gap-remaining', { scope_assessment: 'ambiguous' })],
        sufficiency: [() => decision('insufficient', 're-search')],
        synth: synth.map((text) => () => text),
      },
    },
  });

describe('an excerpt answer the agent writes in its own turn', () => {
  it('keeps a footnote before every page when the agent cites what it read as its tools show', async () => {
    const agent = citeAsTold();
    const out = await answerOwnTurn([
      search,
      agent.reading(['c1', 'c2', 'c3']),
      agent.answering([
        [shareClaim, 'c1'],
        [skillsClaim, 'c2'],
        [dataClaim, 'c3'],
      ]),
    ]);

    expect(out.text).toBe(
      `${shareClaim} [1] (s. 10).\n\n${skillsClaim} [2] (s. 9).\n\n${dataClaim} [3] (s. 11).`,
    );
    expect(out.meta?.citations).toEqual([
      { index: 1, chunkId: 'c1', document: 'd1' },
      { index: 2, chunkId: 'c2', document: 'd1' },
      { index: 3, chunkId: 'c3', document: 'd3' },
    ]);
    expect(out.notices).not.toContainEqual({
      stage: 'answer-discarded',
      reason: 'unknown-markers',
    });
  });

  it('cites the excerpt the agent read, never the one a draft gave the same number, when the agent cites as its tools show after a draft', async () => {
    const agent = citeAsTold();
    const out = await answerOwnTurn(
      [
        search,
        agent.reading(['c3']),
        agent.reading(['c1']),
        () => result('', [call('generate_response', { query: 'KI i staten' })]),
        agent.answering([
          [dataClaim, 'c3'],
          [shareClaim, 'c1'],
        ]),
      ],
      ['Én av tre virksomheter hadde erfaring med KI [1].'],
    );

    expect(out.text).toBe(`${dataClaim} [1] (s. 11).\n\n${shareClaim} [2] (s. 10).`);
    expect(out.meta?.citations).toEqual([
      { index: 1, chunkId: 'c3', document: 'd3' },
      { index: 2, chunkId: 'c1', document: 'd1' },
    ]);
  });

  it('never gives a number that leads to no excerpt the footnote of a chunk id beside it', async () => {
    const out = await answerOwnTurn([
      search,
      () => result('', [call('read_chunks', { chunk_ids: ['c1', 'c3'] })]),
      () => result(`${dataClaim} [c3] (s. 11).\n\n${shareClaim} [1] (s. 10).`),
    ]);

    expect(out.text).toBe(`${dataClaim} [1] (s. 11).\n\n${shareClaim} (s. 10).`);
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: 'c3', document: 'd3' }]);
  });

  it("numbers the chunk ids an answer cites beside a draft's markers after those markers, so no chunk id reaches the reader", async () => {
    const out = await answerOwnTurn(
      [
        search,
        () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
        () => result('', [call('generate_response', { query: 'KI i staten' })]),
        () => result('', [call('read_chunks', { chunk_ids: ['c3'] })]),
        () => result(`${shareClaim} [1] (s. 10).\n\n${dataClaim} [c3] (s. 11).`),
      ],
      [`${shareClaim} [1].`],
    );

    expect(out.text).toBe(`${shareClaim} [1] (s. 10).\n\n${dataClaim} [2] (s. 11).`);
    expect(out.meta?.citations).toEqual([
      { index: 1, chunkId: 'c1', document: 'd1' },
      { index: 2, chunkId: 'c3', document: 'd3' },
    ]);
    expect(out.notices).toContainEqual({ stage: 'answer-discarded', reason: 'chunk-ids' });
    expect(deltas(out).at(-1)).toBe(out.text);
  });

  it('lists an excerpt once, in the order the draft read them, when the answer cites by chunk id one that a draft numbered but did not cite', async () => {
    const out = await answerOwnTurn(
      [
        search,
        () => result('', [call('read_chunks', { chunk_ids: ['c1', 'c2', 'c3'] })]),
        () => result('', [call('generate_response', { query: 'KI i staten' })]),
        () => result(`${shareClaim} [1] (s. 10).\n\n${skillsClaim} [c2] (s. 9).`),
      ],
      [`${shareClaim} [1:1].`],
      { ...byExcerpt, strategy: { ...byExcerpt.strategy, sources: 'read' as const } },
    );

    expect(out.sources.map((s) => s.chunkId)).toEqual(['c1', 'c2', 'c3']);
  });

  it('removes a chunk id the agent cites from a search hit it never read, so no raw id reaches the reader', async () => {
    const out = await answerOwnTurn([
      search,
      () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
      () => result(`${shareClaim} [c1] (s. 10).\n\n${dataClaim} [c3] (s. 11).`),
    ]);

    expect(out.text).toBe(`${shareClaim} [1] (s. 10).\n\n${dataClaim} (s. 11).`);
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: 'c1', document: 'd1' }]);
    expect(out.notices).toContainEqual({ stage: 'answer-discarded', reason: 'unknown-markers' });
  });

  it('numbers the read chunk in a bracket that also names a search hit the agent never read', async () => {
    const out = await answerOwnTurn([
      search,
      () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
      () => result(`${shareClaim} [c1, c3] (s. 10).`),
    ]);

    expect(out.text).toBe(`${shareClaim} [1] (s. 10).`);
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: 'c1', document: 'd1' }]);
  });

  it('asks for the chunk id in the active-filters line too, as the tools do', async () => {
    const out = await run({
      retrieval: retrieval({}, store).impl,
      config: byExcerpt,
      overrides: {
        'retrieve-filter-by': {
          fields: [{ type: 'multiselect', field: 'orgs_short', 'selected-options': ['DIGDIR'] }],
        },
      },
      scripts: { primary: { loop: [search, () => result(`${shareClaim} [c1] (s. 10).`)] } },
    });

    const system = String(out.loops[0]?.messages[0]?.content);
    expect(system).toContain('Cite a source by the chunk_id you read it under, as [chunk_id].');
    expect(system).not.toContain('Cite sources as [N]');
  });

  it('asks for the chunk id when the grounding gate turns down a draft, and keeps [N] for services that cite documents', () => {
    const rejected: SufficiencyDecision = {
      status: 'insufficient',
      source: 'grounding-gate',
      suggestedStrategy: 'grounding',
      reasoning: 'The draft cites nothing.',
      missingInfo: [],
      contradictionDetected: false,
    };

    expect(gateSystemHint('KI', rejected, undefined, 'excerpt')).toContain(
      'by the chunk_id you read each under, as [chunk_id]',
    );
    expect(gateSystemHint('KI', rejected, undefined, 'excerpt')).not.toContain('[N]');
    expect(gateSystemHint('KI', rejected, undefined)).toContain('using their [N] markers');
  });

  it('sends the agent the grounding hint that asks for the chunk id when a draft it asked for cites nothing', async () => {
    const out = await answerOwnTurn(
      [
        search,
        () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
        () => result('', [call('generate_response', { query: 'KI i staten' })]),
        () => result(`${shareClaim} [c1] (s. 10).`),
      ],
      [`${shareClaim}.`],
    );

    const hint = toolMessages(out.loops[3]).at(-1) ?? '';
    expect(hint).toContain('Grounding gate rejected the answer');
    expect(hint).toContain('by the chunk_id you read each under, as [chunk_id]');
    expect(hint).not.toContain('[N]');
  });
});

describe('turning chunk ids into markers', () => {
  it('drops a number that leads to no source when citing documents too, so it never takes the number of a chunk id', () => {
    const marked = chunkIdsToMarkers('Data [c3]. Andel [1].', [share, data], 'document');

    expect(marked?.text).toBe('Data [1]. Andel.');
    expect([...(marked?.index ?? [])]).toEqual([[1, 'c3']]);
  });

  it('gives a chunk id the number the kept markers already give its excerpt', () => {
    const kept = new Map([[1, 'c1']]);

    expect(
      chunkIdsToMarkers('Andel [1]. Igjen [c1].', [share], 'excerpt', { cited: kept })?.text,
    ).toBe('Andel [1]. Igjen [1].');
  });

  it("gives a chunk id its document's number among the kept markers when citing documents", () => {
    const kept = new Map([[1, 'c1']]);

    expect(
      chunkIdsToMarkers('Andel [1]. Hinder [c2].', [share, skills], 'document', { cited: kept })
        ?.text,
    ).toBe('Andel [1]. Hinder [1].');
  });

  it('drops a bracket only when every id in it is a chunk id', () => {
    const isChunkId = (id: string) => id === 'c3' || id === 'c4';

    expect(dropChunkIds('Data [c3, c4] (s. 11). Mer (c3). År [2023] [1].', isChunkId)).toBe(
      'Data (s. 11). Mer. År [2023] [1].',
    );
  });
});
