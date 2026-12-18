import { randomUUID } from 'node:crypto';
import {
  knowledgeIngestQueue,
  knowledgeKeys,
  knowledgePush2Queue,
  type JobQueue,
  type JobTransaction,
} from '@genai/jobs';
import type { Pool, PoolClient } from 'pg';
import {
  executionScope,
  toExecution,
  type IngestionExecution,
  type IngestionExecutionReport,
  type Row,
} from './executions.js';
import { withPlatformAccess, withTenant } from './tenancy.js';

/** Sends a run's `knowledge.ingest` job inside the transaction that makes the run `running`. */
export interface IngestSender {
  send(run: IngestionExecution, transaction: JobTransaction): Promise<string | null>;
}

export const ingestSender = (jobs: Pick<JobQueue, 'send'>): IngestSender => ({
  send: (run, transaction) =>
    jobs.send(
      knowledgeIngestQueue,
      { run: run.id, tenant: executionScope(run.dataset) },
      { key: knowledgeKeys.ingest({ dataset: run.dataset, id: run.pipeline }), transaction },
    ),
});

/**
 * Sends one document's `knowledge.push-2` job of a push run, in the transaction that records the
 * run (issue 250): null when that document already has a queued push, which reads the file when it
 * runs.
 */
export interface PushSender {
  push(
    run: IngestionExecution,
    record: string,
    transaction: JobTransaction,
  ): Promise<string | null>;
}

export const pushSender = (jobs: Pick<JobQueue, 'send'>): PushSender => ({
  push: (run, record, transaction) =>
    jobs.send(
      knowledgePush2Queue,
      { run: run.id, tenant: executionScope(run.dataset), dataset: run.dataset, record },
      { key: knowledgeKeys.push(run.dataset, record), transaction },
    ),
});

/** pg-boss's code for a send to a queue that does not exist: the worker has not installed it yet. */
const queueNotFound = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: string }).code === 'PGBOSS_QUEUE_NOT_FOUND';

export const noPushQueueMessage =
  'the push queue does not exist yet; the file is stored and a run of its pipeline reads it';

export const queuedRunExistsMessage = (dataset: string, pipeline: string) =>
  `a run of ${dataset}/${pipeline} already waits for the open one; wait for it or cancel it`;

export const readmitMessage =
  'only a queued or running run that runs as jobs, and is not being cancelled, can be admitted again';

export const sentBackMessage = 'only an ended run that runs as jobs can be sent back';

export const ingestStillEndingMessage = (dataset: string, pipeline: string) =>
  `the last ingest job of ${dataset}/${pipeline} is still ending; start the run again in a minute`;

const openRunMessage = (dataset: string, pipeline: string) =>
  `${dataset}/${pipeline} has an open run; wait for it or cancel it before sending this one back`;

/** pg-boss answers a send with null when the queue's key is taken: `knowledge.ingest` per pipeline. */
class IngestKeyTaken extends Error {}

const uniqueViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';

export type JobRunResult =
  { ok: true; value: IngestionExecution } | { ok: false; message: string; conflict?: boolean };

/**
 * A push run as it started: `joined` names the earlier push run whose queued jobs push every file
 * of this one, which then ended at once. `missing` when the push queue does not exist yet.
 */
export type PushRunResult =
  | { ok: true; value: IngestionExecution; joined?: string }
  | { ok: false; message: string; missing?: true };

interface StartInput {
  id: string;
  dataset: string;
  pipeline: string;
  pipelineVersion: number;
  backend: string;
  startedBy: string;
  startedAt: string;
  admittedAt: string;
  /** A switch's run writes into the switch's generation (ADR 0025). */
  generation?: string;
  engineSwitch?: string;
}

/**
 * The API's side of runs that run as jobs, as genai_runtime: a run's record and its ingest job
 * commit together, at most one run per pipeline is open and at most one waits (ADR 0042).
 */
