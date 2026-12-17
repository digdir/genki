import type { IngestionExecution } from '@genai/providers-postgres';
import { describe, expect, it } from 'vitest';
import { inexactRow, warnInexactListings } from './inexact-listings.js';

const dataset = 'digdir/eu-documents';
const pipeline = 'eu-acts';

let runs = 0;
const run = (
  status: IngestionExecution['status'],
  listing?: 'exact' | 'inexact',
  held = 0,
): IngestionExecution => ({
  id: `run-${(runs += 1)}`,
  dataset,
  pipeline,
  pipelineVersion: 1,
  backend: 'index-writer',
  status,
  startedBy: 'schedule',
  startedAt: `2026-12-${String(runs).padStart(2, '0')}T02:00:00.000Z`,
  ...(listing
    ? { report: { stored: 0, skipped: 0, failed: [], listing, held } }
    : { report: { stored: 0, skipped: 0, failed: [] } }),
});

/** The warning over a pipeline whose runs are given oldest first; the newest one has just ended. */
const warnings = async (history: IngestionExecution[]) => {
  const logged: { msg: string; fields: Record<string, unknown> }[] = [];
  const newestFirst = [...history].reverse();
  await warnInexactListings(
    {
      records: {
        ended: async (at, limit) =>
          newestFirst.filter((r) => r.pipeline === at.pipeline).slice(0, limit),
      },
      log: (msg, fields) => logged.push({ msg, fields }),
    },
    [newestFirst[0] as IngestionExecution],
  );
  return logged;
};

describe('the warning for inexact listings in a row (issue 1656)', () => {
  it('warns after three inexact succeeded runs in a row, skipping failed and cancelled runs', async () => {
    expect(inexactRow).toBe(3);
    const first = run('succeeded', 'inexact', 2);
    const second = run('succeeded', 'inexact', 0);
    const third = run('succeeded', 'inexact', 5);
    const logged = await warnings([
      run('succeeded', 'exact'),
      first,
      run('failed'),
      second,
      run('cancelled'),
      third,
    ]);
    expect(logged).toEqual([
      {
        msg: 'knowledge listing inexact in a row',
        fields: {
          dataset,
          pipeline,
          runs: [third.id, second.id, first.id],
          held: 5,
        },
      },
    ]);
    // Two in a row are not yet three.
    expect(
      await warnings([
        run('succeeded', 'exact'),
        run('succeeded', 'inexact'),
        run('succeeded', 'inexact'),
      ]),
    ).toEqual([]);
  });

  it('does not warn when an exact run ends the row', async () => {
    const inexact = () => run('succeeded', 'inexact', 1);
    // The newest run is exact: the row has ended.
    expect(await warnings([inexact(), inexact(), inexact(), run('succeeded', 'exact')])).toEqual(
      [],
    );
    // An exact run between them starts the row again.
    expect(
      await warnings([inexact(), inexact(), run('succeeded', 'exact'), inexact(), inexact()]),
    ).toEqual([]);
    // A failed newest run is no listing night at all.
    expect(await warnings([inexact(), inexact(), inexact(), run('failed')])).toEqual([]);
  });

  it('warns only when the newest succeeded run ends, not when an older run sent back ends again', async () => {
    const older = run('succeeded', 'inexact', 9);
    const history = [older, run('succeeded', 'inexact', 1), run('succeeded', 'inexact', 1)];
    const logged: unknown[] = [];
    await warnInexactListings(
      {
        records: { ended: async (_at, limit) => [...history].reverse().slice(0, limit) },
        log: (msg, fields) => logged.push({ msg, fields }),
      },
      [older],
    );
    // The older run's held count is stale: the newest run already said what is held now.
    expect(logged).toEqual([]);
  });
});
