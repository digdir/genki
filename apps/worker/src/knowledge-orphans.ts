import type { ConfigEntryStore, KnowledgeOrphan, KnowledgeOrphans } from '@genai/composition';
import type { DatasetConfig } from '@genai/port-knowledge';

/**
 * What the nightly `knowledge.check` needs to report data on the knowledge server for a dataset
 * the catalog has never known (issue 250; ADR 0042, "Deletion follows an explicit record, never
 * absence"). It reports; it never drops anything.
 */
export interface OrphanCheck {
  /** The knowledge server, as its owner reads it. */
  server: {
    /** Every dataset with a generation, a change sequence, a document record or a tombstone. */
    datasetsWithData(): Promise<string[]>;
    datasetData(dataset: string): Promise<Omit<KnowledgeOrphan, 'dataset' | 'checkedAt'>>;
  };
  /** Every dataset id the catalog has had, live or deleted, in every scope. */
  known(): Promise<Iterable<string>>;
  /** The platform server's finding list, replaced as a whole by each check. */
  store: Pick<KnowledgeOrphans, 'replace'>;
}

/**
 * Every dataset id the catalog has had: each dataset entry's latest version in any scope, live or
 * deleted (a deleted dataset is the drop's job, not a finding), and the catalog's own datasets,
 * which include those from its seed with no entry.
 */
export const knownDatasets = async (
  store: Pick<ConfigEntryStore, 'latest'>,
  catalog: Pick<DatasetConfig, 'id'>[],
) => [...(await store.latest({ kind: 'dataset' })).map((e) => e.id), ...catalog.map((d) => d.id)];

/**
 * Finds the datasets with data on the knowledge server that the catalog has never known, and
 * replaces the finding list with them, so a dataset no longer found leaves it. Nothing is dropped.
 */
export const reportOrphans = async (
  check: OrphanCheck,
  checkedAt: string,
  log?: (event: string, fields: Record<string, unknown>) => void,
) => {
  const known = new Set(await check.known());
  const findings: KnowledgeOrphan[] = [];
  for (const dataset of await check.server.datasetsWithData())
    if (!known.has(dataset))
      findings.push({ dataset, ...(await check.server.datasetData(dataset)), checkedAt });
  await check.store.replace(findings);
  if (findings.length > 0)
    log?.('knowledge data without a catalog entry', {
      datasets: findings.map((f) => f.dataset),
    });
  return findings;
};