export class PostgresJobRuns {
  constructor(
    private readonly pool: Pool,
    private readonly sender: IngestSender & Partial<PushSender>,
  ) {}

  async start(input: StartInput): Promise<JobRunResult> {
    const scope = executionScope(input.dataset);
    try {
      return await withTenant(this.pool, scope, async (client) => {
        const { rows: open } = await client.query<{ status: string }>(
          `select status from ingestion_executions
            where dataset = $1 and pipeline = $2 and runs_as_jobs and status in ('queued', 'running')
              and replaces is null and push is null`,
          [input.dataset, input.pipeline],
        );
        if (open.some((row) => row.status === 'queued'))
          return {
            ok: false as const,
            conflict: true,
            message: queuedRunExistsMessage(input.dataset, input.pipeline),
          };
        const status = open.length > 0 ? 'queued' : 'running';
        const { rows } = await client.query<Row>(
          `insert into ingestion_executions (id, scope, dataset, pipeline, pipeline_version, backend,
             status, started_by, started_at, runs_as_jobs, admitted_at, generation, engine_switch)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10, $11, $12) returning *`,
          [
            input.id,
            scope,
            input.dataset,
            input.pipeline,
            input.pipelineVersion,
            input.backend,
            status,
            input.startedBy,
            input.startedAt,
            input.admittedAt,
            input.generation ?? null,
            input.engineSwitch ?? null,
          ],
        );
        const run = toExecution(rows[0] as Row);
        if (status === 'running' && (await this.sender.send(run, client)) === null)
          throw new IngestKeyTaken();
        return { ok: true as const, value: run };
      });
    } catch (error) {
      if (error instanceof IngestKeyTaken)
        return {
          ok: false,
          conflict: true,
          message: ingestStillEndingMessage(input.dataset, input.pipeline),
        };
      if (!uniqueViolation(error)) throw error;
      return {
        ok: false,
        conflict: true,
        message: queuedRunExistsMessage(input.dataset, input.pipeline),
      };
    }
  }

  /**
   * Starts a push run (issue 250): one run of the documents of an upload request or a file delete,
   * beside the pipeline's open run, with one `knowledge.push-2` job per document in the same
   * transaction. A document whose push is already queued joins it; when every one does, the run
   * ends at once and names the latest other open push run that sent a job of one of them.
   */
  async push(
    input: Omit<StartInput, 'generation' | 'engineSwitch'> & { records: string[] },
  ): Promise<PushRunResult> {
    const send = this.sender.push;
    if (!send) return { ok: false as const, missing: true as const, message: noPushQueueMessage };
    try {
      return await withTenant(this.pool, executionScope(input.dataset), async (client) => {
        const { rows } = await client.query<Row>(
          `insert into ingestion_executions (id, scope, dataset, pipeline, pipeline_version, backend,
             status, started_by, started_at, runs_as_jobs, admitted_at, push)
           values ($1, $2, $3, $4, $5, $6, 'running', $7, $8, true, $9, true) returning *`,
          [
            input.id,
            executionScope(input.dataset),
            input.dataset,
            input.pipeline,
            input.pipelineVersion,
            input.backend,
            input.startedBy,
            input.startedAt,
            input.admittedAt,
          ],
        );
        const run = toExecution(rows[0] as Row);
        const sent: string[] = [];
        const refused: string[] = [];
        for (const record of new Set(input.records))
          ((await send(run, record, client)) !== null ? sent : refused).push(record);
        await client.query(`update ingestion_executions set push_records = $2 where id = $1`, [
          run.id,
          sent,
        ]);
        if (sent.length > 0) return { ok: true as const, value: run };
        // The run whose job of the document is queued is the latest open push run that sent one.
        const { rows: earlier } = await client.query<{ id: string }>(
          `select id from ingestion_executions
            where dataset = $1 and pipeline = $2 and runs_as_jobs and push and status = 'running'
              and id <> $3 and push_records && $4::text[]
            order by started_at desc, id desc limit 1`,
          [input.dataset, input.pipeline, run.id, refused],
        );
        const joined = earlier[0]?.id;
        const { rows: ended } = await client.query<Row>(
          `update ingestion_executions
              set status = 'succeeded', ended_at = $2,
                  report = '{"stored": 0, "skipped": 0, "failed": []}'::jsonb
                           || case when $3::text is null then '{}'::jsonb
                                   else jsonb_build_object('joined', $3::text) end
            where id = $1 returning *`,
          [run.id, input.startedAt, joined ?? null],
        );
        return {
          ok: true as const,
          value: toExecution(ended[0] as Row),
          ...(joined ? { joined } : {}),
        };
      });
    } catch (error) {
      if (!queueNotFound(error)) throw error;
      return { ok: false as const, missing: true as const, message: noPushQueueMessage };
    }
  }

