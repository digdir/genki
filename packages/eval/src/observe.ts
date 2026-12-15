import type { Event, Part } from '@genai/contracts';
import type { SourceRef } from './schema.js';

/** A hit as it is matched: a source, with the last page of a chunk that runs over several. */
export interface HitRef extends SourceRef {
  pageEnd?: number;
}

export interface ObservedSource extends HitRef {
  url?: string;
  title?: string;
  text?: string;
}

export interface ObservedDecision {
  rule?: string;
  question: string;
  answer: string;
  probability?: number;
  refusal: boolean;
  outcome?: string;
}

export interface Observation {
  answer: string;
  /** Every hit the run reported: its search notices first, then the sources it returned. */
  retrieved: ObservedSource[];
  /** The sources the run returned, in their order; left out when it returned no sources part. */
  returned?: ObservedSource[];
  citations: ObservedSource[];
  markers?: number[];
  noAnswer?: boolean;
  fields?: Record<string, unknown>;
  decisions?: ObservedDecision[];
  /** The parts the case answered, as a sink receives them, for a judge that reads a path in them. */
  parts?: Part[];
  events?: Event[];
}

export type Observe = (parts: Part[], events: Event[]) => Observation;

const asSources = (value: unknown): ObservedSource[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((v) => {
    if (typeof v !== 'object' || v === null) return [];
    const s = v as Record<string, unknown>;
    const chunkId =
      typeof s.chunkId === 'string' ? s.chunkId : typeof s.id === 'string' ? s.id : undefined;
    const document = typeof s.document === 'string' ? s.document : undefined;
    if (chunkId === undefined && document === undefined) return [];
    return [
      {
        ...(chunkId === undefined ? {} : { chunkId }),
        ...(document === undefined ? {} : { document }),
        ...(typeof s.position === 'number' ? { position: s.position } : {}),
        ...(typeof s.page === 'number' ? { page: s.page } : {}),
        ...(typeof s.pageEnd === 'number' ? { pageEnd: s.pageEnd } : {}),
        ...(typeof s.url === 'string' ? { url: s.url } : {}),
        ...(typeof s.title === 'string' ? { title: s.title } : {}),
        ...(typeof s.text === 'string' ? { text: s.text } : {}),
      },
    ];
  });
};

const besideTheAnswer = new Set([
  'application/vnd.genai.sources+json',
  'application/vnd.genai.retrieval+json',
  'application/vnd.genai.provenance+json',
]);

export const defaultObserve: Observe = (parts, events) => {
  const answer = parts
    .flatMap((p) => (p.body.kind === 'text' ? [p.body.text] : []))
    .join('\n')
    .trim();
  // Sources, retrieval and the guard's provenance ride beside any answer, never as its fields.
  const json = parts.flatMap((p) =>
    p.body.kind === 'json' && !besideTheAnswer.has(p.mime) ? [p.body.json] : [],
  );
  const fields = json.find(
    (j): j is Record<string, unknown> => typeof j === 'object' && j !== null && !Array.isArray(j),
  );
  const sourceParts = parts.flatMap((p) =>
    p.mime === 'application/vnd.genai.sources+json' && p.body.kind === 'json'
      ? [asSources((p.body.json as { sources?: unknown } | null)?.sources)]
      : [],
  );
  const retrieved = [
    ...events.flatMap((e) => {
      const d = e.data as { kind?: string; hits?: unknown } | undefined;
      return e.type === 'kernel.notice' && d?.kind === 'retrieval' ? asSources(d.hits) : [];
    }),
    ...parts.flatMap((p) => asSources(p.meta?.retrieved)),
    ...sourceParts.flat(),
  ];
  const citations = parts.flatMap((p) => asSources(p.meta?.citations));
  const markers = parts.flatMap((p) =>
    Array.isArray(p.meta?.citations)
      ? (p.meta.citations as unknown[]).flatMap((c) => {
          const index = (c as { index?: unknown } | null)?.index;
          return typeof index === 'number' ? [index] : [];
        })
      : [],
  );
  const decisions = events.flatMap((e): ObservedDecision[] => {
    const d = e.data as Record<string, unknown> | undefined;
    if (e.type !== 'kernel.notice' || d?.kind !== 'decision') return [];
    return [
      {
        ...(typeof d.rule === 'string' ? { rule: d.rule } : {}),
        question: String(d.question ?? ''),
        answer: String(d.answer ?? ''),
        ...(typeof d.probability === 'number' ? { probability: d.probability } : {}),
        refusal: d.refusal === true,
        ...(typeof d.outcome === 'string' ? { outcome: d.outcome } : {}),
      },
    ];
  });
  return {
    answer,
    retrieved,
    ...(sourceParts.length > 0 ? { returned: sourceParts.flat() } : {}),
    citations,
    ...(markers.length ? { markers } : {}),
    ...(parts.some((p) => p.meta?.noAnswer === true) ? { noAnswer: true } : {}),
    ...(fields ? { fields } : {}),
    ...(decisions.length ? { decisions } : {}),
  };
};

export const sameSource = (expected: SourceRef, actual: HitRef) => {
  if (expected.chunkId !== undefined && actual.chunkId !== undefined) {
    if (expected.chunkId === actual.chunkId) return true;
    // A copy into another engine gives chunks new ids and keeps their document and position, so a
    // chunk id that differs is matched by those, never by the document alone.
    if (expected.position === undefined) return false;
  }
  if (expected.document === undefined || actual.document === undefined) return false;
  // An index from before the source renumbered names the document by its earlier id.
  if (expected.document !== actual.document && expected.earlierDocument !== actual.document)
    return false;
  // An index that knows pages is held to the page, any from the hit's first to its last, and not to
  // the position: its chunks need not be numbered as in the index the source was written from.
  if (expected.page !== undefined && actual.page !== undefined)
    return expected.page >= actual.page && expected.page <= (actual.pageEnd ?? actual.page);
  // An index without pages is held to the position, or matched by document when there is none.
  return expected.position === undefined || expected.position === actual.position;
};
