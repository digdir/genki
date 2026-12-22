import { excerptRegions, type ExcerptRegion, type PlacedParts } from '@genai/contracts';
import { maxAroundChars, type AgentRetrieval } from './workspace.js';

/** A source record as far as placing it on its PDF needs. */
interface Placeable {
  chunkId: string;
  text?: string;
  page?: number;
  pageEnd?: number;
  fileUrl?: string;
  regions?: ExcerptRegion[];
}

export interface PlaceOptions {
  /** Absent when the dataset's engine cannot read parts: then no excerpt gets a box. */
  readParts?: AgentRetrieval['readParts'] | undefined;
  /** The parts an excerpt's text was already read from, by chunk id. */
  read?: ReadonlyMap<string, PlacedParts> | undefined;
  signal: AbortSignal;
  /** The longest the answer waits for its boxes. */
  timeoutMs?: number;
}

const atOnce = 5;

/**
 * The records with where each excerpt is on its PDF's pages (ADR 0095). A box is a help, never a
 * condition: a read that fails or is slow leaves the excerpt without, and the answer goes on.
 */
export const placeExcerpts = async <R extends Placeable>(
  records: readonly R[],
  { readParts, read, signal, timeoutMs = 3000 }: PlaceOptions,
): Promise<R[]> => {
  const placed = new Map<R, ExcerptRegion[]>();
  const queue = records.filter(
    (r) => r.regions === undefined && r.page !== undefined && r.fileUrl !== undefined && r.text,
  );
  let late = false;
  const work = async () => {
    for (let r = queue.shift(); r && !late && !signal.aborted; r = queue.shift()) {
      try {
        const parts =
          read?.get(r.chunkId) ??
          (await readParts?.(r.chunkId, 'neighbours', 0, maxAroundChars, signal));
        if (parts && !late) placed.set(r, excerptRegions(r.text ?? '', parts, r));
      } catch {
        // This excerpt shows as one without boxes.
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(Array.from({ length: atOnce }, work)),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  late = true;
  signal.throwIfAborted();
  return records.map((r) => {
    const regions = placed.get(r);
    return regions?.length ? { ...r, regions } : r;
  });
};
