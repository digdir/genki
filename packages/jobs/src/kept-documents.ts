import type { Principal } from '@genai/contracts';
import type { BlobStore } from '@genai/port-blob';
import { z } from 'zod';
import { defineQueue, queueWork, type QueueWork } from './job-queue.js';

/**
 * A person's kept documents («Dine dokumenter», ADR 0077): private to one login in one organisation,
 * read by a worker job into the organisation's private space, and deleted in one order whoever
 * deletes them.
 */

const minute = 60;

/** A kept document's state as its owner sees it; `deleting` leaves the list at once. */
export type KeptStatus = 'reading' | 'ready' | 'refused' | 'deleting';

/** Why a kept document gives no text: the intake's codes (#796), and the reading's own time limit. */
export const keptRefusals = [
  'document_encrypted',
  'document_no_text',
  'unsupported_document_type',
  'document_conversion_timeout',
] as const;
export type KeptRefusal = (typeof keptRefusals)[number];

/** How long a kept document may stay `reading` before it is refused with `document_conversion_timeout`. */
export const keptReadingMs = 15 * 60 * 1000;

/** The days a kept document lasts unused, when the organisation sets none (ADR 0077, not yet confirmed by the personvernombud). */
export const keptIdleDaysDefault = 365;

/** A login genki verified itself: the only kind of caller with kept documents. */
export interface KeptLogin {
  tenant: string;
  issuer: string;
  subject: string;
}

/**
 * The login a person's kept documents belong to, or undefined. Only an employee or citizen genki
 * verified from their own login has kept documents, also one signed in through a registered client
 * such as the hosted assistant (confined to its service): never an API key (also one that names a
 * user in `x-user-id`; keys are never employees or citizens), a Maskinporten client, or an operator
 * acting in an organisation (ADR 0077, #1168 Q9, #1169 Q3).
 */
export const keptLoginOf = (principal: Principal | undefined): KeptLogin | undefined => {
  if (!principal) return undefined;
  if (principal.kind !== 'employee' && principal.kind !== 'citizen') return undefined;
  if (principal.actor || !principal.tenant) return undefined;
  return { tenant: principal.tenant, issuer: principal.issuer, subject: principal.subject };
};

export interface KeptDocument {
  tenant: string;
  id: string;
  /**
   * The random user id the login was given; never a name, a subject or an identity number. A
   * searched conversation file has none: it belongs to its conversation (#1170).
   */
  user?: string;
  /** A conversation file too big for the prompt: its conversation, whose scope its chunks carry (#1170). */
  conversation?: string;
  /** A conversation file's upload folder in the blob store, deleted with the file. */
  folder?: string;
  name: string;
  /** The login's own project the document belongs to; without one it is in «Dine dokumenter». */
  project?: string;
  mediaType: string;
  size: number;
  status: KeptStatus;
  reason?: KeptRefusal;
  /** Who asked for the delete, once the document is `deleting`. */
  deletedBy?: KeptDeleter;
  createdAt: string;
  lastUsed: string;
}

export interface NewKeptDocument {
  id: string;
  user: string;
  /** The caller's own project, found by the route; `add` refuses one deleted meanwhile. */
  project?: string;
  name: string;
  mediaType: string;
  size: number;
}

/** A conversation file too big for the prompt, searched in its conversation only (ADR 0077, #1170). */
export interface NewConversationFile {
  id: string;
  conversation: string;
  /** Its upload folder, `run-documents/<service>/conversations/c-<conversation>/<upload>`. */
  folder: string;
  /** When its upload was stored, if before now: its `createdAt`, which its retention counts from. */
  uploadedAt?: string;
  name: string;
  mediaType: string;
  size: number;
}

