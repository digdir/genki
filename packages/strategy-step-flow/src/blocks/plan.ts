import { z } from 'zod';
import type { Block } from '../blocks.js';

export const planBlock: Block<Record<string, unknown>, Record<string, never>> = {
  name: 'plan',
  version: '1',
  description: 'Propose a research plan the user can edit before the run starts (not built yet)',
  input: z.looseObject({}),
  params: z.strictObject({}),
  output: z.looseObject({ plan: z.looseObject({}) }),
  part: 'plan',
  run: async function* () {
    yield* [];
    throw new Error('plan@1 is not built yet');
  },
};
