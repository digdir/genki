import { readFileSync } from 'node:fs';
import { refusingArchivedPublishes } from './archived-services.js';
import { join } from 'node:path';
import { z } from 'zod';
import type { Principal } from '@genai/contracts';
import type { FlagKey } from '@genai/contracts/flags';
import {
  InMemoryDefinitionStore,
  platformSettings,
  SettingsRegistry,
  strategyKey,
  type PluginSchemas,
  type SettingDefinition,
} from '@genai/definitions';
import { createAdmin, type ModelAdmin } from './admin.js';
import { createApp, type PlatformOptions } from './app.js';
import { environmentsOf } from './service-environments.js';
import type { Assembly } from './assembly.js';
import type { Authenticator } from './http.js';
import {
  altinnPolicy,
  createAuthenticator,
  createMockAltinnPdp,
  InMemoryIdentities,
  LEGACY_KEY_ISSUER,
  memberEntraScope,
  PLATFORM_RIGHTS,
  trustedEntraScope,
  type createTokenVerifier,
} from '@genai/identity';
import type { EnvironmentTier, KnowledgeOrphans } from '@genai/composition';
import type { BlobStore } from '@genai/port-blob';
import type { DiscoveredModelStore, ProcessorRecordCheck } from '@genai/port-model';
import type { FederatedTokens } from '@genai/kernel';
import type { TriggerRunStore } from '@genai/jobs';
import type { EgressOptions } from '@genai/providers-mcp-client';
import type { DescriptorRegistry } from '@genai/operations';
import {
  envSecrets,
  type EventLog,
  type MediaOutputConfig,
  type PolicyDecisionPoint,
} from '@genai/kernel';
import {
  callerFrom,
  createPlatform,
  platformModules,
  serviceRequirement,
  type PlatformInput,
} from './composition.js';
import { actorNames } from './actor-names.js';
import { InMemoryConfigEntryStore, type ConfigEntryStore } from './config-store.js';
import {
  admitMaskinportenClients,
  maskinportenClientRegistry,
  maskinportenClientsModule,
} from './maskinporten-clients.js';
import { kernelTaskReader } from './timeline.js';
import type { PlatformModuleFactory } from './platform-modules.js';
import type { ExecutionStore } from './ingestion.js';

export const digdir = '991825827';
export const other = '999888777';

const topK: SettingDefinition<number> = {
  key: 'search.topK',
  description: 'How many results a search returns',
  category: 'Søk',
  axis: 'service',
  sensitivity: 'normal',
  schema: z.number().int().min(1).max(200),
  default: 100,
  settableAt: ['platform', 'tenant', 'service', 'call'],
};
const lovdataKey: SettingDefinition<string> = {
  ...topK,
  key: 'tools.lovdata.key',
  sensitivity: 'secret',
  schema: z.string(),
  default: '',
  settableAt: ['tenant'],
};
export const settingDefinitions = [topK, lovdataKey] as SettingDefinition[];

export const plugins: PluginSchemas = {
  strategies: new Map<string, z.ZodType>([
    [strategyKey('single-call', 1), z.strictObject({ instructions: z.string() })],
  ]),
  tools: new Map(),
  guardrails: new Map<string, z.ZodType>([
    ['language', z.strictObject({ mode: z.enum(['same', 'nb', 'nn']) })],
  ]),
  blocks: new Set(),
  models: new Map([['foundry/gpt-4o', { residency: 'norway', capabilities: ['stream'] }]]),
  settings: settingDefinitions,
};

export const principals: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
  kristin: {
    kind: 'employee',
    issuer: 'test',
    subject: 'kristin@digdir.example',
    name: 'Kristin Entra',
    tenant: digdir,
  },
  operator: { kind: 'operator', issuer: 'test', subject: 'drift', tenant: digdir },
  'other-operator': { kind: 'operator', issuer: 'test', subject: 'vakt', tenant: digdir },
  'other-admin-key': {
    kind: 'agency-system',
    issuer: LEGACY_KEY_ISSUER,
    subject: 'key-1',
    tenant: other,
    scopes: ['legacy:admin'],
  },
  'group-operator': {
    kind: 'operator',
    issuer: 'test',
    subject: 'gruppe-drift',
    tenant: digdir,
    scopes: [trustedEntraScope],
    authorizedFor: [{ org: digdir, actions: [...PLATFORM_RIGHTS] }],
  },
  'group-member': {
    kind: 'employee',
    issuer: 'test',
    subject: 'gruppe-medlem',
    tenant: digdir,
    scopes: [memberEntraScope],
    authorizedFor: [{ org: digdir, actions: [...PLATFORM_RIGHTS] }],
  },
  'operator-employed-at-other': {
    kind: 'operator',
    issuer: 'test',
    subject: 'drift',
    tenant: digdir,
    authorizedFor: [{ org: other, actions: ['write'] }],
  },
};

