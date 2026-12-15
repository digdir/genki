import { environmentTierOf } from '@genai/composition';
import type { RecorderSession } from './bff/recorder.js';
import { platformScope, type ConfigEntry, type ConfigEntryStore } from './config-store.js';
import { demoKind, isOpen, latestRecording, type DemoSpec } from './demos.js';
import { hostView, type HostDeps, type HostView } from './hosts.js';

export interface ServiceApp {
  service: string;
  name: HostView['name'];
  hostname: string;
  origin: string;
  environment: string;
}

export const serviceAppProblems = {
  'demo-tenant-not-set': 'urn:genai:problem:demo-tenant-not-set',
  'demo-service-not-in-tenant': 'urn:genai:problem:demo-service-not-in-tenant',
  'demo-service-not-hosted': 'urn:genai:problem:demo-service-not-hosted',
} as const;

export type ServiceAppProblem = {
  code: keyof typeof serviceAppProblems;
  message: string;
};

export type ServiceAppTarget =
  { ok: true; app: ServiceApp } | { ok: false; problem: ServiceAppProblem };

export interface RecorderSignIn {
  tenant: string;
  service: string;
  hostname: string;
  recording: string;
  demo: string;
  next: string;
}

export interface DemoServiceApps {
  target(tenant: string | null, service: string): Promise<ServiceAppTarget>;
  list(tenant: string | null): Promise<ServiceApp[]>;
  /** A one-time address that signs the recorder's browser in to the hostname, or undefined when the BFF refuses. */
  signIn?(request: RecorderSignIn): Promise<string | undefined>;
}

const environmentOrder = (environment: string) => (environment === 'prod' ? 0 : 1);

const byPreference = (a: ServiceApp, b: ServiceApp) =>
  environmentOrder(a.environment) - environmentOrder(b.environment) ||
  a.environment.localeCompare(b.environment) ||
  a.hostname.localeCompare(b.hostname);

/** The services of a tenant that draw on an active hostname, each on its preferred one, prod first. */
const activeApps = async (deps: HostDeps, tenant: string): Promise<ServiceApp[]> => {
  const found: ServiceApp[] = [];
  for (const { definition } of await deps.clients.list(tenant)) {
    if (definition.metadata.tenant !== tenant || definition.spec.hosted !== true) continue;
    for (const { hostname } of definition.spec.hostnames ?? []) {
      const view = await hostView(deps, hostname);
      if (!view || view.tenant !== tenant || view.service !== definition.spec.service) continue;
      found.push({
        service: view.service,
        name: view.name,
        hostname: view.hostname,
        origin: `https://${view.hostname}`,
        environment: view.environment,
      });
    }
  }
  return found.sort(byPreference);
};

export const demoServiceApps = (
  deps: HostDeps,
  signIn?: DemoServiceApps['signIn'],
): DemoServiceApps => ({
  target: async (tenant, service) => {
    if (!tenant)
      return {
        ok: false,
        problem: {
          code: 'demo-tenant-not-set',
          message: 'the demo settings name no test organisation to record a service in',
        },
      };
    const app = (await activeApps(deps, tenant)).find((a) => a.service === service);
    if (app) return { ok: true, app };
    const own = await deps.definitions.get('Service', tenant, service);
    return {
      ok: false,
      problem: own
        ? {
            code: 'demo-service-not-hosted',
            message: `the service ${service} has no active hostname to record`,
          }
        : {
            code: 'demo-service-not-in-tenant',
            message: `${service} is not a service of the organisation ${tenant} the demos record in`,
          },
    };
  },
  list: async (tenant) => {
    if (!tenant) return [];
    const seen = new Set<string>();
    return (await activeApps(deps, tenant)).filter((a) =>
      seen.has(a.service) ? false : (seen.add(a.service), true),
    );
  },
  ...(signIn ? { signIn } : {}),
});

/** A recorder session lasts while its recording is queued or running, of a demo of that service's app. */
export const recorderSessionLive = async (
  store: ConfigEntryStore,
  session: Pick<RecorderSession, 'recording' | 'demo' | 'service'>,
) => {
  const recording = await latestRecording(store, session.recording);
  if (!recording || !isOpen(recording.spec) || recording.spec.demo !== session.demo) return false;
  const version = (await store.history(demoKind, platformScope, session.demo)).find(
    (v) => v.version === recording.spec.demoVersion,
  ) as ConfigEntry<DemoSpec> | undefined;
  return (
    version !== undefined &&
    !version.deleted &&
    version.spec.app === 'service-app' &&
    version.spec.service === session.service
  );
};

export const recorderSignsInToApps = (env: Record<string, string | undefined>, trust: unknown) =>
  environmentTierOf(env) === 'test' &&
  (/^[0-9a-f]{64}$/.test(env.DEMO_RECORDER_KEY_SHA256 ?? '') || trust !== undefined);
