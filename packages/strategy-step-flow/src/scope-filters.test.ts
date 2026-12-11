import { textPart } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { chunk, notices, run, steps, stubRetrieval } from './harness.test-utils.js';
import {
  knownValues,
  matchValues,
  namedYears,
  questionScope,
  scopeFilters,
  scopeLookups,
} from './blocks/scope-filters.js';
import type { FlowDocument, FlowDocumentQuery, FlowRetrieval } from './services.js';

const doc = (
  id: string,
  title: string,
  type: string,
  year: number,
  orgs: { short: string; long: string },
): FlowDocument => ({
  id,
  title,
  fields: { type, concerned_years: [year], orgs_short: [orgs.short], orgs_long: [orgs.long] },
});

const nav = { short: 'NAV', long: 'Arbeids- og velferdsetaten' };
const udir = { short: 'Udir', long: 'Utdanningsdirektoratet' };
const difi = { short: 'Difi', long: 'Direktoratet for forvaltning og IKT' };

const corpus = [
  doc(
    'mentor23',
    'Evaluering av digital veiledning av nyutdannede lærere',
    'Evaluering',
    2023,
    udir,
  ),
  doc('nav23', 'Evaluering av digital dialog i NAV', 'Evaluering', 2023, nav),
  doc('nav21', 'Evaluering av chat i NAV', 'Evaluering', 2021, nav),
  doc('difi22', 'Evaluering av veiledningsplikten', 'Evaluering', 2022, difi),
  doc('nav-ar23', 'Årsrapport NAV 2023', 'Årsrapport', 2023, nav),
  doc('udir24', 'Evaluering av veiledning i skolen', 'Evaluering', 2024, udir),
  doc('nav25', 'Evaluering av selvbetjening', 'Evaluering', 2025, nav),
];

const valuesOf = (d: FlowDocument, field: string) => [d.fields?.[field] ?? []].flat().map(String);

const matches = (d: FlowDocument, filters: Record<string, unknown> = {}) =>
  Object.entries(filters).every(([field, clause]) =>
    (clause as unknown[]).map(String).some((c) => valuesOf(d, field).includes(c)),
  );

const corpusRetrieval = (hitOrder = corpus.map((d) => d.id), attribution?: unknown) => {
  const base = stubRetrieval([], undefined, attribution);
  const listed: FlowDocumentQuery[] = [];
  const searched: { queries: string[]; filters?: Record<string, unknown> }[] = [];
  const backend: FlowRetrieval = {
    ...(base.factory(undefined, undefined) as FlowRetrieval),
    retrieve: async (queries, options) => {
      searched.push({ queries, ...(options.filters ? { filters: options.filters } : {}) });
      const chunks = hitOrder
        .map((id) => corpus.find((d) => d.id === id) as FlowDocument)
        .filter((d) => matches(d, options.filters))
        .map((d) => chunk(`${d.id}-${queries[0]}`, { document: d.id }));
      return attribution === undefined ? { chunks } : { chunks, attribution };
    },
    documents: async (query) => {
      listed.push(query);
      return corpus
        .filter((d) => query.ids?.includes(d.id) ?? true)
        .filter((d) => matches(d, query.filters))
        .slice(0, query.limit);
    },
  };
  return { ...base, listed, searched, factory: () => backend };
};

const fields = {
  typeField: 'type',
  yearField: 'concerned_years',
  organisationFields: ['orgs_short', 'orgs_long'],
};

const evaluations = {
  brief: 'Veiledning til innbyggere i digitale kanaler',
  subQuestions: [
    'Hvilke tiltak for digital veiledning er evaluert?',
    'Hva var effekten for brukerne?',
    'Hvilke anbefalinger gis?',
  ],
  filters: { types: ['Evaluering'], years: { from: 2022, to: 2024 } },
};

const question = 'Hva sier evalueringer 2022 til 2024 om digital veiledning?';

const searchedQuestion = 'Hva sier evalueringer om digital veiledning?';