/** The platform rows of kept documents; every read is inside one tenant. */
export interface KeptDocumentStore {
  /** The login's random user id; with `create`, one is made the first time, also when two replicas race. */
  userOf(login: KeptLogin, create: boolean): Promise<string | undefined>;
  /** Adds a row; throws `KeptProjectGoneError` when its project is gone, also when deleted meanwhile. */
  add(tenant: string, document: NewKeptDocument): Promise<KeptDocument>;
  /** The user's documents in «Dine dokumenter», without those being deleted or in a project. */
  list(tenant: string, user: string): Promise<KeptDocument[]>;
  /** One of the user's documents in «Dine dokumenter», unless it is another user's, in a project or being deleted. */
  get(tenant: string, user: string, id: string): Promise<KeptDocument | undefined>;
  /** The user's documents in one of their projects, without those being deleted. */
  listProject(tenant: string, user: string, project: string): Promise<KeptDocument[]>;
  /** One of the user's documents in one of their projects, unless it is being deleted. */
  getProject(
    tenant: string,
    user: string,
    project: string,
    id: string,
  ): Promise<KeptDocument | undefined>;
  /** How many documents each of the user's projects has, without those being deleted. */
  countProjects(tenant: string, user: string): Promise<Record<string, number>>;
  /** Marks every document of one of the user's projects `deleting`, and gives their ids. */
  markProjectDeleting(tenant: string, user: string, project: string): Promise<string[]>;
  /** Any document of the tenant, for the worker; `deleting` ones too. */
  find(tenant: string, id: string): Promise<KeptDocument | undefined>;
  /** Adds a searched conversation file, `reading` until the worker has written its chunks (#1170). */
  addConversationFile(tenant: string, file: NewConversationFile): Promise<KeptDocument>;
  /** A conversation's searched files, without those being deleted. */
  conversationFiles(tenant: string, conversation: string): Promise<KeptDocument[]>;
  /** Marks one searched conversation file `deleting`, as its user asked; false when it is none (#1170). */
  markConversationFileDeleting(tenant: string, id: string): Promise<boolean>;
  /** Marks every searched file of a conversation `deleting`, and gives their ids (#1170 Q1). */
  markConversationDeleting(
    tenant: string,
    conversation: string,
    by: Exclude<KeptDeleter, 'admin'>,
  ): Promise<string[]>;
  /** Ends a reading; false when the document is no longer `reading`. */
  settle(
    tenant: string,
    id: string,
    outcome: { status: 'ready' } | { status: 'refused'; reason: KeptRefusal },
  ): Promise<boolean>;
  /** Marks one of the user's documents `deleting`; false when it is not theirs or already gone. */
  markDeleting(tenant: string, user: string, id: string): Promise<boolean>;
  /** Marks every document of one user `deleting`, and gives their ids. */
  markUserDeleting(tenant: string, user: string): Promise<string[]>;
  /**
   * Marks the tenant's documents unused since `before` `deleting`, and those of a project that is
   * gone (a project delete stopped before its documents were marked), and gives their ids.
   */
  markIdleDeleting(tenant: string, before: string): Promise<string[]>;
  /**
   * Marks the tenant's searched conversation files uploaded before the cutoff of their upload folder
   * `deleting`, by the retention job, and gives their ids (ADR 0077, #1170).
   */
  markConversationFilesExpired(
    tenant: string,
    cutoff: (folder: string) => string,
  ): Promise<string[]>;
  /** The tenant's documents being deleted, for a retry of a delete stopped halfway. */
  deleting(tenant: string): Promise<string[]>;
  /**
   * The tenant's kept documents, not conversation files, still `reading` and added before `before`:
   * an upload that stopped, or a read that never ended (#1318).
   */
  staleReading(tenant: string, before: string): Promise<KeptDocument[]>;
  /** Marks a kept document still `reading` `deleting` by the retention job; false when it is not (#1318). */
  markAbandonedDeleting(tenant: string, id: string): Promise<boolean>;
  /** Restarts the idle clock of the user's documents. */
  touch(tenant: string, user: string, ids: string[], at: string): Promise<void>;
  /** Deletes the content key its name was sealed with, then the row: the delete's last step. */
  remove(tenant: string, id: string): Promise<void>;
  /**
   * Marks a run that read a kept document, and its conversation, so its question and answer are
   * hidden from others, and so is every turn of that conversation: their history holds the answer.
   */
  markTurn(tenant: string, task: string, thread?: string): Promise<void>;
  /** Of these runs, the ones that read a kept document or are in a conversation one of which did. */
  keptTurns(tenant: string, tasks: KeptTurn[]): Promise<Set<string>>;
}

/** A run as the kept-turn check needs it: its id, and its conversation when it has one. */
export interface KeptTurn {
  id: string;
  thread?: string;
}

const segment = z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/, 'a tenant');

/** Ids only: the file's name and text never go in a job (ADR 0041, ADR 0077). */
export const keptJobPayload = z.strictObject({ tenant: segment, document: z.uuid() });
export type KeptJob = z.infer<typeof keptJobPayload>;

/** Reads a kept document to text, chunks and embeds it, and writes it into the private space. */
export const keptReadQueue = defineQueue({
  name: 'kept.read',
  policy: 'standard',
  payload: keptJobPayload,
  expireInSeconds: 15 * minute,
  heartbeatSeconds: minute,
  retryLimit: 3,
  retryDelaySeconds: 30,
  deadLetter: false,
});

