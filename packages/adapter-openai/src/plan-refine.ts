import {
  planFrom,
  planOf,
  type Figure,
  type Part,
  type ResearchPlan,
  type ResearchScope,
} from '@genai/contracts';
import type { StoredSource } from './app.js';
import type { SourceExcerpt } from './sources.js';

export const planField = 'genai_plan';
export const refineField = 'genai_refine';

export const refineAsks = ['shorter', 'longer', 'bullets', 'table', 'scope'] as const;
export type RefineAsk = (typeof refineAsks)[number];

export interface RefineRequest {
  of: string;
  ask: RefineAsk;
  scope?: string;
}

export interface CitedAnswer {
  text: string;
  sources: StoredSource[];
  figures?: Figure[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const readPlan = (
  body: Record<string, unknown>,
): { plan?: ResearchPlan } | { error: string } => {
  const raw = body[planField];
  if (raw === undefined) return {};
  const plan = planOf(raw);
  return plan ? { plan } : { error: '`genai_plan` needs at least one question.' };
};

export const readRefine = (
  body: Record<string, unknown>,
): { refine?: RefineRequest } | { error: string } => {
  const raw = body[refineField];
  if (raw === undefined) return {};
  if (!isRecord(raw) || typeof raw.of !== 'string' || raw.of.trim() === '')
    return { error: '`genai_refine.of` must name the task of an earlier answer.' };
  if (!refineAsks.includes(raw.ask as RefineAsk))
    return { error: `\`genai_refine.ask\` must be one of ${refineAsks.join(', ')}.` };
  const scope = typeof raw.scope === 'string' ? raw.scope.trim().slice(0, 100) : '';
  if (raw.ask === 'scope' && !scope)
    return { error: '`genai_refine.scope` is needed when `ask` is scope.' };
  return {
    refine: { of: raw.of.trim(), ask: raw.ask as RefineAsk, ...(scope ? { scope } : {}) },
  };
};

const scopeOfPlanLines = (plan: ResearchPlan) => [
  ...(plan.scope.types?.length ? [`${plan.scope.types.join(', ')}`] : []),
  ...(plan.scope.bodies?.length ? [`${plan.scope.bodies.join(', ')}`] : []),
  ...(plan.scope.years?.length ? [`${plan.scope.years.join(', ')}`] : []),
];

const yearsLine = ({ from, to }: { from?: number; to?: number }) =>
  from === to ? String(from) : `${from ?? ''}-${to ?? ''}`;

const scopeLines = (scope: ResearchScope) => [
  scope.brief,
  ...(scope.term ? [`«${scope.term}»`] : []),
  ...scope.include.map((rule) => `+ ${rule}`),
  ...scope.exclude.map((rule) => `× ${rule}`),
  ...(scope.filters.types?.length ? [scope.filters.types.join(', ')] : []),
  ...(scope.filters.orgs?.length ? [scope.filters.orgs.join(', ')] : []),
  ...(scope.filters.years ? [yearsLine(scope.filters.years)] : []),
];

/** The question with the plan written out, so the input checks and the thread read it as text. */
export const planQuery = (question: string, plan: ResearchPlan) =>
  [
    question.trim(),
    ...(plan.research?.question && !question.includes(plan.research.question)
      ? [plan.research.question]
      : []),
    ...plan.questions.filter((q) => !question.includes(q)).map((q) => `- ${q}`),
    ...(plan.research ? scopeLines(plan.research) : scopeOfPlanLines(plan)),
  ]
    .filter(Boolean)
    .join('\n');

const firstMarker = (markers: string[] | undefined) =>
  Math.min(...(markers ?? []).map(Number).filter(Number.isFinite), Number.POSITIVE_INFINITY);

const citesExcerpts = (sources: StoredSource[]) =>
  sources.some((s) => s.markers?.length || s.excerpts.some((e) => e.markers?.length));

const linkOf = (excerpt: SourceExcerpt) => {
  if (!excerpt.url) return {};
  if (excerpt.page !== undefined) return { fileUrl: excerpt.url };
  const hash = excerpt.url.indexOf('#');
  if (hash < 0) return {};
  try {
    return { elementId: decodeURIComponent(excerpt.url.slice(hash + 1)) };
  } catch {
    return {};
  }
};

const sameType = (scope: string) => (type: string | undefined) =>
  type?.trim().toLocaleLowerCase('nb') === scope.trim().toLocaleLowerCase('nb');

const pageNote = String.raw`(?: \((?:s\.|side|p\.) [^)]{1,40}\))?`;

const marker = new RegExp(String.raw` ?\[(\d{1,3})\](?!\()${pageNote}`, 'g');

/** What refine@1 reads: the earlier answer and the excerpts it cited, from the caller's own thread. */
export const refineInput = (earlier: CitedAnswer, refine: RefineRequest) => {
  const citeBy = citesExcerpts(earlier.sources) ? 'excerpt' : 'document';
  const kept = (source: StoredSource) =>
    refine.ask !== 'scope' || !refine.scope || sameType(refine.scope)(source.document_type);
  const chunks = earlier.sources.flatMap((source, s) =>
    earlier.figures?.length || !kept(source)
      ? []
      : source.excerpts.map((excerpt, e) => ({
          marker: firstMarker(excerpt.markers),
          markers: excerpt.markers ?? [],
          chunk: {
            chunkId: excerpt.chunk_id || `${source.document_id ?? `source-${s}`}:${e}`,
            content: excerpt.text,
            title: source.title,
            ...(source.url ? { url: source.url } : {}),
            ...(source.document_id ? { document: source.document_id } : {}),
            ...(excerpt.position === undefined ? {} : { position: excerpt.position }),
            ...(excerpt.heading ? { headers: excerpt.heading.split(' › ') } : {}),
            ...(excerpt.page === undefined ? {} : { page: excerpt.page }),
            ...(excerpt.page_end === undefined ? {} : { pageEnd: excerpt.page_end }),
            ...linkOf(excerpt),
            ...(excerpt.regions ? { regions: excerpt.regions } : {}),
            ...(source.document_type ? { documentType: source.document_type } : {}),
            ...(source.publisher ? { publisher: source.publisher } : {}),
            ...(source.published_at ? { publishedAt: source.published_at } : {}),
            ...(source.version ? { version: source.version } : {}),
            ...(source.concerned_year === undefined
              ? {}
              : { concernedYear: source.concerned_year }),
            ...(source.kind ? { kind: source.kind } : {}),
            ...(source.credit ? { credit: source.credit } : {}),
            ...(source.own ? { own: source.own } : {}),
          },
        })),
  );
  const ordered = citeBy === 'excerpt' ? chunks.sort((a, b) => a.marker - b.marker || 0) : chunks;
  const shown = new Map<number, number>();
  if (citeBy === 'excerpt')
    ordered.forEach((c, i) => {
      for (const marker of c.markers) shown.set(Number(marker), i + 1);
    });
  else
    earlier.sources.forEach((source, i) => {
      if (kept(source)) shown.set(source.index ?? i + 1, shown.size + 1);
    });
  return {
    ask: refine.ask,
    ...(refine.scope ? { scope: refine.scope } : {}),
    citeBy,
    text: earlier.text.replace(marker, (whole, n: string) => {
      const next = shown.get(Number(n));
      return next === undefined ? '' : whole.replace(`[${n}]`, `[${next}]`);
    }),
    chunks: ordered.map((c) => c.chunk),
  };
};

export const planOfParts = (parts: Part[]) => {
  const plan = planFrom(parts);
  return plan ? { plan } : {};
};
