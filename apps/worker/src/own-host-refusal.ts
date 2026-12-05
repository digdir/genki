import { guestOwnHostCall, ownHostsOfEnv, type OwnHostDeps } from '@genai/composition';

export const workerToolCallRefusal = (deps: {
  clients: OwnHostDeps['clients'];
  connections: {
    get(
      tenant: string,
      id: string,
    ): Promise<{ connection: Awaited<ReturnType<OwnHostDeps['connection']>> } | undefined>;
  };
  env: Record<string, string | undefined>;
}) =>
  guestOwnHostCall({
    clients: deps.clients,
    connection: async (tenant, id) => (await deps.connections.get(tenant, id))?.connection,
    ownHosts: ownHostsOfEnv(deps.env),
  });
