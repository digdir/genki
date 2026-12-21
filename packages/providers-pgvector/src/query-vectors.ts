/** Embeds each distinct query of one search batch once (a plan's searches may span batches). */
export const embedEachOnce = async (
  queries: string[],
  embed: (texts: string[]) => Promise<number[][]>,
): Promise<number[][]> => {
  const distinct = [...new Set(queries)];
  const vectors = await embed(distinct);
  if (vectors.length !== distinct.length)
    throw new Error(`the embedder did not return ${distinct.length} vectors`);
  const of = new Map(distinct.map((q, i) => [q, vectors[i] as number[]]));
  return queries.map((q) => of.get(q) as number[]);
};
