import {
  plainHeading,
  plainHeadingLevel,
  publicSourceUrl,
  regionsFrom,
  sourceBreadcrumb,
  type ExcerptRegion,
  type Part,
} from '@genai/contracts';

export const SOURCES_MIME = 'application/vnd.genai.sources+json';

export interface SourceRecord {
  chunkId: string;
  title?: string;
  url?: string;
  text?: string;
  headers?: string[];
  page?: number;
  pageEnd?: number;
  fileUrl?: string;
  /** Where its text is on its PDF's pages (ADR 0095). */
  regions?: ExcerptRegion[];
  /** The id of the element of its web page the chunk starts in, for a link to `#id` (issue 1351). */
  elementId?: string;
  document?: string;
  position?: number;
  version?: string | number;
  publishedAt?: string;
  publisher?: string;
  documentType?: string;
  concernedYear?: number;
  /** A source from a tool's own data, «Oppslag n» in «Kilder» (#758). */
  kind?: 'lookup';
  credit?: SourceCredit;
  /** The person's own file: one sent in this conversation, or a kept document (#1377 Q8). */
  own?: 'conversation' | 'kept';
}

/** Whom a tool's data is credited to, in the answer's language, and under which licence. */
export interface SourceCredit {
  text: string;
  licence?: string;
  url?: string;
}

const creditOf = (raw: unknown): SourceCredit | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { text, licence, url } = raw as Record<string, unknown>;
  if (typeof text !== 'string' || !text.trim()) return undefined;
  return {
    text,
    ...(typeof licence === 'string' ? { licence } : {}),
    ...(typeof url === 'string' ? { url } : {}),
  };
};

/** A tool's source keeps its kind and credit through /v1 and the stored turn. */
export const lookupOf = (record: { kind?: unknown; credit?: unknown }) => {
  if (record.kind !== 'lookup') return {};
  const credit = creditOf(record.credit);
  return { kind: 'lookup' as const, ...(credit ? { credit } : {}) };
};

export interface OwuiSource {
  source: { name: string; id: string; url: string };
  document: string[];
  metadata: { source: string; chunk_id: string; name?: string }[];
  excerpt?: string;
  index?: number;
  title: string;
  url?: string;
  document_id?: string;
  excerpts: SourceExcerpt[];
  markers?: string[];
  version?: string;
  published_at?: string;
  publisher?: string;
  document_type?: string;
  concerned_year?: number;
  kind?: 'lookup';
  credit?: SourceCredit;
  /** Present only on the person's own file: «conversation» for one sent in this chat, «kept» for a kept one. */
  own?: 'conversation' | 'kept';
}

export interface SourceExcerpt {
  chunk_id: string;
  text: string;
  position?: number;
  heading?: string;
  page?: number;
  page_end?: number;
  url?: string;
  regions?: ExcerptRegion[];
  markers?: string[];
}

/** The words a marker rests on, in its excerpt's text (W3C TextQuoteSelector, ADR 0052). */
export interface TextQuote {
  type: 'TextQuoteSelector';
  exact: string;
  prefix: string;
  suffix: string;
}

export interface AnswerMarker {
  marker: string;
  chunk_id: string;
  document: string;
  quote?: TextQuote;
  quotes?: TextQuote[];
}

const quoteOf = (raw: unknown): TextQuote | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { type, exact, prefix, suffix } = raw as Record<string, unknown>;
  if (type !== 'TextQuoteSelector') return undefined;
  return typeof exact === 'string' &&
    exact &&
    typeof prefix === 'string' &&
    typeof suffix === 'string'
    ? { type: 'TextQuoteSelector', exact, prefix, suffix }
    : undefined;
};

export const excerptLength = 300;

export const openable = (url: string | undefined) =>
  url !== undefined && /^https?:\/\//i.test(url) ? url : undefined;

