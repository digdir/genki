import { randomUUID } from 'node:crypto';
import type {
  KeptDocument,
  KeptDocumentStore,
  KeptLogin,
  KeptRefusal,
  KeptTurn,
  NewKeptDocument,
} from './kept-documents.js';

/** Kept documents in memory, for dev mode without a database and for tests. */
export class MemoryKeptDocuments implements KeptDocumentStore {
  readonly users = new Map<string, string>();
  readonly turns = new Set<string>();
  readonly threads = new Set<string>();
  readonly documents = new Map<string, KeptDocument>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  #key = (tenant: string, id: string) => `${tenant}\u0000${id}`;

  userOf(login: KeptLogin, create: boolean) {
    const key = [login.tenant, login.issuer, login.subject].join('\u0000');
    const known = this.users.get(key);
    if (known || !create) return Promise.resolve(known);
    const id = randomUUID();
    this.users.set(key, id);
    return Promise.resolve(id);
  }

  add(tenant: string, document: NewKeptDocument) {
    const at = this.now().toISOString();
    const row: KeptDocument = {
      tenant,
      ...document,
      status: 'reading',
      createdAt: at,
      lastUsed: at,
    };
    this.documents.set(this.#key(tenant, document.id), row);
    return Promise.resolve({ ...row });
  }

  #of(tenant: string) {
    return [...this.documents.values()].filter((d) => d.tenant === tenant);
  }

  list(tenant: string, user: string) {
    return Promise.resolve(
      this.#of(tenant)
        .filter((d) => d.user === user && d.status !== 'deleting')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
        .map((d) => ({ ...d })),
    );
  }

  get(tenant: string, user: string, id: string) {
    const d = this.documents.get(this.#key(tenant, id));
    return Promise.resolve(d && d.user === user && d.status !== 'deleting' ? { ...d } : undefined);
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

  markIdleDeleting(tenant: string, before: string) {
    const ids = this.#of(tenant)
      .filter((d) => d.status !== 'deleting' && d.lastUsed < before)
      .map((d) => {
        d.deletedBy = 'retention';
        d.status = 'deleting';
        return d.id;
      });
    return Promise.resolve(ids);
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
