import {
  fileNameOf,
  listedPdf,
  remoteFileMaxBytes,
  type RemoteFileOptions,
} from '@genai/adapter-rest';
import { markdownParts } from '@genai/ingest';
import type { BlobInfo } from '@genai/port-blob';
import {
  capabilitiesOf,
  type ConversionPart,
  type DocumentPartsChunk,
  type DocumentPartsFile,
  type DocumentPartsRead,
  type DocumentPartsRequest,
  type DocumentSummary,
  type Hit,
  type KnowledgePort,
  type PartKind,
  type PartLayer,
  type PartRegion,
} from '@genai/port-knowledge';

/** How many of the index's chunks one section holds, where a document is drawn from them. */
export const chunksPerSection = 20;

const nameIn = (path: unknown) =>
  typeof path === 'string' ? (path.split(/[\\/]/).pop() ?? path) : path;

/** Fields without where a file lies: a folder file's `path`, and the folders in a chunk's `file` (ADR 0055). */
export const withoutPath = (fields: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(fields).flatMap(([key, value]): [string, unknown][] => {
      if (key === 'path') return [];
      if (key === 'file') return [[key, nameIn(value)]];
      if (key === 'files' && Array.isArray(value))
        return [
          [
            key,
            value.map((file: unknown) =>
              typeof file === 'object' && file !== null && !Array.isArray(file)
                ? withoutPath(file as Record<string, unknown>)
                : file,
            ),
          ],
        ];
      return [[key, value]];
    }),
  );

/** Why a document's PDF cannot be fetched through genki. */
export const pdfRefusals = ['owner-only', 'not-kept', 'not-listed', 'too-large'] as const;
export type PdfRefusal = (typeof pdfRefusals)[number];

export type PdfSource =
  | { kind: 'upload'; path: string; name: string }
  | { kind: 'listed'; url: string; name: string }
  | { refused: PdfRefusal };

interface PdfPlace {
  document: DocumentSummary;
  file: Pick<DocumentPartsFile, 'sha256'>;
  /** The document has only this file, so a record that names no sha256 can mean no other. */
  only: boolean;
  /** The document's upload, when the caller's organisation owns the dataset and keeps the file. */
  upload?: BlobInfo;
  /** The dataset belongs to an organisation other than the caller's. */
  othersDataset: boolean;
  remote: RemoteFileOptions;
}

const isPdf = (type: string) => /^application\/pdf\s*(?:;|$)/i.test(type);

/** Where a document file's PDF is read from: the organisation's own upload, or the address its record lists. */
export const pdfSource = (place: PdfPlace): PdfSource => {
  const { document, file, only, upload, othersDataset, remote } = place;
  const maxBytes = remote.maxBytes ?? remoteFileMaxBytes;
  if (upload) {
    if (!isPdf(upload.contentType)) return { refused: 'not-listed' };
    return upload.size > maxBytes
      ? { refused: 'too-large' }
      : { kind: 'upload', path: upload.path, name: String(nameIn(upload.path)) };
  }
  const files = Array.isArray(document.fields.files) ? (document.fields.files as unknown[]) : [];
  const record = files.find(
    (f): f is { url?: unknown } =>
      typeof f === 'object' &&
      f !== null &&
      file.sha256 !== null &&
      (f as { sha256?: unknown }).sha256 === file.sha256,
  );
  const asked = typeof record?.url === 'string' ? record.url : undefined;
  const listed = asked || only ? listedPdf(document, asked, remote.origins) : undefined;
  if (listed)
    return (listed.size ?? 0) > maxBytes
      ? { refused: 'too-large' }
      : { kind: 'listed', url: listed.url, name: fileNameOf(listed.url) };
  if (document.fields.type !== 'upload') return { refused: 'not-listed' };
  return { refused: othersDataset ? 'owner-only' : 'not-kept' };
};

/** A chunk a part was cut into, with the part's text in it, as a span of the conversion's text. */
export interface PartInChunk {
  id: string;
  position: number;
  start?: number;
  end?: number;
}

export interface DocumentPartView {
  /** Names the part in the document: its number, or its chunk's position and its place there. */
  key: string;
  /** Its number in the reading order; absent for a part made from a chunk. */
  seq?: number;
  kind: PartKind;
  level: number | null;
  layer: PartLayer;
  headingPath: string[];
  text: string;
  html?: string;
  start: number | null;
  end: number | null;
  regions: PartRegion[];
  /** Whether search reads it; absent when the index does not tie its chunks to the parts. */
  searched?: boolean;
  chunks: PartInChunk[];
}

export type DocumentChunkView = Omit<DocumentPartsChunk, 'parts'> & {
  parts: { key: string; kind: PartKind; level: number | null; unit: number; text: string }[];
};

export interface DocumentPartsAnswer {
  dataset: string;
  document: string;
  title?: string;
  chunking?: Record<string, unknown>;
  files: (DocumentPartsFile & {
    name?: string;
    pdf?: { available: true } | { available: false; reason: PdfRefusal };
  })[];
  /** The file the page is of. */
  file: number;
  unit?: Omit<NonNullable<DocumentPartsRead['unit']>, 'parts' | 'chunks'> & {
    parts: DocumentPartView[];
    chunks: DocumentChunkView[];
  };
}

