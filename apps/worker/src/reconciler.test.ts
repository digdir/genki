import { listingFailedMessage } from '@genai/ingest';
import type { RunJobs } from '@genai/jobs';
import type { IngestionExecution } from '@genai/providers-postgres';
import { describe, expect, it } from 'vitest';
import { finishRun, nothingSearchableMessage, type HeavyDeps } from './heavy-work.js';
import { reconcileKnowledgeRuns, type ReconcilerRecords } from './reconciler.js';

const run: IngestionExecution = {
  id: 'r-1',
  dataset: '991825827/kudos',
  pipeline: 'kudos',
  pipelineVersion: 1,
  backend: 'index-writer',
  status: 'running',
  startedBy: 'employee:test:kari',
  startedAt: '2026-11-02T10:00:00.000Z',
  runsAsJobs: true,
  admittedAt: '2026-11-02T10:00:00.000Z',
};

const server = (open: () => Promise<number>): RunJobs => ({
  open,
  deadLetters: async () => ({}),
  cancel: async () => 0,
  redrive: async () => 0,
  runs: async () => [run.id],
});

describe('the knowledge reconciler', () => {
  it("counts a run's jobs on the platform server before the knowledge server", async () => {
    // The ingest job hands over: it sends its index job on the knowledge server, then completes.
    const state = { ingestActive: true, indexJobs: 0 };
    const platform = server(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return state.ingestActive ? 1 : 0;
    });
    const knowledge = server(async () => {
      const counted = state.indexJobs;
      state.indexJobs = 1;
      state.ingestActive = false;
      return counted;
    });
    const ended: string[] = [];
    const records: ReconcilerRecords = {
      open: async () => [run],
      find: async () => run,
      requests: async () => [],
      applied: async () => undefined,
      end: async (r) => {
        ended.push(r.id);
        return { ended: r };
      },
      startQueued: async () => undefined,
    };
    await reconcileKnowledgeRuns({ records, servers: [platform, knowledge], lockdown: false });
    expect(ended).toEqual([]);
  });

  const records = (calls: string[]): ReconcilerRecords => ({
    open: async () => [run],
    find: async () => run,
    requests: async () => [],
    applied: async () => undefined,
    end: async (r) => {
      calls.push(`end ${r.id}`);
      return { ended: r };
    },
    startQueued: async () => undefined,
  });

  it('a run ends with VACUUM (ANALYZE) before it is marked finished', async () => {
    const calls: string[] = [];
    await reconcileKnowledgeRuns({
      records: records(calls),
      servers: [server(async () => 0)],
      lockdown: false,
      finishing: async (r) => {
        calls.push(`vacuum ${r.id}`);
        return true;
      },
    });
    expect(calls).toEqual(['vacuum r-1', 'end r-1']);
  });

  it('a run that stopped at its change brake after it was read gets no VACUUM and is not ended', async () => {
    const calls: string[] = [];
    await reconcileKnowledgeRuns({
      records: { ...records(calls), find: async () => ({ ...run, status: 'waiting' }) },
      servers: [server(async () => 0)],
      lockdown: false,
      finishing: async () => {
        calls.push('vacuum');
        return true;
      },
    });
    expect(calls).toEqual([]);
  });

  it('a run approved after it was read gets no VACUUM and is not ended', async () => {
    const calls: string[] = [];
    await reconcileKnowledgeRuns({
      records: {
        ...records(calls),
        find: async () => ({ ...run, approvedAt: '2026-12-01T10:00:00.000Z' }),
      },
      servers: [server(async () => 0)],
      lockdown: false,
      finishing: async () => {
        calls.push('vacuum');
        return true;
      },
    });
    expect(calls).toEqual([]);
  });

  it('a push run ends without a build, a VACUUM or the nothing-searchable check', async () => {
    const calls: string[] = [];
    const push = { ...run, id: 'push-1', push: true as const };
    await reconcileKnowledgeRuns({
      records: { ...records(calls), open: async () => [push], find: async () => push },
      servers: [server(async () => 0)],
      lockdown: false,
      finishing: async (r) => {
        calls.push(`finishing ${r.id}`);
        return { error: nothingSearchableMessage };
      },
    });
    expect(calls).toEqual(['end push-1']);
  });

  it("a heavy run's VACUUM (ANALYZE) is a build job that keeps the run open until it ends", async () => {
    const calls: string[] = [];
    // The first pass sends the build job; the second sees it open; the third finds it ended.
    const open = [0, 1, 0];
    let pass = 0;
    const finishing = async () => {
      calls.push(`finishing ${pass}`);
      return pass === 2;
    };
    for (pass = 0; pass < 3; pass += 1)
      await reconcileKnowledgeRuns({
        records: records(calls),
        servers: [server(async () => open[pass] ?? 0)],
        lockdown: false,
        finishing,
      });
    expect(calls).toEqual(['finishing 0', 'finishing 2', 'end r-1']);
  });

  it('a cancelled run keeps its VACUUM build job', async () => {
    const cancels: (string[] | undefined)[] = [];
    const cancelled = { ...run, cancelRequestedAt: '2026-11-02T11:00:00.000Z' };
    await reconcileKnowledgeRuns({
      records: { ...records([]), open: async () => [cancelled], find: async () => cancelled },
      servers: [
        {
          ...server(async () => 1),
          cancel: async (_run, options) => {
            cancels.push(options?.except);
            return 0;
          },
        },
      ],
      lockdown: false,
    });
    expect(cancels[0]).toEqual(['knowledge.build']);
  });

  it("a cancelled run's VACUUM build job survives a whole pass", async () => {
    const cancelled = { ...run, cancelRequestedAt: '2026-11-02T11:00:00.000Z' };
    // One waiting job of the run: its VACUUM on the knowledge server.
    let jobs = [{ run: run.id, queue: 'knowledge.build' }];
    const knowledge: RunJobs = {
      open: async (id) => jobs.filter((j) => j.run === id).length,
      deadLetters: async () => ({}),
      cancel: async (id, options) => {
        const before = jobs.length;
        jobs = jobs.filter((j) => j.run !== id || options?.except?.includes(j.queue));
        return before - jobs.length;
      },
      redrive: async () => 0,
      runs: async () => [...new Set(jobs.map((j) => j.run))],
    };
    await reconcileKnowledgeRuns({
      records: { ...records([]), open: async () => [cancelled], find: async () => cancelled },
      servers: [knowledge],
      lockdown: false,
    });
    expect(jobs).toEqual([{ run: run.id, queue: 'knowledge.build' }]);
  });

  it('a build that ends without attaching fails its run', async () => {
    const built = {
      ...run,
      generation: 'g-20261104-7f3c2a',
      report: { stored: 3, skipped: 0, failed: [], buildSent: 1 },
    };
    const heavy = {
      server: { state: async () => 'standalone' },
      datasets: () => [],
      threshold: () => 100,
      window: () => '01:00-06:00',
    } as unknown as HeavyDeps;
    const ended: { status: string; error?: string }[] = [];
    await reconcileKnowledgeRuns({
      records: {
        ...records([]),
        open: async () => [built],
        find: async () => built,
        end: async (r, outcome) => {
          ended.push({
            status: outcome.status,
            ...(outcome.error ? { error: outcome.error } : {}),
          });
          return { ended: r };
        },
      },
      servers: [server(async () => 0)],
      lockdown: false,
      finishing: finishRun(heavy, async () => undefined),
    });
    expect(ended).toEqual([
      {
        status: 'failed',
        error: expect.stringContaining('g-20261104-7f3c2a was not built'),
      },
    ]);
  });

  /** How a run ends through `finishRun`, on a generation holding `chunks`, with these dead letters. */
  const endOf = async (
    ended: IngestionExecution,
    chunks: number,
    dead: Record<string, number> = {},
  ) => {
    const vacuums: string[] = [];
    const heavy = {
      server: {
        state: async () => 'attached',
        chunks: async () => chunks,
        vacuum: async (generation: string) => {
          vacuums.push(generation);
          return { rebuilt: false };
        },
      },
      datasets: () => [],
      threshold: () => 10_000,
      window: () => '01:00-06:00',
    } as unknown as HeavyDeps;
    const outcomes: { status: string; error?: string }[] = [];
    await reconcileKnowledgeRuns({
      records: {
        ...records([]),
        open: async () => [ended],
        find: async () => ended,
        end: async (r, outcome) => {
          outcomes.push({
            status: outcome.status,
            ...(outcome.error ? { error: outcome.error } : {}),
          });
          return { ended: r };
        },
      },
      servers: [{ ...server(async () => 0), deadLetters: async () => dead }],
      lockdown: false,
      finishing: finishRun(heavy, async () => undefined),
    });
    return { outcomes, vacuums };
  };

  it('a run that skipped every document and left its generation without chunks is not a success', async () => {
    const skipped = {
      ...run,
      generation: 'g-20261130-1a2b3c',
      report: { new: 4, stored: 0, skipped: 4, failed: [] },
    };
    expect((await endOf(skipped, 0)).outcomes).toEqual([
      {
        status: 'failed',
        error: 'the run wrote nothing searchable: every document it indexed was skipped or failed',
      },
    ]);
  });

  it('a run whose every document ended as a dead letter and left its generation without chunks is not a success', async () => {
    const dead = {
      ...run,
      generation: 'g-20261130-7a8b9c',
      report: { new: 3, stored: 0, skipped: 0, failed: [] },
    };
    expect((await endOf(dead, 0, { 'knowledge.index': 3 })).outcomes).toEqual([
      { status: 'failed', error: nothingSearchableMessage },
    ]);
  });

  it('a retried run whose documents an earlier delivery wrote is not a success when nothing became searchable', async () => {
    const retried = {
      ...run,
      generation: 'g-20261130-5b6c7d',
      report: { new: 0, changed: 0, unchanged: 3, pending: 3, stored: 0, skipped: 0, failed: [] },
    };
    expect((await endOf(retried, 0, { 'knowledge.index': 3 })).outcomes).toEqual([
      { status: 'failed', error: nothingSearchableMessage },
    ]);
  });

  it('a run with no document to index succeeds on a generation without chunks', async () => {
    const nothing = {
      ...run,
      generation: 'g-20261130-0c1d2e',
      report: { new: 0, changed: 0, deleted: 2, unchanged: 0, stored: 0, skipped: 0, failed: [] },
    };
    expect((await endOf(nothing, 0)).outcomes).toEqual([{ status: 'succeeded' }]);
  });

  it('a run that skipped its one changed document succeeds while its generation still holds chunks', async () => {
    const update = {
      ...run,
      generation: 'g-20261130-4d5e6f',
      report: { stored: 0, skipped: 1, failed: [], changed: 1 },
    };
    expect((await endOf(update, 120)).outcomes).toEqual([{ status: 'succeeded' }]);
  });

  it('a cancelled run that wrote nothing searchable still ends with its VACUUM', async () => {
    const cancelled = {
      ...run,
      generation: 'g-20261130-3f4a5b',
      cancelRequestedAt: '2026-11-30T10:00:00.000Z',
      report: { new: 4, stored: 0, skipped: 4, failed: [] },
    };
    const { outcomes, vacuums } = await endOf(cancelled, 0);
    expect(outcomes).toEqual([{ status: 'cancelled' }]);
    expect(vacuums).toEqual(['g-20261130-3f4a5b']);
  });

  /** The error a run ends with when its ingest job is a dead letter that failed with `stored`. */
  const listingErrorOf = async (stored: Record<string, unknown>) => {
    const errors: (string | undefined)[] = [];
    const asked: string[] = [];
    const platform: RunJobs = {
      ...server(async () => 0),
      deadLetters: async () => ({ 'knowledge.ingest': 1 }),
      deadLetterError: async (r, queue) => {
        asked.push(`${r} ${queue}`);
        return queue === 'knowledge.ingest' ? stored : undefined;
      },
    };
    // The knowledge server keeps no ingest jobs, and an older one has no deadLetterError.
    const knowledge = server(async () => 0);
    await reconcileKnowledgeRuns({
      records: {
        ...records([]),
        end: async (r, outcome) => {
          errors.push(
            outcome.status === 'failed' ? outcome.error : `not failed: ${outcome.status}`,
          );
          return { ended: r };
        },
      },
      servers: [platform, knowledge],
      lockdown: false,
    });
    return { errors, asked };
  };

  it("stores a source refusal's message on the failed run after the refusal's own lead, cut at 500 characters", async () => {
    const quoted = `CELLAR refused the query cellar:subjects:REG at offset 10000, HTTP 500: Virtuoso 22023 Error SR353: Sorted TOP clause ${'x'.repeat(600)}`;
    const { errors, asked } = await listingErrorOf({
      name: 'CellarQueryRefused',
      message: quoted,
      stack: 'CellarQueryRefused: at cellar.ts:661',
      sourceRefusal: true,
      code: 'SR353',
    });
    expect(asked).toEqual([`${run.id} knowledge.ingest`]);
    expect(errors).toEqual([
      `the source refused the listing, and sending the run back gets the same answer: ${quoted.slice(0, 500)}`,
    ]);
  });

  it("cuts a source refusal's message at 500 characters without splitting one", async () => {
    const quoted = `${'x'.repeat(499)}😀 and more`;
    const { errors } = await listingErrorOf({ message: quoted, sourceRefusal: true });
    expect(errors).toEqual([
      `the source refused the listing, and sending the run back gets the same answer: ${'x'.repeat(499)}😀`,
    ]);
  });

  it('keeps only the general message for a listing error that is not a source refusal', async () => {
    // A database source's error can name a tenant's connection: the organisation sees the run's error.
    for (const stored of [
      {
        name: 'error',
        message: 'password authentication failed for user "kunde_ro" at db.kunde.no',
      },
      { name: 'CellarUnavailable', message: "CELLAR's SPARQL endpoint answered HTTP 503" },
      { name: 'SourceRefused', message: 'not marked by its own field', sourceRefusal: 'true' },
      { name: 'SourceRefused', sourceRefusal: true },
    ]) {
      const { errors } = await listingErrorOf(stored);
      expect(errors, JSON.stringify(stored)).toEqual([listingFailedMessage]);
    }
  });
});
