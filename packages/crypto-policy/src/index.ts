export interface AeadSuite {
  cipher: 'aes-256-gcm';
  keyBytes: number;
  ivBytes: number;
  tagBytes: number;
}

export type ContentBinding = 'constant' | 'tenant-and-scope';

export interface ContentFormat extends AeadSuite {
  binding: ContentBinding;
}

export interface ContentPolicy {
  formats: Readonly<Record<number, ContentFormat>>;
  untagged: number;
  write: number;
}

const aes256Gcm: AeadSuite = { cipher: 'aes-256-gcm', keyBytes: 32, ivBytes: 12, tagBytes: 16 };

export const contentFormats: Readonly<Record<number, ContentFormat>> = {
  1: { ...aes256Gcm, binding: 'constant' },
  2: { ...aes256Gcm, binding: 'tenant-and-scope' },
};

export const contentPolicy: ContentPolicy = { formats: contentFormats, untagged: 1, write: 2 };

export const withContentFormat = (
  policy: ContentPolicy,
  format: number,
  suite: ContentFormat,
  options: { write?: boolean } = {},
): ContentPolicy => {
  if (!Number.isInteger(format) || format < 1 || format > 0xff)
    throw new Error('a content format is a whole number from 1 to 255');
  if (policy.formats[format]) throw new Error(`content format ${format} is already in use`);
  return {
    ...policy,
    formats: { ...policy.formats, [format]: suite },
    write: options.write ? format : policy.write,
  };
};

export const sessionSeal: AeadSuite = aes256Gcm;

export type HashPurpose = 'content' | 'secretDigest' | 'comparison';

export const hashes: Readonly<Record<HashPurpose, 'sha256'>> = {
  content: 'sha256',
  secretDigest: 'sha256',
  comparison: 'sha256',
};

export type HmacPurpose =
  | 'webhookSignature'
  | 'pseudonym'
  | 'proxyPerson'
  | 'personKey'
  | 'platformLoginSubject'
  | 'guestPersonKey';

export const hmacs: Readonly<Record<HmacPurpose, 'sha256'>> = {
  webhookSignature: 'sha256',
  pseudonym: 'sha256',
  proxyPerson: 'sha256',
  personKey: 'sha256',
  platformLoginSubject: 'sha256',
  guestPersonKey: 'sha256',
};

export type KdfPurpose = 'platformLoginSubject';

export const kdfs: Readonly<Record<KdfPurpose, { kind: 'hkdf'; hash: 'sha256' }>> = {
  platformLoginSubject: { kind: 'hkdf', hash: 'sha256' },
};

export type WebDigestPurpose = 'content';

export const webDigests: Readonly<Record<WebDigestPurpose, 'SHA-256'>> = {
  content: 'SHA-256',
};

export type TokenIssuer = 'entra' | 'ansattporten' | 'maskinporten' | 'binder';
export type TokenSigner = 'mockIssuer' | 'maskinportenClient';

export interface TokenAlgorithms {
  verify: Readonly<Record<TokenIssuer, readonly string[]>>;
  sign: Readonly<Record<TokenSigner, string>>;
}

export const mlDsaAlgorithms = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'] as const;

export const jwsAlgorithms = [
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'Ed25519',
  'EdDSA',
  ...mlDsaAlgorithms,
] as const;

export const defaultVerifyAlgorithms: readonly (typeof jwsAlgorithms)[number][] = [
  'RS256',
  'ML-DSA-65',
  'ML-DSA-87',
];

export const ownSigningAlgorithm: (typeof jwsAlgorithms)[number] = 'ML-DSA-87';

export type TokenAlgorithmSlot = TokenAlgorithms | undefined;

export const tokenAlgorithms: TokenAlgorithmSlot = undefined;

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

export const webDigest = (purpose: WebDigestPurpose, bytes: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.digest(webDigests[purpose], bytes);

export const webDigestHex = async (purpose: WebDigestPurpose, bytes: Uint8Array<ArrayBuffer>) =>
  hex(await webDigest(purpose, bytes));
