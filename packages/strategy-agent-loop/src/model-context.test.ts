import { isModelContextNotice, type ModelContextItem } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { baseConfig, call, chunk, result, retrieval, run } from './harness.test-utils.js';

const kudos = 'digdir/kudos';

const store = new Map([
  ['c1', chunk(1, { dataset: kudos, page: 4 })],
  ['c2', chunk(2, { dataset: kudos })],
  [
    'c3',
    chunk(3, {
      own: 'kept',
      keptIn: 'project',
      title: 'Eget dokument',
      document: 'project-doc',
      content: 'Fra prosjektets eget dokument.',
    }),
  ],
]);

const askAndAnswer = async (citeBy?: 'excerpt') => {
  const r = retrieval({}, store);
  return run({
    retrieval: r.impl,
    ...(citeBy ? { config: { ...baseConfig, strategy: { ...baseConfig.strategy, citeBy } } } : {}),
    scripts: {
      primary: {
        loop: [
          () => result('Søker.', [call('search', { queries: ['tildelingsbrev Digdir 2025'] })]),
          () => result('Leser.', [call('read_chunks', { chunk_ids: ['c1', 'c2', 'c3'] })]),
          () => result('', [call('generate_response', { query: 'tildelingsbrev' })]),
        ],
        synth: [() => 'Tildelingsbrevet sier dette [1].'],
      },
    },
  });
};

const contextItems = (events: { type: string; data: unknown }[]): ModelContextItem[][] =>
  events.filter(isModelContextNotice).map((e) => e.data.items);

describe('what the answer call got from the sources is logged', () => {
  it('logs each excerpt the answer step got by type, dataset or project document, with its text as sent, for the audit log only', async () => {
    const out = await askAndAnswer();

    const [items, ...more] = contextItems(out.audit);
    expect(more).toEqual([]);
    expect(items).toEqual([
      {
        type: 'dataset',
        dataset: kudos,
        document: 'd1',
        chunk: 'c1',
        page: 4,
        chars: '--- page=4 ---\nInnhold i chunk 1.'.length,
        text: '--- page=4 ---\nInnhold i chunk 1.',
      },
      {
        type: 'dataset',
        dataset: kudos,
        document: 'd2',
        chunk: 'c2',
        chars: 'Innhold i chunk 2.'.length,
        text: 'Innhold i chunk 2.',
      },
      {
        type: 'project-document',
        document: 'project-doc',
        chunk: 'c3',
        chars: 'Fra prosjektets eget dokument.'.length,
        text: 'Fra prosjektets eget dokument.',
      },
    ]);
    expect(contextItems(out.events)).toEqual([]);
  });

  it("logs a person's own kept document and a file sent in the conversation by their own types, with no dataset", async () => {
    const r = retrieval(
      {},
      new Map([
        ['c1', chunk(1, { own: 'kept', keptIn: 'user', title: 'Eget dokument' })],
        ['c2', chunk(2, { own: 'conversation', title: 'Vedlegg' })],
      ]),
    );
    const out = await run({
      retrieval: r.impl,
      scripts: {
        primary: {
          loop: [
            () => result('Søker.', [call('search', { queries: ['vedlegg'] })]),
            () => result('Leser.', [call('read_chunks', { chunk_ids: ['c1', 'c2'] })]),
            () => result('', [call('generate_response', { query: 'vedlegg' })]),
          ],
          synth: [() => 'Svar [1].'],
        },
      },
    });

    const [items] = contextItems(out.audit);
    expect(items?.map((i) => [i.type, i.dataset])).toEqual([
      ['own-document', undefined],
      ['conversation-document', undefined],
    ]);
  });

  it('logs the excerpts also when the read check finalizes the answer without a generate_response call', async () => {
    const r = retrieval({}, store);
    const out = await run({
      retrieval: r.impl,
      scripts: {
        primary: {
          loop: [
            () => result('Søker.', [call('search', { queries: ['tildelingsbrev Digdir 2025'] })]),
            () => result('Leser.', [call('read_chunks', { chunk_ids: ['c1', 'c2', 'c3'] })]),
          ],
          synth: [() => 'Tildelingsbrevet sier dette [1].'],
        },
      },
    });

    const [items, ...more] = contextItems(out.audit);
    expect(more).toEqual([]);
    expect(items?.map((i) => i.chunk)).toEqual(['c1', 'c2', 'c3']);
    expect(out.text).toContain('Tildelingsbrevet');
  });

  it('logs the excerpt text with its sentence ids when the service cites by excerpt', async () => {
    const out = await askAndAnswer('excerpt');

    const [items] = contextItems(out.audit);
    expect(items?.[0]?.text).toBe('⟨1⟩ Innhold i chunk 1.');
    expect(items?.map((i) => i.type)).toEqual(['dataset', 'dataset', 'project-document']);
  });
});
