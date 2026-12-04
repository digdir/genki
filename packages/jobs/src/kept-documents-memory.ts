import { randomUUID } from 'node:crypto';
import {
  KeptProjectGoneError,
  type KeptDeleter,
  type KeptDocument,
  type KeptDocumentStore,
  type KeptLogin,
  type KeptRefusal,
  type KeptTurn,
  type NewConversationFile,
  type NewKeptDocument,
} from './kept-documents.js';

/** Kept documents in memory, for dev mode without a database and for tests. */
export class MemoryKeptDocuments implements KeptDocumentStore {
  readonly users = new Map<string, string>();
  readonly turns = new Set<string>();
  readonly threads = new Set<string>();
  readonly documents = new Map<string, KeptDocument>();

  /**
   * `projectExists` stands in for the database's check that a project document's project is still
   * there when its row is added; without it every project is.
   */
  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly projectExists?: (tenant: string, project: string) => Promise<boolean>,
  ) {}

  #key = (tenant: string, id: string) => `${tenant}\u0000${id}`;

  userOf(login: KeptLogin, create: boolean) {
    const key = [login.tenant, login.issuer, login.subject].join('\u0000');
    const known = this.users.get(key);
    if (known || !create) return Promise.resolve(known);
    const id = randomUUID();
    this.users.set(key, id);
    return Promise.resolve(id);
  }

  async add(tenant: string, document: NewKeptDocument) {
    if (
      document.project !== undefined &&
      this.projectExists &&
      !(await this.projectExists(tenant, document.project))
    )
      throw new KeptProjectGoneError();
    const at = this.now().toISOString();
    const row: KeptDocument = {
      tenant,
      ...document,
      status: 'reading',
      createdAt: at,
      lastUsed: at,
    };
    this.documents.set(this.#key(tenant, document.id), row);
    return { ...row };
  }

  addConversationFile(tenant: string, file: NewConversationFile) {
    const at = this.now().toISOString();
    const { uploadedAt, ...rest } = file;
    const row: KeptDocument = {
      tenant,
      ...rest,
      status: 'reading',
      createdAt: uploadedAt ?? at,
      lastUsed: at,
    };
    this.documents.set(this.#key(tenant, file.id), row);
    return Promise.resolve({ ...row });
  }

  conversationFiles(tenant: string, conversation: string) {
    return Promise.resolve(
      this.#of(tenant)
        .filter((d) => d.conversation === conversation && d.status !== 'deleting')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .map((d) => ({ ...d })),
    );
  }

  markConversationFileDeleting(tenant: string, id: string) {
    const d = this.documents.get(this.#key(tenant, id));
    if (!d || d.conversation === undefined) return Promise.resolve(false);
    if (d.status !== 'deleting') d.deletedBy = 'user';
    d.status = 'deleting';
    return Promise.resolve(true);
  }

  markConversationDeleting(
    tenant: string,
    conversation: string,
    by: Exclude<KeptDeleter, 'admin'>,
  ) {
    const ids = this.#of(tenant)
      .filter((d) => d.conversation === conversation)
      .map((d) => {
        if (d.status !== 'deleting') d.deletedBy = by;
        d.status = 'deleting';
        return d.id;
      });
    return Promise.resolve(ids);
  }

  #of(tenant: string) {
    return [...this.documents.values()].filter((d) => d.tenant === tenant);
  }

  list(tenant: string, user: string) {
    return Promise.resolve(
      this.#of(tenant)
        .filter((d) => d.user === user && d.project === undefined && d.status !== 'deleting')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
        .map((d) => ({ ...d })),
    );
  }

  get(tenant: string, user: string, id: string) {
    const d = this.documents.get(this.#key(tenant, id));
    return Promise.resolve(
      d && d.user === user && d.project === undefined && d.status !== 'deleting'
        ? { ...d }
        : undefined,
    );
  }

  listProject(tenant: string, user: string, project: string) {
    return Promise.resolve(
      this.#of(tenant)
        .filter((d) => d.user === user && d.project === project && d.status !== 'deleting')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
        .map((d) => ({ ...d })),
    );
  }

  getProject(tenant: string, user: string, project: string, id: string) {
    const d = this.documents.get(this.#key(tenant, id));
    return Promise.resolve(
      d && d.user === user && d.project === project && d.status !== 'deleting'
        ? { ...d }
        : undefined,
    );
  }

  countProjects(tenant: string, user: string) {
    const counts: Record<string, number> = {};
    for (const d of this.#of(tenant))
      if (d.user === user && d.project !== undefined && d.status !== 'deleting')
        counts[d.project] = (counts[d.project] ?? 0) + 1;
    return Promise.resolve(counts);
  }

  markProjectDeleting(tenant: string, user: string, project: string) {
    const ids = this.#of(tenant)
      .filter((d) => d.user === user && d.project === project)
      .map((d) => {
        if (d.status !== 'deleting') d.deletedBy = 'user';
        d.status = 'deleting';
        return d.id;
      });
    return Promise.resolve(ids);
  }

  find(tenant: string, id: string) {
    const d = this.documents.get(this.#key(tenant, id));
    return Promise.resolve(d ? { ...d } : undefined);
  }

  settle(
    tenant: string,
    id: string,
    outcome: { status: 'ready' } | { status: 'refused'; reason: KeptRefusal },
  ) {
    const d = this.documents.get(this.#key(tenant, id));
    if (!d || d.status !== 'reading') return Promise.resolve(false);
    d.status = outcome.status;
    if (outcome.status === 'refused') d.reason = outcome.reason;
    return Promise.resolve(true);
  }

  markDeleting(tenant: string, user: string, id: string) {
    const d = this.documents.get(this.#key(tenant, id));
    if (!d || d.user !== user) return Promise.resolve(false);
    if (d.status !== 'deleting') d.deletedBy = 'user';
    d.status = 'deleting';
    return Promise.resolve(true);
  }

  markUserDeleting(tenant: string, user: string) {
    const ids = this.#of(tenant)
      .filter((d) => d.user === user)
      .map((d) => {
        if (d.status !== 'deleting') d.deletedBy = 'admin';
        d.status = 'deleting';
        return d.id;
      });
    return Promise.resolve(ids);
  }

  async markIdleDeleting(tenant: string, before: string) {
    const ids: string[] = [];
    for (const d of this.#of(tenant)) {
      // A searched conversation file lives as its conversation does, not by the idle clock (#1170).
      if (d.status === 'deleting' || d.conversation !== undefined) continue;
      if (d.lastUsed < before) d.deletedBy = 'retention';
      // A project delete stopped before it marked them: deleted as the user asked, as in Postgres.
      else if (
        d.project !== undefined &&
        this.projectExists &&
        !(await this.projectExists(tenant, d.project))
      )
        d.deletedBy = 'user';
      else continue;
      d.status = 'deleting';
      ids.push(d.id);
    }
    return ids;
  }

  markConversationFilesExpired(tenant: string, cutoff: (folder: string) => string) {
    const ids = this.#of(tenant)
      .filter(
        (d) =>
          d.conversation !== undefined &&
          d.status !== 'deleting' &&
          d.createdAt < cutoff(d.folder ?? ''),
      )
      .map((d) => {
        d.deletedBy = 'retention';
        d.status = 'deleting';
        return d.id;
      });
    return Promise.resolve(ids);
  }

  staleReading(tenant: string, before: string) {
    return Promise.resolve(
      this.#of(tenant)
        .filter(
          (d) => d.conversation === undefined && d.status === 'reading' && d.createdAt < before,
        )
        .map((d) => ({ ...d })),
    );
  }

  markAbandonedDeleting(tenant: string, id: string) {
    const d = this.documents.get(this.#key(tenant, id));
    if (!d || d.conversation !== undefined || d.status !== 'reading') return Promise.resolve(false);
    d.deletedBy = 'retention';
    d.status = 'deleting';
    return Promise.resolve(true);
  }

  deleting(tenant: string) {
    return Promise.resolve(
      this.#of(tenant)
        .filter((d) => d.status === 'deleting')
        .map((d) => d.id),
    );
  }

  touch(tenant: string, user: string, ids: string[], at: string) {
    for (const id of ids) {
      const d = this.documents.get(this.#key(tenant, id));
      if (d && d.user === user && d.lastUsed < at) d.lastUsed = at;
    }
    return Promise.resolve();
  }

  remove(tenant: string, id: string) {
    this.documents.delete(this.#key(tenant, id));
    return Promise.resolve();
  }

  markTurn(tenant: string, task: string, thread?: string) {
    this.turns.add(JSON.stringify([tenant, task]));
    if (thread !== undefined) this.threads.add(JSON.stringify([tenant, thread]));
    return Promise.resolve();
  }

  keptTurns(tenant: string, tasks: KeptTurn[]) {
    return Promise.resolve(
      new Set(
        tasks
          .filter(
            (t) =>
              this.turns.has(JSON.stringify([tenant, t.id])) ||
              (t.thread !== undefined && this.threads.has(JSON.stringify([tenant, t.thread]))),
          )
          .map((t) => t.id),
      ),
    );
  }
}
