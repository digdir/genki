import { figuresOf, type Event } from '@genai/contracts';
import type { Evaluator } from './evaluators.js';
import type { Observation } from './observe.js';
import { compilePattern } from './pattern.js';
import type {
  Gate,
  ResearchDocument,
  ResearchEntity,
  ResearchExpectation,
  Score,
  TestCase,
} from './schema.js';

export const researchChecksId = 'research';
export const researchChecksVersion = '3';

export const researchMetrics = {
  documentPrecision: 'research.document-precision',
  documentRecall: 'research.document-recall',
  scopeAdherence: 'research.scope-adherence',
  keyFactRecall: 'research.key-fact-recall',
  entityRecall: 'research.entity-recall',
  delivered: 'research.delivered',
  subQuestionCoverage: 'research.sub-question-coverage',
  searchedAgain: 'research.searched-again',
} as const;

export const thinSearchBelow = 3;

const recordOf = (value: unknown) =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

const noticeOf = (event: Event) =>
  event.type === 'kernel.notice' ? recordOf(event.data) : undefined;

const documentOf = (value: unknown) => {
  const item = recordOf(value);
  if (!item) return undefined;
  if (typeof item.document === 'string') return item.document;
  const doc = recordOf(item.doc);
  if (doc && typeof doc.id === 'string') return doc.id;
  return typeof item.id === 'string' ? item.id : undefined;
};

const listOf = (value: unknown) => (Array.isArray(value) ? value : []);

export const documentsRead = (events: Event[]): string[] => {
  const read = new Set<string>();
  const listed = new Set<string>();
  const dropped = new Set<string>();
  for (const event of events) {
    const notice = noticeOf(event);
    if (!notice) continue;
    if (notice.kind === 'read' || (notice.kind === 'retrieval' && notice.queries === undefined))
      for (const chunk of listOf(notice.kind === 'read' ? notice.chunks : notice.hits)) {
        const id = recordOf(chunk)?.document;
        if (typeof id === 'string') read.add(id);
      }
    if (notice.kind === 'documents')
      for (const doc of listOf(notice.documents)) {
        const id = documentOf(doc);
        if (id) listed.add(id);
      }
    for (const doc of listOf(notice.dropped)) {
      const id = documentOf(doc);
      if (id) dropped.add(id);
    }
  }
  return [...(read.size > 0 ? read : listed)].filter((id) => !dropped.has(id));
};

const stringsOf = (value: unknown) =>
  listOf(value).filter((v): v is string => typeof v === 'string');

export const searchRounds = (events: Event[]) =>
  events.flatMap((event) => {
    const notice = noticeOf(event);
    if (notice?.kind !== 'retrieval' || !Array.isArray(notice.queries)) return [];
    const documents = new Set(
      listOf(notice.hits).flatMap((hit) => {
        const id = recordOf(hit)?.document;
        return typeof id === 'string' ? [id] : [];
      }),
    );
    return [{ queries: stringsOf(notice.queries), documents }];
  });

export const runCoverage = (events: Event[]) => {
  let last: { questions: number; uncovered: string[] } | undefined;
  for (const event of events) {
    const data = event.type === 'kernel.notice' ? recordOf(event.data) : undefined;
    if (
      data?.stage === 'plan-coverage' &&
      typeof data.questions === 'number' &&
      Array.isArray(data.uncovered)
    )
      last = { questions: data.questions, uncovered: stringsOf(data.uncovered) };
  }
  return last;
};

const sameQuery = (query: string) => query.trim().toLocaleLowerCase('nb');

const idsOf = (doc: ResearchDocument) => [doc.document, ...(doc.copies ?? [])];

const known = (research: ResearchExpectation) => {
  const byId = new Map<string, { doc: ResearchDocument; gold: boolean }>();
  for (const doc of research.tempting)
    for (const id of idsOf(doc)) byId.set(id, { doc, gold: false });
  for (const doc of research.gold) for (const id of idsOf(doc)) byId.set(id, { doc, gold: true });
  return byId;
};

export const inScope = (
  doc: ResearchDocument,
  scope: ResearchExpectation['scope'],
): boolean | undefined => {
  if (doc.inScope !== undefined) return doc.inScope;
  const checks: (boolean | undefined)[] = [];
  if (scope.types?.length)
    checks.push(doc.type === undefined ? undefined : scope.types.includes(doc.type));
  if (scope.years && (scope.years.from !== undefined || scope.years.to !== undefined))
    checks.push(
      doc.year === undefined
        ? undefined
        : doc.year >= (scope.years.from ?? -Infinity) && doc.year <= (scope.years.to ?? Infinity),
    );
  if (scope.orgs?.length)
    checks.push(doc.org === undefined ? undefined : scope.orgs.includes(doc.org));
  if (checks.includes(false)) return false;
  return checks.includes(undefined) ? undefined : true;
};

