import { randomUUID } from 'node:crypto';
import {
  bodyLimits,
  convertedTypes,
  documentLimits,
  mediaLimits,
  type DocumentProblem,
  type RuntimeDocument,
  type RuntimeDocumentStore,
  type SkippedDocument,
} from '@genai/adapter-openai';
import type { Part } from '@genai/contracts';
import { attachedMeta, attachedTextLimit } from '@genai/strategy-agent-loop';
import {
  runDocumentFolder,
  runDocumentsFolder,
  uploadFolder,
  uploadReading,
  uploadReadingName,
  uploadWaitMs,
  type UploadConvertJob,
  type UploadReading,
} from '@genai/jobs';
import { mediaTypeCovers } from '@genai/kernel';
import { blobPart, readablePart, type BlobInfo, type BlobStore } from '@genai/port-blob';
import { parse as parseYaml } from 'yaml';

/** Text the API reads itself, and PDF and Word, which the worker reads (ADR 0077). */
const readableTypes = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  ...convertedTypes,
]);

/**
 * The document types a service's question takes: those it accepts that genki reads, PDF and Word
 * only where a worker reads them (`converted`).
 */
export const runtimeDocumentTypes = (
  spec: unknown,
  { converted = true }: { converted?: boolean } = {},
): string[] => {
  const s = (spec ?? {}) as {
    knowledge?: { runtimeDocuments?: unknown };
    input?: { accepts?: unknown };
  };
  if (s.knowledge?.runtimeDocuments !== true) return [];
  const accepts = Array.isArray(s.input?.accepts) ? s.input.accepts : [];
  return [
    ...new Set(
      accepts.flatMap((a) => {
        const type = typeof a === 'string' ? (a.split(';')[0]?.trim().toLowerCase() ?? '') : '';
        return readableTypes.has(type) && (converted || !convertedTypes.includes(type))
          ? [type]
          : [];
      }),
    ),
  ];
};

export const runtimeMediaTypes = (spec: unknown): string[] => {
  const accepts = (spec as { input?: { accepts?: unknown } } | undefined)?.input?.accepts;
  return Array.isArray(accepts)
    ? [
        ...new Set(
          accepts.filter(
            (a): a is string =>
              typeof a === 'string' && (a.startsWith('audio/') || a.startsWith('image/')),
          ),
        ),
      ]
    : [];
};

const specOf = (definition: unknown): unknown => {
  let parsed = definition;
  if (typeof definition === 'string') {
    try {
      parsed = parseYaml(definition) as unknown;
    } catch {
      return undefined;
    }
  }
  return typeof parsed === 'object' && parsed !== null
    ? (parsed as { spec?: unknown }).spec
    : undefined;
};

export const fileInputOf = (definition: unknown, options: { converted?: boolean } = {}) => {
  const spec = specOf(definition);
  const documents = runtimeDocumentTypes(spec, options);
  const media = runtimeMediaTypes(spec);
  return {
    documents: documents.length > 0 ? { accepts: documents, ...documentLimits } : null,
    media: media.length > 0 ? { accepts: media, ...mediaLimits } : null,
    maxRequestBytes: bodyLimits.chat,
  };
};

export const runtimeFileTypes = (spec: unknown, stepTypes: readonly string[]): string[] => {
  const accepts = (spec as { input?: { accepts?: unknown } } | undefined)?.input?.accepts;
  if (!Array.isArray(accepts)) return [];
  return [
    ...new Set(
      accepts.flatMap((a) => {
        const type = typeof a === 'string' ? (a.split(';')[0]?.trim().toLowerCase() ?? '') : '';
        return type && stepTypes.some((t) => mediaTypeCovers(t, type)) ? [type] : [];
      }),
    ),
  ];
};

const safeName = (name: string) =>
  name
    .slice(name.lastIndexOf('/') + 1)
    .replace(/[^A-Za-z0-9æøåÆØÅ._-]+/g, '_')
    .replace(/^[^A-Za-z0-9æøåÆØÅ]+/, '')
    .slice(0, 120) || 'dokument';

