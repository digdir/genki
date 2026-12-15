import { figuresPart, textPart, type Event, type Figure } from '@genai/contracts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateGates } from './gates.js';
import { documentsRead, inScope, researchChecks, researchGates, runCost } from './research.js';
import { parseTestSetYaml, testCase, testSetEvaluator, type EvalRun } from './schema.js';

const context = { servedModels: ['m'], modelFamily: () => 'a' };

const event = (type: string, data: unknown, seq: number, at = '2026-12-05T10:00:00Z'): Event =>
  ({ type, data, seq, ts: at, task: 't' }) as unknown as Event;

const searchFor = (seq: number, queries: string[], ...docs: string[]) =>
  event(
    'kernel.notice',
    { kind: 'retrieval', queries, hits: docs.map((d) => ({ id: `${d}#1`, document: d })) },
    seq,
  );
const search = (seq: number, ...docs: string[]) => searchFor(seq, ['q'], ...docs);
const coverage = (seq: number, questions: number, uncovered: string[]) =>
  event('kernel.notice', { stage: 'plan-coverage', questions, uncovered }, seq);
const listed = (seq: number, ...docs: string[]) =>
  event('kernel.notice', { kind: 'documents', documents: docs.map((id) => ({ id })) }, seq);
const read = (seq: number, doc: string) =>
  event('kernel.notice', { kind: 'retrieval', hits: [{ id: `${doc}#2`, document: doc }] }, seq);
const result = (seq: number, at?: string) => event('kernel.result', {}, seq, at);
const usage = (seq: number, costMicroNok?: number) =>
  event(
    'kernel.usage',
    { usage: { inputTokens: 10, ...(costMicroNok === undefined ? {} : { costMicroNok }) } },
    seq,
  );

const veiledning = testCase.parse({
  id: 'dr',
  split: 'validation',
  input: 'Hva sier evalueringer 2022 til 2024 om digital veiledning?',
  type: 'criteria',
  expected: {
    criteria: { criteria: 'Nevner chatten' },
    research: {
      scope: { types: ['Evaluering'], years: { from: 2022, to: 2024 } },
      gold: [
        {
          document: 'kudos:chat',
          copies: ['kudos:chat-copy'],
          title: 'Chat',
          type: 'Evaluering',
          year: 2023,
        },
        { document: 'kudos:norsk', title: 'Norsk', type: 'Evaluering', year: 2024 },
      ],
      tempting: [
        {
          document: 'kudos:mentor',
          title: 'Mentor',
          type: 'Evaluering',
          year: 2023,
          why: 'lærerveiledning',
        },
        {
          document: 'kudos:old',
          title: 'Gammel',
          type: 'Evaluering',
          year: 2019,
          why: 'for gammel',
        },
      ],
      keyFacts: [
        { fact: 'Chatten kan ikke gi helsehjelp', pattern: '(?i)helsehjelp' },
        { fact: 'Passer for dem med digitale ferdigheter', pattern: '(?i)digitale ferdigheter' },
      ],
    },
  },
});

const observed = (
  events: Event[],
  answer = 'Chatten kan ikke gi helsehjelp [1].',
  figures: Figure[] = [],
) => ({
  answer,
  retrieved: [],
  citations: [],
  parts: [textPart(answer), ...(figures.length ? [figuresPart(figures)] : [])],
  events,
});

const scores = async (events: Event[], answer?: string, figures?: Figure[], c = veiledning) =>
  Object.fromEntries(
    (await researchChecks().evaluate(c, observed(events, answer, figures), context)).map((s) => [
      s.metric,
      s,
    ]),
  );

