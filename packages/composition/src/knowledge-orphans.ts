/**
 * Data on the knowledge server for a dataset the catalog has never known, live or deleted, in any
 * scope (ADR 0042, "Deletion follows an explicit record, never absence"). The nightly
 * `knowledge.check` finds it and reports it to operators; nothing in genki deletes it.
 */
export interface KnowledgeOrphan {
  dataset: string;
  /** The dataset's generations on the knowledge server, by name. */
  generations: string[];
  /** Its document records, deleted ones left out. */
  documents: number;
  /** The chunks of all its generations. */
  chunks: number;
  /** The latest time anything of it was written, when the server keeps one. */
  lastChange?: string;
  /** The check that found it. */
  checkedAt: string;
}

/** The platform server's `knowledge_orphans`, which each nightly check replaces as a whole. */
export interface KnowledgeOrphans {
  /** Replaces the whole list, so a dataset no longer found leaves it. */
  replace(findings: KnowledgeOrphan[]): Promise<void>;
  list(): Promise<KnowledgeOrphan[]>;
}

export class InMemoryKnowledgeOrphans implements KnowledgeOrphans {
  #findings: KnowledgeOrphan[] = [];

  async replace(findings: KnowledgeOrphan[]) {
    this.#findings = structuredClone(findings);
  }

  async list() {
    return structuredClone(this.#findings).sort((a, b) => a.dataset.localeCompare(b.dataset));
  }
}