const researchFlow = (limit = 20, after: unknown[] = []) =>
  steps('scoped', [
    {
      id: 'search',
      block: 'retrieve@1',
      input: { query: '{{input.query}}', scope: '{{input.scope}}' },
      params: fields,
    },
    {
      id: 'find',
      block: 'documents@1',
      input: {
        chunks: '{{search.chunks}}',
        detections: '{{search.attribution.detections}}',
        query: '{{input.query}}',
        scope: '{{search.scope}}',
      },
      params: { limit, ...fields },
    },
    ...after,
  ]);

const ask = (scope: unknown, text = question) => ({
  parts: [textPart(text)],
  data: { query: text, ...(scope === undefined ? {} : { scope }) },
});

const documentsNotice = (events: Parameters<typeof notices>[0]) =>
  notices(events).find((n) => n.kind === 'documents');

describe('plan scope as hard filters', () => {
  it('reads only evaluations from 2022 to 2024 for «evalueringer 2022 til 2024» though the question names no agency', async () => {
    const retrieval = corpusRetrieval();

    const out = await run(
      { flows: [researchFlow()], entry: 'scoped@1', retrieval },
      ask(evaluations),
    );

    expect(out.task.status).toBe('completed');
    expect(documentsNotice(out.events)?.documents).toEqual([
      { id: 'mentor23', title: 'Evaluering av digital veiledning av nyutdannede lærere' },
      { id: 'nav23', title: 'Evaluering av digital dialog i NAV' },
      { id: 'difi22', title: 'Evaluering av veiledningsplikten' },
      { id: 'udir24', title: 'Evaluering av veiledning i skolen' },
    ]);
    expect(retrieval.searched.every((s) => s.filters?.concerned_years)).toBe(true);
    expect(retrieval.searched[0]?.filters).toEqual({
      type: ['Evaluering'],
      concerned_years: [2022, 2023, 2024],
    });
  });

  it('searches with the question first and once per sub-question of the plan under its filters, without planning queries', async () => {
    const retrieval = corpusRetrieval();

    await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(evaluations));

    expect(retrieval.searched.map((s) => s.queries)).toEqual(
      [searchedQuestion, ...evaluations.subQuestions].map((q) => [q]),
    );
    expect(retrieval.calls.some((c) => c.method === 'plan')).toBe(false);
  });

  it('adds the brief when the question and the sub-questions make fewer than three searches', async () => {
    const retrieval = corpusRetrieval();
    const scope = { ...evaluations, subQuestions: ['Hvilke tiltak er evaluert?'] };

    await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(scope));

    expect(retrieval.searched.map((s) => s.queries[0])).toEqual([
      searchedQuestion,
      'Hvilke tiltak er evaluert?',
      evaluations.brief,
    ]);
  });

  it('leaves the years the filter holds out of every search, so no title rises for naming a year', async () => {
    const retrieval = corpusRetrieval();

    await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(evaluations));

    expect(retrieval.searched.flatMap((s) => s.queries).join(' ')).not.toMatch(/20\d\d/);
    expect(retrieval.searched[0]?.filters?.concerned_years).toEqual([2022, 2023, 2024]);
  });

  it('keeps the years in the search when the scope does not filter on them', async () => {
    const retrieval = corpusRetrieval();
    const scope = { ...evaluations, filters: { types: ['Evaluering'] } };

    await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(scope));

    expect(retrieval.searched[0]?.queries).toEqual([question]);
  });

  it('adds the scope term to each sub-question search that does not name it', async () => {
    const retrieval = corpusRetrieval();
    const scope = { ...evaluations, term: 'digital veiledning' };

    await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(scope));

    expect(retrieval.searched.map((s) => s.queries[0])).toEqual([
      searchedQuestion,
      'Hvilke tiltak for digital veiledning er evaluert?',
      'Hva var effekten for brukerne? digital veiledning',
      'Hvilke anbefalinger gis? digital veiledning',
    ]);
  });

  it('searches at most six times however many sub-questions the plan has', async () => {
    const retrieval = corpusRetrieval();
    const scope = {
      ...evaluations,
      subQuestions: Array.from({ length: 9 }, (_, i) => `Delspørsmål ${i + 1}`),
    };

    await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(scope));

    expect(retrieval.searched).toHaveLength(6);
  });

  it('reports the hits and documents of each search and the filters in the retrieval notice', async () => {
    const retrieval = corpusRetrieval();

    const out = await run(
      { flows: [researchFlow()], entry: 'scoped@1', retrieval },
      ask(evaluations),
    );

    const notice = notices(out.events).find((n) => n.kind === 'retrieval');
    expect(notice?.filters).toEqual({ types: ['Evaluering'], years: { from: 2022, to: 2024 } });
    expect(notice?.searches).toEqual(
      [searchedQuestion, ...evaluations.subQuestions].map((query) => ({
        query,
        hits: 4,
        documents: 4,
      })),
    );
    expect(notice?.documents).toBe(4);
  });

  it('counts the documents that matched each filter value before the limit', async () => {
    const retrieval = corpusRetrieval();

    const out = await run(
      { flows: [researchFlow(2)], entry: 'scoped@1', retrieval },
      ask(evaluations),
    );

    const notice = documentsNotice(out.events);
    expect(notice?.count).toBe(2);
    expect(notice?.scope).toEqual({
      filters: { types: ['Evaluering'], years: { from: 2022, to: 2024 } },
      matched: 4,
      counts: { types: { Evaluering: 4 }, years: { '2022': 1, '2023': 2, '2024': 1 } },
    });
  });

  it('narrows by the plan agencies across every organisation field and keeps one copy of each document', async () => {
    const retrieval = corpusRetrieval();
    const scope = {
      ...evaluations,
      filters: { types: ['Evaluering'], orgs: ['NAV', 'Utdanningsdirektoratet'] },
    };

    const out = await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(scope));

    const found = (documentsNotice(out.events)?.documents as { id: string }[]).map((d) => d.id);
    expect(found.toSorted()).toEqual(['mentor23', 'nav21', 'nav23', 'nav25', 'udir24']);
    expect(retrieval.listed.map((q) => Object.keys(q.filters ?? {}))).toEqual([
      ['type', 'orgs_short'],
      ['type', 'orgs_long'],
    ]);
  });

  it('takes the plan filters over the agencies the search recognised in the question', async () => {
    const retrieval = corpusRetrieval(undefined, {
      detections: [{ kind: 'organisation', field: 'orgs_short', values: ['NAV'], queries: [] }],
    });

    const out = await run(
      { flows: [researchFlow()], entry: 'scoped@1', retrieval },
      ask(evaluations, 'Hva sier evalueringer 2022 til 2024 om digital veiledning i NAV?'),
    );

    expect(documentsNotice(out.events)?.count).toBe(4);
  });

  it('returns no documents and says so when nothing matches the plan filters, never the unfiltered hits', async () => {
    const retrieval = corpusRetrieval();
    const scope = { ...evaluations, filters: { types: ['Tildelingsbrev'] } };
    const flow = steps('none', [
      {
        id: 'find',
        block: 'documents@1',
        input: {
          chunks: corpus.map((d) => chunk(d.id, { document: d.id })),
          scope: '{{input.scope}}',
        },
        params: fields,
      },
    ]);

    const out = await run({ flows: [flow], entry: 'none@1', retrieval }, ask(scope));

    expect(documentsNotice(out.events)?.count).toBe(0);
    expect(out.task.status).toBe('completed');
  });

  it('reads an open-ended year range up to this year', async () => {
    const retrieval = corpusRetrieval();
    const scope = { ...evaluations, filters: { years: { from: 2024 } } };

    await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(scope));

    expect(retrieval.searched[0]?.filters).toEqual({ concerned_years: [2024, 2025, 2026] });
  });

  it('refuses a plan filter the step has no field for', async () => {
    const retrieval = corpusRetrieval();
    const flow = steps('unmapped', [
      { id: 'find', block: 'documents@1', input: { scope: '{{input.scope}}' } },
    ]);

    const out = await run({ flows: [flow], entry: 'unmapped@1', retrieval }, ask(evaluations));

    expect(out.task.status).toBe('failed');
    expect(String(out.result)).toMatch(/sets no typeField/);
  });

  it('plans and searches once without filters when no scope is given', async () => {
    const retrieval = corpusRetrieval();

    const out = await run(
      { flows: [researchFlow()], entry: 'scoped@1', retrieval },
      ask(undefined),
    );

    expect(retrieval.calls.filter((c) => c.method === 'plan')).toHaveLength(1);
    expect(retrieval.searched).toEqual([{ queries: [question, `${question} utvidet`] }]);
    expect(documentsNotice(out.events)?.count).toBe(corpus.length);
  });
});