describe('research checks', () => {
  it('counts the documents a run read, not the ones it only found in search', () => {
    expect(
      documentsRead([search(1, 'kudos:x'), read(2, 'kudos:chat'), read(3, 'kudos:norsk')]),
    ).toEqual(['kudos:chat', 'kudos:norsk']);
  });

  it('falls back to the documents a run picked, less the ones it dropped', () => {
    const dropped = event(
      'kernel.notice',
      { kind: 'screen', dropped: [{ doc: { id: 'kudos:mentor' }, reason: 'off topic' }] },
      2,
    );
    expect(documentsRead([listed(1, 'kudos:chat', 'kudos:mentor'), dropped])).toEqual([
      'kudos:chat',
    ]);
  });

  it('scores document precision as gold of the gold and tempting documents read', async () => {
    const s = await scores([
      read(1, 'kudos:chat'),
      read(2, 'kudos:mentor'),
      read(3, 'kudos:unknown'),
      result(4),
    ]);

    expect(s['research.document-precision']).toMatchObject({
      value: 0.5,
      details: { read: 3, gold: 1, wrong: 1, unjudged: 1 },
    });
    expect(s['research.document-precision']?.reason).toContain('kudos:mentor');
  });

  it('counts a copy of a gold document as reading it', async () => {
    const s = await scores([read(1, 'kudos:chat-copy'), result(2)]);

    expect(s['research.document-recall']?.value).toBe(0.5);
    expect(s['research.document-precision']?.value).toBe(1);
  });

  it('scores scope adherence from the stated type and years, leaving documents of unknown scope out', async () => {
    const s = await scores([
      read(1, 'kudos:chat'),
      read(2, 'kudos:old'),
      read(3, 'kudos:unknown'),
      result(4),
    ]);

    expect(s['research.scope-adherence']).toMatchObject({
      value: 0.5,
      details: { judged: 2, outside: 1 },
    });
  });

  it('takes the stated scope of a document over its type, year and organisation', async () => {
    const stated = testCase.parse({
      ...veiledning,
      expected: {
        ...veiledning.expected,
        research: {
          ...veiledning.expected.research,
          tempting: [
            { document: 'kudos:mentor', title: 'Mentor', inScope: false, why: 'annen etat' },
          ],
        },
      },
    });
    const s = await scores(
      [read(1, 'kudos:chat'), read(2, 'kudos:mentor'), result(3)],
      undefined,
      [],
      stated,
    );

    expect(s['research.scope-adherence']?.value).toBe(0.5);
  });

  it('does not score precision or scope when the run reports no documents read', async () => {
    const s = await scores([result(1)]);

    expect(s['research.document-precision']).toMatchObject({ state: 'not-applicable' });
    expect(s['research.scope-adherence']).toMatchObject({ state: 'not-applicable' });
    expect(s['research.document-recall']?.value).toBe(0);
  });

  it('counts a key fact only where a cited sentence or a cited table cell states it', async () => {
    const figure: Figure = {
      title: { nb: 'T', en: 'T' },
      origin: 'extracted',
      table: {
        columns: [
          { key: 'document', label: { nb: 'Dokument', en: 'Document' } },
          { key: 'finding', label: { nb: 'Funn', en: 'Finding' } },
        ],
        rows: [{ document: 'Norsk', finding: 'Best for dem med digitale ferdigheter' }],
        cites: { '0': { finding: ['c1'] } },
      },
      source: { cite: { nb: 'Kilde', en: 'Source' } },
    };
    const uncited = await scores([result(1)], 'Chatten kan ikke gi helsehjelp.');
    const cited = await scores([result(1)], 'Chatten kan ikke gi helsehjelp [1].', [figure]);

    expect(uncited['research.key-fact-recall']?.value).toBe(0);
    expect(cited['research.key-fact-recall']?.value).toBe(1);
  });

  it('scores delivered only when the run ended with a result and an answer', async () => {
    expect((await scores([result(1)]))['research.delivered']?.value).toBe(1);
    expect((await scores([read(1, 'kudos:chat')]))['research.delivered']?.value).toBe(0);
    expect((await scores([result(1)], ''))['research.delivered']?.value).toBe(0);
    expect(
      (await scores([result(1), event('kernel.error', {}, 2)]))['research.delivered']?.value,
    ).toBe(0);
  });

  it('reports kroner and seconds per case beside the delivered score', async () => {
    const s = await scores([
      event('kernel.notice', { kind: 'plan' }, 1, '2026-12-05T10:00:00Z'),
      usage(2, 1_250_000),
      usage(3, 2_300_000),
      usage(4),
      result(5, '2026-12-05T10:01:30Z'),
    ]);

    expect(s['research.delivered']?.details).toEqual({ kr: 3.55, unpricedCalls: 1, seconds: 90 });
  });

  it('applies only delivered to a case without a research expectation', async () => {
    const plain = testCase.parse({
      id: 'p',
      split: 'validation',
      input: 'Hei',
      type: 'criteria',
      expected: { criteria: { criteria: 'Hilser' } },
    });
    const s = await scores([result(1)], 'Hei', [], plain);

    expect(s['research.delivered']?.state).toBe('scored');
    expect(s['research.key-fact-recall']?.state).toBe('not-applicable');
  });

  it('refuses a research expectation without gold documents or with more than six key facts', () => {
    const base = veiledning.expected.research;
    const parse = (research: unknown) =>
      testCase.safeParse({ ...veiledning, expected: { ...veiledning.expected, research } }).success;
    const fact = { fact: 'f', pattern: 'f' };

    expect(parse({ ...base, gold: [] })).toBe(false);
    expect(parse({ ...base, keyFacts: Array.from({ length: 7 }, () => fact) })).toBe(false);
    expect(parse(base)).toBe(true);
  });

  it('refuses a judge model on the research checks, which call no model', () => {
    expect(testSetEvaluator.safeParse({ id: 'research', model: 'm' }).success).toBe(false);
    expect(testSetEvaluator.safeParse({ id: 'research' }).success).toBe(true);
  });

  it('sums cost only from usage events that carry a price', () => {
    expect(runCost([usage(1, 500_000), usage(2)])).toMatchObject({
      kr: 0.5,
      unpricedCalls: 1,
      seconds: 0,
    });
  });
});

