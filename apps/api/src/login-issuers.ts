import {
  createMockAnsattporten,
  createSigningKey,
  issuerSigningAlgorithms,
  ISSUER_SIGNING_SETTINGS,
  OWN_SIGNING_ALGORITHM,
  remoteJwks,
  type IdentityTestDataInput,
  type MemberNameList,
  type TrustedEntra,
  type TrustedIssuer,
} from '@genai/identity';
import { createLocalJWKSet } from 'jose';
import { isDevMode } from './boot-guard.js';
import { employeeClientIds } from './lockdown.js';

type Env = Record<string, string | undefined>;
type RegisteredClients = NonNullable<
  Extract<TrustedIssuer, { kind: 'ansattporten' }>['registeredClients']
>;

export interface LoginIssuerOptions {
  env: Env;
  port: number;
  audience: string;
  testData: IdentityTestDataInput;
  registeredClients: RegisteredClients;
  platformLoginClients?: readonly string[];
  platformLoginKey?: Uint8Array;
  platformAppSession?: () => boolean;
  trustedEntra?: TrustedEntra;
  memberNames?: MemberNameList;
  entraOnly?: boolean;
  fetch?: typeof fetch;
  onKeysNotFetched?: (fields: {
    issuer: string;
    uri: string;
    status?: number;
    error?: string;
  }) => void;
}

const watchedFetch =
  (
    fields: { issuer: string; uri: string },
    fetchFn: typeof fetch,
    report: LoginIssuerOptions['onKeysNotFetched'],
  ): typeof fetch =>
  async (input, init) => {
    try {
      const response = await fetchFn(input, init);
      if (!response.ok) report?.({ ...fields, status: response.status });
      return response;
    } catch (error) {
      report?.({ ...fields, error: String(error) });
      throw error;
    }
  };

export const loginIssuers = async ({
  env,
  port,
  audience,
  testData,
  registeredClients,
  platformLoginClients = [],
  platformLoginKey,
  platformAppSession,
  trustedEntra,
  memberNames,
  entraOnly = false,
  fetch: fetchFn = fetch,
  onKeysNotFetched,
}: LoginIssuerOptions) => {
  const keysOf = (issuer: string, uri: string) =>
    remoteJwks(uri, watchedFetch({ issuer, uri }, fetchFn, onKeysNotFetched));
  const trusted: TrustedIssuer[] = [];
  const ansattportenAlgorithms = issuerSigningAlgorithms(env, ISSUER_SIGNING_SETTINGS.ansattporten);
  if (env.ANSATTPORTEN_ISSUER) {
    trusted.push({
      kind: 'ansattporten',
      issuer: env.ANSATTPORTEN_ISSUER,
      audience,
      keys: keysOf(
        env.ANSATTPORTEN_ISSUER,
        env.ANSATTPORTEN_JWKS_URI ?? `${env.ANSATTPORTEN_ISSUER}/jwks.json`,
      ),
      algorithms: ansattportenAlgorithms,
      trustedClients: employeeClientIds(env),
      registeredClients,
      platformLoginClients,
      ...(platformLoginKey ? { platformLoginKey } : {}),
      ...(platformAppSession ? { platformAppSession } : {}),
      ...(trustedEntra ? { trustedEntra } : {}),
      ...(memberNames ? { memberNames } : {}),
      ...(entraOnly ? { entraOnly } : {}),
    });
  }
  if (env.MASKINPORTEN_ISSUER && env.MASKINPORTEN_JWKS_URI) {
    trusted.push({
      kind: 'maskinporten',
      issuer: env.MASKINPORTEN_ISSUER,
      audience,
      keys: keysOf(env.MASKINPORTEN_ISSUER, env.MASKINPORTEN_JWKS_URI),
      algorithms: issuerSigningAlgorithms(env, ISSUER_SIGNING_SETTINGS.maskinporten),
      ...(env.MASKINPORTEN_REQUIRED_SCOPE
        ? { requiredScopes: env.MASKINPORTEN_REQUIRED_SCOPE.split(/[ ,]+/).filter(Boolean) }
        : {}),
    });
  }
  if (trusted.length > 0 || !isDevMode(env)) return { trusted };
  const key = await createSigningKey(
    undefined,
    ansattportenAlgorithms.includes(OWN_SIGNING_ALGORITHM)
      ? OWN_SIGNING_ALGORITHM
      : ansattportenAlgorithms[0],
  );
  const issuer = `http://localhost:${port}/mock/ansattporten`;
  const mock = createMockAnsattporten({ issuer, key, testData });
  trusted.push({
    kind: 'ansattporten',
    issuer,
    audience,
    keys: createLocalJWKSet({ keys: [key.publicJwk] }),
    algorithms: ansattportenAlgorithms,
    registeredClients,
    platformLoginClients,
    ...(platformLoginKey ? { platformLoginKey } : {}),
    ...(platformAppSession ? { platformAppSession } : {}),
    ...(trustedEntra ? { trustedEntra } : {}),
    ...(entraOnly ? { entraOnly } : {}),
  });
  return { trusted, mock, mockIssuer: issuer };
};
