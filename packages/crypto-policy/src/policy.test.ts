import { createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  aeadOpen,
  aeadSeal,
  contentFormats,
  contentPolicy,
  deriveKey,
  hasher,
  hmacFor,
  sameSecret,
  sessionSeal,
  webDigestHex,
  withContentFormat,
} from './node.js';

describe('the crypto policy', () => {
  it('gives today the same digests, HMACs and derived keys the code made before the policy', async () => {
    const key = randomBytes(32);
    expect(hasher('content').update('x').digest('hex')).toBe(
      createHash('sha256').update('x').digest('hex'),
    );
    expect(hasher('secretDigest').update('x').digest('hex')).toBe(
      createHash('sha256').update('x').digest('hex'),
    );
    expect(hmacFor('webhookSignature', key).update('x').digest('hex')).toBe(
      createHmac('sha256', key).update('x').digest('hex'),
    );
    expect(deriveKey('platformLoginSubject', key, '', 'info', 32)).toEqual(
      new Uint8Array(hkdfSync('sha256', key, '', 'info', 32)),
    );
    expect(await webDigestHex('content', new TextEncoder().encode('x'))).toBe(
      createHash('sha256').update('x').digest('hex'),
    );
  });

  it('seals content with AES-256-GCM, a 12-byte nonce and a 16-byte tag under format 1 and 2', () => {
    for (const format of [1, 2]) expect(contentFormats[format]).toMatchObject(sessionSeal);
    expect(sessionSeal).toEqual({ cipher: 'aes-256-gcm', keyBytes: 32, ivBytes: 12, tagBytes: 16 });
    expect(contentPolicy).toMatchObject({ untagged: 1, write: 2 });
  });

  it('refuses a sealed value whose tag is cut short, or that is opened with other authenticated data', () => {
    const key = randomBytes(32);
    const sealed = aeadSeal(sessionSeal, key, '', Buffer.from('a'));
    expect(aeadOpen(sessionSeal, key, sealed, Buffer.from('a'))).toEqual(Buffer.alloc(0));
    expect(() => aeadOpen(sessionSeal, key, sealed.subarray(0, 16), Buffer.from('a'))).toThrow(
      'too short',
    );
    expect(() => aeadOpen(sessionSeal, key, sealed, Buffer.from('b'))).toThrow(
      'unable to authenticate',
    );
  });

  it('refuses a key of the wrong length for the suite', () => {
    expect(() => aeadSeal(sessionSeal, randomBytes(16), 'x', Buffer.alloc(0))).toThrow('32 bytes');
  });

  it('never lets a new content format reuse a format byte that is already in use', () => {
    const suite = { ...sessionSeal, binding: 'constant' as const };
    expect(() => withContentFormat(contentPolicy, 2, suite)).toThrow('already in use');
    expect(() => withContentFormat(contentPolicy, 256, suite)).toThrow('1 to 255');
    expect(withContentFormat(contentPolicy, 3, suite).write).toBe(2);
    expect(withContentFormat(contentPolicy, 3, suite, { write: true }).write).toBe(3);
  });

  it('compares secrets in constant time whatever their lengths', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abcd')).toBe(false);
  });
});
