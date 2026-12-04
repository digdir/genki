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
import { partsSectionChunks, splitIntoChunksByHeaders, textLayerParts } from '@genai/ingest';
import type { ConversionUnit } from '@genai/port-knowledge';
import { attachedMeta, searchedMeta } from '@genai/strategy-agent-loop';
import {
  conversationPiecesName,
  wholeFileFallback,
  type ConversationPieces,
  type KeptDocument,
  type KeptDocumentStore,
  runDocumentFolder,
  runDocumentsFolder,
  uploadFolder,
  uploadPartsName,
  uploadReading,
  uploadAskedName,
  uploadReadingName,
  uploadWaitMs,
  type UploadConvertJob,
  type UploadReading,
} from '@genai/jobs';
import { takesConversationFiles } from '@genai/definitions';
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
  const s = (spec ?? {}) as { input?: { accepts?: unknown } };
  // `uploads.conversation`, or the old `knowledge.runtimeDocuments` read the same way (#1170 Q11).
  if (!takesConversationFiles(spec)) return [];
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

/** A file of the question or of an earlier turn of its conversation, read. */
interface ReadFile {
  name: string;
  mediaType: string;
  size: number;
  /** Its upload folder in the blob store. */
  folder: string;
  /** When an earlier turn's file was uploaded: a searched file's retention counts from then. */
  uploadedAt?: string;
  parts: Part[];
  skipped?: SkippedDocument;
}

type Read = ReadFile | DocumentProblem;

/** The longest piece a too-big conversation file is cut into, in characters (#1170). */
export const conversationPieceLength = 4000;

const textLength = (parts: Part[]) =>
  parts.reduce(
    (sum, p) =>
      sum + (p.meta?.[attachedMeta] === true && p.body.kind === 'text' ? p.body.text.length : 0),
    0,
  );

/**
 * A section's text in slices of at most `max` characters, cut at the last space before the limit
 * when there is one: the section chunker keeps a part longer than its limit whole (#1170).
 */
const slicesOf = (text: string, max: number): string[] => {
  const slices: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const space = rest.lastIndexOf(' ', max);
    const at = space > max / 2 ? space : max;
    slices.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  return rest ? [...slices, rest] : slices;
};

/**
 * A too-big file's pieces for the search (#1170 Q17 to Q19): by section from its conversion parts,
 * Docling's when it read the file, or one part a page from a PDF's text layer, keeping the page a
 * piece starts on. A file with neither, Word or text, is cut at its Markdown headings. Every piece
 * starts with the line «file > heading path».
 */
export const conversationPiecesOf = (
  file: Pick<ReadFile, 'name' | 'parts'>,
  units?: readonly ConversionUnit[],
): ConversationPieces => {
  const texts = file.parts.flatMap((part) =>
    part.body.kind === 'text'
      ? [{ text: part.body.text, page: typeof part.meta?.page === 'number' ? part.meta.page : 0 }]
      : [],
  );
  // A PDF's reading has a page on every part; its text layer is one part a page.
  const paged = texts.length > 0 && texts.every((t) => t.page > 0);
  const pages: string[] = [];
  if (!units && paged) for (const t of texts) pages[t.page - 1] = t.text;
  const fromParts =
    units ?? (paged ? textLayerParts(Array.from(pages, (p) => p ?? '')) : undefined);
  if (fromParts)
    return {
      pieces: partsSectionChunks(fromParts, { splitMaxLength: conversationPieceLength })
        .filter((chunk) => chunk.text.trim() !== '')
        .flatMap((chunk) =>
          slicesOf(chunk.text, conversationPieceLength).map((slice) => ({
            text: `${[file.name, ...chunk.headingPath].join(' > ')}\n\n${slice}`,
            page: chunk.pageFrom,
          })),
        ),
    };
  // A file with no parts, Word or text, is cut at its headings (#1170 Q18).
  const text = texts.map((t) => t.text).join('\n\n');
  return {
    pieces: splitIntoChunksByHeaders(
      { minimumLength: 1, splitMaxLength: conversationPieceLength },
      text,
    )
      .filter((chunk) => chunk.content.trim() !== '')
      .map((chunk) => {
        const path = [...chunk.metadata.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([, heading]) => heading);
        return { text: `${[file.name, ...path].join(' > ')}\n\n${chunk.content}` };
      }),
  };
};

