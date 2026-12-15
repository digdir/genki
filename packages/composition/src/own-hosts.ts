import { guestModes, loginModeOf, type ClientStore } from '@genai/identity';

export const guestOwnHostRefused =
  "a service an app lets guests in to may not call genki's own API";

export const letsGuestsIn = async (
  clients: Pick<ClientStore, 'list'>,
  tenant: string,
  service: string,
) =>
  (await clients.list(tenant)).some(
    (c) => c.definition.spec.service === service && guestModes.includes(loginModeOf(c.definition)),
  );

export const ownHostsFrom = (
  env: Record<string, string | undefined>,
  reservedDomains: readonly string[],
) => {
  const hosts = new Set<string>();
  const api = env.GENAI_PUBLIC_API_URL?.trim();
  if (api && URL.canParse(api)) hosts.add(new URL(api).hostname.toLowerCase());
  for (const name of [env.GENAI_DNS_ZONE, env.CONTAINER_APP_ENV_DNS_SUFFIX]) {
    const zone = name?.trim().toLowerCase();
    if (zone) hosts.add(zone);
  }
  for (const domain of reservedDomains) if (domain !== 'azurecontainerapps.io') hosts.add(domain);
  return [...hosts];
};

export const genkiDomains = ['genki.digdir.cloud', 'genki-test.digdir.cloud'];

export const ownHostsOfEnv = (env: Record<string, string | undefined>) =>
  ownHostsFrom(env, [
    ...genkiDomains,
    ...(env.GENAI_RESERVED_DOMAINS ?? '')
      .split(',')
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean),
  ]);

const isOwnHost = (host: string, own: readonly string[]) => {
  const bare = host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  return own.some((o) => bare === o || bare.endsWith(`.${o}`));
};

export const reachesOwnHost = (
  connection: {
    endpoint: string;
    allow: readonly { host: string }[];
    documentUrl?: string | undefined;
    auth?: object | undefined;
  },
  own: readonly string[],
) =>
  [
    connection.endpoint,
    connection.documentUrl,
    (connection.auth as { tokenUrl?: unknown } | undefined)?.tokenUrl,
  ]
    .flatMap((url) => (typeof url === 'string' && URL.canParse(url) ? [new URL(url).hostname] : []))
    .concat(connection.allow.map((a) => a.host))
    .some((host) => isOwnHost(host, own));

export interface OwnHostDeps {
  clients: Pick<ClientStore, 'list'>;
  connection: (
    tenant: string,
    id: string,
  ) => Promise<Parameters<typeof reachesOwnHost>[0] | undefined>;
  ownHosts: readonly string[];
  sharedFrom?: (connection: string) => string | undefined;
}

export const callsOwnHost = async (deps: OwnHostDeps, tenant: string | undefined, id: string) => {
  if (!tenant || deps.ownHosts.length === 0) return false;
  const connection = await deps.connection(tenant, id);
  return connection !== undefined && reachesOwnHost(connection, deps.ownHosts);
};

export const guestOwnHostCall =
  (deps: OwnHostDeps) =>
  async (ctx: { capability?: string | undefined }, connection: { tenant: string; id: string }) => {
    const [tenant, service] = (ctx.capability ?? '').split('/');
    if (!tenant || !service || !(await callsOwnHost(deps, connection.tenant, connection.id)))
      return undefined;
    return (await letsGuestsIn(deps.clients, tenant, service)) ? guestOwnHostRefused : undefined;
  };
