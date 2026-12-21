import { describe, expect, it } from 'vitest';
import { embedEachOnce } from './query-vectors.js';

describe('query vectors for a search batch', () => {
  it('a search batch embeds each query once, however many of its searches ask for it', async () => {
    const sent: string[][] = [];
    const embed = async (texts: string[]) => {
      sent.push(texts);
      return texts.map((t) => [t.length]);
    };

    const vectors = await embedEachOnce(['skatt', 'barnehage', 'skatt'], embed);

    expect(sent).toEqual([['skatt', 'barnehage']]);
    expect(vectors).toEqual([[5], [9], [5]]);
  });

  it('an embedder that answers with too few vectors fails the batch', async () => {
    await expect(embedEachOnce(['a', 'b'], async () => [[1]])).rejects.toThrow(
      'the embedder did not return 2 vectors',
    );
  });
});
