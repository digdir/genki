/** The most documents one question may leave out of its filter's selection. */
export const maxLeftOut = 500;

/** The longest document id a question may leave out, as `genai_keep` takes them. */
export const maxLeftOutId = 200;

export type LeftOutList = { ok: true; ids: string[] } | { ok: false };

/** Reads a left-out list as every path takes it: ids of 1 to 200 characters once trimmed, at most 500 different. */
export const leftOutList = (value: unknown): LeftOutList => {
  if (!Array.isArray(value)) return { ok: false };
  const ids = new Set<string>();
  for (const id of value) {
    if (typeof id !== 'string') return { ok: false };
    const trimmed = id.trim();
    if (trimmed === '' || trimmed.length > maxLeftOutId) return { ok: false };
    ids.add(trimmed);
    if (ids.size > maxLeftOut) return { ok: false };
  }
  return { ok: true, ids: [...ids] };
};