describe('depth checks', () => {
  const deep = testCase.parse({
    ...veiledning,
    expected: {
      ...veiledning.expected,
      research: {
        ...veiledning.expected.research,
        subQuestions: [
          { question: 'Hva fant de om chat?', pattern: '(?i)chat' },
          { question: 'Hva fant de om digitale kurs?', pattern: '(?i)kurs' },
          { question: 'Hvem passer det for?', pattern: '(?i)ferdigheter' },
        ],
      },
    },
  });
  const deepScores = (events: Event[], answer?: string, c = deep) => scores(events, answer, [], c);

  it('scores sub-question coverage from the coverage the run reports, when it reports one', async () => {
    const s = await deepScores([coverage(1, 4, ['Hva koster det?']), result(2)], 'Ingen kilder.');

    expect(s['research.sub-question-coverage']).toMatchObject({
      value: 0.75,
      details: { from: 'run', questions: 4, uncovered: 1 },
    });
    expect(s['research.sub-question-coverage']?.reason).toContain('Hva koster det?');
  });

  it('takes the last coverage the run reports', async () => {
    const s = await deepScores([coverage(1, 2, ['a', 'b']), coverage(2, 2, []), result(3)]);

    expect(s['research.sub-question-coverage']?.value).toBe(1);
  });

  it('scores sub-question coverage from cited sentences when the run reports none', async () => {
    const s = await deepScores(
      [result(1)],
      'Chatten kan ikke gi helsehjelp [1]. Digitale kurs gir fleksibilitet. Best for dem med digitale ferdigheter [2].',
    );

    expect(s['research.sub-question-coverage']).toMatchObject({
      value: 2 / 3,
      details: { from: 'citations', questions: 3, uncovered: 1 },
    });
    expect(s['research.sub-question-coverage']?.reason).toContain('Hva fant de om digitale kurs?');
  });

  it('leaves sub-question coverage out when neither the case nor the run names sub-questions', async () => {
    const s = await scores([result(1)]);

    expect(s['research.sub-question-coverage']?.state).toBe('not-applicable');
  });

  it('counts a search with new queries after a thin first search as searching again', async () => {
    const s = await deepScores([
      searchFor(1, ['digital veiledning'], 'kudos:mentor'),
      searchFor(2, ['anonym chat'], 'kudos:chat'),
      result(3),
    ]);

    expect(s['research.searched-again']).toMatchObject({
      value: 1,
      details: { rounds: 2, firstDocuments: 1, newRounds: 1 },
    });
  });

  it('does not count the same queries again, such as a next page, as searching again', async () => {
    const s = await deepScores([
      searchFor(1, ['digital veiledning'], 'kudos:mentor'),
      searchFor(2, [' Digital veiledning'], 'kudos:old'),
      result(3),
    ]);

    expect(s['research.searched-again']?.value).toBe(0);
    expect(s['research.searched-again']?.reason).toContain('found 1 documents');
  });

  it('treats a first search that finds no gold document as thin, however many it finds', async () => {
    const s = await deepScores([searchFor(1, ['q'], 'kudos:a', 'kudos:b', 'kudos:c'), result(2)]);

    expect(s['research.searched-again']).toMatchObject({ value: 0 });
    expect(s['research.searched-again']?.reason).toContain('no gold document');
  });

  it('holds a case that marks its first search thin to searching again', async () => {
    const thin = testCase.parse({
      ...deep,
      expected: {
        ...deep.expected,
        research: { ...deep.expected.research, firstSearchThin: true },
      },
    });
    const s = await deepScores(
      [searchFor(1, ['q'], 'kudos:chat', 'kudos:norsk', 'kudos:x'), result(2)],
      undefined,
      thin,
    );

    expect(s['research.searched-again']?.value).toBe(0);
    expect(s['research.searched-again']?.reason).toContain('the case marks');
  });

  it('does not score searching again when the first search found gold and enough documents', async () => {
    const s = await deepScores([
      searchFor(1, ['q'], 'kudos:chat', 'kudos:norsk', 'kudos:x'),
      result(2),
    ]);

    expect(s['research.searched-again']?.state).toBe('not-applicable');
  });

  it('does not score searching again when the run reports no searches', async () => {
    const s = await deepScores([read(1, 'kudos:chat'), result(2)]);

    expect(s['research.searched-again']?.state).toBe('not-applicable');
  });

  it('refuses more than six sub-questions on a research expectation', () => {
    const base = veiledning.expected.research;
    const question = { question: 'q', pattern: 'q' };
    const parse = (n: number) =>
      testCase.safeParse({
        ...veiledning,
        expected: {
          ...veiledning.expected,
          research: { ...base, subQuestions: Array.from({ length: n }, () => question) },
        },
      }).success;

    expect(parse(6)).toBe(true);
    expect(parse(7)).toBe(false);
  });
});

