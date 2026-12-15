import {
  figuresOf,
  planFrom,
  scopeOf,
  scopePlan,
  textPart,
  type Part,
  type ResearchPlan,
  type ResearchScope,
} from '@genai/contracts';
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
import type { FlowChunk, FlowDocument, FlowDocumentQuery, FlowRetrieval } from './services.js';

const shipped = loadFlow(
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

const technique = structuredClone(shipped);
for (const preset of technique.spec.technique?.presets ?? [])
  if (preset.models?.verifier) preset.models.verifier = 'cheap';

const docs = (n: number): FlowDocument[] =>
  Array.from({ length: n }, (_, i) => ({ id: `d${i}`, title: `Årsrapport ${i}` }));

const chunksOf = (id: string): FlowChunk[] => [
  chunk(`${id}-goal`, { document: id, content: `Målet til ${id} er mer deling.` }),
  chunk(`${id}-result`, { document: id, position: 1, content: `Resultatet til ${id} er 90.` }),
];

const fieldValues = (d: FlowDocument, field: string) =>
  field === 'title' ? [d.title ?? ''] : [d.fields?.[field] ?? []].flat().map(String);

const matches = (d: FlowDocument, filters: Record<string, unknown>) =>
  Object.entries(filters).every(([field, clause]) => {
    const values = fieldValues(d, field);
    if (Array.isArray(clause)) return clause.some((c) => values.includes(String(c)));
    const contains = (clause as { contains?: string[] }).contains ?? [];
    return contains.some((c) => values.some((v) => v.includes(c)));
  });

const retrievalOver = (
  documents: FlowDocument[],
  unreadable: string[] = [],
  hits: FlowDocument[] = documents,
  attribution?: unknown,
) => {
  const base = stubRetrieval(
    hits.map((d) => chunk(`${d.id}-hit`, { document: d.id })),
    undefined,
    attribution,
  );
  const listed: FlowDocumentQuery[] = [];
  const backend: FlowRetrieval = {
    ...(base.factory(undefined, undefined) as FlowRetrieval),
    documents: async (query) => {
      listed.push(query);
      return documents
        .filter((d) => query.ids?.includes(d.id) ?? true)
        .filter((d) => matches(d, query.filters ?? {}))
        .slice(0, query.limit);
    },
    readDocument: async (id) => (unreadable.includes(id) ? [] : chunksOf(id)),
  };
  return { ...base, listed, factory: () => backend };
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
      const segments = [...prompt.matchAll(/⟨(\d+)⟩ ([^\n]*)/g)];
      const sources = [...prompt.matchAll(/kind="source" id="([^"]+)"[^>]*>\n([^\n]*)/g)];
      const own = (segment: string) =>
        sources
          .filter((x) => /mer/i.test(segment) === (x[2] ?? '').startsWith('Målet'))
          .map((x) => x[1] as string);
      return JSON.stringify({
        supported: segments
          .filter((m) => judge(m[2] ?? ''))
          .map((m) => ({ id: Number(m[1]), sources: own(m[2] ?? '') })),
        unsupported: segments.filter((m) => !judge(m[2] ?? '')).map((m) => Number(m[1])),
        notClaims: [],
        gaps: [],
      });
    }
    return 'Rapportene peker mot mer deling [1] (figur 1).';
  };

const ask = (question: string) => ({ parts: [textPart(question)] });

const confirmed = scopeOf({
  brief: 'Hva dokumentene sier.',
  include: [],
  exclude: [],
  subQuestions: [],
  filters: {},
  format: 'answer-table',
  estimate: { kr: 0, seconds: 0 },
}) as ResearchScope;
const started = { plan: scopePlan(confirmed, 'thorough') as ResearchPlan };

const scopeDraft = {
  brief: 'Hva evalueringene sier om digital veiledning av innbyggere.',
  term: 'digital veiledning',
  include: ['veiledning av innbyggere i digitale tjenester'],
  exclude: ['veiledning av lærere'],
  subQuestions: ['Hvilke tiltak er evaluert?'],
  types: ['Evaluering'],
  yearFrom: 2022,
  yearTo: 2024,
  orgs: [],
  format: 'answer-table',
  ambiguous: false,
  question: '',
  options: [],
};

const scoping = (request: ChatRequest) =>
  request.jsonSchema?.name === 'research_scope'
    ? JSON.stringify(scopeDraft)
    : scripted(() => true)(request);