export const auth: Authenticator = {
  authenticate: async (request) =>
    principals[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''],
};

const examples = join(import.meta.dirname, '..', '..', '..', 'packages', 'definitions', 'examples');
export const klarsprakYaml = readFileSync(join(examples, 'klarsprak.yaml'), 'utf8');
export const files = {
  'prompts/klarsprak.nb.md': readFileSync(join(examples, 'prompts', 'klarsprak.nb.md'), 'utf8'),
};

export const klarsprak = (
  patch: {
    tenant?: string;
    id?: string;
    variants?: unknown[];
    settings?: Record<string, unknown>;
  } = {},
) => ({
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant: patch.tenant ?? digdir, id: patch.id ?? 'klarsprak', name: 'Klarspråk' },
  spec: {
    purpose: 'Skriv om tekst til klart språk',
    riskClass: 'minimal',
    input: { accepts: ['text/plain'] },
    output: { kind: 'answer' },
    strategy: {
      id: 'single-call',
      version: 1,
      config: { instructions: 'prompts/klarsprak.nb.md' },
    },
    model: { primary: 'foundry/gpt-4o', residency: 'norway' },
    exposure: { rest: true },
    ...(patch.variants ? { variants: patch.variants } : {}),
    ...(patch.settings ? { settings: patch.settings } : {}),
  },
});

export interface SendInit {
  method?: string;
  body?: unknown;
  yaml?: string;
  reason?: string;
  actFor?: string;
  name?: string;
}

