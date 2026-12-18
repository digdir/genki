import { createHmac } from 'node:crypto';
import type { Assurance, Principal } from '@genai/contracts';
import {
  createLocalJWKSet,
  decodeJwt,
  errors,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import {
  fromOrgNo,
  INTERNAL_GRANT_PREFIX,
  serviceEntraScope,
  memberEntraScope,
  trustedEntraScope,
  type AltinnResourceDetail,
  type OrgNo,
  type SystemUserDetail,
} from './claims.js';
import { PLATFORM_RIGHTS } from './platform-rights.js';
import { acceptedAlgorithms, type SigningAlgorithm } from './signing-algorithms.js';

export type AuthenticationErrorCode =
  | 'unknown_issuer'
  | 'invalid_token'
  | 'insufficient_assurance'
  | 'missing_scope'
  | 'missing_role'
  | 'not_authorized_for_org'
  | 'entra_not_trusted';

/** `use-entra`: the person may get in by logging in with their Microsoft (Entra ID) account instead. */
export type AuthenticationHint = 'use-entra';

export class AuthenticationError extends Error {
  constructor(
    readonly code: AuthenticationErrorCode,
    message: string,
    readonly hint?: AuthenticationHint,
  ) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export interface GuestLogin {
  issuer: string;
  /** A keyed hash of the login's stable person id, never the id itself. */
  personKey: string;
  name?: string;
  assurance: Assurance;
  /** A BankID or MinID login at substantial or high, which anyone-with-id lets in. */
  nationalId: boolean;
}

export interface GuestEntry {
  name?: string;
}

export interface GuestAccess {
  mode: 'invited' | 'anyone-with-id';
  /** The guest this login is bound to, or binds now through an invite; undefined when none. */
  find(login: GuestLogin): Promise<GuestEntry | undefined>;
}

export interface RegisteredClient {
  clientId: string;
  audience: string;
  tenant: string;
  service: string;
  client: string;
  hosted?: boolean;
  /** Resolved for a login through genki's platform login client, not the Client's own id. */
  platformLogin?: boolean;
  guests?: GuestAccess;
}

export interface ClientRegistry {
  byClientId(clientId: string): Promise<RegisteredClient | undefined>;
}

export interface TrustedEntra {
  groups: readonly string[];
  userGroups?: readonly string[];
  serviceGroups?: readonly string[];
  clientIds: readonly string[];
  serviceClientIds?: readonly string[];
  emailDomain?: string;
  tenant: string;
  resource: string;
}

export interface NamedLogin {
  issuer: string;
  subject: string;
  name: string;
  method: string;
  issuedAt?: number;
}

/** Member rights for a login without groups whose full name operators keep on genki's list (ADR 0033). */
export interface MemberNameList {
  /** The name from the session's verified ID token, set only by genki's BFF and never from a request. */
  sessionName?: () => string | undefined;
  /** True when the name is on the list and bound to this login; throws when the list or the audit log fails. */
  admits(login: NamedLogin): Promise<boolean>;
  /** Told the error, never the token or the name. */
  onFailure?(error: unknown): void;
}

export type TrustedIssuer =
  | {
      kind: 'ansattporten';
      issuer: string;
      audience: string;
      keys: JWTVerifyGetKey;
      algorithms?: readonly SigningAlgorithm[];
      minAssurance?: 'substantial' | 'high';
      acceptEntraId?: boolean;
      trustedEntra?: TrustedEntra;
      memberNames?: MemberNameList;
      /** Rights come only from `trustedEntra`: every other person login is refused. */
      entraOnly?: boolean;
      trustedClients?: readonly string[];
      registeredClients?: ClientRegistry;
      platformLoginClients?: readonly string[];
      platformLoginKey?: Uint8Array;
      /** True only while genki's BFF presents a platform app's session; never set from a request. */
      platformAppSession?: () => boolean;
    }
  | {
      kind: 'maskinporten';
      issuer: string;
      audience: string;
      keys: JWTVerifyGetKey;
      algorithms?: readonly SigningAlgorithm[];
      requiredScopes?: string[];
    }
  | {
      kind: 'entra';
      issuer: string;
      tenantId: string;
      audience: string;
      keys: JWTVerifyGetKey;
      algorithms?: readonly SigningAlgorithm[];
      roles: Record<string, string>;
      allowApplications?: boolean;
    };

export interface VerifiedIdentity {
  principal: Principal;
  personId?: string;
  partiesWithoutActions?: { org: string; resource: string }[];
}

export interface TokenVerifierOptions {
  issuers: TrustedIssuer[];
  clockToleranceSeconds?: number;
  now?: () => Date;
}

export const remoteJwks = (
  uri: string,
  fetchFn: typeof fetch = fetch,
  refetchCooldownMs = 30_000,
): JWTVerifyGetKey => {
  let keys: ReturnType<typeof createLocalJWKSet> | undefined;
  let fetchedAt = 0;
  const load = async () => {
    const response = await fetchFn(uri);
    if (!response.ok) throw new Error(`JWKS ${uri} answered ${response.status}`);
    keys = createLocalJWKSet((await response.json()) as JSONWebKeySet);
    fetchedAt = Date.now();
    return keys;
  };
  return async (header, token) => {
    const current = keys ?? (await load());
    try {
      return await current(header, token);
    } catch (error) {
      if (error instanceof errors.JWKSNoMatchingKey && Date.now() - fetchedAt > refetchCooldownMs)
        return (await load())(header, token);
      throw error;
    }
  };
};

const assuranceOf = (acr: unknown): Assurance | undefined => {
  if (acr === 'high' || acr === 'idporten-loa-high') return 'high';
  if (acr === 'substantial' || acr === 'idporten-loa-substantial') return 'substantial';
  if (acr === 'entraid') return 'entraid';
  return undefined;
};

const expiresAt = (payload: JWTPayload) =>
  payload.exp === undefined ? {} : { expiresAt: new Date(payload.exp * 1000).toISOString() };

const claim = (...values: unknown[]) =>
  values
    .find((v): v is string => typeof v === 'string' && v.trim() !== '')
    ?.trim()
    .slice(0, 120);

const named = (name: string | undefined) => (name ? { name } : {});

const notEmail = (name: string | undefined) => (name && !name.includes('@') ? name : undefined);

const personNameOf = (payload: JWTPayload) =>
  notEmail(claim(payload.name)) ??
  notEmail(
    claim([claim(payload.given_name), claim(payload.family_name)].filter(Boolean).join(' ')),
  );

const emailOf = (value: unknown) => {
  const email = claim(value)?.toLowerCase();
  return email && /^[^\s@]+@[^\s@]+$/.test(email) ? { email } : {};
};

const orgNamesOf = (parties: { org: string; name: string | undefined }[]) => {
  const names = Object.fromEntries(
    parties.flatMap(({ org, name }) => (name ? [[org, name] as const] : [])),
  );
  return Object.keys(names).length > 0 ? { orgNames: names } : {};
};

const scopeOf = {
  operator: trustedEntraScope,
  user: memberEntraScope,
  service: serviceEntraScope,
} as const;

const trustedEntraLogin = (
  issuer: string,
  trusted: TrustedEntra,
  payload: JWTPayload,
  registered: RegisteredClient | undefined,
  appSession = false,
): VerifiedIdentity => {
  const claimed = new Set(
    (Array.isArray(payload.groups) ? payload.groups : []).flatMap((g) =>
      typeof g === 'string' ? [g.toLowerCase()] : [],
    ),
  );
  const member = (groups: readonly string[]) => groups.some((g) => claimed.has(g.toLowerCase()));
  const operatorLogin = member(trusted.groups);
  const userLogin = !operatorLogin && member(trusted.userGroups ?? []);
  const serviceLogin = !operatorLogin && member(trusted.serviceGroups ?? []);
  const clientId = typeof payload.client_id === 'string' ? payload.client_id : undefined;
  const platformClient =
    appSession || (clientId !== undefined && trusted.clientIds.includes(clientId));
  const serviceClient =
    registered !== undefined &&
    clientId !== undefined &&
    ((!registered.platformLogin && (trusted.serviceClientIds ?? []).includes(clientId)) ||
      (registered.hosted === true && registered.tenant === trusted.tenant));
  const grantOf = (): keyof typeof scopeOf | undefined => {
    if (operatorLogin) return registered || platformClient ? 'operator' : undefined;
    if (userLogin && !registered && platformClient) return 'user';
    if (serviceLogin && serviceClient) return 'service';
    return undefined;
  };
  const grant = grantOf();
  if (!grant && (operatorLogin || userLogin || serviceLogin))
    throw new AuthenticationError('entra_not_trusted', 'the login comes from an untrusted client');
  if (!grant)
    throw new AuthenticationError('entra_not_trusted', 'the login is in no trusted Entra group');
  const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
  if (trusted.emailDomain && !email.endsWith(`@${trusted.emailDomain.toLowerCase()}`))
    throw new AuthenticationError('entra_not_trusted', 'the email is outside the trusted domain');
  const login = groupLogin(issuer, trusted, payload, grant, 'entraid');
  // A service's access list may name Entra groups (ADR 0060); only this login carries them.
  return claimed.size > 0
    ? { ...login, principal: { ...login.principal, entraGroups: [...claimed] } }
    : login;
};

const groupLogin = (
  issuer: string,
  trusted: TrustedEntra,
  payload: JWTPayload,
  grant: keyof typeof scopeOf,
  assurance: Assurance,
  name = personNameOf(payload),
): VerifiedIdentity => ({
  principal: {
    kind: 'employee',
    issuer,
    subject: payload.sub as string,
    ...named(name),
    ...emailOf(payload.email),
    assurance,
    tenant: trusted.tenant,
    authorizedFor: [
      {
        org: trusted.tenant,
        resource: trusted.resource,
        actions: grant === 'service' ? ['use-services'] : [...PLATFORM_RIGHTS],
      },
    ],
    scopes: [scopeOf[grant]],
    ...expiresAt(payload),
  },
});

const carriesAltinnRights = (payload: JWTPayload) =>
  Array.isArray(payload.authorization_details) &&
  (payload.authorization_details as AltinnResourceDetail[]).some(
    (d) => d.type === 'ansattporten:altinn:resource' && (d.authorized_parties ?? []).length > 0,
  );

const methodOf = (payload: JWTPayload, assurance: Assurance) => {
  const amr = Array.isArray(payload.amr)
    ? payload.amr.filter((m): m is string => typeof m === 'string')
    : [];
  return [assurance, ...amr].join(' ').slice(0, 120);
};

const refusedByName = (message: string) =>
  new AuthenticationError('entra_not_trusted', message, 'use-entra');

const nameListLogin = async (
  issuer: string,
  trusted: TrustedEntra,
  list: MemberNameList,
  payload: JWTPayload,
  assurance: Assurance,
): Promise<VerifiedIdentity> => {
  const name = claim(list.sessionName?.()) ?? personNameOf(payload);
  if (!name) throw refusedByName('the login carries no name to look up on the list');
  let admitted: boolean;
  try {
    admitted = await list.admits({
      issuer,
      subject: payload.sub as string,
      name,
      method: methodOf(payload, assurance),
      ...(typeof payload.iat === 'number' ? { issuedAt: payload.iat } : {}),
    });
  } catch (error) {
    list.onFailure?.(error);
    throw refusedByName('the name list could not be read or the outcome recorded');
  }
  if (!admitted) throw refusedByName('the login name is not on the list for this person');
  return groupLogin(issuer, trusted, payload, 'user', assurance, name);
};

const employee = async (
  issuer: Extract<TrustedIssuer, { kind: 'ansattporten' }>,
  payload: JWTPayload,
  registered: RegisteredClient | undefined,
): Promise<VerifiedIdentity> => {
  const assurance = assuranceOf(payload.acr);
  if (!assurance) throw new AuthenticationError('insufficient_assurance', 'unknown acr');
  const clientId = typeof payload.client_id === 'string' ? payload.client_id : undefined;
  const platformLogin = clientId !== undefined && issuer.platformLoginClients?.includes(clientId);
  const appSession =
    !registered && platformLogin === true && issuer.platformAppSession?.() === true;
  if (!registered && platformLogin && !appSession && !issuer.trustedClients?.includes(clientId))
    throw new AuthenticationError(
      'invalid_token',
      'a platform login counts only on the hostname it was made for',
    );
  if (assurance === 'entraid' && issuer.trustedEntra)
    return trustedEntraLogin(issuer.issuer, issuer.trustedEntra, payload, registered, appSession);
  if (
    assurance !== 'entraid' &&
    issuer.trustedEntra &&
    issuer.memberNames &&
    !registered &&
    appSession &&
    !carriesAltinnRights(payload)
  )
    return nameListLogin(
      issuer.issuer,
      issuer.trustedEntra,
      issuer.memberNames,
      payload,
      assurance,
    );
  if (issuer.entraOnly)
    throw new AuthenticationError(
      'entra_not_trusted',
      'only an Entra ID login in a trusted group is admitted',
    );
  if (
    !registered &&
    !appSession &&
    issuer.trustedClients &&
    !(typeof payload.client_id === 'string' && issuer.trustedClients.includes(payload.client_id))
  )
    throw new AuthenticationError('invalid_token', 'the login comes from an untrusted client');
  if (assurance === 'entraid' && !issuer.acceptEntraId)
    throw new AuthenticationError('insufficient_assurance', 'Entra ID logins are not accepted');
  if (issuer.minAssurance === 'high' && assurance !== 'high')
    throw new AuthenticationError('insufficient_assurance', 'this service requires high assurance');

  const details = Array.isArray(payload.authorization_details)
    ? (payload.authorization_details as AltinnResourceDetail[])
    : [];
  const authorizedFor = details
    .filter((d) => d.type === 'ansattporten:altinn:resource')
    .flatMap((d) =>
      (d.authorized_parties ?? []).flatMap((p) => {
        const org = fromOrgNo(p.orgno);
        return org
          ? [
              {
                org,
                resource: d.resource,
                actions: p.actions ?? [],
                listed: !p.actions,
                name: claim(p.name),
              },
            ]
          : [];
      }),
    );
  const partiesWithoutActions = authorizedFor
    .filter((a) => a.listed)
    .map(({ org, resource }) => ({ org, resource }));
  const orgs = [...new Set(authorizedFor.map((a) => a.org))];
  const pid = typeof payload.pid === 'string' ? payload.pid : undefined;

  return {
    principal: {
      kind: 'employee',
      issuer: issuer.issuer,
      subject: payload.sub as string,
      ...named(personNameOf(payload)),
      ...emailOf(payload.email),
      ...(typeof payload.client_id === 'string' ? { client: payload.client_id } : {}),
      assurance,
      authorizedFor: authorizedFor.map(({ org, resource, actions }) => ({
        org,
        resource,
        actions,
      })),
      ...(orgs.length === 1 ? { tenant: orgs[0] } : {}),
      ...orgNamesOf(authorizedFor),
      ...expiresAt(payload),
    },
    ...(pid ? { personId: pid } : {}),
    ...(partiesWithoutActions.length > 0 ? { partiesWithoutActions } : {}),
  };
};

const system = (
  issuer: Extract<TrustedIssuer, { kind: 'maskinporten' }>,
  payload: JWTPayload,
): VerifiedIdentity => {
  const scopes =
    typeof payload.scope === 'string'
      ? payload.scope.split(' ').filter((s) => s && !s.startsWith(INTERNAL_GRANT_PREFIX))
      : [];
  const missing = (issuer.requiredScopes ?? []).filter((s) => !scopes.includes(s));
  if (missing.length > 0)
    throw new AuthenticationError('missing_scope', `missing scope ${missing.join(', ')}`);
  const clientId = typeof payload.client_id === 'string' ? payload.client_id : undefined;
  const consumer = fromOrgNo(payload.consumer as OrgNo | undefined);
  if (!clientId || !consumer)
    throw new AuthenticationError('invalid_token', 'missing client_id or consumer');
  const supplier = fromOrgNo(payload.supplier as OrgNo | undefined);
  const systemUser = (
    Array.isArray(payload.authorization_details) ? payload.authorization_details : []
  ).find((d: { type?: string }) => d.type === 'urn:altinn:systemuser') as
    SystemUserDetail | undefined;

  if (systemUser) {
    const customer = fromOrgNo(systemUser.systemuser_org);
    const id = systemUser.systemuser_id[0];
    if (!customer || !id) throw new AuthenticationError('invalid_token', 'incomplete system user');
    return {
      principal: {
        kind: 'vendor-system',
        issuer: issuer.issuer,
        subject: id,
        tenant: customer,
        client: clientId,
        supplier: consumer,
        systemUser: id,
        scopes,
        ...expiresAt(payload),
      },
    };
  }

  const vendor = supplier !== undefined && supplier !== consumer;
  return {
    principal: {
      kind: vendor ? 'vendor-system' : 'agency-system',
      issuer: issuer.issuer,
      subject: clientId,
      tenant: consumer,
      client: clientId,
      scopes,
      ...(vendor ? { supplier } : {}),
      ...expiresAt(payload),
    },
  };
};

const operator = (
  issuer: Extract<TrustedIssuer, { kind: 'entra' }>,
  payload: JWTPayload,
): VerifiedIdentity => {
  if (payload.tid !== issuer.tenantId)
    throw new AuthenticationError('invalid_token', 'the token is from another Entra tenant');
  if (typeof payload.oid !== 'string')
    throw new AuthenticationError('invalid_token', 'missing oid');
  if (typeof payload.scp !== 'string' && !issuer.allowApplications)
    throw new AuthenticationError('invalid_token', 'application tokens are not accepted');
  const granted = Array.isArray(payload.roles)
    ? payload.roles.filter((r) => typeof r === 'string')
    : [];
  const roles = [
    ...new Set(
      granted.flatMap((r: string) =>
        Object.hasOwn(issuer.roles, r) ? [issuer.roles[r] as string] : [],
      ),
    ),
  ];
  if (roles.length === 0)
    throw new AuthenticationError('missing_role', 'the token carries no platform role');
  return {
    principal: {
      kind: 'operator',
      issuer: issuer.issuer,
      subject: payload.oid,
      ...named(personNameOf(payload)),
      ...emailOf(payload.email),
      assurance: 'entraid',
      roles,
      ...expiresAt(payload),
    },
  };
};

/** The subject a platform login gets on one Client, never the Ansattporten subject it shares with every Client. */
export const platformLoginSubject = (
  key: Uint8Array,
  tenant: string,
  client: string,
  subject: string,
) => createHmac('sha256', key).update(`${tenant}|${client}|${subject}`).digest('base64url');

const confineToClient = (
  identity: VerifiedIdentity,
  client: RegisteredClient,
  platformLoginKey: Uint8Array | undefined,
): VerifiedIdentity => {
  if (!identity.principal.authorizedFor?.some((a) => a.org === client.tenant))
    throw new AuthenticationError(
      'not_authorized_for_org',
      `the login does not carry rights for ${client.tenant}`,
    );
  if (client.platformLogin && !platformLoginKey)
    throw new AuthenticationError('invalid_token', 'the platform login has no subject key');
  const subject =
    client.platformLogin && platformLoginKey
      ? platformLoginSubject(
          platformLoginKey,
          client.tenant,
          client.client,
          identity.principal.subject,
        )
      : identity.principal.subject;
  return {
    ...identity,
    principal: {
      ...identity.principal,
      subject,
      tenant: client.tenant,
      client: client.clientId,
      confinedTo: { tenant: client.tenant, service: client.service, client: client.client },
    },
  };
};

/** The person key a guest is bound by: keyed, per tenant and Client, from the national id or else the subject. */
export const guestPersonKey = (
  key: Uint8Array,
  tenant: string,
  client: string,
  issuer: string,
  payload: { pid?: unknown; sub?: unknown },
) => {
  const stable =
    typeof payload.pid === 'string' && payload.pid
      ? `pid\u0000${payload.pid}`
      : `sub\u0000${issuer}\u0000${String(payload.sub)}`;
  return createHmac('sha256', key)
    .update(`guest\u0000${tenant}\u0000${client}\u0000${stable}`)
    .digest('base64url');
};

/** The organisation path refuses a login with these when the person is outside it. */
const outsideOrganisation = new Set<AuthenticationErrorCode>([
  'not_authorized_for_org',
  'entra_not_trusted',
]);

const guestLogin = async (
  issuer: Extract<TrustedIssuer, { kind: 'ansattporten' }>,
  payload: JWTPayload,
  client: RegisteredClient,
  guests: GuestAccess,
): Promise<VerifiedIdentity> => {
  const refused = (message: string) => new AuthenticationError('not_authorized_for_org', message);
  if (!client.platformLogin || !issuer.platformLoginKey)
    throw refused('a guest logs in only through the platform login');
  const assurance = assuranceOf(payload.acr);
  if (!assurance) throw new AuthenticationError('insufficient_assurance', 'unknown acr');
  if (issuer.minAssurance === 'high' && assurance !== 'high')
    throw new AuthenticationError('insufficient_assurance', 'this service requires high assurance');
  const personKey = guestPersonKey(
    issuer.platformLoginKey,
    client.tenant,
    client.client,
    issuer.issuer,
    payload,
  );
  const tokenName = personNameOf(payload);
  const nationalId =
    typeof payload.pid === 'string' &&
    payload.pid !== '' &&
    (assurance === 'substantial' || assurance === 'high');
  const entry = await guests.find({
    issuer: issuer.issuer,
    personKey,
    assurance,
    nationalId,
    ...(tokenName ? { name: tokenName } : {}),
  });
  if (!entry) throw refused(`the login is no guest of ${client.client}`);
  const name = entry.name ?? tokenName;
  return {
    principal: {
      kind: 'guest',
      issuer: issuer.issuer,
      subject: personKey,
      ...named(name),
      assurance,
      tenant: client.tenant,
      client: client.clientId,
      confinedTo: { tenant: client.tenant, service: client.service, client: client.client },
      ...expiresAt(payload),
    },
  };
};

export const createTokenVerifier = (options: TokenVerifierOptions) => ({
  verify: async (token: string): Promise<VerifiedIdentity> => {
    let unverified: JWTPayload;
    try {
      unverified = decodeJwt(token);
    } catch {
      throw new AuthenticationError('invalid_token', 'not a JWT');
    }
    const iss = unverified.iss;
    const issuer = options.issuers.find((i) => i.issuer === iss);
    if (!issuer) throw new AuthenticationError('unknown_issuer', 'the token issuer is not trusted');
    const registered =
      issuer.kind === 'ansattporten' && typeof unverified.client_id === 'string'
        ? await issuer.registeredClients?.byClientId(unverified.client_id)
        : undefined;
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, issuer.keys, {
        issuer: issuer.issuer,
        audience: registered ? [issuer.audience, registered.audience] : issuer.audience,
        algorithms: acceptedAlgorithms(issuer.algorithms),
        requiredClaims: ['exp', 'iat'],
        clockTolerance: options.clockToleranceSeconds ?? 30,
        ...(options.now ? { currentDate: options.now() } : {}),
      }));
    } catch (error) {
      throw new AuthenticationError(
        'invalid_token',
        error instanceof Error ? error.message : 'invalid token',
      );
    }
    if (issuer.kind === 'ansattporten') {
      if (typeof payload.sub !== 'string')
        throw new AuthenticationError('invalid_token', 'missing sub');
      if (!registered) return employee(issuer, payload, undefined);
      try {
        return confineToClient(
          await employee(issuer, payload, registered),
          registered,
          issuer.platformLoginKey,
        );
      } catch (error) {
        if (
          !registered.guests ||
          !(error instanceof AuthenticationError) ||
          !outsideOrganisation.has(error.code)
        )
          throw error;
        return guestLogin(issuer, payload, registered, registered.guests);
      }
    }
    if (issuer.kind === 'entra') return operator(issuer, payload);
    return system(issuer, payload);
  },
});

export const actingFor = (principal: Principal, org: string): Principal => {
  if (!principal.authorizedFor?.some((a) => a.org === org))
    throw new AuthenticationError('not_authorized_for_org', `not authorized to act for ${org}`);
  return { ...principal, tenant: org };
};
