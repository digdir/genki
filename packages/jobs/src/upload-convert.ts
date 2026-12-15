import { z } from 'zod';
import { defineQueue } from './job-queue.js';
import { runDocumentsFolder } from './run-documents.js';

const minute = 60;

/** A path segment as the upload's folder writes it: already made safe by the API, never `.` or `..`. */
const segment = z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/, 'a folder segment');

/**
 * A PDF or Word file sent with a question, to read to text in the worker (ADR 0077). Ids only: the
 * upload's folder is rebuilt from them, so no file name or text is in the job (ADR 0041).
 */
export const uploadConvertPayload = z.union([
  z.strictObject({ tenant: segment, folder: segment, upload: z.uuid() }),
  z.strictObject({ tenant: segment, folder: segment, conversation: segment, upload: z.uuid() }),
]);
export type UploadConvertJob = z.infer<typeof uploadConvertPayload>;

/**
 * How long a question waits for its files to be read: Azure's ingress ends a request at 240 s, and
 * the answer needs the rest (ADR 0077). The worker reads no upload older than this.
 */
export const uploadWaitMs = 2 * 60 * 1000;

/**
 * Nobody waits past the question's 2 minutes (ADR 0077), so an attempt is stopped at 3, a failed
 * job is tried once more and then dropped, with no dead letter, and a retry of an upload older
 * than the wait ends at once.
 */
export const uploadConvertQueue = defineQueue({
  name: 'upload.convert',
  policy: 'standard',
  payload: uploadConvertPayload,
  expireInSeconds: 3 * minute,
  heartbeatSeconds: minute,
  retryLimit: 1,
  retryDelaySeconds: 5,
  deadLetter: false,
});

/** The folder the upload and its reading sit in, under the service's run documents. */
export const uploadFolder = (job: UploadConvertJob) =>
  [
    runDocumentsFolder,
    job.folder,
    ...('conversation' in job ? ['conversations', `c-${job.conversation}`] : []),
    job.upload,
  ].join('/');

/** The reading's path in the upload's folder: in a folder of its own, so no upload's name is the same. */
export const uploadReadingName = 'reading/text.json';

/**
 * How the worker read an upload, written beside it before its reading (#1316): by whom, how long
 * the job waited in the queue and took, and how often Docling answered busy. The question's run
 * shows it as its reading step. Not strict, so a field a later worker adds is read past.
 */
export const uploadTookName = 'reading/took.json';

export const uploadTook = z.object({
  by: z.enum(['docling', 'text-layer', 'mammoth', 'html']),
  /**
   * From the upload's time until the worker had the file from storage, so the download is in it,
   * and a retried job counts its earlier tries.
   */
  queuedMs: z.number().int().nonnegative(),
  /** From then until the text was read, before the worker wrote its parts and reading. */
  readMs: z.number().int().nonnegative(),
  /** Busy answers and unanswered submits while Docling was asked for a replica, a try given up too. */
  busyWaits: z.number().int().nonnegative(),
});
export type UploadTook = z.infer<typeof uploadTook>;

/** Why a file gives no text, by the error the question is refused with. */
export const uploadRefusals = [
  'document_encrypted',
  'document_no_text',
  'unsupported_document_type',
] as const;

/**
 * What the worker wrote for an upload: its text by page (no page for a Word file), and what it
 * skipped, or why it gives none.
 */
export const uploadReading = z.union([
  z.strictObject({
    pages: z.array(
      z.strictObject({ page: z.number().int().positive().optional(), text: z.string() }),
    ),
    skipped: z.strictObject({
      pages: z.array(z.number().int().positive()),
      images: z.number().int().nonnegative(),
    }),
  }),
  z.strictObject({ refused: z.enum(uploadRefusals) }),
]);
export type UploadReading = z.infer<typeof uploadReading>;
