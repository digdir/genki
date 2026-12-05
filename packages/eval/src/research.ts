import { figuresOf, type Event } from '@genai/contracts';
import type { Evaluator } from './evaluators.js';
import type { Observation } from './observe.js';
import { compilePattern } from './pattern.js';
import type { Gate, ResearchDocument, ResearchExpectation, Score, TestCase } from './schema.js';

export const researchChecksId = 'research';
export const researchChecksVersion = '1';

export const researchMetrics = {
  documentPrecision: 'research.document-precision',
  documentRecall: 'research.document-recall',
  scopeAdherence: 'research.scope-adherence',
  keyFactRecall: 'research.key-fact-recall',
  delivered: 'research.delivered',
} as const;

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
          delivered,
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
      const missing = research.keyFacts.filter(
        (f) => !texts.some((t) => compilePattern(f.pattern).test(t)),
      );
      const noReads = 'the run reports no documents read';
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
        score(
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
        score(
          researchMetrics.keyFactRecall,
          (research.keyFacts.length - missing.length) / research.keyFacts.length,
          missing.length > 0
            ? `missing or uncited: ${missing.map((f) => f.fact).join(' | ')}`
            : undefined,
          { facts: research.keyFacts.length, found: research.keyFacts.length - missing.length },
        ),
        delivered,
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
  researchGate('research-delivered', researchMetrics.delivered, 'threshold', 1),
];