/** Steps 2 to 4 of a kept document's delete, tried again until they are done (ADR 0077). */
export const keptDeleteQueue = defineQueue({
  name: 'kept.delete',
  policy: 'standard',
  payload: keptJobPayload,
  expireInSeconds: 10 * minute,
  heartbeatSeconds: minute,
  retryLimit: 10,
  retryDelaySeconds: 60,
  deadLetter: false,
});

/** A project document's upload or row names a project that is gone, also one deleted meanwhile. */
export class KeptProjectGoneError extends Error {
  constructor() {
    super('Project not found');
  }
}

/** The folder of a kept document's files in the organisation's blob root: genki's ids only. */
export const keptFolder = (user: string, document: string) => `users/${user}/${document}`;

/**
 * The folder of a document's files: its project's when it has one (ADR 0077), else its user's. A
 * project id can start with `-` or `_`, which a blob path segment may not, so its segment is
 * `p-<id>`.
 */
export const keptFolderOf = (document: {
  user?: string;
  id: string;
  project?: string;
  /** A searched conversation file's upload folder, deleted with the file (#1170). */
  folder?: string;
}) =>
  document.folder ??
  (document.project === undefined
    ? keptFolder(document.user ?? '', document.id)
    : `projects/p-${document.project}/${document.id}`);

/**
 * The scope a document's chunks carry in the private space: `conversation:<id>` for a searched
 * conversation file (#1170), else `project:<id>` or `user:<id>`.
 */
export const keptScopeOf = (document: {
  user?: string;
  project?: string;
  conversation?: string;
}) =>
  document.conversation !== undefined
    ? `conversation:${document.conversation}`
    : document.project === undefined
      ? `user:${document.user ?? ''}`
      : `project:${document.project}`;

/** What storing an upload needs: the rows, the blob store and the worker's two queues. */
export interface KeptUploadDeps {
  store: Pick<KeptDocumentStore, 'add' | 'find' | 'markDeleting'>;
  blobs: Pick<BlobStore, 'put' | 'delete'>;
  sendRead(job: KeptJob): Promise<unknown>;
  sendDelete(job: KeptJob): Promise<unknown>;
}

/** An upload stored and its reading sent, or one deleted while it stored its file. */
export type KeptUpload = { document: KeptDocument } | { gone: true };

/**
 * A day after its upload, a kept document still `reading` is refused by the nightly job, or deleted
 * when its file never arrived (#1318).
 */
export const keptUploadGraceMs = 24 * 60 * 60 * 1000;

/**
 * How long an upload may still be storing its file after its row is added: the body is in memory by
 * then, so storing it takes seconds. Until then the delete job fails on a `deleting` row whose folder
 * is empty, so the queue tries again and finds the file if it lands. It is shorter than the delete
 * queue's tries, so a retried delete whose files are already gone finishes within them (#1318).
 */
export const keptUploadStoreMs = 5 * 60 * 1000;

/** A delete found an empty folder while the document's upload may still be storing its file. */
export class KeptFileNotStoredError extends Error {
  constructor() {
    super('The kept document may still be storing its file');
  }
}

/**
 * Stores an upload: its row, then its file, then its job (#1318). A stop between any two leaves a row
 * that the nightly job finishes, never a file with no row, which nothing would delete (ADR 0077).
 * Throws `KeptProjectGoneError` when its project is gone before the row is added.
 */
export const storeKeptUpload = async (
  deps: KeptUploadDeps,
  tenant: string,
  document: NewKeptDocument,
  file: { name: string; body: Uint8Array; mediaType: string },
): Promise<KeptUpload> => {
  const job = { tenant, document: document.id };
  const added = await deps.store.add(tenant, document);
  const path = `${keptFolderOf(document)}/${file.name}`;
  // Without its file or its job it would stay `reading`: its files and row go again at once.
  const undo = async (error: unknown) => {
    await deps.store.markDeleting(tenant, document.user, document.id).catch(() => undefined);
    await deps.sendDelete(job).catch(() => undefined);
    throw error;
  };
  await deps.blobs.put({ tenant, path }, file.body, file.mediaType).catch(undo);
  // Deleted while its file was stored (another tab, a project delete, an erase): its delete may have
  // run before the file landed, so it is sent again to find the file.
  const now = await deps.store.find(tenant, document.id);
  if (!now || now.status === 'deleting') {
    if (now) await deps.sendDelete(job).catch(() => undefined);
    else await deps.blobs.delete({ tenant, path }).catch(() => undefined);
    return { gone: true };
  }
  await deps.sendRead(job).catch(undo);
  return { document: added };
};

/** Who deleted a kept document, as the audit log names it. */
export type KeptDeleter = 'user' | 'admin' | 'retention';

export interface KeptAudit {
  /** Written once per document, before its row goes (again if that try stops): never its name, text or hash. */
  deleted(entry: {
    tenant: string;
    document: string;
    scope: string;
    mediaType: string;
    size: number;
    by: KeptDeleter;
  }): Promise<void>;
}

