import type { Pool } from 'pg';
import { withPlatformAccess, withTenant } from './tenancy.js';

export interface DatasetDropRow {
  scope: string;
  dataset: string;
  version: number;
  droppedAt: string;
}

/** `dataset_drops`: finished drops of deleted datasets on the knowledge database (issue 250). */
export class PostgresDatasetDrops {
  constructor(private readonly pool: Pool) {}

  async record(drop: DatasetDropRow) {
    await withTenant(this.pool, drop.scope, (client) =>
      client.query(
        `insert into dataset_drops (scope, dataset, version, dropped_at) values ($1, $2, $3, $4)
           on conflict do nothing`,
        [drop.scope, drop.dataset, drop.version, drop.droppedAt],
      ),
    );
  }

  async dropped(scope: string, dataset: string, version: number) {
    const { rowCount } = await withTenant(this.pool, scope, (client) =>
      client.query(
        `select 1 from dataset_drops where scope = $1 and dataset = $2 and version = $3`,
        [scope, dataset, version],
      ),
    );
    return (rowCount ?? 0) > 0;
  }

  async list(): Promise<DatasetDropRow[]> {
    const { rows } = await withPlatformAccess(this.pool, 'sweep of dataset drops', (client) =>
      client.query<{ scope: string; dataset: string; version: number; dropped_at: string }>(
        `select scope, dataset, version, dropped_at from dataset_drops order by scope, dataset, version`,
      ),
    );
    return rows.map((r) => ({
      scope: r.scope,
      dataset: r.dataset,
      version: r.version,
      droppedAt: r.dropped_at,
    }));
  }
}
