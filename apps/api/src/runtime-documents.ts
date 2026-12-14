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
import type { Part, QuestionReading } from '@genai/contracts';
import {
  documentNameOf,
  documentPieceLength,
  documentPiecesOf,
  markdownParts,
  partsFormatOf,
  documentSectionsOf,
  storedDocumentName,
} from '@genai/ingest';
import type { ConversionUnit } from '@genai/port-knowledge';
import { attachedMeta, attachedSectionsMeta, searchedMeta } from '@genai/strategy-agent-loop';
import {
  conversationPiecesName,
  wholeFileFallback,
  type ConversationPieces,
  type KeptDocumentStore,
  runDocumentFolder,
  runDocumentServiceFolder,
  runDocumentsFolder,
  serviceDocumentFolder,
  uploadFolder,
  uploadPartsName,
  uploadReading,
  uploadAskedName,
  uploadReadingName,
  uploadTitle,
  uploadTitleName,
  uploadTook,
  uploadTookName,
  uploadWaitMs,
  type UploadConvertJob,
  type UploadReading,
} from '@genai/jobs';
import { takesConversationFiles } from '@genai/definitions';
import { mediaTypeCovers } from '@genai/kernel';
import { blobPart, readablePart, type BlobInfo, type BlobStore } from '@genai/port-blob';
import { parse as parseYaml } from 'yaml';

/** Text the API reads itself, and PDF, Word and HTML, which the worker reads (ADR 0077). */
const readableTypes = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  ...convertedTypes,
]);

/** Every document type genki reads, not `input.accepts`; PDF, Word and HTML only with a worker (#1312). */
export const runtimeDocumentTypes = (
  spec: unknown,
  { converted = true }: { converted?: boolean } = {},
): string[] =>
  // `uploads.conversation`, or the old `knowledge.runtimeDocuments` read the same way (#1170 Q11).
  takesConversationFiles(spec)
    ? [...readableTypes].filter((type) => converted || !convertedTypes.includes(type))
    : [];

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

/** Removes a conversation's folder under every known or listed service folder (#1323). */
export const deleteConversationDocuments = async (
  blobs: Pick<BlobStore, 'list' | 'deleteFolder'>,
  tenant: string,
  conversation: string,
  serviceFolders: Iterable<string> = [],
): Promise<number> => {
  const segment = conversationSegment(conversation);
  const folders = new Set([...serviceFolders].flatMap((f) => [f, runDocumentServiceFolder(f)]));
  let deleted = 0;
  for (const blob of await blobs.list(tenant, `${runDocumentsFolder}/`)) {
    const parts = blob.path.split('/');
    folders.add(parts.slice(0, 2).join('/'));
    if (parts.slice(2, 4).join('/') === segment) deleted += 1;
  }
  for (const folder of folders) await blobs.deleteFolder(tenant, `${folder}/${segment}/`);
  return deleted;
};

