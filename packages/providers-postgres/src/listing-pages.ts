import type { Pool } from 'pg';
import { executionScope } from './executions.js';
import { withPlatformAccess, withTenant } from './tenancy.js';

/** A kept page older than this is read again: CELLAR may have changed since (issue 1416, Q8). */
export const keptPageHours = 12;

/** The retention sweep forgets what a run kept this long ago, whatever became of the run (Q10). */
export const listingPagesKeptMs = 2 * 24 * 3_600_000;

/** The run a listing's pages are kept for: its id and its dataset, which names its organisation. */
export interface ListingRun {
  id: string;
  dataset: string;
}

/** A run's kept listing pages and hand-back count, per organisation, as the worker (issue 1416). */
export class PostgresListingPages {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The run's progress, as a listing reads and keeps its pages. */
  forRun(run: ListingRun) {
    const scope = executionScope(run.dataset);
    const tenant = <T>(work: Parameters<typeof withTenant<T>>[2]) =>
      withTenant(this.pool, scope, work);
    return {
      pages: (part: string) =>
        tenant(async (client) => {
          const cutoff = new Date(this.now().getTime() - keptPageHours * 3_600_000);
          // A part with a page older than that is read again whole.
          await client.query(
            `delete from listing_pages where scope = $1 and run = $2 and part = $3
               and exists (select 1 from listing_pages
                            where scope = $1 and run = $2 and part = $3 and saved_at < $4)`,
            [scope, run.id, part, cutoff],
          );
          const { rows } = await client.query<{ page: number; rows: unknown[] }>(
            `select page, rows from listing_pages where scope = $1 and run = $2 and part = $3
              order by page`,
            [scope, run.id, part],
          );
          return new Map(rows.map((row) => [row.page, row.rows]));
        }),
      keep: (part: string, page: number, rows: unknown[]) =>
        tenant(async (client) => {
          // The first write wins: an older attempt still running cannot replace a page (Q7).
          await client.query(
            `insert into listing_pages (scope, dataset, run, part, page, rows, saved_at)
             values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing`,
            [scope, run.dataset, run.id, part, page, JSON.stringify(rows), this.now()],
          );
        }),
      drop: (part: string) =>
        tenant(async (client) => {
          await client.query(
            'delete from listing_pages where scope = $1 and run = $2 and part = $3',
            [scope, run.id, part],
          );
        }),
    };
  }

  /** How often the run's ingest job has been handed back. */
  handBacksOf(run: ListingRun): Promise<number> {
    const scope = executionScope(run.dataset);
    return withTenant(this.pool, scope, async (client) => {
      const { rows } = await client.query<{ count: number }>(
        'select count from listing_hand_backs where scope = $1 and run = $2',
        [scope, run.id],
      );
      return rows[0]?.count ?? 0;
    });
  }

  /** Counts one more hand-back of the run's ingest job, and gives the count with it. */
  handBack(run: ListingRun): Promise<number> {
    const scope = executionScope(run.dataset);
    return withTenant(this.pool, scope, async (client) => {
      const { rows } = await client.query<{ count: number }>(
        `insert into listing_hand_backs (scope, dataset, run, count, saved_at)
         values ($1, $2, $3, 1, $4)
         on conflict (scope, run) do update
           set count = listing_hand_backs.count + 1, saved_at = excluded.saved_at
         returning count`,
        [scope, run.dataset, run.id, this.now()],
      );
      return rows[0]?.count ?? 1;
    });
  }

  /** Forgets everything kept for a run that has ended, in any status. */
  endRun(run: ListingRun): Promise<void> {
    const scope = executionScope(run.dataset);
    return withTenant(this.pool, scope, async (client) => {
      await client.query('delete from listing_pages where scope = $1 and run = $2', [
        scope,
        run.id,
      ]);
      await client.query('delete from listing_hand_backs where scope = $1 and run = $2', [
        scope,
        run.id,
      ]);
    });
  }

  /** Forgets everything kept for a dropped dataset's runs. */
  dropDataset(scope: string, dataset: string): Promise<void> {
    return withTenant(this.pool, scope, async (client) => {
      await client.query('delete from listing_pages where scope = $1 and dataset = $2', [
        scope,
        dataset,
      ]);
      await client.query('delete from listing_hand_backs where scope = $1 and dataset = $2', [
        scope,
        dataset,
      ]);
    });
  }

  /** Forgets what every organisation's runs kept before this time; how many rows went. */
  async sweep(before: Date): Promise<number> {
    const { rows } = await withPlatformAccess(this.pool, 'listing-pages-retention', (client) =>
      client.query<{ n: number }>('select drop_old_listing_pages($1) as n', [before]),
    );
    return Number(rows[0]?.n ?? 0);
  }
}
