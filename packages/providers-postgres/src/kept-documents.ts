import { randomUUID } from 'node:crypto';
import {
  KeptProjectGoneError,
  type KeptDeleter,
  type KeptDocument,
  type KeptDocumentStore,
  type KeptLogin,
  type KeptRefusal,
  type KeptStatus,
  type KeptTurn,
  type NewConversationFile,
  type NewKeptDocument,
} from '@genai/jobs';
import type { Pool, PoolClient } from 'pg';
import { open, seal } from './crypto.js';
import type { ContentKeys } from './keys.js';
import { withTenant } from './tenancy.js';

/** The content key a kept document's name is sealed with; erased with the document (ADR 0077). */
export const keptDocumentScope = (id: string) => `kept-document:${id}`;

interface Row {
  tenant: string;
  id: string;
  user_id: string | null;
  project_id: string | null;
  conversation: string | null;
  folder: string | null;
  name: Buffer;
  media_type: string;
  size: string;
  status: KeptStatus;
  reason: KeptRefusal | null;
  deleted_by: KeptDeleter | null;
  created_at: Date;
  last_used: Date;
}

const columns =
  'tenant, id, user_id, project_id, conversation, folder, name, media_type, size, status, reason, deleted_by, created_at, last_used';

const aad = (tenant: string, id: string) => `kept-document:${tenant}\u0000${id}`;

