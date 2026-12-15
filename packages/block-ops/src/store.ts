import type { BlockDoc, DraftEntry } from './types.js';

export interface BlockDraft {
  tenant: string;
  block: string;
  draft: string;
  revision: number;
  baseVersion: number;
  source: string;
  definition: BlockDoc;
  updatedBy: string;
  updatedAt: string;
}

export interface BlockDraftStore {
  get(tenant: string, block: string): Promise<BlockDraft | undefined>;
  list(tenant: string): Promise<BlockDraft[]>;
  create(draft: BlockDraft): Promise<boolean>;
  advance(next: BlockDraft, entry: DraftEntry, expected: number): Promise<boolean>;
  since(tenant: string, block: string, draft: string, revision: number): Promise<DraftEntry[]>;
  remove(tenant: string, block: string, draft: string, revision?: number): Promise<boolean>;
}

const keyOf = (tenant: string, block: string) => `${tenant}/${block}`;

export class InMemoryBlockDrafts implements BlockDraftStore {
  readonly #drafts = new Map<string, BlockDraft>();
  readonly #entries = new Map<string, DraftEntry[]>();

  async get(tenant: string, block: string) {
    const found = this.#drafts.get(keyOf(tenant, block));
    return found ? structuredClone(found) : undefined;
  }

  async list(tenant: string) {
    return [...this.#drafts.values()]
      .filter((draft) => draft.tenant === tenant)
      .map((draft) => structuredClone(draft));
  }

  async create(draft: BlockDraft) {
    const key = keyOf(draft.tenant, draft.block);
    if (this.#drafts.has(key)) return false;
    this.#drafts.set(key, structuredClone(draft));
    this.#entries.set(key, []);
    return true;
  }

  async advance(next: BlockDraft, entry: DraftEntry, expected: number) {
    const key = keyOf(next.tenant, next.block);
    const current = this.#drafts.get(key);
    if (!current || current.draft !== next.draft || current.revision !== expected) return false;
    this.#drafts.set(key, structuredClone(next));
    this.#entries.get(key)?.push(structuredClone(entry));
    return true;
  }

  async since(tenant: string, block: string, draft: string, revision: number) {
    const key = keyOf(tenant, block);
    if (this.#drafts.get(key)?.draft !== draft) return [];
    return (this.#entries.get(key) ?? [])
      .filter((entry) => entry.revision > revision)
      .map((entry) => structuredClone(entry));
  }

  async remove(tenant: string, block: string, draft: string, revision?: number) {
    const key = keyOf(tenant, block);
    const found = this.#drafts.get(key);
    if (found?.draft !== draft) return false;
    if (revision !== undefined && found.revision !== revision) return false;
    this.#drafts.delete(key);
    this.#entries.delete(key);
    return true;
  }
}
