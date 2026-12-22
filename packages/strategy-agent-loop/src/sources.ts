import type { ExcerptRegion, Part } from '@genai/contracts';

export const SOURCES_MIME = 'application/vnd.genai.sources+json';

export interface SourceRecord {
  chunkId: string;
  title?: string;
  url?: string;
  text?: string;
  headers?: string[];
  /** The page the chunk starts on, the page it ends on when another, and its PDF's address. */
  page?: number;
  pageEnd?: number;
  fileUrl?: string;
  /** Where its text is on its PDF's pages (ADR 0095). */
  regions?: ExcerptRegion[];
  /** The id of the element of its web page the chunk starts in (issue 1351). */
  elementId?: string;
  document?: string;
  position?: number;
  version?: string;
  publishedAt?: string;
  publisher?: string;
  documentType?: string;
  concernedYear?: number;
  tool?: string;
  /** A tool source from a tool's own data, «Oppslag» in «Kilder» (#758). */
  kind?: 'lookup';
  credit?: { text: string; licence?: string; url?: string };
  /** The person's own file: one sent in this conversation, or a kept document (#1377 Q8). */
  own?: 'conversation' | 'kept';
}

export interface Clarification {
  question: string;
  options: string[] | null;
  'context-summary': string;
}

export const sourcesPart = (
  sources: SourceRecord[],
  clarification?: Clarification,
  extra: {
    filtersApplied?: unknown[];
    insufficient?: boolean;
    executionMetadata?: unknown;
    excerptsRead?: number;
  } = {},
): Part => ({
  mime: SOURCES_MIME,
  body: {
    kind: 'json',
    json: {
      sources,
      ...(clarification ? { clarification } : {}),
      ...(extra.filtersApplied?.length ? { filtersApplied: extra.filtersApplied } : {}),
      ...(extra.insufficient === undefined ? {} : { insufficient: extra.insufficient }),
      ...(extra.excerptsRead ? { excerptsRead: extra.excerptsRead } : {}),
      ...(extra.executionMetadata === undefined
        ? {}
        : { executionMetadata: extra.executionMetadata }),
    },
  },
});
