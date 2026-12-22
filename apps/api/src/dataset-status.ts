import type { SkippedDocument } from '@genai/ingest';
import type { IndexWriterRouter } from '@genai/port-knowledge';
import type { CatalogItem } from './catalog-registry.js';
import { sourceOfRun, withoutFolders } from './document-parts.js';
import { endpointSourceEngine } from './endpoint-source.js';
import type { Execution, ExecutionStatus, IngestionService, Pipeline } from './ingestion.js';

export type DatasetSource =
  | 'website'
  | 'upload'
  | 'kudos'
  | 'folder'
  | 'database'
  | 'parquet'
  | 'jsonl'
  | 'episerver'
  | 'cellar'
  | 'stortinget'
  | 'endpoint'
  | 'none';

export type DatasetState =
  'needs-pipeline' | 'configured' | 'running' | 'ready' | 'degraded' | 'paused' | 'external';

export type PipelineState = 'disabled' | 'failed' | 'running' | 'ready' | 'configured';

export interface LastExecution {
  status: ExecutionStatus;
  startedBy?: string;
  startedAt: string;
  endedAt: string | null;
  stored: number | null;
  skipped: number | null;
  /** Documents the run could not read plus those sent to dead letters, as the runs list counts them. */
  failed: number | null;
}

export interface DatasetStatus {
  state: DatasetState;
  source: DatasetSource;
  documents: number | null;
  chunks: number | null;
  lastExecution: LastExecution | null;
  nextRunAt: string | null;
  updatedAt: string | null;
}

export interface DatasetStatusDeps {
  ingestion: IngestionService;
  writers?: IndexWriterRouter;
  countable(engine: string): boolean;
  engineOf?(item: CatalogItem): string | undefined;
  documentCount?(item: CatalogItem): Promise<number | undefined>;
}

const lastOf = (execution: Execution): LastExecution => ({
  status: execution.status,
  startedBy: execution.startedBy,
  startedAt: execution.startedAt,
  endedAt: execution.endedAt ?? null,
  stored: execution.report?.stored ?? null,
  skipped: execution.report?.skipped ?? null,
  failed: execution.report
    ? execution.report.failed.length + (execution.report.failedDocuments ?? 0)
    : null,
});

export const writerCounts = async (
  deps: Pick<DatasetStatusDeps, 'writers' | 'countable'>,
  dataset: string,
) => {
  if (!deps.writers?.supports(dataset)) return undefined;
  try {
    const route = deps.writers.open(dataset, { signal: AbortSignal.timeout(5000) });
    if (!deps.countable(route.engine)) return undefined;
    const generation = await route.writer.active(route.dataset);
    if (generation === undefined) return { documents: 0, chunks: 0 };
    const stats = await route.writer.stats(route.dataset, generation);
    return { documents: stats.documents, chunks: stats.chunks };
  } catch {
    return undefined;
  }
};

export const pipelineState = (pipeline: Pipeline, latest?: Execution): PipelineState => {
  if (!pipeline.spec.enabled) return 'disabled';
  if (latest?.status === 'failed') return 'failed';
  if (latest?.status === 'running') return 'running';
  if (latest?.status === 'succeeded') return 'ready';
  return 'configured';
};

export const datasetState = (pipelines: PipelineState[]): DatasetState => {
  if (pipelines.length === 0) return 'needs-pipeline';
  if (pipelines.every((p) => p === 'disabled')) return 'paused';
  if (pipelines.includes('failed')) return 'degraded';
  if (pipelines.includes('running')) return 'running';
  if (pipelines.every((p) => p === 'ready')) return 'ready';
  return 'configured';
};

/**
 * A pipeline's latest run: a replacement run converts in the background and is not one, and
 * neither is a push run, which writes only the documents of one upload (issue 250).
 */
export const latestOf = (executions: Execution[]) =>
  executions
    .filter((r) => !r.replaces && !r.push)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];

export const publicDatasetState = async (
  ingestion: Pick<IngestionService, 'list' | 'executions'>,
  scope: string,
  dataset: string,
  filledElsewhere = false,
): Promise<DatasetState> => {
  const pipelines = await ingestion.list(scope, dataset);
  if (pipelines.length === 0 && filledElsewhere) return 'external';
  const state = datasetState(
    await Promise.all(
      pipelines.map(async (p) =>
        pipelineState(p, latestOf(await ingestion.executions(dataset, p.id))),
      ),
    ),
  );
  // Outside clients read the states listed in docs/frontend-contract.md: a pause is not one yet.
  return state === 'paused' ? 'configured' : state;
};

export const datasetStatus = async (
  deps: DatasetStatusDeps,
  item: CatalogItem,
): Promise<DatasetStatus & { skipped: SkippedDocument[] }> => {
  const pipelines = await deps.ingestion.list(item.scope, item.id);
  const main = pipelines.find((p) => p.spec.enabled) ?? pipelines[0];
  const perPipeline = await Promise.all(
    pipelines.map((p) => deps.ingestion.executions(item.id, p.id)),
  );
  const last = latestOf(perPipeline.flat());
  const ran = pipelines.find((p, i) => last && perPipeline[i]?.includes(last));
  const next = (
    await Promise.all(pipelines.map((p) => deps.ingestion.nextRunAt(item.scope, p)))
  ).filter((at): at is string => at !== null);
  const engine = deps.engineOf?.(item);
  const external = pipelines.length === 0 && engine !== undefined && !deps.countable(engine);
  if (external) {
    const documents = await deps.documentCount?.(item).catch(() => undefined);
    return {
      state: 'external',
      source: engine === endpointSourceEngine ? 'endpoint' : 'none',
      documents: documents ?? null,
      chunks: null,
      lastExecution: null,
      nextRunAt: null,
      updatedAt: null,
      skipped: [],
    };
  }
  const counts = await writerCounts(deps, item.id);
  const found = counts ? undefined : await deps.documentCount?.(item).catch(() => undefined);
  return {
    state: datasetState(pipelines.map((p, i) => pipelineState(p, latestOf(perPipeline[i] ?? [])))),
    source: main?.spec.source.kind ?? 'none',
    documents: counts?.documents ?? found ?? null,
    chunks: counts?.chunks ?? null,
    lastExecution: last ? lastOf(last) : null,
    nextRunAt: next.sort()[0] ?? null,
    updatedAt: lastSucceededAt(perPipeline.flat()) ?? null,
    skipped: withoutFolders(
      last?.report?.skippedDocuments ?? [],
      last?.report?.skippedDocuments !== undefined &&
        ['folder', undefined].includes(await sourceOfRun(deps.ingestion, item.scope, ran, last)),
    ),
  };
};

const lastSucceededAt = (runs: Execution[]) =>
  runs
    .flatMap((run) => (run.status === 'succeeded' && run.endedAt ? [run.endedAt] : []))
    .sort()
    .at(-1);

export const lastImportAt = async (
  ingestion: Pick<IngestionService, 'list' | 'executions'>,
  item: Pick<CatalogItem, 'scope' | 'id'>,
): Promise<string | undefined> => {
  const runs = await Promise.all(
    (await ingestion.list(item.scope, item.id)).map((p) => ingestion.executions(item.id, p.id)),
  );
  return lastSucceededAt(runs.flat());
};
