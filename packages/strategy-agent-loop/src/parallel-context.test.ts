import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '@genai/port-model';
import {
  baseConfig,
  call,
  chunk,
  rawToolMessages,
  result,
  retrieval,
  run,
} from './harness.test-utils.js';
import {
  estimatedTokens,
  rangeReadSuggestion,
  Workspace,
  type AgentLoopRuntimeConfig,
  type Chunk,
} from './index.js';

const quiet = {
  ablate: [
    'read-signal-eval',
    'sufficiency-gate',
    'grounding-gate',
    'response-validation',
  ] as const,
};

const configWith = (strategy: AgentLoopRuntimeConfig['strategy']): AgentLoopRuntimeConfig => ({
  ...baseConfig,
  strategy: { ...baseConfig.strategy, ...quiet, ...strategy, ablate: [...quiet.ablate] },
});

const readIds = (notices: Record<string, unknown>[]) =>
  notices
    .filter((n) => n.kind === 'read')
    .map((n) => (n.chunks as { id: string }[]).map((c) => c.id));

const tokensOf = (request: ChatRequest) =>
  request.messages.reduce((n, m) => n + estimatedTokens(m.content), 0);

describe('parallel tool calls', () => {
  it('two reads in one turn run at once, and their events come in call order', async () => {
    let inFlight = 0;
    let most = 0;
    const r = retrieval();
    const reads: string[][] = [];
    const impl = {
      ...r.impl,
      read: async (ids: string[], signal: AbortSignal) => {
        reads.push(ids);
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, ids[0] === 'c1' ? 30 : 5));
        inFlight -= 1;
        return r.impl.read(ids, signal);
      },
    };
    const out = await run({
      retrieval: impl,
      config: configWith({}),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['x'] })]),
            () =>
              result('', [
                call('read_chunks', { chunk_ids: ['c1'] }),
                call('read_chunks', { chunk_ids: ['c2'] }),
              ]),
            () => result('Ferdig.'),
          ],
        },
      },
    });

    expect(most).toBe(2);
    expect(reads).toEqual([['c1'], ['c2']]);
    expect(readIds(out.notices)).toEqual([['c1'], ['c2']]);
    const [first, second] = rawToolMessages(out.loops[2]).slice(1);
    expect(first).toContain('chunk_id=c1');
    expect(second).toContain('chunk_id=c2');
  });

  it('two searches in one turn run at once, reach the backend once each, and come back in call order', async () => {
    let inFlight = 0;
    let most = 0;
    const r = retrieval();
    const searched: unknown[] = [];
    const impl = {
      ...r.impl,
      search: async (
        queries: string[],
        options: Parameters<typeof r.impl.search>[1],
        signal: AbortSignal,
      ) => {
        searched.push({ queries, ...options });
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, queries[0] === 'a' ? 30 : 5));
        inFlight -= 1;
        return r.impl.search(queries, options, signal);
      },
    };
    const filtered = { fields: [{ field: 'orgs_short', selected_options: ['DIGDIR'] }] };
    const out = await run({
      retrieval: impl,
      config: configWith({}),
      scripts: {
        primary: {
          loop: [
            () =>
              result('', [
                call('search', { queries: ['a'] }),
                call('search', { queries: ['b'], filter_by: filtered }),
              ]),
            () => result('Ferdig.'),
          ],
        },
      },
    });

    expect(most).toBe(2);
    expect(searched).toEqual([
      { queries: ['a'] },
      { queries: ['b'], filters: [{ field: 'orgs_short', selectedOptions: ['DIGDIR'] }] },
    ]);
    expect(out.notices.filter((n) => n.kind === 'retrieval').map((n) => n.queries)).toEqual([
      ['a'],
      ['b'],
    ]);
  });

  it('parallel reads never spend more reads than the budget has left', async () => {
    const r = retrieval();
    const out = await run({
      retrieval: r.impl,
      config: configWith({ budget: { searches: 4, reads: 2, readChars: 12000 } }),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['x'] })]),
            () =>
              result('', [
                call('read_chunks', { chunk_ids: ['c1'] }),
                call('read_chunks', { chunk_ids: ['c2'] }),
                call('read_chunks', { chunk_ids: ['c3'] }),
              ]),
            () => result('Ferdig.'),
          ],
        },
      },
    });

    expect(r.calls.filter((c) => c.op === 'read').map((c) => c.args)).toEqual([['c1'], ['c2']]);
    expect(rawToolMessages(out.loops[2])[3]).toContain('Read budget exhausted');
  });
});

