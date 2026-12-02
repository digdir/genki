/**
 * A finished `knowledge.drop` of a deleted dataset on the knowledge database (issue 250): the
 * catalog version that deleted it, and when the worker had removed everything of it there.
 */
export interface DatasetDrop {
  scope: string;
  dataset: string;
  version: number;
  droppedAt: string;
}

/** The platform server's `dataset_drops`, which the drop handler writes as its last step. */
export interface DatasetDrops {
  record(drop: DatasetDrop): Promise<void>;
  /** Whether the drop of the deletion at this catalog version has finished. */
  dropped(scope: string, dataset: string, version: number): Promise<boolean>;
  /** Every finished drop, which the API's sweep leaves out. */
  list(): Promise<DatasetDrop[]>;
}

const keyOf = (scope: string, dataset: string, version: number) =>
  `${scope}\u0000${dataset}\u0000${version}`;

export class InMemoryDatasetDrops implements DatasetDrops {
  readonly #drops = new Map<string, DatasetDrop>();

  async record(drop: DatasetDrop) {
    const key = keyOf(drop.scope, drop.dataset, drop.version);
    if (!this.#drops.has(key)) this.#drops.set(key, { ...drop });
  }

  async dropped(scope: string, dataset: string, version: number) {
    return this.#drops.has(keyOf(scope, dataset, version));
  }

  async list() {
    return [...this.#drops.values()].map((d) => ({ ...d }));
  }
}
