import { describe, expect, it } from 'vitest';
import { leftOutList, maxLeftOut, maxLeftOutId } from './left-out.js';

describe('a left-out list', () => {
  it(`takes at most ${maxLeftOut} different ids, counting an id given twice once`, () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `d${i}`);

    expect(leftOutList(ids(maxLeftOut))).toMatchObject({ ok: true });
    expect(leftOutList(ids(maxLeftOut + 1))).toEqual({ ok: false });
    const repeated = leftOutList([...ids(maxLeftOut), ' d0', 'd1']);
    expect(repeated.ok && repeated.ids.length).toBe(maxLeftOut);
  });

  it(`refuses a blank id, one of whitespace only, one longer than ${maxLeftOutId} characters and one that is not text`, () => {
    for (const bad of [[''], ['  '], ['a', '\t\n'], ['x'.repeat(maxLeftOutId + 1)], [7], 'a'])
      expect(leftOutList(bad), JSON.stringify(bad)).toEqual({ ok: false });
  });

  it('trims each id and keeps it once, in the order first given', () => {
    expect(leftOutList([' b', 'a ', 'b', ` ${'x'.repeat(maxLeftOutId)} `])).toEqual({
      ok: true,
      ids: ['b', 'a', 'x'.repeat(maxLeftOutId)],
    });
  });

  it('takes an empty list as leaving nothing out', () => {
    expect(leftOutList([])).toEqual({ ok: true, ids: [] });
  });
});
