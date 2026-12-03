import { chunkDocument, type ChunkDocumentConfig } from '@genai/ingest';
import {
  keptFolder,
  keptReadingMs,
  keptReadQueue,
  queueWork,
  type KeptDocumentStore,
  type KeptJob,
  type QueueWork,
  type UploadReading,
} from '@genai/jobs';
import type { BlobStore } from '@genai/port-blob';
import type { UnreadablePage } from '@genai/providers-documents';

/** Logs a PDF page of a kept document that could not be read: its page and error, never its hash (ADR 0077). */
export const unreadableKeptPage =
  (log: (message: string, extra: Record<string, unknown>) => void) =>
  ({ page, error }: UnreadablePage) =>
    log('a PDF page of a kept document could not be read', { page, error });

/** How a kept document's pages are cut: by paragraph within a page, so every chunk keeps its page. */
export const keptChunking: ChunkDocumentConfig = {
  strategy: { kind: 'page', splitMaxLength: 1500 },
  minimumLength: 1,
  maximumLength: 4000,
  metadataStyle: 'pr',
};

/** The vectors of a kept document's chunks, embedded through the model gate as the organisation. */
export type KeptEmbed = (
  tenant: string,
  texts: string[],
  signal: AbortSignal,
) => Promise<{ model: string; vectors: number[][] } | undefined>;

export interface KeptChunkWriter {
  replace(doc: {
    tenant: string;
    scope: string;
    document: string;
    model?: string;
    chunks: { id: string; position: number; page?: number; text: string; vector?: number[] }[];
  }): Promise<void>;
  remove(tenant: string, document: string): Promise<void>;
}

export interface KeptReadDeps {
  store: KeptDocumentStore;
  blobs: Pick<BlobStore, 'list' | 'get'>;
  /** The one intake's reader (`readUpload`): PDF through Docling or the text layer, Word through mammoth. */
  read(
    bytes: Uint8Array,
    deadline: number,
    signal: AbortSignal,
  ): Promise<UploadReading | undefined>;
  embed?: KeptEmbed;
  chunks: KeptChunkWriter;
  now?: () => number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

const textTypes = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json']);

/**
 * Reads one kept document into the private space: its text by page, chunked, embedded and written
 * under the owner's scope, then `ready`. No shared conversion or vector cache is read or written
 * (ADR 0077). A retry writes the same chunks again, so a run twice leaves the same rows.
 */
export const readKeptDocument = async (deps: KeptReadDeps, job: KeptJob, signal: AbortSignal) => {
  const now = deps.now ?? Date.now;
  const document = await deps.store.find(job.tenant, job.document);
  if (!document || document.status !== 'reading') return;
  const deadline = Date.parse(document.createdAt) + keptReadingMs;
  const timedOut = () =>
    deps.store.settle(job.tenant, job.document, {
      status: 'refused',
      reason: 'document_conversion_timeout',
    });
  if (now() >= deadline) return void (await timedOut());
  const folder = `${keptFolder(document.user, document.id)}/`;
  const upload = (await deps.blobs.list(job.tenant, folder)).find(
    (b) => !b.path.slice(folder.length).includes('/'),
  );
  const stored = upload && (await deps.blobs.get({ tenant: job.tenant, path: upload.path }));
  if (!stored) return;
  const reading: UploadReading | undefined = textTypes.has(document.mediaType)
    ? {
        pages: [{ text: new TextDecoder().decode(stored.body) }],
        skipped: { pages: [], images: 0 },
      }
    : await deps.read(stored.body, deadline, signal);
  if (signal.aborted) return;
  if (!reading) {
    if (now() >= deadline) await timedOut();
    return;
  }
  if ('refused' in reading) {
    await deps.store.settle(job.tenant, job.document, {
      status: 'refused',
      reason: reading.refused,
    });
    return;
  }
  const pieces = reading.pages.flatMap((page) =>
    chunkDocument(document.id, [page.text], keptChunking).map((chunk) => ({
      text: chunk.content_markdown,
      ...(page.page === undefined ? {} : { page: page.page }),
    })),
  );
  if (pieces.length === 0 || pieces.every((p) => p.text.trim() === '')) {
    await deps.store.settle(job.tenant, job.document, {
      status: 'refused',
      reason: 'document_no_text',
    });
    return;
  }
  const embedded = deps.embed
    ? await deps.embed(
        job.tenant,
        pieces.map((p) => p.text),
        signal,
      )
    : undefined;
  if (signal.aborted) return;
  // The document may have been deleted while it was read: its chunks are then not written.
  if ((await deps.store.find(job.tenant, job.document))?.status !== 'reading') return;
  await deps.chunks.replace({
    tenant: job.tenant,
    scope: `user:${document.user}`,
    document: document.id,
    ...(embedded ? { model: embedded.model } : {}),
    chunks: pieces.map((piece, position) => ({
      id: `${document.id}#${position}`,
      position,
      text: piece.text,
      ...(piece.page === undefined ? {} : { page: piece.page }),
      ...(embedded?.vectors[position] ? { vector: embedded.vectors[position] } : {}),
    })),
  });
  // Deleted while the chunks were written: the delete may have run already, so they go again here.
  if (!(await deps.store.settle(job.tenant, job.document, { status: 'ready' }))) {
    const current = await deps.store.find(job.tenant, job.document);
    if (!current || current.status === 'deleting')
      await deps.chunks.remove(job.tenant, job.document);
    return;
  }
  deps.log?.('kept document read', { tenant: job.tenant, chunks: pieces.length });
};

export const keptReadWork = (deps: KeptReadDeps, concurrency = 2): QueueWork =>
  queueWork(keptReadQueue, (job) => readKeptDocument(deps, job.data, job.signal), {
    concurrency,
  }) as QueueWork;