/** The private space as the delete needs it. */
export interface KeptChunks {
  remove(tenant: string, document: string): Promise<void>;
}

export interface KeptDeleteDeps {
  store: KeptDocumentStore;
  chunks: KeptChunks;
  blobs: Pick<BlobStore, 'list' | 'deleteFolder'>;
  audit: KeptAudit;
  now?: () => Date;
}

/**
 * Steps 2 to 4: chunks, then the folder of files, then the audit event, then the key and the row. Each step can run
 * again, and the row goes last, so a delete stopped halfway, also at its audit write, is finished by
 * the next try. A try stopped after the audit write writes the event once more.
 */
export const finishKeptDelete = async (deps: KeptDeleteDeps, job: KeptJob) => {
  const document = await deps.store.find(job.tenant, job.document);
  if (!document || document.status !== 'deleting') return false;
  const folder = `${keptFolderOf(document)}/`;
  const files = await deps.blobs.list(job.tenant, folder);
  // An upload may still be storing its file: the job fails, so the queue tries again until the
  // file lands or no upload can still be storing it, and the upload sends the delete again (#1318).
  const now = (deps.now ?? (() => new Date()))().getTime();
  if (
    files.length === 0 &&
    document.conversation === undefined &&
    now - Date.parse(document.createdAt) < keptUploadStoreMs
  )
    throw new KeptFileNotStoredError();
  await deps.chunks.remove(job.tenant, job.document);
  // The whole folder, also bytes a stopped upload left with no metadata, which no listing shows (#1323).
  await deps.blobs.deleteFolder(job.tenant, folder);
  await deps.audit.deleted({
    tenant: job.tenant,
    document: document.id,
    scope: keptScopeOf(document),
    mediaType: document.mediaType,
    size: document.size,
    by: document.deletedBy ?? 'user',
  });
  await deps.store.remove(job.tenant, job.document);
  return true;
};

export const keptDeleteWork = (deps: KeptDeleteDeps): QueueWork =>
  queueWork(keptDeleteQueue, async (job) => {
    await finishKeptDelete(deps, job.data);
  }) as QueueWork;

export interface KeptRetentionDeps {
  store: KeptDocumentStore;
  tenants: () => Promise<string[]>;
  /** The organisation's `uploads.keptIdleDays`. */
  idleDays: (tenant: string) => number;
  /**
   * When a searched conversation file in this upload folder was uploaded too long ago to keep: its
   * service's retention period, counted from upload (ADR 0077, ADR 0011).
   */
  uploadCutoff?: (tenant: string, folder: string) => string;
  /** Sends `kept.delete`; the nightly run finishes a delete whose job was lost. */
  sendDelete: (job: KeptJob) => Promise<unknown>;
  /** The kept files, to tell an upload that stopped before its file from a read that never ended (#1318). */
  blobs: Pick<BlobStore, 'list'>;
  now?: () => Date;
}

/**
 * The nightly step: marks documents unused for the organisation's idle days `deleting`, settles a kept
 * document still `reading` a day after its upload (refused when its file is there, deleted when it
 * never arrived, #1318), and sends the delete of every `deleting` document again, so one stopped
 * halfway is finished.
 */
export const purgeKeptDocuments = async (deps: KeptRetentionDeps) => {
  const now = (deps.now ?? (() => new Date()))();
  let expired = 0;
  let resent = 0;
  for (const tenant of await deps.tenants()) {
    const before = new Date(now.getTime() - deps.idleDays(tenant) * 86_400_000).toISOString();
    expired += (await deps.store.markIdleDeleting(tenant, before)).length;
    const cutoff = deps.uploadCutoff;
    if (cutoff)
      expired += (
        await deps.store.markConversationFilesExpired(tenant, (folder) => cutoff(tenant, folder))
      ).length;
    // An upload that stopped before its file is deleted; a reading that never ended is refused.
    const uploadedBefore = new Date(now.getTime() - keptUploadGraceMs).toISOString();
    for (const document of await deps.store.staleReading(tenant, uploadedBefore)) {
      const files = await deps.blobs.list(tenant, `${keptFolderOf(document)}/`);
      if (files.length > 0)
        await deps.store.settle(tenant, document.id, {
          status: 'refused',
          reason: 'document_conversion_timeout',
        });
      else if (await deps.store.markAbandonedDeleting(tenant, document.id)) expired += 1;
    }
    for (const document of await deps.store.deleting(tenant)) {
      await deps.sendDelete({ tenant, document });
      resent += 1;
    }
  }
  return { expired, resent };
};