const sentencesOf = (text: string) =>
  text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== '');

const citedTexts = (o: Observation) => {
  const sentences = sentencesOf(o.answer).filter((s) => /\[\d{1,4}\]/.test(s));
  const cells: string[] = [];
  for (const figure of figuresOf(o.parts ?? [])) {
    if (figure.origin !== 'extracted') continue;
    figure.table.rows.forEach((row, r) => {
      for (const column of figure.table.columns) {
        const value = row[column.key];
        if (value === null || value === undefined || value === '') continue;
        if ((figure.table.cites?.[String(r)]?.[column.key] ?? []).length > 0)
          cells.push(String(value));
      }
    });
  }
  return [...sentences, ...cells];
};

const figureRows = (o: Observation) =>
  figuresOf(o.parts ?? []).flatMap((figure) =>
    figure.table.rows.map((row) =>
      figure.table.columns
        .map((column) => row[column.key])
        .filter((value) => value !== null && value !== undefined && value !== '')
        .map(String)
        .join(' | '),
    ),
  );

export const notFoundPattern =
  /\b(?:ikke (?:oppgitt|funnet|rapportert|omtalt|nevnt|tilgjengelig|noe tall|tall)|(?:oppgir|oppgis|finner|rapporterer|omtaler|nevner|dekker) ikke|fant (?:ikke|ingen)|ingen tall|(?:tall|tallet|data) mangler|mangler tall|not (?:found|reported|stated)|no figure|does not report)\b/iu;

