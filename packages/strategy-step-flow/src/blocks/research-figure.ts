import { z } from 'zod';
import type { Block } from '../blocks.js';

export const researchFigureBlock: Block<Record<string, unknown>, Record<string, never>> = {
  name: 'research-figure',
  version: '1',
  description:
    'Turn an extracted table into a figure that shows the source of each cell (not built yet)',
  input: z.looseObject({}),
  params: z.strictObject({}),
  output: z.looseObject({ figure: z.looseObject({}) }),
  part: 'figure',
  run: async function* () {
    yield* [];
    throw new Error('research-figure@1 is not built yet');
  },
};