/** A kept document's id is a UUID: anything else names no document, and never reaches the uuid column. */
const documentId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PostgresKeptDocuments implements KeptDocumentStore {
  constructor(
    private readonly pool: Pool,
    private readonly keys: ContentKeys,
  ) {}

  async #document(row: Row, db?: PoolClient): Promise<KeptDocument> {
    const key = await this.keys.get(row.tenant, keptDocumentScope(row.id), false, db);
    let name = '';
    if (key)
      try {
        name = open(key, row.name, aad(row.tenant, row.id)).toString();
      } catch {
        name = '';
      }
    return {
      tenant: row.tenant,
      id: row.id,
      ...(row.user_id === null ? {} : { user: row.user_id }),
      ...(row.project_id === null ? {} : { project: row.project_id }),
      ...(row.conversation === null ? {} : { conversation: row.conversation }),
      ...(row.folder === null ? {} : { folder: row.folder }),
      name,
      mediaType: row.media_type,
      size: Number(row.size),
      status: row.status,
      ...(row.reason ? { reason: row.reason } : {}),
      ...(row.deleted_by ? { deletedBy: row.deleted_by } : {}),
      createdAt: row.created_at.toISOString(),
      lastUsed: row.last_used.toISOString(),
    };
  }

  userOf(login: KeptLogin, create: boolean) {
    return withTenant(this.pool, login.tenant, async (client) => {
      if (create)
        // Two replicas may create the same login's id at once: the first insert wins, both read it.
        await client.query(
          `insert into kept_users (tenant, issuer, subject, id) values ($1, $2, $3, $4)
           on conflict (tenant, issuer, subject) do nothing`,
          [login.tenant, login.issuer, login.subject, randomUUID()],
        );
      const { rows } = await client.query<{ id: string }>(
        'select id from kept_users where tenant = $1 and issuer = $2 and subject = $3',
        [login.tenant, login.issuer, login.subject],
      );
      return rows[0]?.id;
    });
  }

  add(tenant: string, document: NewKeptDocument) {
    return withTenant(this.pool, tenant, async (client) => {
      if (document.project !== undefined) {
        // Held until the row is in: a project delete waits for it, and then marks it with the rest.
        const { rowCount } = await client.query(
          'select 1 from user_projects where tenant = $1 and id = $2 for key share',
          [tenant, document.project],
        );
        if (!rowCount) throw new KeptProjectGoneError();
      }
      const key = await this.keys.get(tenant, keptDocumentScope(document.id), true, client);
      if (!key) throw new Error('no content key');
      const { rows } = await client.query<Row>(
        `insert into kept_documents (tenant, id, user_id, project_id, name, media_type, size, status)
         values ($1, $2, $3, $4, $5, $6, $7, 'reading') returning ${columns}`,
        [
          tenant,
          document.id,
          document.user,
          document.project ?? null,
          seal(key, Buffer.from(document.name), aad(tenant, document.id)),
          document.mediaType,
          document.size,
        ],
      );
      const [row] = rows;
      if (!row) throw new Error('the kept document was not added');
      return this.#document(row, client);
    });
  }

  addConversationFile(tenant: string, file: NewConversationFile) {
    return withTenant(this.pool, tenant, async (client) => {
      const key = await this.keys.get(tenant, keptDocumentScope(file.id), true, client);
      if (!key) throw new Error('no content key');
      const { rows } = await client.query<Row>(
        `insert into kept_documents (tenant, id, conversation, folder, name, media_type, size, status, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, 'reading', coalesce($8::timestamptz, now())) returning ${columns}`,
        [
          tenant,
          file.id,
          file.conversation,
          file.folder,
          seal(key, Buffer.from(file.name), aad(tenant, file.id)),
          file.mediaType,
          file.size,
          file.uploadedAt ?? null,
        ],
      );
      const [row] = rows;
      if (!row) throw new Error('the conversation file was not added');
      return this.#document(row, client);
    });
  }

  conversationFiles(tenant: string, conversation: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<Row>(
        `select ${columns} from kept_documents
         where tenant = $1 and conversation = $2 and status <> 'deleting'
         order by created_at, id`,
        [tenant, conversation],
      );
      return Promise.all(rows.map((row) => this.#document(row, client)));
    });
  }

  markConversationFileDeleting(tenant: string, id: string) {
    if (!documentId.test(id)) return Promise.resolve(false);
    return withTenant(this.pool, tenant, async (client) => {
      const { rowCount } = await client.query(
        `update kept_documents set status = 'deleting', deleted_by = coalesce(deleted_by, 'user')
         where tenant = $1 and id = $2 and conversation is not null`,
        [tenant, id],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  markConversationDeleting(
    tenant: string,
    conversation: string,
    by: Exclude<KeptDeleter, 'admin'>,
  ) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `update kept_documents set status = 'deleting', deleted_by = coalesce(deleted_by, $3)
         where tenant = $1 and conversation = $2 returning id`,
        [tenant, conversation, by],
      );
      return rows.map((r) => r.id);
    });
  }

  list(tenant: string, user: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<Row>(
        `select ${columns} from kept_documents
         where tenant = $1 and user_id = $2 and project_id is null and status <> 'deleting'
         order by created_at desc, id`,
        [tenant, user],
      );
      return Promise.all(rows.map((row) => this.#document(row, client)));
    });
  }

  listProject(tenant: string, user: string, project: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<Row>(
        `select ${columns} from kept_documents
         where tenant = $1 and user_id = $2 and project_id = $3 and status <> 'deleting'
         order by created_at desc, id`,
        [tenant, user, project],
      );
      return Promise.all(rows.map((row) => this.#document(row, client)));
    });
  }

  getProject(tenant: string, user: string, project: string, id: string) {
    if (!documentId.test(id)) return Promise.resolve(undefined);
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<Row>(
        `select ${columns} from kept_documents
         where tenant = $1 and user_id = $2 and project_id = $3 and id = $4 and status <> 'deleting'`,
        [tenant, user, project, id],
      );
      return rows[0] ? this.#document(rows[0], client) : undefined;
    });
  }

  countProjects(tenant: string, user: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<{ project_id: string; n: string }>(
        `select project_id, count(*) as n from kept_documents
         where tenant = $1 and user_id = $2 and project_id is not null and status <> 'deleting'
         group by project_id`,
        [tenant, user],
      );
      return Object.fromEntries(rows.map((r) => [r.project_id, Number(r.n)]));
    });
  }

  markProjectDeleting(tenant: string, user: string, project: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `update kept_documents set status = 'deleting', deleted_by = coalesce(deleted_by, 'user')
         where tenant = $1 and user_id = $2 and project_id = $3 returning id`,
        [tenant, user, project],
      );
      return rows.map((r) => r.id);
    });
  }

  get(tenant: string, user: string, id: string) {
    if (!documentId.test(id)) return Promise.resolve(undefined);
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<Row>(
        `select ${columns} from kept_documents
         where tenant = $1 and user_id = $2 and id = $3 and project_id is null
           and status <> 'deleting'`,
        [tenant, user, id],
      );
      return rows[0] ? this.#document(rows[0], client) : undefined;
    });
  }

  find(tenant: string, id: string) {
    if (!documentId.test(id)) return Promise.resolve(undefined);
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<Row>(
        `select ${columns} from kept_documents where tenant = $1 and id = $2`,
        [tenant, id],
      );
      return rows[0] ? this.#document(rows[0], client) : undefined;
    });
  }

  settle(
    tenant: string,
    id: string,
    outcome: { status: 'ready' } | { status: 'refused'; reason: KeptRefusal },
  ) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rowCount } = await client.query(
        `update kept_documents set status = $3, reason = $4
         where tenant = $1 and id = $2 and status = 'reading'`,
        [tenant, id, outcome.status, outcome.status === 'refused' ? outcome.reason : null],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  markDeleting(tenant: string, user: string, id: string) {
    if (!documentId.test(id)) return Promise.resolve(false);
    return withTenant(this.pool, tenant, async (client) => {
      const { rowCount } = await client.query(
        `update kept_documents set status = 'deleting', deleted_by = coalesce(deleted_by, 'user')
         where tenant = $1 and user_id = $2 and id = $3`,
        [tenant, user, id],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  markUserDeleting(tenant: string, user: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `update kept_documents set status = 'deleting', deleted_by = coalesce(deleted_by, 'admin')
         where tenant = $1 and user_id = $2 returning id`,
        [tenant, user],
      );
      return rows.map((r) => r.id);
    });
  }

  markIdleDeleting(tenant: string, before: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `update kept_documents k
           set status = 'deleting',
               deleted_by = case when k.last_used < $2 then 'retention' else 'user' end
         where k.tenant = $1 and k.status <> 'deleting' and k.conversation is null
           and (k.last_used < $2 or (k.project_id is not null and not exists (
             select 1 from user_projects p where p.tenant = k.tenant and p.id = k.project_id)))
         returning k.id`,
        [tenant, before],
      );
      return rows.map((r) => r.id);
    });
  }

  staleReading(tenant: string, before: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<Row>(
        `select ${columns} from kept_documents
         where tenant = $1 and conversation is null and status = 'reading' and created_at < $2
         order by created_at, id`,
        [tenant, before],
      );
      return Promise.all(rows.map((row) => this.#document(row, client)));
    });
  }

  markAbandonedDeleting(tenant: string, id: string) {
    if (!documentId.test(id)) return Promise.resolve(false);
    return withTenant(this.pool, tenant, async (client) => {
      const { rowCount } = await client.query(
        `update kept_documents set status = 'deleting', deleted_by = 'retention'
         where tenant = $1 and id = $2 and conversation is null and status = 'reading'`,
        [tenant, id],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  markConversationFilesExpired(tenant: string, cutoff: (folder: string) => string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<{ id: string; folder: string | null; created_at: Date }>(
        `select id, folder, created_at from kept_documents
         where tenant = $1 and conversation is not null and status <> 'deleting'`,
        [tenant],
      );
      const expired = rows
        .filter((r) => r.created_at.toISOString() < cutoff(r.folder ?? ''))
        .map((r) => r.id);
      if (expired.length === 0) return [];
      const marked = await client.query<{ id: string }>(
        `update kept_documents set status = 'deleting', deleted_by = 'retention'
         where tenant = $1 and id = any($2::uuid[]) and status <> 'deleting' returning id`,
        [tenant, expired],
      );
      return marked.rows.map((r) => r.id);
    });
  }

  deleting(tenant: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `select id from kept_documents where tenant = $1 and status = 'deleting' order by id`,
        [tenant],
      );
      return rows.map((r) => r.id);
    });
  }

  // A project document carries its project owner's user_id, so citing it touches it too; a project
  // shared with others would need its own touch here, or its documents would expire while in use.
  touch(tenant: string, user: string, ids: string[], at: string) {
    if (ids.length === 0) return Promise.resolve();
    return withTenant(this.pool, tenant, async (client) => {
      await client.query(
        `update kept_documents set last_used = $4
         where tenant = $1 and user_id = $2 and id = any($3::uuid[]) and last_used < $4`,
        [tenant, user, ids, at],
      );
    });
  }

  async remove(tenant: string, id: string) {
    // The key first: a row whose key is gone shows no name, and a retry still finds the row.
    await this.keys.erase(tenant, keptDocumentScope(id), 'erased');
    await withTenant(this.pool, tenant, async (client) => {
      await client.query('delete from kept_documents where tenant = $1 and id = $2', [tenant, id]);
    });
  }

  async markTurn(tenant: string, task: string, thread?: string) {
    await withTenant(this.pool, tenant, (client) =>
      client.query(
        `insert into kept_turns (tenant, task, thread) values ($1, $2, $3)
         on conflict (tenant, task) do update set thread = coalesce(kept_turns.thread, excluded.thread)`,
        [tenant, task, thread ?? null],
      ),
    );
  }

  async keptTurns(tenant: string, tasks: KeptTurn[]) {
    if (tasks.length === 0) return new Set<string>();
    const threads = [...new Set(tasks.flatMap((t) => (t.thread === undefined ? [] : [t.thread])))];
    const { rows } = await withTenant(this.pool, tenant, (client) =>
      client.query<{ task: string; thread: string | null }>(
        `select task, thread from kept_turns
         where tenant = $1 and (task = any($2::text[]) or thread = any($3::text[]))`,
        [tenant, tasks.map((t) => t.id), threads],
      ),
    );
    const turns = new Set(rows.map((r) => r.task));
    const keptThreads = new Set(rows.flatMap((r) => (r.thread === null ? [] : [r.thread])));
    return new Set(
      tasks
        .filter((t) => turns.has(t.id) || (t.thread !== undefined && keptThreads.has(t.thread)))
        .map((t) => t.id),
    );
  }
}