const withoutYearsPagesAndMarkers = (text: string) =>
  text
    .replace(/\[\d{1,4}\]/g, ' ')
    .replace(/\b(?:s|side|sidene|p|pp|page)\.?\s*\d+(?:\s*[-–]\s*\d+)?/giu, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ');

export const statesFigure = (text: string) => /\d/.test(withoutYearsPagesAndMarkers(text));

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const mentionOf = (entity: ResearchEntity) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${[entity.name, ...(entity.aliases ?? [])]
      .map(escaped)
      .join('|')})s?(?![\\p{L}\\p{N}])`,
    'giu',
  );

export const expectedEntities = (research: ResearchExpectation): ResearchEntity[] =>
  research.entities ?? (research.scope.orgs ?? []).map((name) => ({ name }));

export interface EntityCoverage {
  covered: string[];
  silent: string[];
  unanswered: string[];
  invented: string[];
}

export const entityCoverage = (entities: ResearchEntity[], texts: string[]): EntityCoverage => {
  const units = texts
    .flatMap((text) => text.split(/\n+|(?<=[.!?])\s+(?=\p{Lu})/u))
    .map((unit) => unit.trim())
    .filter((unit) => unit !== '');
  const mentions = entities.map(mentionOf);
  const segmentsOf = (index: number) =>
    units.flatMap((unit) => {
      const found = mentions.flatMap((mention, e) =>
        [...unit.matchAll(mention)].map((m) => ({ e, start: m.index })),
      );
      const own = found.filter((m) => m.e === index);
      if (own.length === 0) return [];
      if (found.every((m) => m.e === index)) return [unit];
      return own.map((m) => {
        const next = found
          .filter((other) => other.e !== index && other.start > m.start)
          .reduce((end, other) => Math.min(end, other.start), unit.length);
        return unit.slice(m.start, next);
      });
    });
  const coverage: EntityCoverage = { covered: [], silent: [], unanswered: [], invented: [] };
  entities.forEach((entity, index) => {
    const segments = segmentsOf(index);
    const saysNotFound = segments.some((s) => notFoundPattern.test(s));
    const givesFigure = segments.some(statesFigure);
    if (segments.length === 0) coverage.silent.push(entity.name);
    else if (entity.notFound ? saysNotFound : saysNotFound || givesFigure)
      coverage.covered.push(entity.name);
    else if (entity.notFound && givesFigure) coverage.invented.push(entity.name);
    else coverage.unanswered.push(entity.name);
  });
  return coverage;
};

const answerTexts = (o: Observation) => [o.answer, ...figureRows(o)];

const microNokOf = (event: Event) => {
  if (event.type !== 'kernel.usage') return undefined;
  const cost = recordOf(recordOf(event.data)?.usage)?.costMicroNok;
  return typeof cost === 'number' ? cost : null;
};

export const runCost = (events: Event[]) => {
  let microNok = 0;
  let unpriced = 0;
  for (const event of events) {
    const cost = microNokOf(event);
    if (cost === null) unpriced += 1;
    else if (cost !== undefined) microNok += cost;
  }
  const times = events.map((e) => Date.parse(e.ts)).filter((t) => Number.isFinite(t));
  const seconds =
    times.length > 1 ? Math.round((Math.max(...times) - Math.min(...times)) / 100) / 10 : null;
  return { kr: Math.round(microNok / 10_000) / 100, unpricedCalls: unpriced, seconds };
};

export const researchChecks = (): Evaluator => {
  const score = (
    metric: string,
    value: number | null,
    reason?: string,
    details?: Record<string, unknown>,
  ): Score => ({
    evaluator: researchChecksId,
    version: researchChecksVersion,
    metric,
    value,
    applicable: value !== null,
    state: value === null ? 'not-applicable' : 'scored',
    ...(reason ? { reason } : {}),
    ...(details ? { details } : {}),
  });
  return {
    id: researchChecksId,
    version: researchChecksVersion,
    kind: 'deterministic',
    evaluate: async (c: TestCase, o: Observation) => {
      const events = o.events ?? [];
      const cost = runCost(events);
      const failed = events.some((e) => e.type === 'kernel.error');
      const answered =
        o.answer.trim() !== '' ||
        figuresOf(o.parts ?? []).length > 0 ||
        (o.fields !== undefined && Object.keys(o.fields).length > 0);
      const resulted = events.length === 0 || events.some((e) => e.type === 'kernel.result');
      const delivered = score(
        researchMetrics.delivered,
        answered && resulted && !failed ? 1 : 0,
        failed ? 'the run reported an error' : answered ? undefined : 'no answer reached the user',
        cost,
      );
      const research = c.expected.research;
      if (!research) {
        const reason = 'the case names no research expectation';
        return [
          score(researchMetrics.documentPrecision, null, reason),
          score(researchMetrics.documentRecall, null, reason),
          score(researchMetrics.scopeAdherence, null, reason),
          score(researchMetrics.keyFactRecall, null, reason),
          score(researchMetrics.entityRecall, null, reason),
          delivered,
          score(researchMetrics.subQuestionCoverage, null, reason),
          score(researchMetrics.searchedAgain, null, reason),
        ];
      }
      const read = documentsRead(events);
      const byId = known(research);
      const gold = read.filter((id) => byId.get(id)?.gold === true);
      const judged = read.filter((id) => byId.has(id));
      const wrong = judged.filter((id) => byId.get(id)?.gold === false);
      const unjudged = read.filter((id) => !byId.has(id));
      const goldFound = research.gold.filter((doc) => idsOf(doc).some((id) => read.includes(id)));
      const scoped = read.flatMap((id) => {
        const entry = byId.get(id);
        const verdict = entry ? inScope(entry.doc, research.scope) : undefined;
        return verdict === undefined ? [] : [{ id, inside: verdict }];
      });
      const outside = scoped.filter((s) => !s.inside).map((s) => s.id);
      const texts = citedTexts(o);
      const entities = expectedEntities(research);
      const entityCovered = entityCoverage(entities, answerTexts(o));
      const missing = research.keyFacts.filter(
        (f) => !texts.some((t) => compilePattern(f.pattern).test(t)),
      );
      const noReads = 'the run reports no documents read';
      const coverage = runCoverage(events);
      const subQuestions = research.subQuestions ?? [];
      const uncited = subQuestions.filter(
        (q) => !texts.some((t) => compilePattern(q.pattern).test(t)),
      );
      const rounds = searchRounds(events);
      const first = rounds[0];
      const goldIds = new Set(research.gold.flatMap(idsOf));
      const thin = first
        ? [
            ...(research.firstSearchThin ? ['the case marks the first search thin'] : []),
            ...(first.documents.size < thinSearchBelow
              ? [`the first search found ${first.documents.size} documents`]
              : []),
            ...(goldIds.size === 0 || [...first.documents].some((id) => goldIds.has(id))
              ? []
              : ['the first search found no gold document']),
          ]
        : [];
      const firstQueries = new Set(first?.queries.map(sameQuery) ?? []);
      const again = rounds
        .slice(1)
        .filter((r) => r.queries.some((q) => !firstQueries.has(sameQuery(q))));
      return [
        read.length === 0
          ? score(researchMetrics.documentPrecision, null, noReads)
          : judged.length === 0
            ? score(
                researchMetrics.documentPrecision,
                null,
                'no document read is gold or tempting',
                {
                  read: read.length,
                  unjudged: unjudged.length,
                },
              )
            : score(
                researchMetrics.documentPrecision,
                gold.length / judged.length,
                wrong.length > 0 ? `read wrong documents: ${wrong.join(', ')}` : undefined,
                {
                  read: read.length,
                  gold: gold.length,
                  wrong: wrong.length,
                  unjudged: unjudged.length,
                },
              ),
        research.gold.length === 0
          ? score(researchMetrics.documentRecall, null, 'the case names no gold documents')
          : score(
              researchMetrics.documentRecall,
              goldFound.length / research.gold.length,
              goldFound.length < research.gold.length
                ? `gold not read: ${research.gold
                    .filter((d) => !goldFound.includes(d))
                    .map((d) => d.title)
                    .join(' | ')}`
                : undefined,
              { found: goldFound.length, gold: research.gold.length },
            ),
        scoped.length === 0
          ? score(
              researchMetrics.scopeAdherence,
              null,
              read.length === 0 ? noReads : 'no document read has a known scope',
            )
          : score(
              researchMetrics.scopeAdherence,
              (scoped.length - outside.length) / scoped.length,
              outside.length > 0 ? `read outside the scope: ${outside.join(', ')}` : undefined,
              { judged: scoped.length, outside: outside.length },
            ),
        research.keyFacts.length === 0
          ? score(researchMetrics.keyFactRecall, null, 'the case names no key facts')
          : score(
              researchMetrics.keyFactRecall,
              (research.keyFacts.length - missing.length) / research.keyFacts.length,
              missing.length > 0
                ? `missing or uncited: ${missing.map((f) => f.fact).join(' | ')}`
                : undefined,
              { facts: research.keyFacts.length, found: research.keyFacts.length - missing.length },
            ),
        entities.length === 0
          ? score(researchMetrics.entityRecall, null, 'the case names no entities')
          : score(
              researchMetrics.entityRecall,
              entityCovered.covered.length / entities.length,
              [
                ...(entityCovered.silent.length > 0
                  ? [`not named at all: ${entityCovered.silent.join(' | ')}`]
                  : []),
                ...(entityCovered.unanswered.length > 0
                  ? [
                      `named without a figure or a not found: ${entityCovered.unanswered.join(' | ')}`,
                    ]
                  : []),
                ...(entityCovered.invented.length > 0
                  ? [`a figure where the case expects none: ${entityCovered.invented.join(' | ')}`]
                  : []),
              ].join('; ') || undefined,
              {
                entities: entities.length,
                covered: entityCovered.covered.length,
                silent: entityCovered.silent.length,
                unanswered: entityCovered.unanswered.length,
                invented: entityCovered.invented.length,
              },
            ),
        delivered,
        coverage && coverage.questions > 0
          ? score(
              researchMetrics.subQuestionCoverage,
              Math.max(0, coverage.questions - coverage.uncovered.length) / coverage.questions,
              coverage.uncovered.length > 0
                ? `the run found no source for: ${coverage.uncovered.join(' | ')}`
                : undefined,
              { from: 'run', questions: coverage.questions, uncovered: coverage.uncovered.length },
            )
          : subQuestions.length > 0
            ? score(
                researchMetrics.subQuestionCoverage,
                (subQuestions.length - uncited.length) / subQuestions.length,
                uncited.length > 0
                  ? `no cited text answers: ${uncited.map((q) => q.question).join(' | ')}`
                  : undefined,
                {
                  from: 'citations',
                  questions: subQuestions.length,
                  uncovered: uncited.length,
                },
              )
            : score(
                researchMetrics.subQuestionCoverage,
                null,
                'neither the case nor the run names sub-questions',
              ),
        !first
          ? score(researchMetrics.searchedAgain, null, 'the run reports no searches')
          : thin.length === 0
            ? score(researchMetrics.searchedAgain, null, 'the first search was not thin')
            : score(
                researchMetrics.searchedAgain,
                again.length > 0 ? 1 : 0,
                again.length > 0
                  ? undefined
                  : `no new search after a thin first one: ${thin.join(', ')}`,
                {
                  rounds: rounds.length,
                  firstDocuments: first.documents.size,
                  newRounds: again.length,
                },
              ),
      ];
    },
  };
};

const researchGate = (
  id: string,
  metric: string,
  kind: Gate['kind'],
  threshold?: number,
): [string, Gate] => [
  id,
  {
    id,
    metric,
    kind,
    ...(threshold === undefined ? {} : { threshold }),
    maxRegression: 0,
    perTag: false,
    split: 'validation',
  },
];

export const researchGates: [string, Gate][] = [
  researchGate('research-document-precision', researchMetrics.documentPrecision, 'threshold', 0.85),
  researchGate('research-document-recall', researchMetrics.documentRecall, 'no-decrease'),
  researchGate('research-scope-adherence', researchMetrics.scopeAdherence, 'threshold', 1),
  researchGate('research-cell-support', 'judge.cell-support', 'threshold', 0.9),
  researchGate('research-key-fact-recall', researchMetrics.keyFactRecall, 'no-decrease'),
  researchGate('research-entity-recall', researchMetrics.entityRecall, 'no-decrease'),
  researchGate('research-delivered', researchMetrics.delivered, 'threshold', 1),
  researchGate(
    'research-sub-question-coverage',
    researchMetrics.subQuestionCoverage,
    'no-decrease',
  ),
  researchGate('research-searched-again', researchMetrics.searchedAgain, 'threshold', 1),
];
