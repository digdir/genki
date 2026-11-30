import type { BlockDraft, BlockDraftStore, DraftEntry } from '@genai/block-ops';
import type { Pool } from 'pg';
import { withTenant } from './tenancy.js';

interface DraftRow {
  tenant: string;
  block: string;
  draft: string;
  revision: number;
  base_version: number;
  source: string;
  definition: Record<string, unknown>;
  updated_by: string;
  updated_at: string;
}

const toDraft = (row: DraftRow): BlockDraft => ({
  tenant: row.tenant,
  block: row.block,
  draft: row.draft,
  revision: row.revision,
  baseVersion: row.base_version,
  source: row.source,
  definition: row.definition,
  updatedBy: row.updated_by,
  updatedAt: row.updated_at,
});

const columns =
  'tenant, block, draft, revision, base_version, source, definition, updated_by, updated_at';

export class PostgresBlockDrafts implements BlockDraftStore {
  constructor(private readonly pool: Pool) {}

  get(tenant: string, block: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<DraftRow>(
        `select ${columns} from block_drafts where tenant = $1 and block = $2`,
        [tenant, block],
      );
      return rows[0] ? toDraft(rows[0]) : undefined;
    });
  }

  list(tenant: string) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<DraftRow>(
        `select ${columns} from block_drafts where tenant = $1 order by block`,
        [tenant],
      );
      return rows.map(toDraft);
    });
  }

  create(draft: BlockDraft) {
    return withTenant(this.pool, draft.tenant, async (client) => {
      const { rowCount } = await client.query(
        `insert into block_drafts (${columns}) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict (tenant, block) do nothing`,
        [
          draft.tenant,
          draft.block,
          draft.draft,
          draft.revision,
          draft.baseVersion,
          draft.source,
          JSON.stringify(draft.definition),
          draft.updatedBy,
          draft.updatedAt,
        ],
      );
      return rowCount === 1;
    });
  }

  advance(next: BlockDraft, entry: DraftEntry, expected: number) {
    return withTenant(this.pool, next.tenant, async (client) => {
      const { rowCount } = await client.query(
        `update block_drafts set revision = $4, base_version = $5, source = $6, definition = $7,
           updated_by = $8, updated_at = $9
         where tenant = $1 and block = $2 and draft = $3 and revision = $10`,
        [
          next.tenant,
          next.block,
          next.draft,
          next.revision,
          next.baseVersion,
          next.source,
          JSON.stringify(next.definition),
          next.updatedBy,
          next.updatedAt,
          expected,
        ],
      );
      if (rowCount !== 1) return false;
      await client.query(
        `insert into block_draft_entries (tenant, block, draft, revision, entry)
         values ($1, $2, $3, $4, $5)`,
        [next.tenant, next.block, next.draft, entry.revision, JSON.stringify(entry)],
      );
      return true;
    });
  }

  since(tenant: string, block: string, draft: string, revision: number) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rows } = await client.query<{ entry: DraftEntry }>(
        `select entry from block_draft_entries
         where tenant = $1 and block = $2 and draft = $3 and revision > $4 order by revision`,
        [tenant, block, draft, revision],
      );
      return rows.map((row) => row.entry);
    });
  }

  remove(tenant: string, block: string, draft: string, revision?: number) {
    return withTenant(this.pool, tenant, async (client) => {
      const { rowCount } = await client.query(
        'delete from block_drafts where tenant = $1 and block = $2 and draft = $3 and ($4::int is null or revision = $4)',
        [tenant, block, draft, revision ?? null],
      );
      if (rowCount !== 1) return false;
      await client.query(
        'delete from block_draft_entries where tenant = $1 and block = $2 and draft = $3',
        [tenant, block, draft],
      );
      return true;
    });
  }
}
