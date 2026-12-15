import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
  type BinaryLike,
  type CipherGCMTypes,
  type KeyObject,
} from 'node:crypto';
import {
  hashes,
  hmacs,
  kdfs,
  type AeadSuite,
  type HashPurpose,
  type HmacPurpose,
  type KdfPurpose,
} from './index.js';

export * from './index.js';

export const hasher = (purpose: HashPurpose) => createHash(hashes[purpose]);

export const hmacFor = (purpose: HmacPurpose, key: BinaryLike | KeyObject) =>
  createHmac(hmacs[purpose], key);

export const deriveKey = (
  purpose: KdfPurpose,
  secret: BinaryLike,
  salt: BinaryLike,
  info: BinaryLike,
  bytes: number,
) => new Uint8Array(hkdfSync(kdfs[purpose].hash, secret, salt, info, bytes));

export const sameSecret = (
  a: string | NodeJS.ArrayBufferView,
  b: string | NodeJS.ArrayBufferView,
) =>
  timingSafeEqual(hasher('comparison').update(a).digest(), hasher('comparison').update(b).digest());

const checkKey = (suite: AeadSuite, key: Buffer) => {
  if (key.length !== suite.keyBytes) throw new Error(`the key must be ${suite.keyBytes} bytes`);
};

export const aeadSeal = (
  suite: AeadSuite,
  key: Buffer,
  plaintext: Buffer | string,
  aad: Buffer,
): Buffer => {
  checkKey(suite, key);
  const iv = randomBytes(suite.ivBytes);
  const cipher = createCipheriv(suite.cipher as CipherGCMTypes, key, iv, {
    authTagLength: suite.tagBytes,
  });
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
};

export const aeadOpen = (suite: AeadSuite, key: Buffer, sealed: Buffer, aad: Buffer): Buffer => {
  checkKey(suite, key);
  const head = suite.ivBytes + suite.tagBytes;
  if (sealed.length < head) throw new Error('the sealed value is too short');
  const decipher = createDecipheriv(
    suite.cipher as CipherGCMTypes,
    key,
    sealed.subarray(0, suite.ivBytes),
    { authTagLength: suite.tagBytes },
  );
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(suite.ivBytes, head));
  return Buffer.concat([decipher.update(sealed.subarray(head)), decipher.final()]);
};

export const aeadOverhead = (suite: AeadSuite) => suite.ivBytes + suite.tagBytes;
