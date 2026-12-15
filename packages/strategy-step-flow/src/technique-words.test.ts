import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const folder = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'apps',
  'api',
  'config',
  'local',
  'techniques',
);

describe('the seeded techniques', () => {
  it('have no «Arbeidsmåte» heading: «teknikk» is the only word for how a service works', () => {
    const saying = readdirSync(folder)
      .filter((name) => name.endsWith('.yaml'))
      .filter((name) => /^\s*#+\s*arbeidsmåte\b/im.test(readFileSync(join(folder, name), 'utf8')));

    expect(saying).toEqual([]);
  });
});
