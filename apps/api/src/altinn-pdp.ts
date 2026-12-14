import {
  altinnActionLookup,
  cachedActionLookup,
  cachedAltinnAuthorization,
  createMockAltinnPdp,
  httpAltinnAuthorization,
  altinnTokens,
  isPrivateSigningJwk,
  maskinportenTokens,
  withAltinnActions,
  type AltinnAuthorization,
  type IdentityTestDataInput,
  type VerifiedIdentity,
} from '@genai/identity';
import { rightsFromEntraGroups } from '@genai/composition';
import type { JWK } from 'jose';
import { isDevMode } from './boot-guard.js';

export type AltinnPdpChoice =
  | { kind: 'none'; authorization: AltinnAuthorization }
  | {
      kind: 'mock';
      authorization: AltinnAuthorization;
      app: ReturnType<typeof createMockAltinnPdp>['app'];
    }
  | {
      kind: 'altinn';
      authorization: AltinnAuthorization;
      baseURL: string;
      warm: () => Promise<unknown>;
    };

export const altinnPdpSettings = [
  'ALTINN_PDP_URL',
  'ALTINN_SUBSCRIPTION_KEY',
  'ALTINN_PDP_MASKINPORTEN_CLIENT_ID',
  'ALTINN_PDP_MASKINPORTEN_KEY',
  'MASKINPORTEN_ISSUER',
] as const;

const privateKeyOf = (raw: string): JWK => {
  let key: JWK | undefined;
  try {
    key = JSON.parse(raw) as JWK;
  } catch {
    key = undefined;
  }
  if (!key || !isPrivateSigningJwk(key as Record<string, unknown>))
    throw new Error('ALTINN_PDP_MASKINPORTEN_KEY must be a private JWK in JSON');
  return key;
};

const noAltinn: AltinnAuthorization = { decide: async () => 'NotApplicable' };

export const mockRightsWanted = (env: Record<string, string | undefined>) =>
  isDevMode(env) && env.GENAI_MOCK_RIGHTS === 'true';

export const altinnPdpFrom = (
  env: Record<string, string | undefined>,
  testData: IdentityTestDataInput,
  fetchFn: typeof fetch = fetch,
): AltinnPdpChoice => {
  if (!env.ALTINN_PDP_URL && rightsFromEntraGroups(env) && !mockRightsWanted(env))
    return { kind: 'none', authorization: noAltinn };
  if (!env.ALTINN_PDP_URL || mockRightsWanted(env)) {
    if (!isDevMode(env))
      throw new Error(
        'ALTINN_PDP_URL is not set; the mock Altinn rights run only with GENAI_DEV_MODE=true',
      );
    const mock = createMockAltinnPdp(testData);
    return { kind: 'mock', authorization: mock.authorization, app: mock.app };
  }
  const missing = altinnPdpSettings.filter((name) => !env[name]);
  if (missing.length > 0)
    throw new Error(`ALTINN_PDP_URL is set, but these are missing: ${missing.join(', ')}`);
  const baseURL = env.ALTINN_PDP_URL.replace(/\/+$/, '');
  if (!baseURL.startsWith('https://')) throw new Error('ALTINN_PDP_URL must use HTTPS');
  const tokens = maskinportenTokens({
    issuer: env.MASKINPORTEN_ISSUER as string,
    ...(env.MASKINPORTEN_TOKEN_URL ? { tokenEndpoint: env.MASKINPORTEN_TOKEN_URL } : {}),
    clientId: env.ALTINN_PDP_MASKINPORTEN_CLIENT_ID as string,
    scope: env.ALTINN_PDP_MASKINPORTEN_SCOPE ?? 'altinn:authorization/authorize',
    privateKey: privateKeyOf(env.ALTINN_PDP_MASKINPORTEN_KEY as string),
    fetch: fetchFn,
  });
  const exchanged = altinnTokens({ baseURL, maskinporten: tokens, fetch: fetchFn });
  const subscriptionKey = env.ALTINN_SUBSCRIPTION_KEY as string;
  return {
    kind: 'altinn',
    baseURL,
    warm: () => exchanged.token(),
    authorization: cachedAltinnAuthorization(
      httpAltinnAuthorization({
        baseURL,
        fetch: fetchFn,
        headers: async () => ({
          authorization: `Bearer ${await exchanged.token()}`,
          'ocp-apim-subscription-key': subscriptionKey,
        }),
      }),
    ),
  };
};

/** Entra ID shows on Ansattporten's login page only when `acr_values` names it. */
export const loginAcrValues = (entraOnly: boolean, entraGroups: boolean, byName = false) =>
  entraOnly && !byName ? 'entraid' : entraGroups ? 'substantial entraid' : undefined;

export const withPdpActions = <V extends { verify(token: string): Promise<VerifiedIdentity> }>(
  verifier: V,
  pdp: Pick<AltinnPdpChoice, 'authorization'>,
  resource: string,
  onError?: (error: unknown) => void,
): V =>
  withAltinnActions(verifier, {
    lookup: cachedActionLookup(altinnActionLookup(pdp.authorization)),
    resource,
    ...(onError ? { onError } : {}),
  });
