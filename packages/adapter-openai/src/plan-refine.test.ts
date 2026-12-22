import { describe, expect, it } from 'vitest';
import type { Figure, RegionBox } from '@genai/contracts';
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

const figure: Figure = {
  title: { nb: 'Funn per dokument', en: 'Findings per document' },
  origin: 'extracted',
  table: {
    columns: [{ key: 'body', label: { nb: 'Virksomhet', en: 'Body' } }],
    rows: [{ body: 'Digdir' }],
  },
  source: { cite: { nb: 'Årsrapporter', en: 'Annual reports' } },
};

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

  it('a rewritten answer keeps the boxes of the excerpts it rewrites', () => {
    const regions = [{ page: 26, box: [0.1, 0.2, 0.9, 0.3] as RegionBox, start: 0, end: 11 }];
    const placed = {
      ...answerByExcerpt,
      sources: answerByExcerpt.sources
        .slice(0, 1)
        .map((source) => ({ ...source, excerpts: [{ ...excerpt('abd', 26, '1'), regions }] })),
    };

    const input = refineInput(placed, { of: 'task-1', ask: 'shorter' });

    expect(input.chunks[0]?.regions).toEqual(regions);
    const older = refineInput(answerByExcerpt, { of: 'task-1', ask: 'shorter' });
    expect(older.chunks[0]).not.toHaveProperty('regions');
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

  it('a scoped-out marker takes its page note with it, and a kept marker keeps its page', () => {
    const input = refineInput(
      {
        text: 'Brevet [1] (s. 4). Rapporten [2] (s. 12).',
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

    expect(input.text).toBe('Brevet. Rapporten [1] (s. 12).');
  });

  it('a refined source carries its version, year, lookup kind, credit and own-file mark to the rewrite', () => {
    const credit = { text: 'Data fra SSB', licence: 'CC BY 4.0' };
    const input = refineInput(
      {
        text: 'Rapporten [1]. Tallet [2].',
        sources: [
          {
            index: 1,
            title: 'Årsrapport 2024',
            version: '3',
            concerned_year: 2024,
            own: 'kept',
            excerpts: [{ chunk_id: 'r', text: 'Rapport.' }],
          },
          {
            index: 2,
            title: 'Oppslag i SSB',
            kind: 'lookup',
            credit,
            excerpts: [{ chunk_id: 's', text: 'Tall.' }],
          },
        ],
      },
      { of: 'task-1', ask: 'shorter' },
    );

    expect(input.chunks).toEqual([
      expect.objectContaining({ chunkId: 'r', version: '3', concernedYear: 2024, own: 'kept' }),
      expect.objectContaining({ chunkId: 's', kind: 'lookup', credit }),
    ]);
  });

  it('an answer with a table or figure gives a refine nothing to rewrite from, so it is refused', () => {
    const input = refineInput(
      { ...answerByExcerpt, figures: [figure] },
      { of: 'task-1', ask: 'shorter' },
    );

    expect(input.chunks).toEqual([]);
  });
});
