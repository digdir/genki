export const ML_DSA_ALGORITHMS = ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'] as const;

export const SIGNING_ALGORITHMS = [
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
  ...ML_DSA_ALGORITHMS,
] as const;

export type SigningAlgorithm = (typeof SIGNING_ALGORITHMS)[number];

export const DEFAULT_SIGNING_ALGORITHMS: readonly SigningAlgorithm[] = [
  'RS256',
  'ML-DSA-65',
  'ML-DSA-87',
];

export const OWN_SIGNING_ALGORITHM: SigningAlgorithm = 'ML-DSA-87';

export const ISSUER_SIGNING_SETTINGS = {
  ansattporten: 'ANSATTPORTEN',
  maskinporten: 'MASKINPORTEN',
  hostnameBinder: 'GENAI_HOSTNAME_BINDER',
  demoRecorder: 'GENAI_DEMO_RECORDER',
} as const;

export const isMlDsa = (alg: string) => (ML_DSA_ALGORITHMS as readonly string[]).includes(alg);

export const isSigningAlgorithm = (value: unknown): value is SigningAlgorithm =>
  typeof value === 'string' && (SIGNING_ALGORITHMS as readonly string[]).includes(value);

export const signingAlgorithmsFrom = (
  raw: string | undefined,
  setting: string,
): readonly SigningAlgorithm[] => {
  if (raw === undefined || raw.trim() === '') return DEFAULT_SIGNING_ALGORITHMS;
  const listed = [...new Set(raw.split(/[\s,]+/).filter(Boolean))];
  const refused = listed.filter((alg) => !isSigningAlgorithm(alg));
  if (refused.length > 0)
    throw new Error(
      `${setting} lists ${refused.join(', ')}: only asymmetric JWS algorithms (${SIGNING_ALGORITHMS.join(', ')}) are allowed`,
    );
  return listed as SigningAlgorithm[];
};

export const issuerSigningAlgorithms = (
  env: Record<string, string | undefined>,
  prefix: string,
): readonly SigningAlgorithm[] => {
  const listed = signingAlgorithmsFrom(
    env[`${prefix}_SIGNING_ALGORITHMS`],
    `${prefix}_SIGNING_ALGORITHMS`,
  );
  const retire = env[`${prefix}_RETIRE_CLASSICAL_SIGNATURES`]?.trim() ?? '';
  if (retire !== '' && retire !== 'true' && retire !== 'false')
    throw new Error(`${prefix}_RETIRE_CLASSICAL_SIGNATURES must be true or false`);
  if (retire !== 'true') return listed;
  const kept = listed.filter(isMlDsa);
  if (kept.length === 0)
    throw new Error(
      `${prefix}_RETIRE_CLASSICAL_SIGNATURES is true but ${prefix}_SIGNING_ALGORITHMS lists no ML-DSA algorithm`,
    );
  return kept;
};

export const acceptedAlgorithms = (
  allowed: readonly string[] | undefined,
  advertised?: unknown,
): SigningAlgorithm[] => {
  const own = (allowed ?? DEFAULT_SIGNING_ALGORITHMS).filter(isSigningAlgorithm);
  if (!Array.isArray(advertised)) return own;
  return own.filter((alg) => advertised.includes(alg));
};

export const isPrivateSigningJwk = (key: Record<string, unknown> | null): boolean => {
  if (!key || typeof key.kty !== 'string') return false;
  if (key.kty === 'AKP')
    return typeof key.priv === 'string' && typeof key.alg === 'string' && isMlDsa(key.alg);
  return typeof key.d === 'string';
};
