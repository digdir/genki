import { expect, it } from 'vitest';

it('keeps the mock feedback group and proposal out of real code', async () => {
  const fs = (await import(/* @vite-ignore */ `node:${'fs'}`)) as {
    readFileSync: (path: URL, encoding: 'utf8') => string;
    readdirSync: (path: URL, options: { recursive: true }) => string[];
  };
  const src = new URL('../../', import.meta.url);
  const files = fs
    .readdirSync(src, { recursive: true })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => /\.tsx?$/.test(file) && !file.includes('.test.'))
    .filter((file) => !file.startsWith('data/') && !file.startsWith('mock/'));
  const leftovers = files.filter((file) =>
    /Bruker gamle tall|'F-12'/.test(fs.readFileSync(new URL(file, src), 'utf8')),
  );

  expect(files.length).toBeGreaterThan(100);
  expect(leftovers).toEqual([]);
});
