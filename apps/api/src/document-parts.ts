import {
  fileNameOf,
  listedPdf,
  remoteFileMaxBytes,
  type RemoteFileOptions,
} from '@genai/adapter-rest';
import { documentId, markdownParts, type SkippedDocument } from '@genai/ingest';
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
import type { Execution, IngestionService, Pipeline } from './ingestion.js';

/** How many of the index's chunks one section holds, where a document is drawn from them. */
export const chunksPerSection = 20;

const nameIn = (path: unknown) =>
  typeof path === 'string' ? (path.split(/[\\/]/).pop() ?? path) : path;

const isFolderFile = (id: string, fields: Record<string, unknown>) =>
  fields.type === 'folder' || id.startsWith('folder:');

/** A folder file's fields without its `path` and the folders in `file`; any other document's as they are. */
export const withoutPath = (
  document: { id: string; fields: Record<string, unknown> },
  fields: Record<string, unknown> = document.fields,
): Record<string, unknown> => {
  if (!isFolderFile(document.id, document.fields)) return fields;
  const rest = Object.fromEntries(Object.entries(fields).filter(([key]) => key !== 'path'));
  return 'file' in rest ? { ...rest, file: nameIn(rest.file) } : rest;
};

/** A file's name for a path; a `folder:` id and an address, as a deleted website run has, stay. */
const folderKey = (key: string) =>
  key.startsWith('folder:') || key.includes('://') ? key : String(nameIn(key));

/** The kind of source a run read, which its pipeline may have changed since. */
export const sourceOfRun = async (
  ingestion: Pick<IngestionService, 'versions'>,
  scope: string,
  pipeline: Pipeline | undefined,
  run: Pick<Execution, 'dataset' | 'pipeline' | 'pipelineVersion'>,
): Promise<string | undefined> => {
  if (pipeline && pipeline.version === run.pipelineVersion) return pipeline.spec.source.kind;
  const versions = await ingestion.versions(scope, run.dataset, run.pipeline);
  return versions.find((v) => v.version === run.pipelineVersion)?.spec.source.kind;
};

/** What a folder run says of a file it did not store, which it names by path: only the file's name. */
export const withoutFolders = <T extends SkippedDocument>(skipped: T[], folder: boolean): T[] =>
  folder ? skipped.map((s) => ({ ...s, document: folderKey(s.document) })) : skipped;

/** A folder run's file by an id that tells no path but keeps two files of one name apart. */
export const folderFileRow = (key: string): { id: string; title?: string } =>
  folderKey(key) === key ? { id: key } : { id: documentId(key), title: folderKey(key) };

/** A run's report with no folder paths; a run of an unknown source may have been a folder's. */
export const reportWithoutFolders = <
  R extends { failed: string[]; skippedDocuments?: SkippedDocument[] },
>(
  report: R,
  source: string | undefined,
): R => {
  if (source !== undefined && source !== 'folder') return report;
  return {
    ...report,
    failed: report.failed.map(folderKey),
    ...(report.skippedDocuments
      ? { skippedDocuments: withoutFolders(report.skippedDocuments, true) }
      : {}),
  };
};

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
  /** The document has only this file, so its record's only file can be no other. */
  only: boolean;
  /** The document's upload, when the caller's organisation owns the dataset and keeps the file. */
  upload?: BlobInfo;
  /** The dataset belongs to an organisation other than the caller's. */
  othersDataset: boolean;
  remote: RemoteFileOptions;
}

const isPdf = (type: string) => /^application\/pdf\s*(?:;|$)/i.test(type);

interface ListedFile {
  url?: string;
  sha256?: unknown;
}