/**
 * The reading's folder in the upload's folder: an upload by that name, in any case since Azure
 * Files ignores case, is kept with a `_`.
 */
const readingFolder = uploadReadingName.slice(0, uploadReadingName.indexOf('/'));
const fileName = (name: string) => {
  const safe = safeName(name);
  return safe.toLowerCase() === readingFolder ? `${safe}_` : safe;
};

const safeConversation = (conversation: string) => conversation.replace(/[^A-Za-z0-9._-]+/g, '.');

const conversationSegment = (conversation: string) =>
  `conversations/c-${safeConversation(conversation)}`;

export const deleteConversationDocuments = async (
  blobs: Pick<BlobStore, 'list' | 'delete'>,
  tenant: string,
  conversation: string,
): Promise<number> => {
  const segment = conversationSegment(conversation);
  let deleted = 0;
  for (const blob of await blobs.list(tenant, `${runDocumentsFolder}/`))
    if (
      blob.path.split('/').slice(2, 4).join('/') === segment &&
      (await blobs.delete({ tenant, path: blob.path }))
    )
      deleted += 1;
  return deleted;
};

/** How the API has the worker read a PDF or Word file, and how long a question waits for it. */
export interface UploadReader {
  /** Sends `upload.convert`; without it, PDF and Word cannot be read here. */
  convert?: (job: UploadConvertJob) => Promise<void>;
  /** 2 minutes: Azure's ingress ends a request at 240 s, and the answer needs the rest (ADR 0077). */
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const unavailable: DocumentProblem = {
  code: 'documents_not_accepted',
  message: 'PDF and Word files cannot be read right now. Try again later.',
  status: 400,
};

const refusal = (name: string, refused: Extract<UploadReading, { refused: string }>['refused']) =>
  ({
    document_encrypted: {
      code: 'document_encrypted',
      message: `${name} is protected by a password. Remove the password and send it again.`,
      status: 422,
    },
    document_no_text: {
      code: 'document_no_text',
      message: `${name} has no text that can be read, such as a scanned document.`,
      status: 422,
    },
    unsupported_document_type: {
      code: 'unsupported_document_type',
      message: `${name} could not be read.`,
      status: 415,
    },
  })[refused] as DocumentProblem;

type Read = { parts: Part[]; skipped?: SkippedDocument } | DocumentProblem;

/**
 * Keeps the files sent with a question in the organisation's Blob, next to the conversation, and
 * gives the question their text: text files at once, PDF and Word once the worker has read them,
 * one part a page (ADR 0077). The text of all files together is at most `attachedTextLimit`.
 */
export const runtimeDocumentStore = (
  blobs: BlobStore,
  reader: UploadReader = {},
): RuntimeDocumentStore => ({
  store: async (principal, documents, capability, conversation) => {
    const tenant = principal.tenant;
    if (!tenant) throw new Error('documents need an organisation');
    const converted = (d: RuntimeDocument) => !d.asFile && convertedTypes.includes(d.mediaType);
    // What this question kept, so a caller that keeps nothing, or a failure, can delete it.
    const kept: string[] = [];
    const discard = async () => {
      for (const folder of kept.splice(0))
        for (const b of await blobs.list(tenant, `${folder}/`))
          await blobs.delete({ tenant, path: b.path });
    };
    let stopped = false;
    if (documents.some(converted) && !reader.convert)
      return { reading: [], parts: Promise.resolve(unavailable), discard };
    const capabilityFolder = runDocumentFolder(capability);
    const conversationName = conversation && safeConversation(conversation);
    const folder = conversationName
      ? `${capabilityFolder}/conversations/c-${conversationName}`
      : capabilityFolder;
    const sleep = reader.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const now = reader.now ?? Date.now;
    const waitMs = reader.waitMs ?? uploadWaitMs;
    const pollMs = reader.pollMs ?? 1000;

    const readByWorker = async (d: RuntimeDocument, job: UploadConvertJob, info: BlobInfo) => {
      const path = `${uploadFolder(job)}/${uploadReadingName}`;
      const until = now() + waitMs;
      for (;;) {
        if (stopped) return unavailable;
        const found = await blobs.get({ tenant, path });
        if (found) {
          const parsed = uploadReading.safeParse(
            JSON.parse(new TextDecoder().decode(found.body)) as unknown,
          );
          if (!parsed.success) return refusal(d.name, 'unsupported_document_type');
          const reading = parsed.data;
          if ('refused' in reading) return refusal(d.name, reading.refused);
          const { pages, images } = reading.skipped;
          return {
            parts: reading.pages.map((p): Part => ({
              mime: 'text/markdown',
              body: { kind: 'text', text: p.text },
              meta: {
                [attachedMeta]: true,
                name: d.name,
                path: info.path,
                sha256: info.sha256,
                ...(p.page === undefined ? {} : { page: p.page }),
              },
            })),
            ...(pages.length || images ? { skipped: { name: d.name, pages, images } } : {}),
          };
        }
        if (now() >= until)
          return {
            code: 'document_conversion_timeout',
            message: `${d.name} could not be read in ${Math.round(waitMs / 1000)} seconds. Try again, or send a smaller file.`,
            status: 504,
          } satisfies DocumentProblem;
        await sleep(pollMs);
      }
    };

    const reads: Promise<Read>[] = [];
    const reading: string[] = [];
    for (const d of documents) {
      const upload = randomUUID();
      kept.push(`${folder}/${upload}`);
      const info = await blobs.put(
        { tenant, path: `${folder}/${upload}/${fileName(d.name)}` },
        d.body,
        d.mediaType,
      );
      if (d.asFile) {
        reads.push(Promise.resolve({ parts: [blobPart(info)] }));
        continue;
      }
      if (!converted(d)) {
        const part = readablePart(info, d.body);
        reads.push(
          Promise.resolve({
            parts: [
              part.body.kind === 'text'
                ? { ...part, meta: { ...part.meta, [attachedMeta]: true } }
                : part,
            ],
          }),
        );
        continue;
      }
      // Ids only: the worker rebuilds the folder, so no file name is in the job (ADR 0041).
      const job: UploadConvertJob = {
        tenant,
        folder: capabilityFolder.slice(runDocumentsFolder.length + 1),
        ...(conversationName ? { conversation: conversationName } : {}),
        upload,
      };
      try {
        await reader.convert?.(job);
      } catch {
        // No question runs: the reads already started stop, and the files kept are deleted.
        stopped = true;
        await discard();
        return { reading: [], parts: Promise.resolve(unavailable), discard };
      }
      reading.push(d.name);
      const read = readByWorker(d, job, info);
      // Handled now, since later files are kept before `Promise.all` waits on it.
      read.catch(() => undefined);
      reads.push(read);
    }

    const parts = (async () => {
      const done = await Promise.all(reads);
      const problem = done.find((r): r is DocumentProblem => 'code' in r);
      if (problem) return problem;
      const read = done as { parts: Part[]; skipped?: SkippedDocument }[];
      const all = read.flatMap((r) => r.parts);
      const length = all.reduce(
        (sum, p) =>
          sum +
          (p.meta?.[attachedMeta] === true && p.body.kind === 'text' ? p.body.text.length : 0),
        0,
      );
      if (length > attachedTextLimit)
        return {
          code: 'document_too_long',
          message: `The files hold ${length} characters of text; a question can take at most ${attachedTextLimit}.`,
          status: 422,
        } satisfies DocumentProblem;
      return { parts: all, skipped: read.flatMap((r) => (r.skipped ? [r.skipped] : [])) };
    })();
    return { reading, parts, discard };
  },
});
