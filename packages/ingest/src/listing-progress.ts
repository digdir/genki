/**
 * What a long listing keeps of itself while it reads, so the next attempt of its run reads on from
 * there instead of starting over (issue 1416). A part is one paged query, keyed by its text and page
 * size, so a changed query or page size starts that part over; a page is its rows as they came back.
 * The store keeps them for one run only, and for a bounded time.
 */
export interface ListingProgress {
  /** The pages kept of a part, by their number from 0. */
  pages(part: string): Promise<Map<number, unknown[]>>;
  /** Keeps one page of a part; when the page is kept already, the first one stays. */
  keep(part: string, page: number, rows: unknown[]): Promise<void>;
  /** Forgets every page of a part, so the next attempt reads it whole. */
  drop(part: string): Promise<void>;
  /** Told when a part reads on from its kept pages: how many it kept, and the offset it reads on from. */
  resumed?(part: string, pages: number, offset: number): void;
}

/** A listing's progress in memory: for tests, and for a listing that has no store. */
export const memoryListingProgress = (): ListingProgress & {
  kept: Map<string, Map<number, unknown[]>>;
  resumes: { part: string; pages: number; offset: number }[];
} => {
  const kept = new Map<string, Map<number, unknown[]>>();
  const resumes: { part: string; pages: number; offset: number }[] = [];
  return {
    kept,
    resumes,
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
  };
};
