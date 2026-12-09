import { documentPiecesOf, type FilePartsLimits } from '@genai/ingest';
import {
  conversationChunks,
  conversationChunksName,
  keptFolderOf,
  keptReadingMs,
  keptScopeOf,
  keptReadQueue,
  queueWork,
  type KeptDocumentStore,
  type KeptJob,
  type QueueWork,
  type UploadReading,
} from '@genai/jobs';
import type { BlobStore } from '@genai/port-blob';
import type { ConversionUnit } from '@genai/port-knowledge';
import type { UnreadablePage } from '@genai/providers-documents';
import { partsOfUpload } from './upload-convert.js';

/** Logs a PDF page of a kept document that could not be read: its page and error, never its hash (ADR 0077). */
export const unreadableKeptPage =
  (log: (message: string, extra: Record<string, unknown>) => void) =>
  ({ page, error }: UnreadablePage) =>
    log('a PDF page of a kept document could not be read', { page, error });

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
    chunks: {
      id: string;
      position: number;
      page?: number;
      text: string;
      headingPath?: string[];
      vector?: number[];
    }[];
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
    /** Given the reader's own output, such as Docling's, when it has one to make parts from. */
    onOutput?: (output: Uint8Array) => void,
  ): Promise<UploadReading | undefined>;
  /**
   * The file's conversion parts from its reader's output, made in memory and kept nowhere (#1309
   * Q5): Docling's `docling-parts` 3 for a PDF, any format whose reader gives parts later.
   */
  parts?: (output: Uint8Array, bytes: Uint8Array) => Promise<ConversionUnit[] | undefined>;
  /** The size limits a file's parts are made within: `docxPartsMaxBytes` and `htmlPartsMaxBytes` when left out. */
  partsLimits?: FilePartsLimits;
  embed?: KeptEmbed;
  chunks: KeptChunkWriter;
  now?: () => number;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

const textTypes = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json']);

/**
 * Reads one kept document into the private space: its text cut by section from its parts, by page
 * without them, or at its headings without pages (#1309), embedded and written under the owner's
 * scope, then `ready`. No shared conversion or vector cache is read or written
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
  const folder = `${keptFolderOf(document)}/`;
  // The run cut and embedded a conversation file already; a later turn may send it long after upload.
  if (document.conversation !== undefined)
    return writeConversationFile(deps, job, document.conversation, folder);
  if (now() >= deadline) return void (await timedOut());
  const upload = (await deps.blobs.list(job.tenant, folder)).find(
    (b) => !b.path.slice(folder.length).includes('/'),
  );
  const stored = upload && (await deps.blobs.get({ tenant: job.tenant, path: upload.path }));
  if (!stored) return;
  let output: Uint8Array | undefined;
  const reading: UploadReading | undefined = textTypes.has(document.mediaType)
    ? {
        pages: [{ text: new TextDecoder().decode(stored.body) }],
        skipped: { pages: [], images: 0 },
      }
    : await deps.read(stored.body, deadline, signal, (o) => {
        output = o;
      });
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
  // Cut by section from the file's parts, picked as a dataset's file's are and made in memory,
  // kept nowhere (#1309, #1524); a file without them, or whose parts fail, is cut from its pages.
  // The failure's reason only: an error's message may quote the document.
  const units = (
    await partsOfUpload(
      deps,
      { bytes: stored.body, mediaType: document.mediaType, output },
      (reason) =>
        deps.log?.('a kept document is cut without its parts', { tenant: job.tenant, reason }),
    )
  )?.units;
  // Making parts takes no signal, so its time is checked after it, as the read's is.
  if (signal.aborted) return;
  if (now() >= deadline) return void (await timedOut());
  const pieces = documentPiecesOf(reading.pages, units ? { units } : {});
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
    scope: keptScopeOf(document),
    document: document.id,
    ...(embedded ? { model: embedded.model } : {}),
    chunks: pieces.map((piece, position) => ({
      id: `${document.id}#${position}`,
      position,
      text: piece.text,
      ...(piece.page === undefined ? {} : { page: piece.page }),
      ...(piece.headingPath ? { headingPath: piece.headingPath } : {}),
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

/**
 * Writes a searched conversation file's chunks, which its run cut and embedded (#1170), into its
 * conversation's scope, then `ready`. Without them yet, the job is tried again.
 */
const writeConversationFile = async (
  deps: KeptReadDeps,
  job: KeptJob,
  conversation: string,
  folder: string,
) => {
  const stored = await deps.blobs.get({
    tenant: job.tenant,
    path: `${folder}${conversationChunksName}`,
  });
  if (!stored) throw new Error('the conversation file is not embedded yet');
  const read = conversationChunks.safeParse(
    JSON.parse(new TextDecoder().decode(stored.body)) as unknown,
  );
  if (!read.success) {
    await deps.store.settle(job.tenant, job.document, {
      status: 'refused',
      reason: 'unsupported_document_type',
    });
    return;
  }
  const { model, chunks } = read.data;
  await deps.chunks.replace({
    tenant: job.tenant,
    scope: `conversation:${conversation}`,
    document: job.document,
    ...(model ? { model } : {}),
    chunks: chunks.map((chunk, position) => ({
      id: `${job.document}#${position}`,
      position,
      text: chunk.text,
      ...(chunk.page === undefined ? {} : { page: chunk.page }),
      ...(chunk.headingPath ? { headingPath: chunk.headingPath } : {}),
      ...(chunk.vector ? { vector: chunk.vector } : {}),
    })),
  });
  if (!(await deps.store.settle(job.tenant, job.document, { status: 'ready' }))) {
    const current = await deps.store.find(job.tenant, job.document);
    if (!current || current.status === 'deleting')
      await deps.chunks.remove(job.tenant, job.document);
    return;
  }
  deps.log?.('conversation file written', { tenant: job.tenant, chunks: chunks.length });
};

export const keptReadWork = (deps: KeptReadDeps, concurrency = 2): QueueWork =>
  queueWork(keptReadQueue, (job) => readKeptDocument(deps, job.data, job.signal), {
    concurrency,
  }) as QueueWork;
