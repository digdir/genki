import type { Pool } from 'pg';
import { withPlatformAccess } from './tenancy.js';

export interface KnowledgeOrphanRow {
  dataset: string;
  generations: string[];
  documents: number;
  chunks: number;
  lastChange?: string;
  checkedAt: string;
}

/**
 * `knowledge_orphans`: data on the knowledge server for a dataset the catalog has never known,
 * which the nightly `knowledge.check` replaces as a whole (issue 250). Platform access only, through
 * definer functions like `usage_unassigned`: the rows name datasets of any organisation, and only
 * operators read them.
 */
export class PostgresKnowledgeOrphans {
  constructor(private readonly pool: Pool) {}

  async replace(findings: KnowledgeOrphanRow[]) {
    const rows = findings.map((f) => ({
      dataset: f.dataset,
      generations: f.generations,
      documents: f.documents,
      chunks: f.chunks,
      last_change: f.lastChange ?? null,
      checked_at: f.checkedAt,
    }));
    await withPlatformAccess(this.pool, 'knowledge check findings', (client) =>
      client.query(`select replace_knowledge_orphans($1::jsonb)`, [JSON.stringify(rows)]),
    );
  }

  async list(): Promise<KnowledgeOrphanRow[]> {
    const { rows } = await withPlatformAccess(this.pool, 'knowledge check findings', (client) =>
      client.query<{
        dataset: string;
        generations: string[];
        documents: number;
        chunks: string;
        last_change: string | null;
        checked_at: string;
      }>(`select * from platform_knowledge_orphans()`),
    );
    return rows.map((r) => ({
      dataset: r.dataset,
      generations: r.generations,
      documents: r.documents,
      chunks: Number(r.chunks),
      ...(r.last_change ? { lastChange: r.last_change } : {}),
      checkedAt: r.checked_at,
    }));
  }
}