/** The parts `upload.convert` kept beside the upload, when Docling read it (#1170 Q20). */
const keptUnits = async (blobs: BlobStore, tenant: string, folder: string) => {
  const found = await blobs.get({ tenant, path: `${folder}/${uploadPartsName}` });
  if (!found) return undefined;
  try {
    const kept = JSON.parse(new TextDecoder().decode(found.body)) as { units?: unknown };
    return Array.isArray(kept.units) ? (kept.units as ConversionUnit[]) : undefined;
  } catch {
    return undefined;
  }
};

/** The marker the run gets for a file it searches rather than reads whole (#1170). */
const searchedPart = (name: string): Part => ({
  mime: 'text/plain',
  body: { kind: 'text', text: '' },
  meta: { [searchedMeta]: true, name },
});

/** What the intake needs to keep a conversation's files too big for the prompt (#1170). */
export interface ConversationFiles {
  store: Pick<
    KeptDocumentStore,
    'addConversationFile' | 'conversationFiles' | 'remove' | 'markConversationFileDeleting'
  >;
  /** Sends `kept.delete`, which removes a searched file's chunks, files and row (ADR 0077). */
  sendDelete?(job: { tenant: string; document: string }): Promise<unknown>;
  /**
   * The question's whole-file budget, from its model's window, and whether its service searches
   * files: it takes them for the conversation and its strategy searches (#1170 Q5, Q6).
   */
  serviceOf(capability: string): Promise<{ budget: number; searches: boolean }>;
}

/** Marks a conversation's searched files `deleting` and sends their deletes (#1170 Q1, ADR 0077). */
export const deleteConversationFiles = async (
  kept: {
    store: Pick<KeptDocumentStore, 'markConversationDeleting'>;
    sendDelete(job: { tenant: string; document: string }): Promise<unknown>;
  },
  tenant: string,
  conversation: string,
  by: 'user' | 'retention',
) => {
  const ids = await kept.store.markConversationDeleting(tenant, conversation, by);
  // A lost job leaves a `deleting` row, which the nightly retention sends again.
  for (const document of ids) await kept.sendDelete({ tenant, document }).catch(() => undefined);
  return ids.length;
};

/**
 * Keeps the files sent with a question in the organisation's Blob, next to the conversation, and
 * gives the question their text: text files at once, PDF and Word once the worker has read them,
 * one part a page (ADR 0077). In a conversation, the files of its earlier turns are read again too
 * (#1170 Q8). Files go whole into the prompt while they fit its budget; in a conversation of a
 * service that searches, the rest are cut into pieces for the run to search, and none is ever cut
 * short (#1170).
 */