describe('scope from the question', () => {
  const now = new Date('2026-10-06T10:00:00Z');

  it('reads the years a question names as a range from the first to the last', () => {
    expect(namedYears('evalueringene fra 2022 til 2024', now)).toEqual([2022, 2024]);
    expect(namedYears('rapportene 2023-2024', now)).toEqual([2023, 2024]);
  });

  it('does not read an amount or a far future number as a year', () => {
    expect(namedYears('Kostnad på 2000 kroner i 2023', now)).toEqual([2023]);
    expect(namedYears('kr 2015 per søknad og målet for 2035', now)).toEqual([]);
  });

  it('names a document type only by a word that starts with it, and only with a type field', () => {
    const types = ['Evaluering', 'Årsrapport'];
    expect(questionScope('Hva sier evalueringene?', { typeField: 'type' }, types, now)).toEqual({
      from: 'question',
      filters: { types: ['Evaluering'] },
    });
    expect(questionScope('Hva sier evalueringene?', {}, types, now)).toBeUndefined();
  });

  it('maps the words of a plan to the values of the dataset, and reports a word no value matches', () => {
    const known = ['Evaluering', 'Årsrapport', 'NAV', 'Utdanningsdirektoratet'];
    expect(knownValues(['evalueringer', 'Nav', 'Ukjent etat'], known)).toEqual([
      'Evaluering',
      'NAV',
    ]);
    expect(matchValues(['evalueringer', 'Ukjent etat'], known).unmatched).toEqual(['Ukjent etat']);
  });

  const kudosOrgs = [
    'Skatteetaten',
    'NAV',
    'Arbeids- og velferdsetaten',
    'Digdir',
    'Digitaliseringsdirektoratet',
    'DSB',
    'Direktoratet for samfunnssikkerhet og beredskap',
    'UDI',
    'SSB',
  ];

  it('matches «Long name (Short)» on both the long and the short name the dataset knows', () => {
    expect(
      matchValues(
        [
          'Skatteetaten',
          'Arbeids- og velferdsetaten (Nav)',
          'Digitaliseringsdirektoratet (Digdir)',
        ],
        kudosOrgs,
      ),
    ).toEqual({
      matched: [
        'Skatteetaten',
        'NAV',
        'Arbeids- og velferdsetaten',
        'Digdir',
        'Digitaliseringsdirektoratet',
      ],
      unmatched: [],
    });
  });

  it('matches the long or the short name alone, whatever the case', () => {
    expect(knownValues(['arbeids- og velferdsetaten'], kudosOrgs)).toEqual([
      'Arbeids- og velferdsetaten',
    ]);
    expect(knownValues(['Nav'], kudosOrgs)).toEqual(['NAV']);
    expect(
      knownValues(['Direktoratet for samfunnssikkerhet og beredskap (DSB)'], kudosOrgs),
    ).toEqual(['DSB', 'Direktoratet for samfunnssikkerhet og beredskap']);
  });

  it('matches short acronyms such as Nav, DSB, UDI and SSB', () => {
    expect(knownValues(['Nav', 'dsb', 'Udi', 'SSB'], kudosOrgs)).toEqual([
      'NAV',
      'DSB',
      'UDI',
      'SSB',
    ]);
    expect(knownValues(['årsrapportene fra DSB'], kudosOrgs)).toEqual(['DSB']);
  });

  it('keeps an asked value the dataset does not know out of the hard filter and searches it without one', () => {
    const scoped = scopeFilters(
      {
        filters: {
          types: ['Årsrapport'],
          orgs: ['Skatteetaten', 'Digdir'],
          unmatched: { orgs: ['Ukjent etat'] },
        },
      },
      fields,
      new Date('2026-12-09T10:00:00Z'),
    );

    expect(scoped?.unmatched).toEqual({ types: [], orgs: ['Ukjent etat'] });
    expect(scoped && scopeLookups(scoped)).toEqual([
      { type: ['Årsrapport'], orgs_short: ['Skatteetaten', 'Digdir'] },
      { type: ['Årsrapport'], orgs_long: ['Skatteetaten', 'Digdir'] },
      { type: ['Årsrapport'] },
    ]);
  });

  it('searches the dataset values of the types and agencies a plan names in its own words', async () => {
    const retrieval = corpusRetrieval();
    const backend = retrieval.factory();
    backend.facets = async (asked) =>
      Object.fromEntries(
        asked.map((f) => [
          f,
          [...new Set(corpus.flatMap((d) => valuesOf(d, f)))].map((value) => ({ value, count: 1 })),
        ]),
      );
    const scope = { ...evaluations, filters: { types: ['evalueringer'], orgs: ['Nav'] } };

    const out = await run(
      { flows: [researchFlow()], entry: 'scoped@1', retrieval },
      ask(scope, 'Hva sier evalueringene om digital dialog i Nav?'),
    );

    expect(retrieval.searched[0]?.filters).toEqual({ type: ['Evaluering'], orgs_short: ['NAV'] });
    const found = (documentsNotice(out.events)?.documents as { id: string }[]).map((d) => d.id);
    expect(found.toSorted()).toEqual(['nav21', 'nav23', 'nav25']);
  });

  const withFacets = (retrieval: ReturnType<typeof corpusRetrieval>) => {
    const backend = retrieval.factory();
    backend.facets = async (asked) =>
      Object.fromEntries(
        asked.map((f) => [
          f,
          [...new Set(corpus.flatMap((d) => valuesOf(d, f)))].map((value) => ({ value, count: 1 })),
        ]),
      );
    return retrieval;
  };

  it('finds the documents of an agency the plan names as «Long name (Short)»', async () => {
    const retrieval = withFacets(corpusRetrieval());
    const scope = {
      ...evaluations,
      filters: { types: ['Evaluering'], orgs: ['Arbeids- og velferdsetaten (Nav)'] },
    };

    const out = await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(scope));

    const found = (documentsNotice(out.events)?.documents as { id: string }[]).map((d) => d.id);
    expect(found.toSorted()).toEqual(['nav21', 'nav23', 'nav25']);
    expect(notices(out.events).find((n) => n.kind === 'retrieval')?.filters).toEqual({
      types: ['Evaluering'],
      orgs: ['NAV', 'Arbeids- og velferdsetaten'],
    });
  });

  it('never drops an asked agency the dataset does not know: it is searched without the filter, reported, and the answer told not to call it missing', async () => {
    const retrieval = withFacets(corpusRetrieval());
    const scope = {
      ...evaluations,
      filters: { types: ['Evaluering'], orgs: ['Utdanningsdirektoratet (Udir)', 'Ukjent etat'] },
    };
    const withNote = researchFlow(20, [
      { id: 'say', block: 'answer@1', input: { text: '{{find.note}}' } },
    ]);

    const out = await run({ flows: [withNote], entry: 'scoped@1', retrieval }, ask(scope));

    expect(
      retrieval.searched.some(
        (s) => s.filters && !('orgs_short' in s.filters) && !('orgs_long' in s.filters),
      ),
    ).toBe(true);
    const retrieved = notices(out.events).find((n) => n.kind === 'retrieval');
    expect(retrieved?.filters).toEqual({
      types: ['Evaluering'],
      orgs: ['Udir', 'Utdanningsdirektoratet'],
    });
    expect(retrieved?.unmatched).toEqual(['Ukjent etat']);
    const listedDocs = documentsNotice(out.events);
    expect(listedDocs?.unmatched).toEqual(['Ukjent etat']);
    expect(listedDocs?.selection).toEqual({
      type: ['Evaluering'],
      orgs_long: ['Utdanningsdirektoratet'],
      orgs_short: ['Udir'],
    });
    expect(JSON.stringify(out.result)).toContain(
      'Ukjent etat matched no value in the dataset, so the search for it ran without that filter. Do not say the sources lack it',
    );
  });

  it('keeps the known agencies first beside an unknown one, and adds only the documents that name the unknown one', async () => {
    const retrieval = withFacets(corpusRetrieval(['nav23', 'difi22', 'mentor23', 'udir24']));
    const scope = {
      ...evaluations,
      filters: { types: ['Evaluering'], orgs: ['Difi', 'Skolen'] },
    };

    const out = await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(scope));

    const found = (documentsNotice(out.events)?.documents as { id: string }[]).map((d) => d.id);
    expect(found).toEqual(['difi22', 'udir24']);
  });

  it('with only unknown agencies, keeps the documents that name them when any does', async () => {
    const retrieval = withFacets(corpusRetrieval());
    const scope = { ...evaluations, filters: { types: ['Evaluering'], orgs: ['Skolen'] } };

    const out = await run({ flows: [researchFlow()], entry: 'scoped@1', retrieval }, ask(scope));

    const found = (documentsNotice(out.events)?.documents as { id: string }[]).map((d) => d.id);
    expect(found).toEqual(['udir24']);
  });

  it('matches an agency the dataset stores as its acronym followed by its long name, such as «NAV Arbeids- og velferdsetaten»', () => {
    const known = ['NAV Arbeids- og velferdsetaten', 'Skatteetaten'];

    expect(knownValues(['NAV'], known)).toEqual(['NAV Arbeids- og velferdsetaten']);
    expect(knownValues(['Arbeids- og velferdsetaten'], known)).toEqual([
      'NAV Arbeids- og velferdsetaten',
    ]);
    expect(knownValues(['Skatteetatens'], known)).toEqual(['Skatteetaten']);
  });

  it('matches an everyday agency name such as «Lånekassen» or «Husbanken» to the longer name the dataset knows', () => {
    const known = [
      'Statens lånekasse for utdanning',
      'Den norske stats husbank',
      'Norges Bank',
      'Skatteetaten',
    ];

    expect(matchValues(['Lånekassen', 'Husbanken', 'Banken'], known)).toEqual({
      matched: ['Statens lånekasse for utdanning', 'Den norske stats husbank'],
      unmatched: ['Banken'],
    });
  });

  it('takes the filters from the question when the plan names none', async () => {
    const retrieval = corpusRetrieval();
    const flow = steps('asked', [
      {
        id: 'search',
        block: 'retrieve@1',
        input: { query: '{{input.query}}', scope: '{{input.scope}}' },
        params: { ...fields, scopeFromQuestion: true },
      },
    ]);

    await run({ flows: [flow], entry: 'asked@1', retrieval }, ask({ ...evaluations, filters: {} }));

    expect(retrieval.searched[0]?.filters).toEqual({ concerned_years: [2022, 2023, 2024] });
  });

  it("keeps the plan's filters over the ones the question names", async () => {
    const retrieval = corpusRetrieval();
    const flow = steps('asked', [
      {
        id: 'search',
        block: 'retrieve@1',
        input: { query: '{{input.query}}', scope: '{{input.scope}}' },
        params: { ...fields, scopeFromQuestion: true },
      },
    ]);
    const scope = { ...evaluations, filters: { years: { from: 2021, to: 2021 } } };

    await run({ flows: [flow], entry: 'asked@1', retrieval }, ask(scope));

    expect(retrieval.searched[0]?.filters).toEqual({ concerned_years: [2021] });
  });
});
