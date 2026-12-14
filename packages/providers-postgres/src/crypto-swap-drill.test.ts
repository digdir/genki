import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { contentPolicy, withContentFormat, type AeadSuite } from '@genai/crypto-policy';
import { LocalKeyWrapper, open, sealTagged } from './crypto.js';

const drillFormat = 0x7f;
const drill = withContentFormat(
  contentPolicy,
  drillFormat,
  {
    cipher: 'chacha20-poly1305' as string as AeadSuite['cipher'],
    keyBytes: 32,
    ivBytes: 12,
    tagBytes: 16,
    binding: 'tenant-and-scope',
  },
  { write: true },
);
const ctx = { tenant: '991825827', scope: 'thread-1' };
const first = randomBytes(32);
const second = randomBytes(32);

describe('yearly crypto swap drill', () => {
  it('a new content format set only in the crypto policy wraps, seals and opens with no caller change', async () => {
    const swapped = new LocalKeyWrapper(
      [
        { version: 1, key: first },
        { version: 2, key: second },
      ],
      2,
      drill,
    );
    const key = randomBytes(32);
    const wrapped = await swapped.wrap(key, ctx);
    expect(wrapped.subarray(0, 5)).toEqual(Buffer.from([0x47, 0x4b, drillFormat, 0, 2]));
    expect(swapped.versionOf(wrapped)).toBe(2);
    expect(swapped.wrappedForm.prefix).toEqual(Buffer.from([0x47, 0x4b, drillFormat, 0, 2]));
    expect(await swapped.unwrap(wrapped, ctx)).toEqual(key);
    await expect(swapped.unwrap(wrapped, { ...ctx, tenant: 'other' })).rejects.toThrow(
      'unable to authenticate',
    );

    const sealed = sealTagged(key, 2, Buffer.from('hemmelig'), 'row', drill, drillFormat);
    expect(open(key, sealed, 'row', drill).toString()).toBe('hemmelig');
  });

  it('keeps opening what the current policy wrote after the swap', async () => {
    const today = new LocalKeyWrapper([
      { version: 1, key: first },
      { version: 2, key: second },
    ]);
    const swapped = new LocalKeyWrapper(
      [
        { version: 1, key: first },
        { version: 2, key: second },
      ],
      2,
      drill,
    );
    const key = randomBytes(32);
    expect(await swapped.unwrap(await today.wrap(key, ctx), ctx)).toEqual(key);
    expect(await swapped.unwrap(await new LocalKeyWrapper(first).wrap(key, ctx), ctx)).toEqual(key);
  });

  it('refuses the drill format under the current policy, so a swap ships readers first', async () => {
    const swapped = new LocalKeyWrapper([{ version: 2, key: second }], 2, drill);
    const today = new LocalKeyWrapper([{ version: 2, key: second }]);
    await expect(today.unwrap(await swapped.wrap(randomBytes(32), ctx), ctx)).rejects.toThrow(
      'not a wrapped content key',
    );
  });
});