const inChunk = (part: ConversionPart, chunk: DocumentPartsChunk): PartInChunk[] => {
  if (chunk.seqFrom === null || chunk.seqTo === null) return [];
  if (part.layer !== 'body' || part.seq < chunk.seqFrom || part.seq > chunk.seqTo) return [];
  const place = { id: chunk.id, position: chunk.position };
  if ([part.start, part.end, chunk.textStart, chunk.textEnd].includes(null)) return [place];
  const start = Math.max(part.start ?? 0, chunk.textStart ?? 0);
  const end = Math.min(part.end ?? 0, chunk.textEnd ?? 0);
  return end > start ? [{ ...place, start, end }] : [];
};

const chunkView = (chunk: DocumentPartsChunk): DocumentChunkView => ({
  ...chunk,
  metadata: withoutPath(chunk.metadata),
  parts: chunk.parts.map(({ seq, kind, level, unit, text }) => ({
    key: String(seq),
    kind,
    level,
    unit,
    text,
  })),
});

const partView = (
  { native: _native, seq, ...part }: ConversionPart,
  chunks: PartInChunk[],
  tied: boolean,
): DocumentPartView => ({
  key: String(seq),
  seq,
  ...part,
  ...(tied ? { searched: chunks.length > 0 } : {}),
  chunks,
});

const numberOf = (value: unknown) => (typeof value === 'number' ? value : null);

/** A section made from the index's chunks: each is split as Markdown, so every part knows its chunk. */
const fromChunks = (
  unit: number,
  hits: Hit[],
  document: DocumentSummary,
): DocumentPartsAnswer['unit'] => {
  const sections = hits.map((hit) => {
    const position = hit.position ?? 0;
    const parts = markdownParts(hit.text).flatMap((u) => u.parts);
    const place = { id: hit.id, position };
    return {
      parts: parts.map((part): DocumentPartView => ({
        key: `${position}.${part.seq}`,
        kind: part.kind,
        level: part.level,
        layer: part.layer,
        headingPath: part.headingPath,
        text: part.text,
        start: null,
        end: null,
        regions: [],
        searched: true,
        chunks: [place],
      })),
      chunk: {
        ...place,
        text: hit.text,
        contextLine: null,
        headingPath: Array.isArray(hit.fields.headingPath)
          ? hit.fields.headingPath.map(String)
          : [],
        pageFrom: numberOf(hit.fields.page),
        pageTo: numberOf(hit.fields.pageEnd) ?? numberOf(hit.fields.page),
        // A hit's fields are its document's and its chunk's in one: the document's are shown apart.
        metadata: withoutPath(
          Object.fromEntries(
            Object.entries(hit.fields).filter(
              ([key, value]) =>
                !['page', 'pageEnd', 'headingPath'].includes(key) &&
                JSON.stringify(document.fields[key]) !== JSON.stringify(value),
            ),
          ),
        ),
        seqFrom: null,
        seqTo: null,
        textStart: null,
        textEnd: null,
        parts: parts.map((part) => ({
          key: `${position}.${part.seq}`,
          kind: part.kind,
          level: part.level,
          unit,
          text: part.text.slice(0, 120),
        })),
      },
    };
  });
  return {
    unit,
    kind: 'section',
    label: null,
    width: null,
    height: null,
    parts: sections.flatMap((s) => s.parts),
    chunks: sections.map((s) => s.chunk),
  };
};

/** Whether the dataset's engine can give out a document at all: it lists them and reads them in order. */
export const readsDocuments = (port: KnowledgePort) =>
  port.documents !== undefined && capabilitiesOf(port.info()).includes('range');

/** One page or section of a document's parts, from the best the index holds. */
export const readDocumentParts = async (
  port: KnowledgePort,
  document: DocumentSummary,
  request: DocumentPartsRequest,
): Promise<Omit<DocumentPartsAnswer, 'dataset' | 'document' | 'title'>> => {
  const total = document.fields.total_chunks;
  const stored =
    port.documentParts && capabilitiesOf(port.info()).includes('parts')
      ? await port.documentParts(request)
      : undefined;
  const read: DocumentPartsRead = stored ?? {
    files:
      typeof total === 'number' && total > 0
        ? [{ number: 1, sha256: null, source: 'chunks', chunks: total, positions: [0, total - 1] }]
        : [],
  };
  const files = read.files.map((file) =>
    file.source === 'chunks'
      ? {
          ...file,
          units: Math.ceil((file.positions[1] - file.positions[0] + 1) / chunksPerSection),
          unitKind: 'section' as const,
        }
      : file,
  );
  const chosen = files.find((file) => file.number === request.file);
  const head = {
    ...(read.chunking ? { chunking: read.chunking } : {}),
    files,
    file: request.file,
  };
  if (chosen?.source === 'chunks') {
    const from = chosen.positions[0] + (request.unit - 1) * chunksPerSection;
    if (from > chosen.positions[1]) return head;
    const to = Math.min(from + chunksPerSection - 1, chosen.positions[1]);
    const hits = await port.range(request.document, from, to);
    const unit = fromChunks(request.unit, hits, document);
    return { ...head, ...(unit ? { unit } : {}) };
  }
  if (!read.unit) return head;
  const { parts, chunks, ...place } = read.unit;
  const tied = chosen?.source === 'index';
  return {
    ...head,
    unit: {
      ...place,
      parts: parts.map((part) =>
        partView(part, tied ? chunks.flatMap((chunk) => inChunk(part, chunk)) : [], tied),
      ),
      chunks: chunks.map(chunkView),
    },
  };
};