describe('the ledger context policy', () => {
  const long = (n: number): Chunk =>
    chunk(n, { content: `Funn ${n}. ${'Lang tekst om tildelingsbrevet. '.repeat(200)}` });
  const store = new Map(Array.from({ length: 10 }, (_, i) => [`c${i + 1}`, long(i + 1)]));
  const longRun = (context: 'keep-all' | 'ledger') =>
    run({
      retrieval: retrieval({}, store).impl,
      config: configWith({
        budget: { searches: 4, reads: 20, readChars: 200000 },
        maxIterations: 14,
        context,
      }),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['x'] })]),
            ...Array.from(
              { length: 10 },
              (_, i) => () => result('', [call('read_chunks', { chunk_ids: [`c${i + 1}`] })]),
            ),
            () => result('Ferdig.'),
          ],
        },
      },
    });

  it('per-round input on a long multi-read run stays below 9000 tokens with the ledger on', async () => {
    const ledger = await longRun('ledger');
    const keepAll = await longRun('keep-all');

    expect(Math.max(...ledger.loops.map(tokensOf))).toBeLessThan(9000);
    expect(Math.max(...keepAll.loops.map(tokensOf))).toBeGreaterThan(9000);
    expect(ledger.notices.some((n) => n.stage === 'context-cleared')).toBe(true);
    expect(rawToolMessages(ledger.loops.at(-1))[1]).toContain('evidence ledger');
    expect(rawToolMessages(ledger.loops.at(-1))[1]).toContain('chunk_id=c1');
  });

  it('earlier rounds change only when they are cleared, so the cached prefix holds in between', async () => {
    const ledger = await longRun('ledger');
    const changed = ledger.loops.slice(1).filter((request, i) => {
      const before = ledger.loops[i] as ChatRequest;
      return (
        JSON.stringify(request.messages.slice(0, before.messages.length)) !==
        JSON.stringify(before.messages)
      );
    });
    const clears = ledger.notices.filter((n) => n.stage === 'context-cleared');

    expect(clears.length).toBeGreaterThan(1);
    expect(changed).toHaveLength(clears.length);
  });

  it('a chunk already read is not read again', async () => {
    const r = retrieval();
    const out = await run({
      retrieval: r.impl,
      config: configWith({ context: 'ledger' }),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['x'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1', 'c2'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('Ferdig.'),
          ],
        },
      },
    });

    expect(r.calls.filter((c) => c.op === 'read').map((c) => c.args)).toEqual([['c1'], ['c2']]);
    expect(rawToolMessages(out.loops[3])[2]).toContain(
      'Already read and kept in the evidence ledger, not read again: "c1"',
    );
    expect(rawToolMessages(out.loops[4])[3]).toMatch(/^Already read and kept/);
  });

  it('a range read with the ledger on skips the chunks already read, and says so when all were', async () => {
    const store = new Map([
      ['c1', chunk(1)],
      ['c6', chunk(6, { document: 'd1', position: 1 })],
      ['c2', chunk(2)],
    ]);
    const r = retrieval({}, store);
    const out = await run({
      retrieval: r.impl,
      config: configWith({ context: 'ledger' }),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['x'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () =>
              result('', [call('read_chunks', { doc_num: 'd1', chunk_range: { from: 0, to: 4 } })]),
            () =>
              result('', [call('read_chunks', { doc_num: 'd1', chunk_range: { from: 0, to: 4 } })]),
            () => result('Ferdig.'),
          ],
        },
      },
    });

    const range = rawToolMessages(out.loops[3])[2];
    expect(range).toContain('chunk_id=c6');
    expect(range).not.toContain('chunk_id=c1 ');
    expect(range).toContain('Already read and kept in the evidence ledger, not read again: "c1"');
    expect(rawToolMessages(out.loops[4])[3]).toMatch(
      /^Already read and kept in the evidence ledger, not read again: "c1" "c6"/,
    );
  });

  it('keeps everything and reads again without the ledger', async () => {
    const r = retrieval();
    await run({
      retrieval: r.impl,
      config: configWith({}),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['x'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('Ferdig.'),
          ],
        },
      },
    });

    expect(r.calls.filter((c) => c.op === 'read').map((c) => c.args)).toEqual([['c1'], ['c1']]);
  });
});

describe('the range-read hint', () => {
  const workspace = (hit: number) => {
    const w = new Workspace({ searches: 4, reads: 6, readChars: 12000 });
    const hits = [hit, 3].map((position, i) => ({
      chunkId: `h${position}`,
      document: 'd1',
      position,
      totalChunks: 40,
      title: 'Rapport',
      score: 1 - i / 10,
    }));
    w.recordSearch(['x'], hits, false);
    const read = { ...(hits[0] as (typeof hits)[number]), content: 'Treff.' };
    w.recordRead({ chunkIds: [read.chunkId] }, [read]);
    w.addChunks([read]);
    return w;
  };

  it('the range hint starts around the best hit', () => {
    expect(rangeReadSuggestion(workspace(20))?.chunkRange).toEqual({ from: 19, to: 28 });
  });

  it('the range hint never starts at chunk 0 unless it is the hit', () => {
    expect(rangeReadSuggestion(workspace(1))?.chunkRange).toEqual({ from: 1, to: 10 });
    expect(rangeReadSuggestion(workspace(0))?.chunkRange).toEqual({ from: 0, to: 9 });
  });
});
