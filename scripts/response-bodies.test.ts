import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

const sources = () =>
  ['apps', 'packages'].flatMap((top) =>
    readdirSync(join(root, top)).flatMap((name) => {
      const src = join(top, name, 'src');
      try {
        return readdirSync(join(root, src), { recursive: true, encoding: 'utf8' })
          .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
          .map((file) => join(src, file));
      } catch {
        return [];
      }
    }),
  );

const sendsAWholeBuffer = (text: string) =>
  /c\.body\([^,]*\.buffer\b/.test(text) || /\.slice\(\)\.buffer\b/.test(text);

describe('response bodies', () => {
  it('flags a body taken from the whole ArrayBuffer behind a view', () => {
    expect(sendsAWholeBuffer('return c.body(bytes.slice().buffer, 200);')).toBe(true);
    expect(sendsAWholeBuffer('return c.body(found.body.buffer, 200);')).toBe(true);
    expect(sendsAWholeBuffer('return c.body(new Uint8Array(bytes), 200);')).toBe(false);
  });

  it('no route sends the ArrayBuffer behind a view, only the bytes of the view itself', () => {
    const offending = sources().filter((file) =>
      sendsAWholeBuffer(readFileSync(join(root, file), 'utf8')),
    );
    expect(offending).toEqual([]);
  });
});