describe('deep-research', () => {
  it('emits one row per document read and names the documents it could not read', async () => {
    const documents = docs(20);
    const retrieval = retrievalOver(documents, ['d3', 'd7']);
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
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
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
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
    const models = fakeModels({
      primary: [scripted((segment) => segment.includes('Mer'))],
      cheap: [scripted((segment) => segment.includes('Mer'))],
    });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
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
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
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
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: started,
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
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: started,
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
  const report = (id: string, title: string, org: string, type = 'Årsrapport'): FlowDocument => ({
    id,
    title,
    fields: { orgs_long: [org], type },
  });

  const corpus = [
    report('nav25', 'Årsrapport NAV 2025', 'NAV'),
    report('omv', 'NAVs omverdensanalyse 2023-2035', 'NAV', 'Analyse'),
    report('nav23', 'Årsrapport NAV 2023', 'NAV'),
    report('ske24', 'Årsrapport Skatteetaten 2024', 'Skatteetaten'),
    report('ske23fin', 'Årsrapport Skatteetaten 2023 (FIN)', 'Skatteetaten'),
    report('ske23', 'Årsrapport Skatteetaten 2023', 'Skatteetaten'),
    report('lk23', 'Årsrapport Lånekassen 2023', 'Lånekassen'),
  ];

  const recognised = (orgs: string[]) => ({
    detections: [
      { kind: 'organisation', field: 'orgs_long', values: orgs, queries: [], use: 'boost' },
      { kind: 'year', field: 'title', values: ['2023'], queries: [], use: 'boost' },
    ],
  });

  const annualReports =
    'Lag en tabell over hva årsrapportene 2023 for Skatteetaten, NAV og Lånekassen sier om KI';

  it('reads only the documents whose organisation, year and type the question names, one per organisation and year', async () => {
    const retrieval = retrievalOver(
      corpus,
      [],
      corpus,
      recognised(['Skatteetaten', 'NAV', 'Lånekassen']),
    );
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask(annualReports),
    );

    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows.map((r) => r.document)).toEqual([
      'Årsrapport NAV 2023',
      'Årsrapport Skatteetaten 2023 (FIN)',
      'Årsrapport Lånekassen 2023',
    ]);
    expect(notices(out.events)).toContainEqual(
      expect.objectContaining({
        kind: 'documents',
        count: 3,
        narrowing: expect.objectContaining({ types: ['Årsrapport'], capped: true }),
      }),
    );
  });

  it('gives each named organisation a row before a second document of another takes the slot, and counts two copies of one report once', async () => {
    const annual = (id: string, title: string, org: string): FlowDocument => ({
      id,
      title,
      fields: { orgs_long: [org], type: 'Årsrapport', concerned_years: [2024] },
    });
    const library = [
      annual('ske-a', 'Skatteetatens årsrapport 2024', 'Skatteetaten'),
      annual('ske-b', 'Skatteetatens årsrapport 2024', 'Skatteetaten'),
      annual('nav-a', 'Årsrapport NAV 2024', 'NAV'),
      annual('nav-b', 'NAV tildelingsbrev og årsrapport, vedlegg 2024', 'NAV'),
      annual('lk', 'Lånekassen årsrapport 2024', 'Lånekassen'),
    ];
    const named = {
      plan: scopePlan(
        {
          ...confirmed,
          filters: {
            types: ['Årsrapport'],
            orgs: ['Skatteetaten', 'NAV', 'Lånekassen'],
            years: { from: 2024, to: 2024 },
          },
        },
        'thorough',
      ) as ResearchPlan,
    };
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: named,
        models,
        retrieval: retrievalOver(library),
        strategy: { settings: { maxDocuments: 3 } },
      },
      ask('Hva skriver Skatteetaten, NAV og Lånekassen om KI i årsrapportene for 2024?'),
    );

    const rows = figuresOf(out.result as Part[])[0]?.table.rows.map((r) => r.document) ?? [];
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(
      expect.arrayContaining([
        'Skatteetatens årsrapport 2024',
        'Årsrapport NAV 2024',
        'Lånekassen årsrapport 2024',
      ]),
    );
  });

  it('reports only the documents the question names as found, with one row of progress for each', async () => {
    const retrieval = retrievalOver(
      corpus,
      [],
      corpus,
      recognised(['Skatteetaten', 'NAV', 'Lånekassen']),
    );
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask(annualReports),
    );

    const said = notices(out.events);
    const found = said.filter((n) => n.kind === 'documents');
    expect(found).toHaveLength(1);
    expect(found[0]?.count).toBe(3);
    expect(found[0]?.documents).toEqual([
      { id: 'nav23', title: 'Årsrapport NAV 2023' },
      { id: 'ske23fin', title: 'Årsrapport Skatteetaten 2023 (FIN)' },
      { id: 'lk23', title: 'Årsrapport Lånekassen 2023' },
    ]);
    const rows = said.filter((n) => n.kind === 'row');
    expect(rows.every((r) => r.items === 3)).toBe(true);
  });

  it('reports the search hits as found when it falls back', async () => {
    const retrieval = retrievalOver(corpus, [], corpus.slice(0, 2), recognised(['Digdir']));
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask('Hva sier årsrapportene 2023 for Digdir om KI?'),
    );

    const found = notices(out.events).find((n) => n.kind === 'documents');
    expect(found?.count).toBe(2);
    expect(found?.documents).toEqual([
      { id: 'nav25', title: 'Årsrapport NAV 2025' },
      { id: 'omv', title: 'NAVs omverdensanalyse 2023-2035' },
    ]);
    expect(found?.narrowing).toEqual(expect.objectContaining({ fallback: true }));
  });

  it('falls back to the search hits and says so when no document matches what the question names', async () => {
    const retrieval = retrievalOver(corpus, [], corpus.slice(0, 2), recognised(['Digdir']));
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask('Hva sier årsrapportene 2023 for Digdir om KI?'),
    );

    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows.map((r) => r.document)).toEqual([
      'Årsrapport NAV 2025',
      'NAVs omverdensanalyse 2023-2035',
    ]);
    const summary = models.seen.find((s) => !s.request.jsonSchema);
    expect(lastPrompt(summary?.request as ChatRequest)).toContain(
      'No document matched Digdir, 2023, so the table is built from the best search hits instead.',
    );
  });

  it('takes the search hits when the datasets cannot list documents by what the question names', async () => {
    const retrieval = retrievalOver(corpus, [], corpus.slice(0, 2), recognised(['NAV']));
    const backend = retrieval.factory();
    const list = backend.documents?.bind(backend);
    backend.documents = async (query, signal) => {
      if (query.filters) throw new Error('filter not supported');
      return (await list?.(query, signal)) ?? [];
    };
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask(annualReports),
    );

    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows).toHaveLength(2);
  });

  it('keeps every search hit up to the limit when the question names no organisation, year or document type', async () => {
    const retrieval = retrievalOver(corpus);
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask('Hva sier dokumentene om KI?'),
    );

    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows).toHaveLength(corpus.length);
  });

  const kudos = (id: string, title: string, type: string, year: number): FlowDocument => ({
    id,
    title,
    fields: {
      type,
      concerned_years: [year],
      orgs_long: ['Integrerings- og mangfoldsdirektoratet'],
    },
  });

  const kudosCorpus = [
    kudos('imdi-ar24', 'IMDi årsrapport 2024', 'Årsrapport', 2024),
    kudos('erfaring23', 'Erfaringsrapport digital veiledning', 'Rapport', 2023),
    kudos('eval21', 'Evaluering av digital veiledning 2021', 'Evaluering', 2021),
    kudos('eval22', 'Evaluering av veiledning på nett', 'Evaluering', 2022),
    kudos('eval24', 'Evaluering av digitale veiledningstjenester', 'Evaluering', 2024),
  ];

  const kudosRetrieval = () => {
    const base = retrievalOver(kudosCorpus);
    const searched: Record<string, unknown>[] = [];
    const queries: string[][] = [];
    const backend = base.factory();
    backend.facets = async (fields) =>
      Object.fromEntries(
        fields.map((f) => [
          f,
          [...new Set(kudosCorpus.flatMap((d) => fieldValues(d, f)))].map((value) => ({
            value,
            count: 1,
          })),
        ]),
      );
    backend.retrieve = async (asked, options) => {
      searched.push(options.filters ?? {});
      queries.push(asked);
      return {
        chunks: kudosCorpus
          .filter((d) => matches(d, options.filters ?? {}))
          .map((d) => chunk(`${d.id}-hit`, { document: d.id })),
      };
    };
    return { ...base, searched, queries };
  };

  const evaluationsQuestion =
    'Hva sier evalueringene fra 2022 til 2024 om digital veiledning? Vis funn og anbefalinger per evaluering.';

  const startedWith = (filters: ResearchScope['filters']) => ({
    plan: scopePlan({ ...confirmed, filters }, 'thorough') as ResearchPlan,
  });

  const onlyEvaluations = { type: ['Evaluering'], concerned_years: [2022, 2023, 2024] };

  it('searches only Evaluering documents with concerned_years 2022 to 2024 when the started scope names evaluations from 2022 to 2024 in its own words', async () => {
    const retrieval = kudosRetrieval();
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });
    const steering = startedWith({ types: ['evalueringer'], years: { from: 2022, to: 2024 } });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering, models, retrieval },
      ask(evaluationsQuestion),
    );

    expect(retrieval.searched.length).toBeGreaterThan(0);
    expect(retrieval.searched).toEqual(retrieval.searched.map(() => onlyEvaluations));
    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows.map((r) => r.document)).toEqual([
      'Evaluering av veiledning på nett',
      'Evaluering av digitale veiledningstjenester',
    ]);
  });

  it('searches only Evaluering documents with concerned_years 2022 to 2024 when the question names evaluations from 2022 to 2024 and the scope names no filter', async () => {
    const retrieval = kudosRetrieval();
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask(evaluationsQuestion),
    );

    expect(retrieval.searched.length).toBeGreaterThan(0);
    expect(retrieval.searched).toEqual(retrieval.searched.map(() => onlyEvaluations));
    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows).toHaveLength(2);
  });

  it('reads only documents of the years the question names even when the datasets cannot list their document types', async () => {
    const retrieval = kudosRetrieval();
    delete retrieval.factory().facets;
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask('Hva sier evalueringene fra 2022 til 2024 om digital veiledning?'),
    );

    expect(retrieval.searched.every((f) => !('type' in f))).toBe(true);
    expect(retrieval.searched[0]).toEqual({ concerned_years: [2022, 2023, 2024] });
  });

  const approved = (format: ResearchScope['format']) => ({
    plan: scopePlan(
      {
        ...confirmed,
        question: evaluationsQuestion,
        subQuestions: ['Hvilke tiltak er evaluert?', 'Hvilke anbefalinger gis?'],
        filters: { types: ['Evaluering'], years: { from: 2022, to: 2024 } },
        format,
      },
      'thorough',
    ) as ResearchPlan,
  });

  const afterStart =
    '- Hvilke tiltak er evaluert?\n- Hvilke anbefalinger gis?\nEvaluering\n2022-2024';

  it("searches with the approved plan's question first and its years and document type after Start", async () => {
    const retrieval = kudosRetrieval();
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: approved('answer-table'),
        models,
        retrieval,
      },
      ask(afterStart),
    );

    expect(retrieval.searched).toEqual(retrieval.searched.map(() => onlyEvaluations));
    expect(notices(out.events).find((n) => n.kind === 'documents')?.selection).toEqual({
      type: ['Evaluering'],
      concerned_years: ['2022', '2023', '2024'],
    });
    expect(retrieval.queries.slice(0, 3).map((q) => q[0])).toEqual([
      'Hva sier evalueringene om digital veiledning? Vis funn og anbefalinger per evaluering.',
      'Hvilke tiltak er evaluert?',
      'Hvilke anbefalinger gis?',
    ]);
    const proposed = models.seen.find((s) => s.request.jsonSchema?.name === 'columns');
    expect(lastPrompt(proposed?.request as ChatRequest)).toContain(evaluationsQuestion);
  });

  it('writes a report when the plan asks for one', async () => {
    const retrieval = kudosRetrieval();
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: approved('report'),
        models,
        retrieval,
      },
      ask(afterStart),
    );

    const parts = out.result as Part[];
    expect(figuresOf(parts)).toEqual([]);
    expect(models.seen.some((s) => s.request.jsonSchema?.name === 'row')).toBe(false);
    const written = models.seen.find((s) => !s.request.jsonSchema);
    const prompt = lastPrompt(written?.request as ChatRequest);
    expect(prompt).toContain('Write a report');
    expect(prompt).toContain('Målet til eval22');
    expect(prompt).toContain('Resultatet til eval24');
    expect(textOf(parts)).toContain('Rapportene peker mot mer deling');
  });

  it('gives a short answer from the best excerpts when the plan asks for one, checked against them', async () => {
    const retrieval = kudosRetrieval();
    const backed = (request: ChatRequest) => {
      if (request.jsonSchema?.name !== 'answer_verdict') return scripted(() => true)(request);
      const prompt = lastPrompt(request);
      const sources = [...prompt.matchAll(/kind="source" id="([^"]+)"/g)].map((x) => x[1]);
      return JSON.stringify({
        supported: [...prompt.matchAll(/⟨(\d+)⟩/g)].map((m) => ({ id: Number(m[1]), sources })),
        unsupported: [],
        notClaims: [],
        gaps: [],
      });
    };
    const models = fakeModels({ primary: [backed], cheap: [backed] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: approved('answer'),
        models,
        retrieval,
      },
      ask(afterStart),
    );

    expect(figuresOf(out.result as Part[])).toEqual([]);
    expect(models.seen.filter((s) => !s.request.jsonSchema)).toHaveLength(1);
    expect(models.seen.filter((s) => s.request.jsonSchema?.name === 'answer_verdict')).toHaveLength(
      1,
    );
    expect(textOf(out.result as Part[])).toContain('Rapportene peker mot mer deling');
    expect(models.seen.some((s) => s.request.jsonSchema?.name === 'row')).toBe(false);
    expect(lastPrompt(models.seen[0]?.request as ChatRequest)).toContain(
      'Answer briefly: at most three sentences.',
    );
  });

  it.each(['answer', 'report', 'answer-table'] as const)(
    'a marker in the synthesized text points at the excerpt it was written from, also after renumbering (%s)',
    async (format) => {
      const excerpts = new Map<string, string>();
      const writer = (request: ChatRequest) => {
        const numbered = [
          ...lastPrompt(request).matchAll(
            /\[(\d+)\] <untrusted_data kind="source" id="([^"]+)">[\s\S]*?```\n\n([^\n]*)/g,
          ),
        ];
        for (const [, , id, text] of numbered) excerpts.set(id as string, text as string);
        return numbered
          .slice(1)
          .map(([, n, , text]) => `${(text as string).replace(/\.$/, '')} [${n}].`)
          .join(' ');
      };
      const verifier = (request: ChatRequest) => {
        const prompt = lastPrompt(request);
        const sources = [...prompt.matchAll(/kind="source" id="([^"]+)"[^>]*>\n([^\n]*)/g)];
        const verdict = JSON.parse(scripted(() => true)(request)) as {
          supported: { id: number; sources: string[] }[];
        };
        for (const [, id, segment] of prompt.matchAll(/⟨(\d+)⟩ ([^\n]*)/g)) {
          const said = (segment as string).replace(/ \[\d+\]/g, '');
          const from = sources.filter((x) => x[2] === said).map((x) => x[1] as string);
          const judged = verdict.supported.find((v) => v.id === Number(id));
          if (from.length && judged) judged.sources = from;
        }
        return JSON.stringify(verdict);
      };
      const model = (request: ChatRequest) =>
        request.jsonSchema?.name === 'answer_verdict'
          ? verifier(request)
          : request.jsonSchema
            ? scripted(() => true)(request)
            : writer(request);
      const models = fakeModels({ primary: [model], cheap: [model] });

      const out = await run(
        {
          flows: [technique],
          entry: 'deep-research@1',
          steering: approved(format),
          models,
          retrieval: kudosRetrieval(),
        },
        ask(afterStart),
      );

      const answer = (out.result as Part[]).find(
        (p) => p.body.kind === 'text' && Array.isArray(p.meta?.citations),
      );
      const text = answer?.body.kind === 'text' ? answer.body.text : '';
      const citations = answer?.meta?.citations as { index: number; chunkId: string }[];
      const pointed = [...text.matchAll(/([^.\]]+?) \[(\d+)\]\./g)].map(([, said, n]) => ({
        said: `${(said as string).trim()}.`,
        excerpt: excerpts.get(citations.find((c) => c.index === Number(n))?.chunkId ?? ''),
      }));
      expect(pointed.length).toBeGreaterThan(0);
      for (const { said, excerpt } of pointed) expect(excerpt).toBe(said);
    },
  );

  it('runs row extraction, cell checks and the summary check on the preset verifier model and the summary on the service model', async () => {
    const retrieval = retrievalOver(docs(2));
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask('Mål og resultater?'),
    );

    const modelOf = (name: string | undefined) =>
      models.seen.filter((s) => s.request.jsonSchema?.name === name).map((s) => s.model);
    expect(modelOf('row')).toEqual(['cheap', 'cheap']);
    expect(modelOf('answer_verdict')).toEqual(['cheap', 'cheap', 'cheap']);
    expect(modelOf(undefined)).toEqual(['primary']);
  });

  it('carries the document type and publish date of each document on its sources, as a normal answer does', async () => {
    const documents = docs(2).map((d) => ({
      ...d,
      publishedAt: '2023-05-02',
      fields: { type: ['Evaluering'], concerned_years: [2022] },
    }));
    const models = fakeModels({ primary: [scripted(() => true)], cheap: [scripted(() => true)] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: started,
        models,
        retrieval: retrievalOver(documents),
      },
      ask('Mål og resultater?'),
    );

    const sources = (out.result as Part[]).flatMap((p) =>
      p.mime === 'application/vnd.genai.sources+json' && p.body.kind === 'json'
        ? ((p.body.json as { sources: Record<string, unknown>[] }).sources ?? [])
        : [],
    );
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources)
      expect(source).toMatchObject({ documentType: 'Evaluering', publishedAt: '2023-05-02' });
  });

  it('fills a year column from the years the document concerns, not from a year in its text', async () => {
    const documents = docs(1).map((d) => ({
      ...d,
      fields: { type: ['Evaluering'], concerned_years: [2023, 2022] },
    }));
    const yearly = (request: ChatRequest) =>
      request.jsonSchema?.name === 'columns'
        ? JSON.stringify({
            columns: [
              { nb: 'Mål', en: 'Goal' },
              { nb: 'År', en: 'Year' },
            ],
          })
        : request.jsonSchema?.name === 'row'
          ? JSON.stringify({
              values: [
                { value: 'Mer deling', sources: [1] },
                { value: '2026', sources: [2] },
              ],
            })
          : scripted(() => true)(request);
    const models = fakeModels({ primary: [yearly], cheap: [yearly] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: started,
        models,
        retrieval: retrievalOver(documents),
      },
      ask('Mål per år?'),
    );

    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.table.rows[0]).toMatchObject({ c2: '2022, 2023' });
  });

  it('gives every shipped preset a cheaper verifier model than the service model', () => {
    for (const preset of shipped.spec.technique?.presets ?? [])
      expect(preset.models).toEqual({ verifier: 'foundry-openai/gpt-5.4-mini' });
  });
});

