import { describe, expect, it } from 'vitest';
import { refineInput } from './plan-refine.js';

const pdf = 'https://kudos.dfo.no/dokument/arsrapport/filer/rapport.pdf';

const excerpt = (chunk_id: string, page: number, marker: string) => ({
  chunk_id,
  text: `Utdrag ${chunk_id}.`,
  position: page + 11,
  heading: 'Kunstig intelligens › Arbeid med KI-forordningen',
  page,
  url: `${pdf}#page=${page}`,
  markers: [marker],
});

const answerByExcerpt = {
  text: 'Lab [1]. Veikart [2]. Speilkomité [3].',
  sources: [
    {
      index: 1,
      title: 'Årsrapport Digitaliseringsdirektoratet 2024',
      url: 'https://kudos.dfo.no/dokument/arsrapport',
      document_id: 'kudos:arsrapport',
      markers: ['1', '2', '3'],
      excerpts: [excerpt('abd', 26, '1'), excerpt('913', 16, '3'), excerpt('573', 52, '2')],
    },
  ],
};

describe('what a refine turn reads of the answer it refines', () => {
  it('a refined answer reads the excerpts in the order of their markers, with their pages and headings', () => {
    const input = refineInput(answerByExcerpt, { of: 'task-1', ask: 'shorter' });

    expect(input.citeBy).toBe('excerpt');
    expect(input.chunks.map((c) => c.chunkId)).toEqual(['abd', '573', '913']);
    expect(input.chunks[0]).toMatchObject({
      document: 'kudos:arsrapport',
      position: 37,
      page: 26,
      fileUrl: `${pdf}#page=26`,
      headers: ['Kunstig intelligens', 'Arbeid med KI-forordningen'],
    });
  });

  it('an answer without excerpt markers is refined by document', () => {
    const byDocument = {
      ...answerByExcerpt,
      sources: answerByExcerpt.sources.map(({ markers: _, excerpts, ...source }) => ({
        ...source,
        excerpts: excerpts.map(({ markers: __, ...e }) => e),
      })),
    };

    const input = refineInput(byDocument, { of: 'task-1', ask: 'shorter' });

    expect(input.citeBy).toBe('document');
    expect(input.chunks.map((c) => c.chunkId)).toEqual(['abd', '913', '573']);
  });

  it('the earlier answer’s markers point at the numbers the model reads, and a scoped-out source loses its marker', () => {
    const input = refineInput(
      {
        text: 'Brevet [1]. Rapporten [2].',
        sources: [
          {
            index: 1,
            title: 'Tildelingsbrev 2024',
            document_type: 'Tildelingsbrev',
            excerpts: [{ chunk_id: 't', text: 'Brev.' }],
          },
          {
            index: 2,
            title: 'Årsrapport 2024',
            document_type: 'Årsrapport',
            excerpts: [{ chunk_id: 'r', text: 'Rapport.' }],
          },
        ],
      },
      { of: 'task-1', ask: 'scope', scope: 'Årsrapport' },
    );

    expect(input.text).toBe('Brevet. Rapporten [1].');
    expect(input.chunks.map((c) => c.chunkId)).toEqual(['r']);
  });
});
