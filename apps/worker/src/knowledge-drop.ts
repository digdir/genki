import { knowledgeDropQueue, queueWork } from '@genai/jobs';
import type { DatasetDrops } from '@genai/composition';
import type { DatasetConfig } from '@genai/port-knowledge';

export interface DropDeps {
  /** The catalog's datasets on the knowledge database, each with its active generation. */
  datasets(): DatasetConfig[];
  /** The knowledge server, as its owner: which dataset a generation belongs to, and its drop. */
  server: {
    datasetOf(generation: string): Promise<string | undefined>;
    drop(generation: string): Promise<void>;
    /** Drops every generation of a dataset and its records; shared conversions stay. */
    dropDataset(dataset: string): Promise<void>;
  };
  /** The dataset's latest catalog version in the job's organisation, read again from the platform server. */
  catalog(
    scope: string,
    dataset: string,
  ): Promise<{ version: number; deleted: boolean } | undefined>;
  /** The platform server's `dataset_drops`: the last step of a drop, which frees the dataset's id. */
  drops: Pick<DatasetDrops, 'record'>;
  /** The listing pages the dataset's runs kept on the platform server, forgotten with it (issue 1416). */
  listingPages?: { dropDataset(scope: string, dataset: string): Promise<void> };
  now?: () => Date;
  /** Throws while the knowledge server is bound to another platform server (ADR 0042). */
  bound?: () => void;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

/**
 * `knowledge.drop`, for a generation an engine switch left behind (ADR 0025): detaches and drops it
 * with its records' applied changes, never one the catalog reads, nor one of another dataset. A
 * generation already gone has nothing left to drop.
 *
 * For a whole dataset, sent once its deletion commits and again by the API's sweep (issue 250): only
 * when the dataset's latest catalog version in the job's organisation is a deletion, it drops every
 * generation and record of the dataset, then writes `dataset_drops` for that version, which frees
 * the id. Run again, it finds nothing left and writes the same row.
 */
export const dropWork = (deps: DropDeps) =>
  queueWork(knowledgeDropQueue, async (job) => {
    deps.bound?.();
    if (!('generation' in job.data)) {
      const { tenant, dataset } = job.data;
      const latest = await deps.catalog(tenant, dataset);
      if (latest?.deleted !== true)
        throw new Error(
          `the latest catalog version of ${dataset} in ${tenant} is not a deletion, so it is not dropped`,
        );
      await deps.server.dropDataset(dataset);
      await deps.listingPages?.dropDataset(tenant, dataset);
      await deps.drops.record({
        scope: tenant,
        dataset,
        version: latest.version,
        droppedAt: (deps.now?.() ?? new Date()).toISOString(),
      });
      deps.log?.('knowledge dataset dropped', { dataset, version: latest.version });
      return;
    }
    const { dataset, generation } = job.data;
    const reading = deps.datasets().find((d) => d.generation === generation);
    if (reading)
      throw new Error(
        `the generation ${generation} is the active generation of ${reading.id}, so it is not dropped`,
      );
    const owner = await deps.server.datasetOf(generation);
    if (owner === undefined) return;
    if (owner !== dataset)
      throw new Error(`the generation ${generation} belongs to ${owner}, not to ${dataset}`);
    await deps.server.drop(generation);
    deps.log?.('knowledge generation dropped', { dataset, generation });
  });