export const runtimeDocumentStore = (
  blobs: BlobStore,
  reader: UploadReader = {},
  files?: ConversationFiles,
): RuntimeDocumentStore => ({
  store: async (principal, documents, capability, conversation) => {
    const tenant = principal.tenant;
    if (!tenant) throw new Error('documents need an organisation');
    const converted = (d: RuntimeDocument) => !d.asFile && convertedTypes.includes(d.mediaType);
    // What this question kept, so a caller that keeps nothing, or a failure, can delete it.
    const kept: string[] = [];
    // The searched files this question added: a question that is not asked takes them back.
    let searchedHere: { id: string; name: string; folder: string }[] = [];
    const discard = async () => {
      // Its chunks may be written already: the one delete order removes them, then the row (ADR 0077).
      // An earlier turn's file that this question found too big stays: it is the conversation's.
      for (const { id, folder } of searchedHere.splice(0))
        if (!kept.includes(folder)) continue;
        else if (files?.sendDelete && (await files.store.markConversationFileDeleting(tenant, id)))
          await files.sendDelete({ tenant, document: id }).catch(() => undefined);
        else await files?.store.remove(tenant, id);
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

    const pagesOf = (
      reading: Exclude<UploadReading, { refused: string }>,
      name: string,
      info: BlobInfo,
    ) =>
      reading.pages.map((p): Part => ({
        mime: 'text/markdown',
        body: { kind: 'text', text: p.text },
        meta: {
          [attachedMeta]: true,
          name,
          path: info.path,
          sha256: info.sha256,
          ...(p.page === undefined ? {} : { page: p.page }),
        },
      }));

    const readByWorker = async (
      d: RuntimeDocument,
      job: UploadConvertJob,
      info: BlobInfo,
    ): Promise<Read> => {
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
            name: d.name,
            mediaType: d.mediaType,
            size: d.body.byteLength,
            folder: uploadFolder(job),
            parts: pagesOf(reading, d.name, info),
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

    /** The files earlier turns of the conversation kept, in the order they came (#1170 Q8). */
    const earlierFiles = async (): Promise<{ read: ReadFile[]; searched: KeptDocument[] }> => {
      if (!conversation || !conversationName) return { read: [], searched: [] };
      // Only this service's own: a conversation is not bound to one service, and another service's
      // file is neither searched nor named here (#1170).
      const searched = ((await files?.store.conversationFiles(tenant, conversation)) ?? []).filter(
        (f) => f.folder?.startsWith(`${folder}/`),
      );
      const searchedFolders = new Set(searched.map((f) => f.folder));
      const byUpload = new Map<string, BlobInfo[]>();
      for (const blob of await blobs.list(tenant, `${folder}/`)) {
        const rest = blob.path.slice(folder.length + 1).split('/');
        if (rest.length < 2) continue;
        const upload = `${folder}/${rest[0]}`;
        byUpload.set(upload, [...(byUpload.get(upload) ?? []), blob]);
      }
      const read: { at: string; file: ReadFile }[] = [];
      for (const [upload, stored] of byUpload) {
        if (searchedFolders.has(upload) || kept.includes(upload)) continue;
        // Only a stored question's files: one a refused question left is never read (#1170).
        if (!stored.some((b) => b.path === `${upload}/${uploadAskedName}`)) continue;
        const original = stored.find((b) => !b.path.slice(upload.length + 1).includes('/'));
        if (!original) continue;
        const name = original.path.slice(upload.length + 1);
        const base = {
          name,
          mediaType: original.contentType.split(';')[0] ?? '',
          size: original.size,
          folder: upload,
          uploadedAt: original.createdAt,
        };
        const readingBlob = stored.find((b) => b.path === `${upload}/${uploadReadingName}`);
        if (readingBlob) {
          const found = await blobs.get({ tenant, path: readingBlob.path });
          const parsed =
            found &&
            uploadReading.safeParse(JSON.parse(new TextDecoder().decode(found.body)) as unknown);
          if (!parsed || !parsed.success || 'refused' in parsed.data) continue;
          read.push({
            at: base.uploadedAt,
            file: { ...base, parts: pagesOf(parsed.data, name, original) },
          });
          continue;
        }
        if (convertedTypes.includes(base.mediaType) || !readableTypes.has(base.mediaType)) continue;
        const body = await blobs.get({ tenant, path: original.path });
        if (!body) continue;
        const part = readablePart(original, body.body);
        if (part.body.kind !== 'text') continue;
        read.push({
          at: base.uploadedAt,
          file: { ...base, parts: [{ ...part, meta: { ...part.meta, [attachedMeta]: true } }] },
        });
      }
      return {
        read: read.sort((a, b) => a.at.localeCompare(b.at)).map((r) => r.file),
        searched,
      };
    };

    const reads: Promise<Read | { parts: Part[] }>[] = [];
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
        const parts = [
          part.body.kind === 'text'
            ? { ...part, meta: { ...part.meta, [attachedMeta]: true } }
            : part,
        ];
        reads.push(
          Promise.resolve(
            part.body.kind === 'text'
              ? {
                  name: d.name,
                  mediaType: d.mediaType,
                  size: d.body.byteLength,
                  folder: `${folder}/${upload}`,
                  parts,
                }
              : { parts },
          ),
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
      const own = done as (ReadFile | { parts: Part[] })[];
      const fresh = own.filter((r): r is ReadFile => 'name' in r);
      const asIs = own.filter((r) => !('name' in r)).flatMap((r) => r.parts);
      const earlier = await earlierFiles();
      const service = (await files?.serviceOf(capability)) ?? {
        budget: wholeFileFallback,
        searches: false,
      };
      // Whole while they fit, earlier files first: they were read whole before (#1170 Q5, Q8).
      let used = 0;
      const whole: ReadFile[] = [];
      const tooBig: ReadFile[] = [];
      for (const file of [...earlier.read, ...fresh]) {
        const length = textLength(file.parts);
        if (used + length <= service.budget) {
          whole.push(file);
          used += length;
        } else tooBig.push(file);
      }
      if (tooBig.length) {
        const total = [...earlier.read, ...fresh].reduce((n, f) => n + textLength(f.parts), 0);
        const tooLong = (hint = '') =>
          ({
            code: 'document_too_long',
            message: `The files hold ${total} characters of text; a question can take at most ${service.budget}.${hint}`,
            status: 422,
          }) satisfies DocumentProblem;
        // Searched only in a conversation of a service that searches; never cut short (#1170 Q6, Q7).
        if (!service.searches || !files) return tooLong();
        if (!conversation)
          return tooLong(
            ' Send genai_conversation: true to keep the files in a conversation, where a file too long to read whole is searched.',
          );
        for (const file of tooBig) {
          await blobs.put(
            { tenant, path: `${file.folder}/${conversationPiecesName}` },
            new TextEncoder().encode(
              JSON.stringify(
                conversationPiecesOf(file, await keptUnits(blobs, tenant, file.folder)),
              ),
            ),
            'application/json',
          );
          const row = await files.store.addConversationFile(tenant, {
            id: randomUUID(),
            conversation,
            folder: file.folder,
            name: file.name,
            mediaType: file.mediaType,
            size: file.size,
            ...(file.uploadedAt ? { uploadedAt: file.uploadedAt } : {}),
          });
          searchedHere = [...searchedHere, { id: row.id, name: file.name, folder: file.folder }];
        }
      }
      const searchedNames = [
        ...earlier.searched.map((f) => f.name),
        ...searchedHere.map((f) => f.name),
      ];
      return {
        parts: [...whole.flatMap((f) => f.parts), ...asIs, ...searchedNames.map(searchedPart)],
        skipped: [...fresh, ...earlier.read].flatMap((r) => (r.skipped ? [r.skipped] : [])),
        searched: searchedNames,
      };
    })();
    return {
      reading,
      parts,
      discard,
      asked: async () => {
        for (const upload of kept)
          await blobs.put(
            { tenant, path: `${upload}/${uploadAskedName}` },
            new TextEncoder().encode('{}'),
            'application/json',
          );
      },
      // Once the run answered: whether each searched file was written in time (#1170 Q9).
      searchedDocuments: async () =>
        conversation && files
          ? (await files.store.conversationFiles(tenant, conversation))
              .filter((f) => f.folder?.startsWith(`${folder}/`))
              .map((f) => ({
                name: f.name,
                state: f.status === 'ready' ? ('searched' as const) : ('reading' as const),
              }))
          : [],
    };
  },
});