export const excerptOf = (text: string | undefined, max = excerptLength): string | undefined => {
  const flat = (text ?? '')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return undefined;
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

export const provenanceOf = (record: SourceRecord) => ({
  ...(record.version === undefined || record.version === ''
    ? {}
    : { version: String(record.version) }),
  ...(record.publishedAt ? { published_at: record.publishedAt } : {}),
  ...(record.publisher ? { publisher: record.publisher } : {}),
  ...(record.documentType ? { document_type: record.documentType } : {}),
  ...(record.concernedYear ? { concerned_year: record.concernedYear } : {}),
});

export interface CitationBundle {
  citations: string[];
  sources: OwuiSource[];
}

const isRecord = (v: unknown): v is SourceRecord =>
  typeof v === 'object' && v !== null && typeof (v as { chunkId?: unknown }).chunkId === 'string';

export const sourcesOf = (parts: Part[]): SourceRecord[] =>
  parts.flatMap((p) => {
    if (p.mime !== SOURCES_MIME || p.body.kind !== 'json') return [];
    const list = (p.body.json as { sources?: unknown } | null)?.sources;
    return Array.isArray(list) ? list.filter(isRecord) : [];
  });

export interface CitedRecord {
  record: SourceRecord;
  index?: number;
  markers?: string[];
  excerptMarkers?: Map<string, string[]>;
}

interface PartCitation {
  index: number;
  chunkId: string;
  document?: string;
  quote?: unknown;
  quotes?: unknown;
}

const markedPart = (parts: Part[]) =>
  parts.find(
    (p) =>
      p.mime !== SOURCES_MIME &&
      Array.isArray((p.meta as { citations?: unknown } | undefined)?.citations),
  );

const citationsIn = (part: Part): PartCitation[] =>
  (part.meta as { citations: unknown[] }).citations
    .filter(
      (c): c is PartCitation =>
        typeof c === 'object' &&
        c !== null &&
        typeof (c as { chunkId?: unknown }).chunkId === 'string' &&
        typeof (c as { index?: unknown }).index === 'number',
    )
    .sort((a, b) => a.index - b.index);

const citesExcerpts = (part: Part) => (part.meta as { citeBy?: unknown }).citeBy === 'excerpt';

const plainMarker = /( ?)\[(\d{1,3})\](?!\()/g;

const resolvedCitations = (parts: Part[], marked: Part) => {
  const listed = new Set(sourcesOf(parts).map((r) => r.chunkId));
  return citationsIn(marked).filter((c) => listed.has(c.chunkId));
};

const orphansIn = (text: string, kept: Set<number>) =>
  [...text.matchAll(plainMarker)].map((m) => Number(m[2])).filter((n) => !kept.has(n));

export const orphanMarkersOf = (parts: Part[]): number[] => {
  const marked = markedPart(parts);
  if (!marked || marked.body.kind !== 'text' || citationsIn(marked).length === 0) return [];
  return orphansIn(marked.body.text, new Set(resolvedCitations(parts, marked).map((c) => c.index)));
};

const perExcerpt = (citations: PartCitation[]) => {
  const first = new Map<string, PartCitation>();
  const quotes = new Map<string, TextQuote[]>();
  for (const c of citations) {
    if (!first.has(c.chunkId)) first.set(c.chunkId, c);
    const quote = quoteOf(c.quote);
    const kept = quotes.get(c.chunkId) ?? [];
    if (quote && !kept.some((q) => JSON.stringify(q) === JSON.stringify(quote)))
      quotes.set(c.chunkId, [...kept, quote]);
  }
  const numbers = new Map([...first.values()].map((c, at) => [c.chunkId, at + 1]));
  return {
    renumber: new Map(citations.map((c) => [c.index, numbers.get(c.chunkId) as number])),
    citations: [...first.values()].map((c) => {
      const all = quotes.get(c.chunkId) ?? [];
      return {
        index: numbers.get(c.chunkId) as number,
        chunkId: c.chunkId,
        ...(c.document === undefined ? {} : { document: c.document }),
        ...(all[0] ? { quote: all[0] } : {}),
        ...(all.length > 1 ? { quotes: all } : {}),
      };
    }),
  };
};

const settledCache = new WeakMap<Part[], Part[]>();

export const settledParts = (parts: Part[]): Part[] => {
  const cached = settledCache.get(parts);
  if (cached) return cached;
  const marked = markedPart(parts);
  let settled = parts;
  if (marked && marked.body.kind === 'text' && citationsIn(marked).length > 0) {
    const resolved = resolvedCitations(parts, marked);
    const { renumber, citations } = citesExcerpts(marked)
      ? perExcerpt(resolved)
      : { renumber: new Map(resolved.map((c) => [c.index, c.index])), citations: resolved };
    const text = marked.body.text.replace(plainMarker, (_all, space: string, n: string) => {
      const to = renumber.get(Number(n));
      return to === undefined ? '' : `${space}[${to}]`;
    });
    const meta = { ...(marked.meta as Record<string, unknown>), citations };
    settled = parts.map((p) =>
      p === marked ? { ...p, body: { kind: 'text' as const, text }, meta } : p,
    );
  }
  settledCache.set(parts, settled);
  settledCache.set(settled, settled);
  return settled;
};

export const markersOf = (given: Part[]): AnswerMarker[] => {
  const parts = settledParts(given);
  const marked = markedPart(parts);
  if (!marked || !citesExcerpts(marked)) return [];
  const byId = new Map(sourcesOf(parts).map((r) => [r.chunkId, r]));
  return citationsIn(marked).flatMap((c) => {
    const found = byId.get(c.chunkId);
    const quote = quoteOf(c.quote);
    const quotes = Array.isArray(c.quotes) ? c.quotes.flatMap((q) => quoteOf(q) ?? []) : [];
    return found
      ? [
          {
            marker: String(c.index),
            chunk_id: c.chunkId,
            document: c.document ?? found.document ?? c.chunkId,
            ...(quote ? { quote } : {}),
            ...(quotes.length > 1 ? { quotes } : {}),
          },
        ]
      : [];
  });
};

const citedByDocument = (parts: Part[]): CitedRecord[] => {
  const byId = new Map(sourcesOf(parts).map((r) => [r.chunkId, r]));
  const groups = new Map<
    string,
    Required<Omit<CitedRecord, 'record'>> & { record: SourceRecord }
  >();
  for (const m of markersOf(parts)) {
    const group = groups.get(m.document) ?? {
      record: byId.get(m.chunk_id) as SourceRecord,
      index: Number(m.marker),
      markers: [],
      excerptMarkers: new Map<string, string[]>(),
    };
    group.markers.push(m.marker);
    group.excerptMarkers.set(m.chunk_id, [
      ...(group.excerptMarkers.get(m.chunk_id) ?? []),
      m.marker,
    ]);
    groups.set(m.document, group);
  }
  return [...groups.values()];
};

const citedWithIndex = (given: Part[]): CitedRecord[] => {
  const parts = settledParts(given);
  const records = sourcesOf(parts);
  const marked = markedPart(parts);
  if (!marked) return records.map((record) => ({ record }));
  if (citesExcerpts(marked)) return citedByDocument(parts);
  const byId = new Map(records.map((r) => [r.chunkId, r]));
  return citationsIn(marked).flatMap((c) => {
    const found = byId.get(c.chunkId);
    return found ? [{ record: found, index: c.index }] : [];
  });
};

export const citedOf = (parts: Part[]): SourceRecord[] =>
  citedWithIndex(parts).map((c) => c.record);

export const retrievedLimit = 10;

const byDocument = (records: SourceRecord[]) => {
  const seen = new Set<string>();
  return records.filter((r) => {
    const key = r.document ?? r.chunkId;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const answerSourcesOf = (parts: Part[]): { cited: CitedRecord[]; retrieved: boolean } => {
  const cited = citedWithIndex(parts);
  // A tool's data is listed after the other sources, whatever the answer cites (#758).
  const lookupsAfter = (shown: CitedRecord[]) => {
    const seen = new Set(shown.map((c) => c.record.document ?? c.record.chunkId));
    return byDocument(sourcesOf(parts).filter((r) => r.kind === 'lookup'))
      .filter((r) => !seen.has(r.document ?? r.chunkId))
      .map((record) => ({ record }));
  };
  if (cited.length) return { cited: [...cited, ...lookupsAfter(cited)], retrieved: false };
  const retrieved = byDocument(sourcesOf(parts).filter((r) => r.kind !== 'lookup'))
    .slice(0, retrievedLimit)
    .map((record) => ({ record }));
  return { cited: [...retrieved, ...lookupsAfter(retrieved)], retrieved: true };
};

export const FIELDS_MIME = 'application/json';
export const NO_ANSWER_NOTICE = 'Fant ikke noe svar.';

export const fieldsOf = (parts: Part[]): Record<string, unknown> | undefined => {
  const part = parts.find((p) => p.mime === FIELDS_MIME && p.body.kind === 'json');
  const json = part?.body.kind === 'json' ? part.body.json : undefined;
  return typeof json === 'object' && json !== null && !Array.isArray(json)
    ? (json as Record<string, unknown>)
    : undefined;
};

export const answerOf = (given: Part[]): string => {
  const parts = settledParts(given);
  const text = parts
    .flatMap((p) => (p.body.kind === 'text' && p.mime !== SOURCES_MIME ? [p.body.text] : []))
    .join('');
  if (text.trim()) return text;
  const fields = fieldsOf(parts);
  if (!fields || Object.keys(fields).length === 0) return text;
  return typeof fields.text === 'string' && fields.text.trim()
    ? fields.text
    : JSON.stringify(fields, null, 2);
};

export const noAnswerOf = (parts: Part[]) => answerOf(parts).trim() === '';

const declinedOf = (parts: Part[]) =>
  parts.some(
    (p) =>
      p.mime !== SOURCES_MIME && (p.meta as { noAnswer?: unknown } | undefined)?.noAnswer === true,
  );

export const answeredNothing = (parts: Part[]) => noAnswerOf(parts) || declinedOf(parts);

export const noAnswerMarker = (parts: Part[]) =>
  answeredNothing(parts)
    ? { no_answer: true as const, notice: answerOf(parts).trim() || NO_ANSWER_NOTICE }
    : {};

const markersFor = (marked: Map<string, string[]> | undefined, chunkId: string) => {
  const found = marked?.get(chunkId);
  return found ? { markers: found } : {};
};

const wholePage = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;

/** A web page excerpt's link: its document's http(s) page at `#<id>`, encoded (issue 1351). */
const elementLinkOf = (r: SourceRecord) => {
  const id = typeof r.elementId === 'string' && r.elementId !== '' ? r.elementId : undefined;
  const page = openable(publicSourceUrl(r))?.split('#', 1)[0];
  return id && page ? { url: `${page}#${encodeURIComponent(id)}` } : {};
};

/** An excerpt's pages, its PDF at its page and where it is on them, else its web page at its element. */
const pageOf = (r: SourceRecord) => {
  const page = wholePage(r.page);
  if (page === undefined) return elementLinkOf(r);
  const end = wholePage(r.pageEnd);
  const file = openable(r.fileUrl)?.split('#', 1)[0];
  return {
    page,
    ...(end !== undefined && end > page ? { page_end: end } : {}),
    ...(file ? { url: `${file}#page=${page}`, ...regionsFrom(r.regions) } : {}),
  };
};

const excerptsOf = (
  record: SourceRecord,
  pool: SourceRecord[],
  marked?: Map<string, string[]>,
): SourceExcerpt[] => {
  const siblings =
    record.document === undefined
      ? []
      : pool
          .filter((p) => p.document === record.document && p.chunkId !== record.chunkId)
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const firstMarker = (r: SourceRecord) =>
    Math.min(...(marked?.get(r.chunkId) ?? []).map(Number), Number.POSITIVE_INFINITY);
  const ordered = marked?.size
    ? [record, ...siblings].sort(
        (a, b) => firstMarker(a) - firstMarker(b) || (a.position ?? 0) - (b.position ?? 0),
      )
    : [record, ...siblings];
  return ordered.flatMap((r) => {
    if (r.text === undefined || r.text.trim() === '') return [];
    const heading = sourceBreadcrumb(r.headers);
    return [
      {
        chunk_id: r.chunkId,
        text: r.text,
        ...(r.position === undefined ? {} : { position: r.position }),
        ...(heading === undefined ? {} : { heading }),
        ...pageOf(r),
        ...markersFor(marked, r.chunkId),
      },
    ];
  });
};

export const untitledSource = { nb: 'Kilde uten tittel', en: 'Untitled source' } as const;

export const citationBundle = (
  records: (SourceRecord | CitedRecord)[],
  pool: SourceRecord[] = [],
  locale: keyof typeof untitledSource = 'nb',
): CitationBundle => {
  const resolved = records.map((entry) => {
    const {
      record: r,
      index,
      markers,
      excerptMarkers,
    } = 'record' in entry ? entry : { record: entry, index: undefined };
    const title =
      (r.title === undefined
        ? r.headers?.map(plainHeadingLevel).find((h) => h.length > 0)
        : plainHeading(r.title)) || untitledSource[locale];
    return {
      index,
      chunkId: r.chunkId,
      title,
      url: publicSourceUrl(r) ?? '',
      breadcrumb: sourceBreadcrumb(r.headers),
      text: r.text,
      excerpt: excerptOf(r.text),
      provenance: provenanceOf(r),
      lookup: lookupOf(r),
      publicUrl: openable(publicSourceUrl(r)),
      documentId: r.document,
      excerpts: excerptsOf(r, pool, excerptMarkers),
      markers,
      own: r.own === 'conversation' || r.own === 'kept' ? r.own : undefined,
    };
  });
  return {
    citations: resolved.flatMap((r) => (r.publicUrl === undefined ? [] : [r.publicUrl])),
    sources: resolved.map((r) => ({
      source: { name: r.title, id: r.chunkId, url: r.url },
      document: r.text === undefined ? [] : [r.text],
      metadata: [
        {
          source: r.chunkId,
          chunk_id: r.chunkId,
          ...(r.breadcrumb === undefined
            ? {}
            : {
                name: r.breadcrumb.startsWith(r.title)
                  ? r.breadcrumb
                  : `${r.title} › ${r.breadcrumb}`,
              }),
        },
      ],
      ...(r.excerpt === undefined ? {} : { excerpt: r.excerpt }),
      ...(r.index === undefined ? {} : { index: r.index }),
      title: r.title,
      ...(r.publicUrl === undefined ? {} : { url: r.publicUrl }),
      ...(r.documentId === undefined ? {} : { document_id: r.documentId }),
      excerpts: r.excerpts,
      ...(r.markers === undefined ? {} : { markers: r.markers }),
      ...r.provenance,
      ...r.lookup,
      ...(r.own === undefined ? {} : { own: r.own }),
    })),
  };
};
