import type { DatasetConfig, IndexWriterRouter } from '@genai/port-knowledge';

type Writers = Pick<IndexWriterRouter, 'supports' | 'open' | 'openAt' | 'datasetIds'>;

/** The parts of an engine switch's spec that name the dataset at its endpoint (ADR 0025). */
export interface SwitchedSpec {
  dataset: string;
  to: string;
  generation: string;
  embedding?: DatasetConfig['embedding'];
  options?: Record<string, unknown>;
}

/** Catalog reads: nothing only for a missing dataset, any other error as it is (issue 583). */
export const catalogLookups = (writers: () => Writers) => ({
  /** The dataset as the catalog names it now, or nothing when no writer on the catalog has it. */
  dataset(id: string, signal: AbortSignal): DatasetConfig | undefined {
    const catalog = writers();
    if (!catalog.supports(id)) return undefined;
    return catalog.open(id, { signal }).dataset;
  },
  /** The dataset at a switch's endpoint, filling the switch's generation, or nothing when it is gone. */
  switched(spec: SwitchedSpec, signal: AbortSignal): DatasetConfig | undefined {
    const catalog = writers();
    if (!catalog.datasetIds().includes(spec.dataset)) return undefined;
    const { dataset } = catalog.openAt(
      spec.dataset,
      spec.to,
      { signal },
      {
        ...(spec.embedding ? { embedding: spec.embedding } : {}),
        ...(spec.options ? { datasetOptions: spec.options } : {}),
      },
    );
    return { ...dataset, generation: spec.generation };
  },
});