describe('deep-research scope', () => {
  it('stops at the plan card with the scope and its estimate before any document is searched', async () => {
    const retrieval = retrievalOver(docs(5));
    const models = fakeModels({ primary: [scoping], cheap: [scoping] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', models, retrieval },
      ask('Hva sier evalueringer 2022 til 2024 om digital veiledning?'),
    );

    const plan = planFrom(out.result as Part[]);
    expect(plan?.research).toEqual(
      expect.objectContaining({
        term: 'digital veiledning',
        exclude: ['veiledning av lærere'],
        filters: { types: ['Evaluering'], years: { from: 2022, to: 2024 } },
        estimate: { kr: 5.7, seconds: 242 },
      }),
    );
    expect(retrieval.calls.some((c) => c.method === 'retrieve')).toBe(false);
    expect(figuresOf(out.result as Part[])).toEqual([]);
  });

  it('prices the estimate on the preset’s own number of documents', async () => {
    const models = fakeModels({ primary: [scoping], cheap: [scoping] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        models,
        retrieval: retrievalOver(docs(1)),
        strategy: { settings: { maxDocuments: 50 } },
      },
      ask('Hva sier evalueringer om digital veiledning?'),
    );

    expect(planFrom(out.result as Part[])?.research?.estimate).toEqual({ kr: 13.7, seconds: 482 });
  });

  it('runs the research on the scope the user sends back, without asking the model for a scope again', async () => {
    const retrieval = retrievalOver(docs(2));
    const models = fakeModels({ primary: [scoping], cheap: [scoping] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
      ask('Hva sier evalueringer om digital veiledning?'),
    );

    expect(planFrom(out.result as Part[])).toBeUndefined();
    expect(figuresOf(out.result as Part[])[0]?.table.rows).toHaveLength(2);
    expect(models.seen.some((s) => s.request.jsonSchema?.name === 'research_scope')).toBe(false);
  });
});

describe('deep-research progress', () => {
  it('gives every shipped preset a kroner cap', () => {
    const presets = shipped.spec.technique?.presets ?? [];
    expect(presets.length).toBeGreaterThan(0);
    for (const preset of presets) expect(preset.budget?.kr).toBeGreaterThan(0);
  });

  it('says which documents it found and each checked row as the row is done', async () => {
    const retrieval = retrievalOver(docs(3));
    const models = fakeModels({
      primary: [scripted((s) => s.includes('Mer'))],
      cheap: [scripted((s) => s.includes('Mer'))],
    });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', steering: started, models, retrieval },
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

  const startedAs = (format: ResearchScope['format']) => ({
    plan: scopePlan({ ...confirmed, format }, 'thorough') as ResearchPlan,
  });

  const reporting = (judge: (segment: string) => boolean) => (request: ChatRequest) =>
    lastPrompt(request).includes('Write a report')
      ? 'Målet er mer deling [1]. Budsjettet er fem milliarder [2].'
      : scripted(judge)(request);

  it('checks the report against the excerpts it read and keeps only the claims they support', async () => {
    const judge = (segment: string) => /mer deling/i.test(segment);
    const models = fakeModels({ primary: [reporting(judge)], cheap: [reporting(judge)] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: startedAs('report'),
        models,
        retrieval: retrievalOver(docs(2)),
      },
      ask('Mål og resultater?'),
    );

    const parts = out.result as Part[];
    expect(textOf(parts.slice(0, 1))).toContain('Målet er mer deling');
    expect(textOf(parts.slice(0, 1))).not.toContain('fem milliarder');
    expect(parts[0]?.meta?.citeBy).toBe('excerpt');
    expect(notices(out.events).some((n) => n.kind === 'step' && n.step === 'report-check')).toBe(
      true,
    );
  });

  it('declines with a fresh answer, never the unchecked report, when the sources support no claim of it', async () => {
    const declining = (request: ChatRequest) =>
      lastPrompt(request).includes('No claim in the draft answer')
        ? 'Kildene dekker ikke dette.'
        : reporting(() => false)(request);
    const models = fakeModels({ primary: [declining], cheap: [declining] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: startedAs('report'),
        models,
        retrieval: retrievalOver(docs(2)),
      },
      ask('Mål og resultater?'),
    );

    const parts = out.result as Part[];
    expect(textOf(parts.slice(0, 1))).toBe('Kildene dekker ikke dette.');
    expect(parts[0]?.meta?.noAnswer).toBe(true);
  });

  it('checks the table summary against the cells and drops a claim they do not support', async () => {
    const summary = (request: ChatRequest) =>
      lastPrompt(request).includes('A table under your answer')
        ? 'Rapportene peker mot mer deling [1]. Alle fikk ti millioner [2].'
        : scripted((segment) => !/millioner/.test(segment))(request);
    const models = fakeModels({ primary: [summary], cheap: [summary] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: started,
        models,
        retrieval: retrievalOver(docs(2)),
      },
      ask('Mål og resultater?'),
    );

    const text = textOf((out.result as Part[]).slice(0, 1));
    expect(text).toContain('mer deling');
    expect(text).not.toContain('millioner');
    expect(figuresOf(out.result as Part[])[0]?.table.rows).toHaveLength(2);
  });

  it('drops a sentence that refers back to a subject the check removed, so it cannot inherit the wrong subject', async () => {
    const summary = (request: ChatRequest) =>
      lastPrompt(request).includes('A table under your answer')
        ? 'Rapportene peker mot mer deling [1]. Skatteetaten fikk ti millioner [2]. Etaten peker også på mer deling [1].'
        : scripted((segment) => !/millioner/.test(segment))(request);
    const models = fakeModels({ primary: [summary], cheap: [summary] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: started,
        models,
        retrieval: retrievalOver(docs(2)),
      },
      ask('Mål og resultater?'),
    );

    const text = textOf((out.result as Part[]).slice(0, 1));
    expect(text).toContain('Rapportene peker mot mer deling');
    expect(text).not.toContain('Skatteetaten');
    expect(text).not.toContain('Etaten');
  });

  it('keeps the checked rows when the summary call fails', async () => {
    const failing = (request: ChatRequest) => {
      if (lastPrompt(request).includes('A table under your answer')) throw new Error('down');
      return scripted(() => true)(request);
    };
    const models = fakeModels({ primary: [failing], cheap: [failing] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: started,
        models,
        retrieval: retrievalOver(docs(2)),
      },
      ask('Mål og resultater?'),
    );

    expect(out.task.status).toBe('completed');
    expect(figuresOf(out.result as Part[])[0]?.table.rows).toHaveLength(2);
  });

  it('reads with one default column when proposing the columns fails', async () => {
    const failing = (request: ChatRequest) => {
      if (request.jsonSchema?.name === 'columns') throw new Error('down');
      return scripted(() => true)(request);
    };
    const models = fakeModels({ primary: [failing], cheap: [failing] });

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: started,
        models,
        retrieval: retrievalOver(docs(2)),
      },
      ask('Mål og resultater?'),
    );

    expect(out.task.status).toBe('completed');
    expect(figuresOf(out.result as Part[])[0]?.table.columns.map((c) => c.label.nb)).toContain(
      'Hva dokumentet sier',
    );
  });

  it('reads the documents it found when the screening fails, and says in the run log that it failed', async () => {
    const failing = (request: ChatRequest) =>
      request.jsonSchema?.name === 'screening' ? 'not json' : scripted(() => true)(request);
    const models = fakeModels({ primary: [failing], cheap: [failing] });
    const withSubQuestions = {
      plan: scopePlan(
        { ...confirmed, subQuestions: ['Hva er målet?'] },
        'thorough',
      ) as ResearchPlan,
    };

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: withSubQuestions,
        models,
        retrieval: retrievalOver(docs(2)),
      },
      ask('Mål og resultater?'),
    );

    expect(out.task.status).toBe('completed');
    expect(
      notices(out.events).some(
        (n) => n.kind === 'step' && n.step === 'screened' && n.status === 'failed',
      ),
    ).toBe(true);
    expect(figuresOf(out.result as Part[])[0]?.table.rows).toHaveLength(2);
  });

  it('answers that the sources do not cover it and reads nothing when screening keeps no document', async () => {
    const rejecting = (request: ChatRequest) => {
      if (request.jsonSchema?.name === 'screening')
        return JSON.stringify({
          verdicts: [1, 2].map((n) => ({ n, keep: false, relevance: 0.05, reason: 'Annet tema.' })),
        });
      if (lastPrompt(request).includes('No document in the sources is about the question'))
        return 'Kildene dekker ikke dette.';
      return scripted(() => true)(request);
    };
    const models = fakeModels({ primary: [rejecting], cheap: [rejecting] });
    const withSubQuestions = {
      plan: scopePlan(
        { ...confirmed, subQuestions: ['Hva er målet?'] },
        'thorough',
      ) as ResearchPlan,
    };

    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: withSubQuestions,
        models,
        retrieval: retrievalOver(docs(2)),
      },
      ask('Mål og resultater?'),
    );

    const parts = out.result as Part[];
    expect(textOf(parts.slice(0, 1))).toBe('Kildene dekker ikke dette.');
    expect(parts[0]?.meta?.noAnswer).toBe(true);
    expect(figuresOf(parts)).toHaveLength(0);
    expect(models.seen.some((s) => s.request.jsonSchema?.name === 'row')).toBe(false);
  });

  it('runs without a plan when scoping the question fails', async () => {
    const failing = (request: ChatRequest) => {
      if (request.jsonSchema?.name === 'research_scope') throw new Error('down');
      return scripted(() => true)(request);
    };
    const models = fakeModels({ primary: [failing], cheap: [failing] });

    const out = await run(
      { flows: [technique], entry: 'deep-research@1', models, retrieval: retrievalOver(docs(2)) },
      ask('Mål og resultater?'),
    );

    expect(out.task.status).toBe('completed');
    expect(figuresOf(out.result as Part[])[0]?.table.rows).toHaveLength(2);
  });
});