describe('entity recall', () => {
  const sykefravaer = testCase.parse({
    id: 'cmp',
    split: 'validation',
    input: 'Lag en tabell over sykefraværet i 2024 for Skatteetaten, Politiet og UDI.',
    type: 'criteria',
    expected: {
      criteria: { criteria: 'Ett tall eller et tydelig ikke funnet per virksomhet' },
      research: {
        scope: { types: ['Årsrapport'], years: { from: 2024, to: 2024 } },
        entities: [
          { name: 'Skatteetaten' },
          { name: 'Politiet', aliases: ['Politidirektoratet'] },
          { name: 'UDI', aliases: ['Utlendingsdirektoratet'] },
        ],
      },
    },
  });
  const recall = async (answer: string, figures: Figure[] = [], c = sykefravaer) =>
    (await scores([result(1)], answer, figures, c))['research.entity-recall'];
  const table = (rows: Record<string, string>[]): Figure => ({
    title: { nb: 'T', en: 'T' },
    origin: 'extracted',
    table: {
      columns: [
        { key: 'org', label: { nb: 'Virksomhet', en: 'Organisation' } },
        { key: 'value', label: { nb: 'Sykefravær', en: 'Sick leave' } },
      ],
      rows,
    },
    source: { cite: { nb: 'Kilde', en: 'Source' } },
  });

  it('scores entity recall as the share of expected entities the answer gives a figure or an explicit not found for', async () => {
    const s = await recall(
      'Skatteetaten hadde 5,7 prosent [1].\nPolitiet hadde 6,1 prosent [2].\nUDIs årsrapport oppgir ikke noe tall for sykefraværet.',
    );

    expect(s).toMatchObject({ value: 1, details: { entities: 3, covered: 3 } });
  });

  it('counts an entity never named as silently missing, and one named without a figure or a not found as unanswered', async () => {
    const s = await recall('Skatteetaten hadde 5,7 prosent [1].\nPolitiet jobber med tiltak.');

    expect(s).toMatchObject({ value: 1 / 3, details: { silent: 1, unanswered: 1 } });
    expect(s?.reason).toContain('not named at all: UDI');
    expect(s?.reason).toContain('named without a figure or a not found: Politiet');
  });

  it('does not count a year, a page or a citation marker as a figure', async () => {
    const s = await recall('Politiet omtaler sykefravær i 2024 på s. 68 [3].');

    expect(s?.details).toMatchObject({ unanswered: 1, covered: 0 });
  });

  it('reads from each entity to the next one when a sentence names several', async () => {
    const s = await recall(
      'Skatteetaten hadde 5,7 prosent, Politiet 6,1 prosent og UDI har tiltak.',
    );

    expect(s).toMatchObject({ value: 2 / 3, details: { unanswered: 1 } });
    expect(s?.reason).toContain('UDI');
  });

  it('counts a filled row of a table part, but not an empty one', async () => {
    const s = await recall('Se tabellen.', [
      table([
        { org: 'Skatteetaten', value: '5,7 %' },
        { org: 'Politiet', value: '' },
      ]),
    ]);

    expect(s).toMatchObject({ value: 1 / 3, details: { covered: 1, unanswered: 1, silent: 1 } });
  });

  it('holds an entity the case expects no figure for to an explicit not found, and flags a figure for it', async () => {
    const none = testCase.parse({
      ...sykefravaer,
      expected: {
        ...sykefravaer.expected,
        research: {
          ...sykefravaer.expected.research,
          entities: [{ name: 'UDI', notFound: true, note: 'Årsrapporten har ikke tallet' }],
        },
      },
    });

    expect((await recall('UDI hadde 4,2 prosent [1].', [], none))?.reason).toContain(
      'a figure where the case expects none: UDI',
    );
    expect((await recall('UDI oppgir ikke sykefraværet.', [], none))?.value).toBe(1);
  });

  it("matches an entity's aliases and the genitive of its name", async () => {
    const s = await recall(
      'Skatteetatens sykefravær var 5,7 prosent.\nPolitidirektoratet melder 6,1.\nUtlendingsdirektoratet: fant ikke tallet.',
    );

    expect(s?.value).toBe(1);
  });

  it('takes the organisations of the scope as the entities when the case lists none', async () => {
    const scoped = testCase.parse({
      ...sykefravaer,
      expected: {
        ...sykefravaer.expected,
        research: {
          scope: { orgs: ['Skatteetaten', 'Mattilsynet'] },
        },
      },
    });

    expect(await recall('Skatteetaten hadde 5,7 prosent.', [], scoped)).toMatchObject({
      value: 0.5,
      details: { entities: 2 },
    });
  });

  it('accepts entities without gold documents, and leaves document and key fact recall out', async () => {
    const s = await scores([result(1)], 'Skatteetaten 5,7.', [], sykefravaer);

    expect(s['research.document-recall']?.state).toBe('not-applicable');
    expect(s['research.key-fact-recall']?.state).toBe('not-applicable');
    expect(s['research.entity-recall']?.state).toBe('scored');
  });

  it('leaves entity recall out when the case names neither entities nor organisations', async () => {
    expect((await scores([result(1)]))['research.entity-recall']?.state).toBe('not-applicable');
  });
});