  /** Marks the run cancelled; one that has not started ends at once, a running one with its jobs. */
  async cancel(input: {
    dataset: string;
    execution: string;
    by: string;
    at: string;
  }): Promise<IngestionExecution | undefined> {
    return withTenant(this.pool, executionScope(input.dataset), async (client) => {
      const { rows } = await client.query<Row>(
        `update ingestion_executions
            set cancel_requested_at = $3, cancelled_by = $4,
                status = case when status = 'running' then status else 'cancelled' end,
                ended_at = case when status = 'running' then ended_at else $3 end
          where id = $1 and dataset = $2 and runs_as_jobs and status in ('queued', 'running', 'waiting')
            and cancel_requested_at is null
          returning *`,
        [input.execution, input.dataset, input.at, input.by],
      );
      return rows[0] && toExecution(rows[0]);
    });
  }

  /** Admits a queued or running run again from `at`, and leaves its jobs as they are (ADR 0033). */
  async readmit(input: {
    dataset: string;
    /** When given, the run must be one of this pipeline. */
    pipeline?: string;
    execution: string;
    at: string;
  }): Promise<JobRunResult> {
    return withTenant(this.pool, executionScope(input.dataset), async (client) => {
      const { rows } = await client.query<Row>(
        `update ingestion_executions set admitted_at = $3
          where id = $1 and dataset = $2 and runs_as_jobs and status in ('queued', 'running')
            and cancel_requested_at is null and ($4::text is null or pipeline = $4)
          returning *`,
        [input.execution, input.dataset, input.at, input.pipeline ?? null],
      );
      return rows[0]
        ? { ok: true as const, value: toExecution(rows[0]) }
        : { ok: false as const, message: readmitMessage };
    });
  }

  /** Reopens an ended run, admits it from now and asks the worker to send its dead letters back. */
  async redrive(input: {
    dataset: string;
    pipeline: string;
    execution: string;
    by: string;
    reason: string;
    at: string;
  }): Promise<JobRunResult> {
    try {
      return await withTenant(this.pool, executionScope(input.dataset), async (client) => {
        const { rows: found } = await client.query<Row>(
          `select * from ingestion_executions
            where id = $1 and dataset = $2 and pipeline = $3 for update`,
          [input.execution, input.dataset, input.pipeline],
        );
        const run = found[0];
        if (!run || !run.runs_as_jobs || !['succeeded', 'failed'].includes(run.status))
          return { ok: false as const, message: sentBackMessage };
        const { rows: reopened } = await client.query<Row>(
          `update ingestion_executions
              set status = 'running', ended_at = null, error = null, admitted_at = $2,
                  cancel_requested_at = null, cancelled_by = null
            where id = $1 returning *`,
          [run.id, input.at],
        );
        await client.query(
          `insert into knowledge_job_requests (id, scope, run, kind, requested_by, reason,
             requested_at, previous_status, previous_error)
           values ($1, $2, $3, 'redrive', $4, $5, $6, $7, $8)`,
          [
            randomUUID(),
            run.scope,
            run.id,
            input.by,
            input.reason,
            input.at,
            run.status,
            run.error,
          ],
        );
        return { ok: true as const, value: toExecution(reopened[0] as Row) };
      });
    } catch (error) {
      if (!uniqueViolation(error)) throw error;
      return {
        ok: false,
        conflict: true,
        message: openRunMessage(input.dataset, input.pipeline),
      };
    }
  }
}