/** How the API has the worker read a PDF, Word or HTML file, and how long a question waits for it. */
export interface UploadReader {
  /** Sends `upload.convert`; without it, PDF, Word and HTML cannot be read here. */
  convert?: (job: UploadConvertJob) => Promise<void>;
  /** 2 minutes: Azure's ingress ends a request at 240 s, and the answer needs the rest (ADR 0077). */
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const unavailable: DocumentProblem = {
  code: 'documents_not_accepted',
  message: 'PDF, Word and HTML files cannot be read right now. Try again later.',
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
  /** The name it is shown and cited by: its PDF's real title, else its cleaned file name (#1377). */
  name: string;
  /** The file name it is kept by, which the model is told beside its name (#1377 Q5). */
  file: string;
  mediaType: string;
  size: number;
  /** Its upload folder in the blob store. */
  folder: string;
  /** When an earlier turn's file was uploaded: a searched file's retention counts from then. */
  uploadedAt?: string;
  parts: Part[];
  skipped?: SkippedDocument;
  /** Read by the worker while the question waited, and how, when the worker said (#1316). */
  waited?: QuestionReading['files'][number];
}

type Read = ReadFile | DocumentProblem;

/** The longest piece a too-big conversation file is cut into, in characters (#1170). */
export const conversationPieceLength = documentPieceLength;

const textLength = (parts: Part[]) =>
  parts.reduce(
    (sum, p) =>
      sum + (p.meta?.[attachedMeta] === true && p.body.kind === 'text' ? p.body.text.length : 0),
    0,
  );

/**
 * A too-big file's pieces for the search (#1170 Q17 to Q19), cut by the one cutter kept documents
 * use too (#1309): every piece starts with the line «file > heading path».
 */
export const conversationPiecesOf = (
  file: Pick<ReadFile, 'name' | 'parts'> & { mediaType?: string },
  units?: readonly ConversionUnit[],
): ConversationPieces => {
  const texts = file.parts.flatMap((part) =>
    part.body.kind === 'text'
      ? [
          {
            text: part.body.text,
            ...(typeof part.meta?.page === 'number' ? { page: part.meta.page } : {}),
          },
        ]
      : [],
  );
  // Markdown the API read itself gets its own parts, picked by its media type (#1524).
  const text = texts.map((t) => t.text).join('\n\n');
  const own =
    units ??
    (partsFormatOf(new TextEncoder().encode(text), file.mediaType) === 'markdown'
      ? markdownParts(text)
      : undefined);
  return { pieces: documentPiecesOf(texts, { ...(own ? { units: own } : {}), label: file.name }) };
};

/** The parts `upload.convert` kept beside the upload, a PDF's or a Word file's (#1170 Q20, #1524). */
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

/** The PDF's own Title `upload.convert` kept beside the upload, when it read one (#1377). */
const keptTitle = async (blobs: BlobStore, tenant: string, folder: string) => {
  const found = await blobs.get({ tenant, path: `${folder}/${uploadTitleName}` });
  if (!found) return undefined;
  try {
    const parsed = uploadTitle.safeParse(JSON.parse(new TextDecoder().decode(found.body)));
    return parsed.success ? parsed.data.title : undefined;
  } catch {
    return undefined;
  }
};

/** A whole file's sections from its kept parts, on its first page, so the run cites it by section (#1377, #1524). */
const withSections = (parts: Part[], units: readonly ConversionUnit[] | undefined): Part[] => {
  const sections = units ? documentSectionsOf(units) : [];
  const [first, ...rest] = parts;
  if (!first || sections.length === 0) return parts;
  return [
    {
      ...first,
      meta: {
        ...first.meta,
        [attachedSectionsMeta]: sections.map((s) => ({
          text: s.text,
          ...(s.headingPath.length ? { headers: s.headingPath } : {}),
          ...(s.page === undefined ? {} : { page: s.page }),
        })),
      },
    },
    ...rest,
  ];
};

/** The marker the run gets for a file it searches rather than reads whole (#1170). */
const searchedPart = ({ name, file }: { name: string; file?: string | undefined }): Part => ({
  mime: 'text/plain',
  body: { kind: 'text', text: '' },
  meta: { [searchedMeta]: true, name, ...(file ? { file } : {}) },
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
    let searchedHere: { id: string; name: string; file: string; folder: string }[] = [];
    const discard = async () => {
      // Its chunks may be written already: the one delete order removes them, then the row (ADR 0077).
      // An earlier turn's file that this question found too big stays: it is the conversation's.
      for (const { id, folder } of searchedHere.splice(0))
        if (!kept.includes(folder)) continue;
        else if (files?.sendDelete && (await files.store.markConversationFileDeleting(tenant, id)))
          await files.sendDelete({ tenant, document: id }).catch(() => undefined);
        else await files?.store.remove(tenant, id);
      // The whole folder, also what a stopped write left there with no metadata (#1323).
      for (const folder of kept.splice(0)) await blobs.deleteFolder(tenant, `${folder}/`);
    };
    let stopped = false;
    if (documents.some(converted) && !reader.convert)
      return { reading: [], parts: Promise.resolve(unavailable), discard };
    const capabilityFolder = serviceDocumentFolder(capability);
    const conversationName = conversation && safeConversation(conversation);
    const folder = conversationName
      ? `${capabilityFolder}/conversations/c-${conversationName}`
      : capabilityFolder;
    const threadFolders = conversationName
      ? [
          ...new Set([
            folder,
            `${runDocumentFolder(capability)}/conversations/c-${conversationName}`,
          ]),
        ]
      : [];
    const ownFile = (f: { folder?: string }) =>
      f.folder !== undefined && runDocumentServiceFolder(f.folder) === capabilityFolder;
    const sleep = reader.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const now = reader.now ?? Date.now;
    const waitMs = reader.waitMs ?? uploadWaitMs;
    const pollMs = reader.pollMs ?? 1000;

    const pagesOf = (
      reading: Exclude<UploadReading, { refused: string }>,
      name: string,
      file: string,
      info: BlobInfo,
    ) =>
      reading.pages.map((p): Part => ({
        mime: 'text/markdown',
        body: { kind: 'text', text: p.text },
        meta: {
          [attachedMeta]: true,
          name,
          file,
          path: info.path,
          sha256: info.sha256,
          ...(p.page === undefined ? {} : { page: p.page }),
        },
      }));

    /** How the worker read an upload, from the `took.json` it writes before the reading; none from an old worker. */
    const tookOf = async (job: UploadConvertJob) => {
      const found = await blobs.get({ tenant, path: `${uploadFolder(job)}/${uploadTookName}` });
      if (!found) return {};
      try {
        const parsed = uploadTook.safeParse(JSON.parse(new TextDecoder().decode(found.body)));
        if (!parsed.success) return {};
        const { by, queuedMs, readMs, busyWaits } = parsed.data;
        return { by, queuedMs, readMs, busyWaits };
      } catch {
        return {};
      }
    };

    const readByWorker = async (
      d: RuntimeDocument,
      job: UploadConvertJob,
      info: BlobInfo,
    ): Promise<Read> => {
      const file = fileName(d.name);
      // The title is not read yet: a refusal or a timeout names the file by its cleaned name.
      const cleaned = documentNameOf({ fileName: file });
      const path = `${uploadFolder(job)}/${uploadReadingName}`;
      const until = now() + waitMs;
      for (;;) {
        if (stopped) return unavailable;
        const found = await blobs.get({ tenant, path });
        if (found) {
          const parsed = uploadReading.safeParse(
            JSON.parse(new TextDecoder().decode(found.body)) as unknown,
          );
          if (!parsed.success) return refusal(cleaned, 'unsupported_document_type');
          const reading = parsed.data;
          if ('refused' in reading) return refusal(cleaned, reading.refused);
          const { pages, images } = reading.skipped;
          const at = uploadFolder(job);
          const name = documentNameOf({
            fileName: file,
            title: await keptTitle(blobs, tenant, at),
          });
          return {
            name,
            file,
            mediaType: d.mediaType,
            size: d.body.byteLength,
            folder: at,
            parts: withSections(
              pagesOf(reading, name, file, info),
              await keptUnits(blobs, tenant, at),
            ),
            ...(pages.length || images ? { skipped: { name, pages, images } } : {}),
            waited: { name, ...(await tookOf(job)) },
          };
        }
        if (now() >= until)
          return {
            code: 'document_conversion_timeout',
            message: `${cleaned} could not be read in ${Math.round(waitMs / 1000)} seconds. Try again, or send a smaller file.`,
            status: 504,
          } satisfies DocumentProblem;
        await sleep(pollMs);
      }
    };

    /** The files earlier turns of the conversation kept, in the order they came (#1170 Q8). */
    const earlierFiles = async (): Promise<{
      read: ReadFile[];
      searched: { name: string; file?: string }[];
    }> => {
      if (!conversation || !conversationName) return { read: [], searched: [] };
      // Only this service's own: a conversation is not bound to one service, and another service's
      // file is neither searched nor named here (#1170).
      const searched = ((await files?.store.conversationFiles(tenant, conversation)) ?? []).filter(
        ownFile,
      );
      const searchedFolders = new Set(searched.map((f) => f.folder));
      const byUpload = new Map<string, BlobInfo[]>();
      for (const at of threadFolders)
        for (const blob of await blobs.list(tenant, `${at}/`)) {
          const rest = blob.path.slice(at.length + 1).split('/');
          if (rest.length < 2) continue;
          const upload = `${at}/${rest[0]}`;
          byUpload.set(upload, [...(byUpload.get(upload) ?? []), blob]);
        }
      /** An upload's own file, the one blob directly in its folder, and the name it was kept by. */
      const originalOf = (upload: string) =>
        byUpload.get(upload)?.find((b) => !b.path.slice(upload.length + 1).includes('/'));
      const read: { at: string; file: ReadFile }[] = [];
      for (const [upload, stored] of byUpload) {
        if (searchedFolders.has(upload) || kept.includes(upload)) continue;
        // Only a stored question's files: one a refused question left is never read (#1170).
        if (!stored.some((b) => b.path === `${upload}/${uploadAskedName}`)) continue;
        const original = originalOf(upload);
        if (!original) continue;
        const file = original.path.slice(upload.length + 1);
        const base = {
          name: documentNameOf({ fileName: file }),
          file,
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
          const name = documentNameOf({
            fileName: file,
            title: await keptTitle(blobs, tenant, upload),
          });
          read.push({
            at: base.uploadedAt,
            file: {
              ...base,
              name,
              parts: withSections(
                pagesOf(parsed.data, name, file, original),
                await keptUnits(blobs, tenant, upload),
              ),
            },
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
          file: {
            ...base,
            parts: [
              {
                ...part,
                meta: { ...part.meta, [attachedMeta]: true, name: base.name, file: base.file },
              },
            ],
          },
        });
      }
      return {
        read: read.sort((a, b) => a.at.localeCompare(b.at)).map((r) => r.file),
        // A row holds the readable name since #1377, or the file name before it.
        searched: searched.map((f) => {
          const original = f.folder ? originalOf(f.folder) : undefined;
          const file = original && f.folder ? original.path.slice(f.folder.length + 1) : undefined;
          return { name: storedDocumentName(f.name), ...(file ? { file } : {}) };
        }),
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
        const file = fileName(d.name);
        const name = documentNameOf({ fileName: file });
        const parts = [
          part.body.kind === 'text'
            ? { ...part, meta: { ...part.meta, [attachedMeta]: true, name, file } }
            : part,
        ];
        reads.push(
          Promise.resolve(
            part.body.kind === 'text'
              ? {
                  name,
                  file,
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
      // The title is not read yet: the file is named by its cleaned name while it is read.
      reading.push(documentNameOf({ fileName: fileName(d.name) }));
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
          searchedHere = [
            ...searchedHere,
            { id: row.id, name: file.name, file: file.file, folder: file.folder },
          ];
        }
      }
      const searchedFiles = [...earlier.searched, ...searchedHere];
      return {
        parts: [...whole.flatMap((f) => f.parts), ...asIs, ...searchedFiles.map(searchedPart)],
        skipped: [...fresh, ...earlier.read].flatMap((r) => (r.skipped ? [r.skipped] : [])),
        searched: searchedFiles.map((f) => f.name),
        ...(fresh.some((r) => r.waited)
          ? { read: fresh.flatMap((r) => (r.waited ? [r.waited] : [])) }
          : {}),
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
              .filter(ownFile)
              .map((f) => ({
                name: storedDocumentName(f.name),
                state: f.status === 'ready' ? ('searched' as const) : ('reading' as const),
              }))
          : [],
    };
  },
});