describe('research gates', () => {
  const registry = new Map(researchGates);
  const run = (values: Record<string, number>): EvalRun => ({
    id: 'r',
    testSet: { tenant: '991825827', id: 'ka-research', version: 1 },
    capability: 'c',
    splits: ['validation'],
    repeats: 1,
    startedAt: '2026-12-05T10:00:00Z',
    endedAt: '2026-12-05T10:10:00Z',
    provenance: { commit: 'c', data: 'd', servedModels: ['m'], judges: [], services: ['s'] },
    results: [
      {
        case: 'a',
        split: 'validation',
        repeat: 0,
        task: 't',
        tags: [],
        scores: Object.entries(values).map(([metric, value]) => ({
          evaluator: 'research',
          version: '1',
          metric,
          value,
          applicable: true,
          state: 'scored' as const,
        })),
      },
    ],
    metrics: {},
    byTag: {},
    incomplete: [],
  });
  const gate = (name: string, values: Record<string, number>) =>
    evaluateGates({
      evaluation: { testSets: ['ka-research'], gates: [name] },
      registry,
      candidate: new Map([['ka-research', run(values)]]),
    }).results[0];

  it('blocks a run that reads below 0.85 document precision', () => {
    expect(
      gate('research-document-precision', { 'research.document-precision': 0.8 }),
    ).toMatchObject({ pass: false, blocking: true });
    expect(gate('research-document-precision', { 'research.document-precision': 0.9 })?.pass).toBe(
      true,
    );
  });

  it('blocks a run that reads a single document outside the stated scope', () => {
    expect(gate('research-scope-adherence', { 'research.scope-adherence': 0.95 })?.pass).toBe(
      false,
    );
    expect(gate('research-scope-adherence', { 'research.scope-adherence': 1 })?.pass).toBe(true);
  });

  it('blocks a run where an answer did not reach the user', () => {
    expect(gate('research-delivered', { 'research.delivered': 0 })?.pass).toBe(false);
  });

  it('holds cell support to 0.9 and key facts and recall to no decrease from the baseline', () => {
    expect(registry.get('research-cell-support')).toMatchObject({
      metric: 'judge.cell-support',
      threshold: 0.9,
    });
    expect(registry.get('research-key-fact-recall')?.kind).toBe('no-decrease');
    expect(registry.get('research-document-recall')?.kind).toBe('no-decrease');
  });

  it('blocks a run that does not search again after a thin first search', () => {
    expect(gate('research-searched-again', { 'research.searched-again': 0.5 })).toMatchObject({
      pass: false,
      blocking: true,
    });
    expect(gate('research-searched-again', { 'research.searched-again': 1 })?.pass).toBe(true);
  });

  it('holds entity recall to no decrease from the baseline', () => {
    expect(registry.get('research-entity-recall')).toMatchObject({
      metric: 'research.entity-recall',
      kind: 'no-decrease',
    });
  });

  it('holds sub-question coverage to no decrease from the baseline', () => {
    expect(registry.get('research-sub-question-coverage')).toMatchObject({
      metric: 'research.sub-question-coverage',
      kind: 'no-decrease',
    });
  });
});