export const setup = (
  options: {
    tenantQuota?: PlatformOptions['tenantQuota'];
    lifecycle?: PlatformOptions['lifecycle'];
    organisationName?: PlatformOptions['organisationName'];
    registeredName?: PlatformOptions['registeredName'];
    targetNames?: PlatformOptions['targetNames'];
    settings?: SettingDefinition[];
  } = {},
) => {
  let clock = new Date('2026-10-06T10:00:00Z');
  const now = () => clock;
  const stored = new InMemoryDefinitionStore(plugins, now);
  const store = options.lifecycle ? refusingArchivedPublishes(stored, options.lifecycle) : stored;
  const settings = new SettingsRegistry(options.settings ?? settingDefinitions, now);
  let ids = 0;
  const names = actorNames(new InMemoryConfigEntryStore());
  const admin = createAdmin({
    store,
    plugins,
    settings,
    now,
    names,
    ...(options.lifecycle ? { lifecycle: options.lifecycle } : {}),
    newId: () => `id-${++ids}`,
  });
  const app = createApp('test', {
    platform: {
      names,
      store,
      plugins,
      settings,
      auth,
      admin,
      now,
      tenantDirectory: async () => [{ orgNumber: other, name: 'Testetaten', status: 'onboarding' }],
      ...(options.tenantQuota ? { tenantQuota: options.tenantQuota } : {}),
      ...(options.lifecycle ? { lifecycle: options.lifecycle } : {}),
      ...(options.organisationName ? { organisationName: options.organisationName } : {}),
      ...(options.registeredName ? { registeredName: options.registeredName } : {}),
      ...(options.targetNames ? { targetNames: options.targetNames } : {}),
    },
  });
  const send = (path: string, who: string | undefined, init: SendInit = {}) =>
    app.request(path, {
      method: init.method ?? (init.body !== undefined || init.yaml ? 'POST' : 'GET'),
      headers: {
        ...(who ? { authorization: `Bearer ${who}` } : {}),
        ...(init.yaml ? { 'content-type': 'application/yaml' } : {}),
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(init.reason ? { 'change-reason': init.reason } : {}),
        ...(init.name ? { 'actor-name': encodeURIComponent(init.name) } : {}),
      },
      ...(init.yaml ? { body: init.yaml } : {}),
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  const publish = (who: string, definition: unknown, reason = 'første versjon') =>
    send('/definitions', who, { body: { definition, files }, reason });
  const advance = (minutes: number) => {
    clock = new Date(clock.getTime() + minutes * 60_000);
  };
  return { app, store, settings, admin, send, publish, advance };
};

export const fakeModels = {
  endpoints: {
    fake: {
      families: { openai: '' },
      baseURL: 'https://modell.example.no/v1',
      auth: { kind: 'api-key', secret: 'secret://env/fake-key' },
    },
  },
  models: [
    {
      id: 'fake/gpt',
      endpoint: 'fake',
      deployment: 'gpt',
      residency: 'norway',
      capabilities: ['stream', 'json-schema'],
    },
  ],
};

export const testService = (id: string, tenant?: string) => {
  const definition = klarsprak({ id, ...(tenant ? { tenant } : {}) });
  return {
    ...definition,
    spec: { ...definition.spec, model: { primary: 'fake/gpt', residency: 'norway' } },
  };
};

export interface BootOptions {
  people?: Record<string, Principal>;
  appGuests?: Parameters<typeof createPlatform>[0]['appGuests'];
  /** A person's kept documents and project documents (ADR 0077, #1188). */
  kept?: import('./kept-documents.js').KeptDocumentsService;
  verifier?: ReturnType<typeof createTokenVerifier>;
  maskinportenIssuers?: string[];
  modules?: PlatformModuleFactory[];
  services?: string[];
  knowledge?: unknown;
  triggerRuns?: TriggerRunStore;
  models?: unknown;
  environmentTier?: EnvironmentTier;
  descriptors?: DescriptorRegistry;
  lockdown?: boolean;
  egress?: EgressOptions;
  log?: EventLog;
  mediaOutput?: MediaOutputConfig;
  processorRecords?: ProcessorRecordCheck;
  blobStore?: BlobStore;
  fakeKey?: string;
  demoRecorderKeyDigest?: string;
  demoRecorder?: 'scheduled';
  demoRecorderTrust?: Parameters<typeof createPlatform>[0]['demoRecorderTrust'];
  demoRecorderJob?: (recording: string) => Promise<void>;
  demoRecorderSignIn?: Parameters<typeof createPlatform>[0]['demoRecorderSignIn'];
  hosting?: Parameters<typeof createPlatform>[0]['hosting'];
  configEntries?: InMemoryConfigEntryStore;
  blockOrigin?: string;
  assembly?: Assembly;
  liveDrafts?: PlatformInput['liveDrafts'];
  envFlags?: FlagKey[];
  now?: () => number;
  federatedTokens?: FederatedTokens;
  onWarning?: (message: string) => void;
  discoveredModels?: DiscoveredModelStore;
  policy?: (inner: PolicyDecisionPoint, configEntries: ConfigEntryStore) => PolicyDecisionPoint;
  appLockdown?: boolean;
  hostnames?: Parameters<typeof createPlatform>[0]['hostnames'];
  binder?: Parameters<typeof createPlatform>[0]['binder'];
  knowledgeOrphans?: Pick<KnowledgeOrphans, 'list'>;
  ingestionExecutions?: ExecutionStore;
}

const noLiveDrafts: NonNullable<PlatformInput['liveDrafts']> = {
  log: { get: async () => undefined, since: async () => [] },
};

export const bootPlatform = async (options: BootOptions = {}) => {
  const people = options.people ?? {};
  const configEntries = options.configEntries ?? new InMemoryConfigEntryStore();
  const settings = new SettingsRegistry(platformSettings);
  const authenticator = createAuthenticator(options.verifier ? { verifier: options.verifier } : {});
  const admit = admitMaskinportenClients(
    maskinportenClientRegistry(configEntries),
    options.maskinportenIssuers ?? [],
  );
  const resource = 'urn:altinn:resource:digdir-genai-platform';
  const platform = await createPlatform({
    catalogs: {
      models: options.models ?? fakeModels,
      knowledge: options.knowledge ?? { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    settings,
    prices: {},
    secrets: envSecrets({ FAKE_KEY: options.fakeKey ?? 'k' }),
    definitions: (p, skill, flow) => new InMemoryDefinitionStore(p, undefined, skill, flow),
    configurables: { store: configEntries, scheduleIntervalMs: 0 },
    ...(options.triggerRuns ? { triggerRuns: options.triggerRuns } : {}),
    ...(options.environmentTier ? { environmentTier: options.environmentTier } : {}),
    ...(options.descriptors ? { descriptors: options.descriptors } : {}),
    ...(options.lockdown ? { lockdown: { configuredKeys: new Set<string>() } } : {}),
    ...(options.egress ? { egress: options.egress } : {}),
    ...(options.log ? { log: options.log } : {}),
    ...(options.mediaOutput ? { mediaOutput: options.mediaOutput } : {}),
    ...(options.processorRecords ? { processorRecords: options.processorRecords } : {}),
    ...(options.blobStore ? { blobStore: options.blobStore } : {}),
    ...(options.kept ? { kept: options.kept } : {}),
    ...(options.appGuests ? { appGuests: options.appGuests } : {}),
    ...(options.federatedTokens ? { federatedTokens: options.federatedTokens } : {}),
    ...(options.blockOrigin ? { blockOrigin: options.blockOrigin } : {}),
    ...(options.assembly ? { assembly: options.assembly } : {}),
    liveDrafts: options.liveDrafts ?? noLiveDrafts,
    ...(options.envFlags ? { envFlags: options.envFlags } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    ...(options.discoveredModels ? { discoveredModels: options.discoveredModels } : {}),
    ...(options.hostnames ? { hostnames: options.hostnames } : {}),
    ...(options.binder ? { binder: options.binder } : {}),
    ...(options.knowledgeOrphans ? { knowledgeOrphans: options.knowledgeOrphans } : {}),
    ...(options.ingestionExecutions ? { ingestionExecutions: options.ingestionExecutions } : {}),
    ...(options.demoRecorderKeyDigest
      ? { demoRecorderKeyDigest: options.demoRecorderKeyDigest }
      : {}),
    ...(options.demoRecorder ? { demoRecorder: options.demoRecorder } : {}),
    ...(options.demoRecorderTrust ? { demoRecorderTrust: options.demoRecorderTrust } : {}),
    ...(options.demoRecorderJob ? { demoRecorderJob: options.demoRecorderJob } : {}),
    ...(options.demoRecorderSignIn ? { demoRecorderSignIn: options.demoRecorderSignIn } : {}),
    ...(options.hosting ? { hosting: options.hosting } : {}),
    modules: options.modules ?? [...platformModules, maskinportenClientsModule],
    policy: (options.policy ?? ((inner) => inner))(
      altinnPolicy({
        altinn: createMockAltinnPdp({}).authorization,
        identities: new InMemoryIdentities(),
        requirementFor: () => serviceRequirement(resource),
      }),
      configEntries,
    ),
    authenticate: async (request) => {
      const person = people[request.headers.get('authorization')?.slice(7) ?? ''];
      if (person) return { principal: person };
      const found = await authenticator.authenticate(request);
      return found && callerFrom({ ...found, principal: await admit(found.principal) });
    },
  });
  for (const id of options.services ?? [])
    await platform.definitions.publish(testService(id), 'test', 'test', files);
  const modelAdmin: ModelAdmin = {
    describe: () => platform.models.describe(),
    refresh: () => platform.models.refresh(),
    learnCapabilities: platform.learnModelCapabilities,
    classify: platform.models.classify.bind(platform.models),
  };
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings,
    extensions: platform.extensions,
    models: modelAdmin,
    tenants: () => platform.directory.list(),
    lifecycle: platform.lifecycle,
    flags: platform.flags,
    ...(options.blockOrigin ? { blockOrigin: options.blockOrigin } : {}),
  });
  const app = createApp('test', {
    modelDiscovery: platform.modelDiscovery.state,
    discoveryConnections: platform.modelDiscovery.connections,
    platform: {
      store: platform.definitions,
      plugins: platform.plugins,
      settings,
      admin,
      models: modelAdmin,
      tenantGate: platform.tenantGate,
      registered: platform.registered,
      caller: platform.caller,
      ...(options.appLockdown ? { lockdown: true } : {}),
      unmaskedInput: platform.unmaskedInput,
      themeProblems: platform.themeProblems,
      missingFlows: platform.missingFlows,
      tenantQuota: platform.quota,
      inbox: platform.inbox,
      tenantDirectory: () => platform.directory.list(),
      environments: (tenant, service) => environmentsOf(configEntries, tenant, service),
      tasks: kernelTaskReader(platform.kernel, {
        kind: 'operator',
        issuer: 'platform',
        subject: 'task-reader',
      }),
    },
  });
  platform.mount(app, admin);
  const send = (
    path: string,
    as: string,
    init: {
      method?: string;
      body?: unknown;
      reason?: string;
      headers?: Record<string, string>;
    } = {},
  ) =>
    app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${as}`,
        'content-type': 'application/json',
        ...(init.reason ? { 'change-reason': init.reason } : {}),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  return { app, send, platform, admin, configEntries, settings };
};

export const readJson = async <T>(response: Response) => (await response.json()) as T;