export interface JobRunRequest {
  id: string;
  run: string;
  kind: 'redrive';
  /** How the run had ended before it was sent back, to end it so again when nothing went back. */
  previousStatus: 'succeeded' | 'failed';
  previousError?: string;
}

export interface RunOutcome {
  status: 'succeeded' | 'failed' | 'cancelled';
  /** Merged into the report the run's handlers wrote. */
  report?: Partial<IngestionExecutionReport>;
  error?: string;
}

export interface QueuedRunRules {
  /** In lockdown, a queued run admitted before this time fails without starting. */
  admittedAfter?: string;
  expiredError: string;
}

/**
 * The worker's side, as genai_worker: every organisation's runs that run as jobs, read and ended
 * through definer functions that need platform access. It never sets a run's admission.
 */
export class PostgresJobRunRecords {
  constructor(
    private readonly pool: Pool,
    private readonly sender: IngestSender,
    private readonly options: {
      /** Called once a run has ended, in any status: what was kept for it is forgotten (issue 1416). */
      ended?: (run: IngestionExecution) => Promise<void>;
    } = {},
  ) {}

  #platform<T>(purpose: string, run: (client: PoolClient) => Promise<T>) {
    return withPlatformAccess(this.pool, purpose, run);
  }

  async open(): Promise<IngestionExecution[]> {
    const { rows } = await this.#platform('knowledge-runs', (client) =>
      client.query<Row>('select * from job_ingestion_executions()'),
    );
    return rows.map(toExecution);
  }

  async find(id: string): Promise<IngestionExecution | undefined> {
    const { rows } = await this.#platform('knowledge-run-admission', (client) =>
      client.query<Row>('select * from find_ingestion_execution($1)', [id]),
    );
    return rows[0] && toExecution(rows[0]);
  }

  async requests(): Promise<JobRunRequest[]> {
    const { rows } = await this.#platform('knowledge-run-requests', (client) =>
      client.query<{
        id: string;
        run: string;
        kind: 'redrive';
        previous_status: 'succeeded' | 'failed' | null;
        previous_error: string | null;
      }>(
        'select id, run, kind, previous_status, previous_error from pending_knowledge_job_requests()',
      ),
    );
    return rows.map((row) => ({
      id: row.id,
      run: row.run,
      kind: row.kind,
      previousStatus: row.previous_status ?? 'failed',
      ...(row.previous_error === null ? {} : { previousError: row.previous_error }),
    }));
  }

  async applied(id: string, at: string): Promise<void> {
    await this.#platform('knowledge-run-requests', (client) =>
      client.query('select apply_knowledge_job_request($1, $2)', [id, at]),
    );
  }

  async #startQueued(
    client: PoolClient,
    run: { dataset: string; pipeline: string },
    at: string,
    rules: QueuedRunRules,
  ) {
    await client.query('savepoint start_queued');
    const { rows } = await client.query<Row>(
      'select * from start_queued_job_ingestion_execution($1, $2, $3, $4, $5)',
      [run.dataset, run.pipeline, rules.admittedAfter ?? null, at, rules.expiredError],
    );
    const started = rows[0] && toExecution(rows[0]);
    // The pipeline's last ingest job may still be ending (a refused run ends from inside it);
    // the queued run then stays queued, and the reconciler starts it on a later pass.
    if (started && (await this.sender.send(started, client)) === null) {
      await client.query('rollback to savepoint start_queued');
      return undefined;
    }
    await client.query('release savepoint start_queued');
    return started;
  }

  /** A pipeline's last ended runs as jobs, newest first, push runs left out (issue 1656). */
  async ended(
    run: { dataset: string; pipeline: string },
    limit: number,
  ): Promise<IngestionExecution[]> {
    const { rows } = await this.#platform('knowledge-run-history', (client) =>
      client.query<Row>('select * from ended_job_ingestion_executions($1, $2, $3)', [
        run.dataset,
        run.pipeline,
        limit,
      ]),
    );
    return rows.map(toExecution);
  }

  /** Sets a running run's listing counts and whether it was exact, or adds its documents' outcomes. */
  async report(
    id: string,
    counts: Record<string, number | string>,
    mode: 'set' | 'add',
  ): Promise<void> {
    await this.#platform('knowledge-run-report', (client) =>
      client.query('select report_job_ingestion_execution($1, $2, $3)', [
        id,
        JSON.stringify(counts),
        mode === 'add',
      ]),
    );
  }

  /** Cancels a running run whose failed documents reached its pipeline's failure budget. */
  async stopAtBudget(id: string, at: string): Promise<void> {
    await this.#platform('knowledge-run-budget', (client) =>
      client.query('select stop_job_ingestion_execution_at_budget($1, $2)', [id, at]),
    );
  }

  /** Cancels a running run whose website blocked its requests (`HostBlocked`). */
  async stopBlocked(id: string, at: string): Promise<void> {
    await this.#platform('knowledge-run-blocked', (client) =>
      client.query('select stop_blocked_job_ingestion_execution($1, $2)', [id, at]),
    );
  }

  /** Ends a running run and, in the same transaction, starts its pipeline's queued run. */
  async end(
    run: IngestionExecution,
    outcome: RunOutcome,
    at: string,
    rules: QueuedRunRules,
  ): Promise<{ ended?: IngestionExecution; started?: IngestionExecution }> {
    const result = await this.#platform<{
      ended?: IngestionExecution;
      started?: IngestionExecution;
    }>('knowledge-run-end', async (client) => {
      const { rows } = await client.query<Row>(
        'select * from end_job_ingestion_execution($1, $2, $3, $4, $5)',
        [
          run.id,
          outcome.status,
          at,
          outcome.report ? JSON.stringify(outcome.report) : null,
          outcome.error ?? null,
        ],
      );
      const ended = rows[0] && toExecution(rows[0]);
      if (!ended) return {};
      // A push run was never its pipeline's open run, so its end starts no queued run (issue 250).
      if (ended.push) return { ended };
      const started = await this.#startQueued(client, ended, at, rules);
      return { ended, ...(started ? { started } : {}) };
    });
    if (result.ended && this.options.ended)
      // The run has ended either way: what it kept is gone by the retention sweep at the latest.
      await this.options.ended(result.ended).catch(() => undefined);
    return result;
  }

  /**
   * Starts the replacement run of a run that ended with text-layer files (ADR 0042, "Conversion"),
   * with its sender's admission. Nothing when the pipeline has one running already, or the sender
   * is not an ended, admitted run of its own.
   */
  async startReplacement(
    sender: IngestionExecution,
    id: string,
    at: string,
  ): Promise<IngestionExecution | undefined> {
    const { rows } = await this.#platform('knowledge-run-replacement', (client) =>
      client.query<Row>('select * from start_replacement_job_ingestion_execution($1, $2, $3)', [
        sender.id,
        id,
        at,
      ]),
    );
    return rows[0] && toExecution(rows[0]);
  }

  /** Starts a pipeline's queued run when it has no open run, in case the run before did not. */
  async startQueued(
    run: { dataset: string; pipeline: string },
    at: string,
    rules: QueuedRunRules,
  ): Promise<IngestionExecution | undefined> {
    return this.#platform('knowledge-run-start', (client) =>
      this.#startQueued(client, run, at, rules),
    );
  }
}