const looksLikePdf = (url: string, mimetype: unknown) =>
  typeof mimetype === 'string' ? isPdf(mimetype) : /\.pdf$/i.test(url.split(/[?#]/)[0] ?? '');

/** The address of the file genki read: by its sha256, or the record's only file when none is named. */
const recordOf = (document: DocumentSummary, sha256: string | null, only: boolean) => {
  const files = (
    Array.isArray(document.fields.files) ? (document.fields.files as unknown[]) : []
  ).map((file): ListedFile => {
    const { url, mimetype, sha256: listed } = (file ?? {}) as Record<string, unknown>;
    return {
      sha256: listed,
      ...(typeof url === 'string' && looksLikePdf(url, mimetype) ? { url } : {}),
    };
  });
  const named = sha256 === null ? undefined : files.find((f) => f.sha256 === sha256);
  if (named) return named.url;
  if (document.url && looksLikePdf(document.url, undefined))
    if (!files.some((f) => f.url === document.url)) files.push({ url: document.url });
  const [first, ...more] = files;
  const other = typeof first?.sha256 === 'string' && sha256 !== null;
  return only && more.length === 0 && !other ? first?.url : undefined;
};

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
  const record = recordOf(document, file.sha256, only);
  const listed = record && listedPdf(document, record, remote.origins);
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

const chunkView = (document: DocumentSummary, chunk: DocumentPartsChunk): DocumentChunkView => ({
  ...chunk,
  metadata: withoutPath(document, chunk.metadata),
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
  /** The last part the chunks read reach, when the last of the page's chunks were left out. */
  lastRead = Infinity,
): DocumentPartView => ({
  key: String(seq),
  seq,
  ...part,
  // A part of the body after that one may be in a chunk that was left out.
  ...(tied && (seq <= lastRead || part.layer !== 'body' || part.text === '')
    ? { searched: chunks.length > 0 }
    : {}),
  chunks,
});

const numberOf = (value: unknown) => (typeof value === 'number' ? value : null);

/** A chunk's parts under its heading path, which names the headings that lost their marks in it. */
export const underPath = (parts: ConversionPart[], path: string[]) => {
  // Only the lines the chunk starts with can be its headings: further down the same words are text.
  const headings = new Map<number, number>();
  let next = 0;
  for (const [i, part] of parts.entries()) {
    const at = path.findIndex((heading, h) => h >= next && heading.trim() === part.text.trim());
    if (at < 0) break;
    headings.set(i, at);
    next = at + 1;
  }
  // A chunk that starts above its last heading does not say where that one begins.
  const below = next > 0 ? path.slice(0, next) : path;
  return parts.map((part, i) => {
    const heading = headings.get(i);
    const above = heading === undefined ? below : path.slice(0, heading);
    return {
      ...part,
      ...(heading === undefined ? {} : { kind: 'section_header' as const }),
      headingPath: part.headingPath.length > 0 ? part.headingPath : above,
    };
  });
};

/** A section made from the index's chunks: each is split as Markdown, so every part knows its chunk. */
const fromChunks = (
  unit: number,
  hits: Hit[],
  document: DocumentSummary,
): DocumentPartsAnswer['unit'] => {
  const sections = hits.map((hit) => {
    const position = hit.position ?? 0;
    const headingPath = Array.isArray(hit.fields.headingPath)
      ? hit.fields.headingPath.map(String)
      : [];
    const parts = underPath(
      markdownParts(hit.text).flatMap((u) => u.parts),
      headingPath,
    );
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
        headingPath,
        pageFrom: numberOf(hit.fields.page),
        pageTo: numberOf(hit.fields.pageEnd) ?? numberOf(hit.fields.page),
        // A hit's fields are its document's and its chunk's in one: the document's are shown apart.
        metadata: withoutPath(
          document,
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
  const lastRead = place.chunksCut ? Math.max(-1, ...chunks.map((c) => c.seqTo ?? -1)) : undefined;
  return {
    ...head,
    unit: {
      ...place,
      parts: parts.map((part) =>
        partView(part, tied ? chunks.flatMap((chunk) => inChunk(part, chunk)) : [], tied, lastRead),
      ),
      chunks: chunks.map((chunk) => chunkView(document, chunk)),
    },
  };
};
