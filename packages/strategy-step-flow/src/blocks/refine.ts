import { z } from 'zod';
import type { Block } from '../blocks.js';

export const refineBlock: Block<Record<string, unknown>, Record<string, never>> = {
  name: 'refine',
  version: '1',
  description: 'Rewrite the previous answer from the excerpts it already read (not built yet)',
  input: z.looseObject({}),
  params: z.strictObject({}),
  output: z.looseObject({ text: z.string() }),
  run: async function* () {
    yield* [];
    throw new Error('refine@1 is not built yet');
  },
};
