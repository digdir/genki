import type { ListingProgress } from '@genai/ingest';
import type { ListingRun, PostgresListingPages } from '@genai/providers-postgres';

/** A run's listing progress on the platform server, logged when a part reads on or the store fails (issue 1416), and at each count check (issue 1630). */
export const listingProgressFor = (
  pages: Pick<PostgresListingPages, 'forRun'>,
  run: ListingRun,
  log: (msg: string, fields: Record<string, unknown>) => void,
): ListingProgress => ({
  ...pages.forRun(run),
  resumed: (part, kept, offset) =>
    log('knowledge listing resumed', { run: run.id, part, pages: kept, offset }),
  // The query's name, never its text: the numbers say whether CELLAR's count moved, and by how much.
  counted: ({ query, rows, counts, outcome }) =>
    log('knowledge listing counted', { run: run.id, query, rows, counts, outcome }),
  failed: (part, error) =>
    log('knowledge listing pages not kept', {
      run: run.id,
      part,
      error: error instanceof Error ? error.name : typeof error,
    }),
});
