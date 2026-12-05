import { figuresOf, textPart, type Part } from '@genai/contracts';
import type { ChatRequest } from '@genai/port-model';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chunk,
  fakeModels,
  loadFlow,
  notices,
  run,
  stubRetrieval,
  textOf,
} from './harness.test-utils.js';
import type { FlowChunk, FlowDocument, FlowRetrieval } from './services.js';

const technique = loadFlow(
  join(
    import.meta.dirname,
    '..',
    '..',
    '..',
    'apps',
    'api',
    'config',
    'local',
    'techniques',
    'deep-research.yaml',
  ),
);

const docs = (n: number): FlowDocument[] =>
  Array.from({ length: n }, (_, i) => ({ id: `d${i}`, title: `Årsrapport ${i}` }));

const chunksOf = (id: string): FlowChunk[] => [
  chunk(`${id}-goal`, { document: id, content: `Målet til ${id} er mer deling.` }),
  chunk(`${id}-result`, { document: id, position: 1, content: `Resultatet til ${id} er 90.` }),
];

const retrievalOver = (documents: FlowDocument[], unreadable: string[] = []) => {
  const base = stubRetrieval(documents.map((d) => chunk(`${d.id}-hit`, { document: d.id })));
  const backend: FlowRetrieval = {
    ...(base.factory(undefined, undefined) as FlowRetrieval),
    documents: async (query) => documents.filter((d) => query.ids?.includes(d.id) ?? true),
    readDocument: async (id) => (unreadable.includes(id) ? [] : chunksOf(id)),
  };
  return { ...base, factory: () => backend };
};

const lastPrompt = (request: ChatRequest) => request.messages.at(-1)?.content ?? '';

/** The model: proposes columns, fills each row from its excerpts, and judges cells as told. */
const scripted =
  (judge: (segment: string) => boolean) =>
  (request: ChatRequest): string => {
    const prompt = lastPrompt(request);
    if (request.jsonSchema?.name === 'columns')
      return JSON.stringify({
        columns: [
          { nb: 'Mål', en: 'Goal' },
          { nb: 'Resultat', en: 'Result' },
        ],
      });
    if (request.jsonSchema?.name === 'row')
      return JSON.stringify({
        values: [
          { value: 'Mer deling', sources: [1] },
          { value: '90', sources: [2] },
        ],
      });
    if (request.jsonSchema?.name === 'answer_verdict') {
      const segments = [...prompt.matchAll(/⟨(\d+)⟩ ([^\n]*)/g)].map((m) => {
        const ok = judge(m[2] ?? '');
        const ids = [...prompt.matchAll(/id="([^"]+)"/g)].map((x) => x[1] as string);
        const own = ok
          ? ids.filter((id) => (m[2] ?? '').includes('Mer') === id.endsWith('goal'))
          : [];
        return { id: Number(m[1]), claim: true, supported: ok, excerpts: own };
      });
      return JSON.stringify({ segments, gaps: [] });
    }
    return 'Rapportene peker mot mer deling [1] (figur 1).';
  };

const ask = (question: string) => ({ parts: [textPart(question)] });