describe('the research test set', () => {
  const set = parseTestSetYaml(
    readFileSync(join(import.meta.dirname, '..', 'testsets', 'ka-research.yaml'), 'utf8'),
  );
  const research = set.spec.cases.map((c) => c.expected.research);

  it('has about twenty research cases, each with gold documents, a scope and key facts, all marked for review', () => {
    expect(set.spec.cases.length).toBeGreaterThanOrEqual(18);
    expect(
      research.every((r) => r !== undefined && r.gold.length > 0 && r.keyFacts.length > 0),
    ).toBe(true);
    expect(set.spec.cases.every((c) => c.needsReview && c.tags.includes('research'))).toBe(true);
    expect(set.spec.provenance).toMatchObject({ status: 'draft', reviewer: '' });
  });

  it('turns on the research checks, cell support and claim support that the research gates read', () => {
    expect(set.spec.evaluators?.map((e) => e.id).sort()).toEqual([
      'cell-support',
      'claim-support',
      'research',
    ]);
  });

  it('keys every gold and tempting document by its Kudos UUID', () => {
    const ids = research.flatMap((r) =>
      [...(r?.gold ?? []), ...(r?.tempting ?? [])].flatMap((d) => [
        d.document,
        ...(d.copies ?? []),
      ]),
    );
    expect(ids.filter((id) => !/^kudos:[0-9a-f-]{36}$/.test(id))).toEqual([]);
  });

  it('holds the digital guidance case to evaluations from 2022 to 2024, with teacher mentoring as a tempting document', () => {
    const c = set.spec.cases.find((x) => x.id === 'dr-digital-veiledning-2022-2024')?.expected
      .research;
    expect(c?.scope).toEqual({ types: ['Evaluering'], years: { from: 2022, to: 2024 } });
    expect(c?.tempting.length).toBeGreaterThanOrEqual(2);
  });

  it('has depth cases with at least two sub-questions each, and marks the first search of the digital guidance case thin', () => {
    const depth = set.spec.cases.filter((c) => c.tags.includes('depth'));
    expect(depth.length).toBeGreaterThanOrEqual(3);
    for (const c of depth) expect(c.expected.research?.subQuestions?.length).toBeGreaterThan(1);
    expect(
      set.spec.cases.find((x) => x.id === 'dr-digital-veiledning-2022-2024')?.expected.research
        ?.firstSearchThin,
    ).toBe(true);
  });

  it('has multi-agency annual report cases whose gold covers every agency in the scope', () => {
    const multi = set.spec.cases.filter((c) => c.tags.includes('multi-agency'));
    expect(multi.length).toBeGreaterThanOrEqual(3);
    for (const c of multi) {
      const r = c.expected.research;
      expect(new Set(r?.gold.map((d) => d.org))).toEqual(new Set(r?.scope.orgs));
    }
  });

  it('keeps every gold document inside its own case scope', () => {
    const outside = set.spec.cases.flatMap((c) =>
      (c.expected.research?.gold ?? [])
        .filter((d) => c.expected.research && inScope(d, c.expected.research.scope) !== true)
        .map((d) => `${c.id} ${d.document}`),
    );
    expect(outside).toEqual([]);
  });
});

