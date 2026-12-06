import type { ListingProgress } from '@genai/ingest';
import type { ListingRun, PostgresListingPages } from '@genai/providers-postgres';

/** A run's listing progress on the platform server, with a log line when a part reads on (issue 1416). */
export const listingProgressFor = (
  pages: Pick<PostgresListingPages, 'forRun'>,
  run: ListingRun,
  log: (msg: string, fields: Record<string, unknown>) => void,
): ListingProgress => ({
  ...pages.forRun(run),
  resumed: (part, kept, offset) =>
    log('knowledge listing resumed', { run: run.id, part, pages: kept, offset }),
});