describe('deep-research', () => {
  it('emits one row per document read and names the documents it could not read', async () => {
    const documents = docs(20);
    const retrieval = retrievalOver(documents, ['d3', 'd7']);
    const models = fakeModels({ primary: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', models, retrieval },
      ask('Hva sier årsrapportene om KI: mål og resultater?'),
    );

    expect(out.task.status).toBe('completed');
    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.origin).toBe('extracted');
    expect(figure?.table.columns.map((c) => c.label.nb)).toEqual(['Dokument', 'Mål', 'Resultat']);
    expect(figure?.table.rows).toHaveLength(18);
    expect(figure?.table.rows.map((r) => r.document)).not.toContain('Årsrapport 3');
    expect(figure?.source.cite.nb).toContain('Kunne ikke lese: Årsrapport 3, Årsrapport 7.');
  });

  it('gives every filled cell the excerpt it was read from, and sources for each of them', async () => {
    const retrieval = retrievalOver(docs(2));
    const models = fakeModels({ primary: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', models, retrieval },
      ask('Mål og resultater?'),
    );

    const parts = out.result as Part[];
    const [figure] = figuresOf(parts);
    expect(figure?.table.cites).toEqual({
      '0': { c1: ['d0-goal'], c2: ['d0-result'] },
      '1': { c1: ['d1-goal'], c2: ['d1-result'] },
    });
    expect(textOf(parts.slice(0, 1))).toContain('(figur 1)');
    const cited = (parts[0]?.meta?.citations as { chunkId: string }[]).map((c) => c.chunkId);
    expect(cited).toEqual(expect.arrayContaining(['d0-goal', 'd0-result', 'd1-goal', 'd1-result']));
  });

  it('empties a cell the check finds unsupported by its own excerpts', async () => {
    const retrieval = retrievalOver(docs(1));
    const models = fakeModels({ primary: [scripted((segment) => segment.includes('Mer'))] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', models, retrieval },
      ask('Mål og resultater?'),
    );

    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows[0]).toEqual({ document: 'Årsrapport 0', c1: 'Mer deling', c2: null });
    expect(figure?.table.cites?.['0']).toEqual({ c1: ['d0-goal'] });
    expect(notices(out.events)).toContainEqual(
      expect.objectContaining({ stage: 'evidence', claims: { checked: 2, supported: 1 } }),
    );
  });

  it('names every column in bokmål and English, the document column included', async () => {
    const retrieval = retrievalOver(docs(1));
    const models = fakeModels({ primary: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', models, retrieval },
      ask('Mål og resultater?'),
    );

    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.columns.map((c) => c.label)).toEqual([
      { nb: 'Dokument', en: 'Document' },
      { nb: 'Mål', en: 'Goal' },
      { nb: 'Resultat', en: 'Result' },
    ]);
  });

  it("gives the owner's columns their English names from columnsEn", async () => {
    const retrieval = retrievalOver(docs(1));
    const models = fakeModels({ primary: [scripted(() => true)] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        models,
        retrieval,
        strategy: { settings: { columns: ['Tiltak', 'Effekt'], columnsEn: ['Measure'] } },
      },
      ask('Hva gjør de?'),
    );

    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.columns.slice(1).map((c) => c.label)).toEqual([
      { nb: 'Tiltak', en: 'Measure' },
      { nb: 'Effekt', en: 'Effekt' },
    ]);
  });

  it('uses the columns the owner set and proposes none', async () => {
    const retrieval = retrievalOver(docs(1));
    const models = fakeModels({ primary: [scripted(() => true)] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        models,
        retrieval,
        strategy: { settings: { columns: ['Tiltak', 'Effekt'] } },
      },
      ask('Hva gjør de?'),
    );

    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.columns.map((c) => c.label.nb)).toEqual(['Dokument', 'Tiltak', 'Effekt']);
    expect(models.seen.some((s) => s.request.jsonSchema?.name === 'columns')).toBe(false);
  });
});

describe('deep-research progress', () => {
  it('says which documents it found and each checked row as the row is done', async () => {
    const retrieval = retrievalOver(docs(3));
    const models = fakeModels({ primary: [scripted((s) => s.includes('Mer'))] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', models, retrieval },
      ask('Mål og resultater?'),
    );

    const said = notices(out.events);
    const found = said.find((n) => n.kind === 'documents');
    expect(found?.documents).toEqual([
      { id: 'd0', title: 'Årsrapport 0' },
      { id: 'd1', title: 'Årsrapport 1' },
      { id: 'd2', title: 'Årsrapport 2' },
    ]);
    const rows = said.filter((n) => n.kind === 'row');
    expect(rows.map((r) => r.item).toSorted()).toEqual([0, 1, 2]);
    expect(rows.every((r) => r.items === 3)).toBe(true);
    expect(rows[0]?.columns).toEqual([
      { nb: 'Mål', en: 'Goal' },
      { nb: 'Resultat', en: 'Result' },
    ]);
    expect(rows[0]?.values).toEqual(['Mer deling', null]);
  });
});
