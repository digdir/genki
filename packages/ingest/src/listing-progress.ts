/** One count check of a listing (issue 1630): the rows it read, each count the source gave in order, and the outcome. */
export interface ListingCount {
  /** The query's name, such as `cellar:works:REG`; never its text or a URL. */
  query: string;
  rows: number;
  counts: number[];
  /** `matched`: a count equals the rows; `in_cap`: none does, but the gap is within the cap; `failed`: over it. */
  outcome: 'matched' | 'in_cap' | 'failed';
}

/** The pages a run's listing has read, so its next attempt reads on from them (issue 1416). */
export interface ListingProgress {
  /** The pages kept of a part, by their number from 0. */
  pages(part: string): Promise<Map<number, unknown[]>>;
  /** Keeps one page of a part; when the page is kept already, the first one stays. */
  keep(part: string, page: number, rows: unknown[]): Promise<void>;
  /** Forgets every page of a part, so the next attempt reads it whole. */
  drop(part: string): Promise<void>;
  /** Told when a part reads on from its kept pages: how many it kept, and the offset it reads on from. */
  resumed?(part: string, pages: number, offset: number): void;
  /** Told after each count check, whatever its outcome. */
  counted?(check: ListingCount): void;
  /** Told when the store fails: the listing goes on without keeping that part's pages. */
  failed?(part: string, error: unknown): void;
}

/** A listing's progress in memory: for tests, and for a listing that has no store. */
export const memoryListingProgress = (): ListingProgress & {
  kept: Map<string, Map<number, unknown[]>>;
  resumes: { part: string; pages: number; offset: number }[];
  counts: ListingCount[];
} => {
  const kept = new Map<string, Map<number, unknown[]>>();
  const resumes: { part: string; pages: number; offset: number }[] = [];
  const counts: ListingCount[] = [];
  return {
    kept,
    resumes,
    counts,
    pages: async (part) => new Map(kept.get(part) ?? []),
    keep: async (part, page, rows) => {
      const pages = kept.get(part) ?? new Map<number, unknown[]>();
      kept.set(part, pages);
      if (!pages.has(page)) pages.set(page, structuredClone(rows));
    },
    drop: async (part) => {
      kept.delete(part);
    },
    resumed: (part, pages, offset) => {
      resumes.push({ part, pages, offset });
    },
    counted: (check) => {
      counts.push(structuredClone(check));
    },
  };
};
