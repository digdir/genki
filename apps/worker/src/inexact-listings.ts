import type { IngestionExecution } from '@genai/providers-postgres';

/** Inexact listings in a row after which a pipeline's run warns that nothing it dropped is deleted. */
export const inexactRow = 3;

/** Ended runs read per pipeline: room for failed and cancelled runs between the succeeded ones. */
const history = 30;

export interface InexactListingDeps {
  records: {
    ended(run: { dataset: string; pipeline: string }, limit: number): Promise<IngestionExecution[]>;
  };
  log: (msg: string, fields: Record<string, unknown>) => void;
}

/**
 * Warns for each run that ends its pipeline's third inexact listing in a row (issue 1656): such a
 * listing deletes nothing, so an act its source repealed stays until a listing is exact again. Only
 * succeeded runs with a listing count; failed and cancelled ones are skipped, and an exact run ends
 * the row.
 */
export const warnInexactListings = async (
  deps: InexactListingDeps,
  ended: IngestionExecution[],
): Promise<void> => {
  for (const run of ended) {
    if (run.status !== 'succeeded' || run.report?.listing !== 'inexact') continue;
    const row = (await deps.records.ended(run, history))
      .filter((r) => r.status === 'succeeded' && r.report?.listing !== undefined)
      .slice(0, inexactRow);
    if (row.length < inexactRow || row.some((r) => r.report?.listing !== 'inexact')) continue;
    deps.log('knowledge listing inexact in a row', {
      dataset: run.dataset,
      pipeline: run.pipeline,
      runs: row.map((r) => r.id),
      // Each night holds every change not yet written, so the newest night's count is the backlog.
      held: run.report.held ?? 0,
    });
  }
};