describe('the comparison test set', () => {
  const set = parseTestSetYaml(
    readFileSync(
      join(import.meta.dirname, '..', 'testsets', 'ka-research-comparison.yaml'),
      'utf8',
    ),
  );

  it('has eight to ten comparison cases, each naming at least two entities, all drafts for review', () => {
    expect(set.spec.cases.length).toBeGreaterThanOrEqual(8);
    expect(set.spec.cases.length).toBeLessThanOrEqual(10);
    for (const c of set.spec.cases) {
      expect(c.needsReview).toBe(true);
      expect(c.tags).toContain('comparison');
      expect(c.expected.research?.entities?.length).toBeGreaterThanOrEqual(2);
    }
    expect(set.spec.provenance).toMatchObject({ status: 'draft', reviewer: '' });
  });

  it('invents no expected figures: no case has key facts', () => {
    expect(set.spec.cases.every((c) => c.expected.research?.keyFacts.length === 0)).toBe(true);
  });

  it('holds the sick leave case to all seven agencies, with UDI expected as not found', () => {
    const c = set.spec.cases.find((x) => x.id === 'cmp-sykefravaer-2024-sju-virksomheter');
    const entities = c?.expected.research?.entities ?? [];

    expect(entities.map((e) => e.name)).toEqual([
      'Skatteetaten',
      'Politiet',
      'Statens vegvesen',
      'Lånekassen',
      'Brønnøysundregistrene',
      'Mattilsynet',
      'UDI',
    ]);
    expect(entities.find((e) => e.name === 'UDI')).toMatchObject({ notFound: true });
    expect(c?.tags).toContain('smoke');
  });

  it('marks exactly eight cases for the smoke run', () => {
    expect(set.spec.cases.filter((c) => c.tags.includes('smoke'))).toHaveLength(8);
  });
});
