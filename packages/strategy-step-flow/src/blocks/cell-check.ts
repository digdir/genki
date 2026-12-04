import { z } from 'zod';
import type { Block } from '../blocks.js';

export const cellCheckBlock: Block<Record<string, unknown>, Record<string, never>> = {
  name: 'cell-check',
  version: '1',
  description:
    'Check each table cell against its own excerpts and empty the unsupported ones (not built yet)',
  input: z.looseObject({}),
  params: z.strictObject({}),
  output: z.looseObject({}),
  run: async function* () {
    yield* [];
    throw new Error('cell-check@1 is not built yet');
  },
};
