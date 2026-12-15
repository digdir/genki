import { inputFieldsSchema, type CapabilityDescriptor } from '@genai/contracts';
import type { Capability } from '@genai/kernel';
import { resolvePrompts, type PromptFiles } from './prompts.js';
import { chatFollowUpsOn, chatModeOf, researchModeId } from './service-interface.js';
import {
  bindingModelsOf,
  decisionModelOf,
  operationModelsOf,
  publicNamesOf,
  serviceModelsOf,
  toolRef,
  variantChatOf,
  variantId,
  variantModelOf,
  variantStrategyOf,
  variantTitleOf,
  type ServiceDefinition,
} from './schema.js';

export interface CompiledCapability {
  capability: Capability;
  service: { tenant: string; id: string; version: number };
  serviceName?: string;
  variant: string;
  chat?: false;
  publicName: string;
  aliases: string[];
  variantTitle?: { nb: string; en: string };
  internal?: true;
}

export const isInternalService = (definition: unknown) =>
  (definition as { kind?: unknown; spec?: { visibility?: unknown } } | undefined)?.kind ===
    'Service' &&
  (definition as { spec?: { visibility?: unknown } }).spec?.visibility === 'internal';

export const capabilityId = (tenant: string, service: string, variant: string) =>
  `${tenant}/${service}/${variant}`;

const produces: Record<ServiceDefinition['spec']['output']['kind'], string[]> = {
  answer: ['text/plain', 'text/markdown'],
  fields: ['application/json'],
  table: ['application/vnd.genai.table+json', 'text/csv'],
  document: [
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
};

const interaction = (spec: ServiceDefinition['spec']): CapabilityDescriptor['interaction'] => [
  'unary',
  ...(spec.exposure.chat || spec.exposure.mcp || spec.exposure.openai || spec.exposure.a2a
    ? (['stream'] as const)
    : []),
  ...(spec.batch?.enabled || spec.triggers.length > 0 ? (['async'] as const) : []),
];

const variantFilters = (variant: ServiceDefinition['spec']['variants'][number]) =>
  typeof variant === 'string' ? undefined : variant.filters;

export const toCapabilities = (
  definition: ServiceDefinition,
  version: number,
  files: PromptFiles = {},
): CompiledCapability[] => {
  const { metadata, spec } = definition;
  const name = metadata.name ?? metadata.id;
  const ref = (kind: string, id: string) => ({ kind, id, tenant: metadata.tenant });
  return spec.variants.map((variant) => {
    const id = variantId(variant);
    const model = { ...spec.model, primary: variantModelOf(variant) ?? spec.model.primary };
    const strategy = variantStrategyOf(spec, variant);
    const overrides = typeof variant === 'string' ? {} : variant.overrides;
    const config =
      Object.keys(overrides).length === 0
        ? strategy.config
        : { ...(strategy.config as Record<string, unknown>), ...overrides };
    const descriptor: CapabilityDescriptor = {
      id: capabilityId(metadata.tenant, metadata.id, id),
      version: String(version),
      tenant: metadata.tenant,
      ...(spec.availableTo === undefined ? {} : { availableTo: spec.availableTo }),
      title: id === 'default' ? name : `${name} (${id})`,
      description: spec.purpose,
      input: spec.input.fields?.length ? inputFieldsSchema(spec.input.fields) : {},
      ...(spec.input.fields?.length ? { inputFields: spec.input.fields } : {}),
      interaction: interaction(spec),
      accepts: spec.input.accepts,
      produces: produces[spec.output.kind],
      emits: [],
      oversight: {
        interrupts: spec.riskClass === 'high' || 'human-approval' in spec.guardrails,
        riskClass: spec.riskClass,
        aiDisclosure: 'Svaret er laget med kunstig intelligens.',
      },
    };
    const named = serviceModelsOf(spec);
    const modelGrants = [
      ...(model.primary ? [model.primary] : []),
      ...(spec.model.fallback ? [spec.model.fallback] : []),
      ...[
        ...new Set([
          ...Object.values(spec.model.roles ?? {}),
          ...Object.values(bindingModelsOf(spec, variant)).filter((id) => named.has(id)),
        ]),
      ].filter(
        (id): id is string =>
          id !== undefined && id !== model.primary && id !== spec.model.fallback,
      ),
    ];
    const operationGrants = [...new Set(operationModelsOf(spec.model))].filter(
      (id) => !modelGrants.includes(id),
    );
    const capability: Capability = {
      descriptor,
      strategy: { id: strategy.id, version: String(strategy.version) },
      config: {
        strategy: resolvePrompts(config, files),
        settings: spec.settings,
        languages: spec.languages,
        ...(spec.callOverrides ? { callOverrides: spec.callOverrides } : {}),
        output: spec.output,
        model: { ...model, tenant: metadata.tenant },
        knowledge: variantFilters(variant)
          ? { ...spec.knowledge, filters: variantFilters(variant) }
          : spec.knowledge,
        ...(spec.uploads ? { uploads: spec.uploads } : {}),
        ...(chatFollowUpsOn(spec.interface?.layout) ? { followUps: true } : {}),
        tools: spec.tools.map(toolRef),
        guardrails: spec.guardrails,
        ...(spec.riskConfirmation?.unmaskedInput?.length
          ? { unmaskedMedia: spec.riskConfirmation.unmaskedInput.map((u) => u.mediaType) }
          : {}),
      },
      grants: [
        ...spec.knowledge.datasets.map((k) => ({
          port: 'knowledge',
          ref: ref('dataset', k.dataset),
        })),
        ...spec.tools.map((t) => ({ port: 'tools', ref: ref('tool', toolRef(t)) })),
        ...(spec.knowledge.reranker
          ? [{ port: 'rerank', ref: ref('reranker', spec.knowledge.reranker) }]
          : []),
        ...modelGrants.map((id) => ({ port: 'model', ref: ref('model', id) })),
        ...(strategy.id === 'step-flow' || strategy.id === 'live-session'
          ? [...modelGrants, ...operationGrants].map((id) => ({
              port: 'described',
              ref: ref('model', id),
            }))
          : []),
        ...(decisionModelOf(spec)
          ? [{ port: 'decision', ref: ref('model', decisionModelOf(spec) as string) }]
          : []),
      ],
    };
    const names = publicNamesOf(definition, variant);
    return {
      capability,
      service: { tenant: metadata.tenant, id: metadata.id, version },
      serviceName: name,
      variant: id,
      ...(variantChatOf(variant) ? {} : { chat: false as const }),
      publicName: names.primary,
      aliases: names.aliases,
      ...(variantTitleOf(variant)
        ? { variantTitle: variantTitleOf(variant) as { nb: string; en: string } }
        : {}),
      ...(spec.visibility === 'internal' ? { internal: true as const } : {}),
    };
  });
};

export const researchSuffix = '.research';

export const modeSuffixOf = (mode: string) =>
  mode === researchModeId ? researchSuffix : `.mode.${mode}`;

const modeSuffixPattern = /\.(?:research|mode\.([a-z][a-z0-9-]{0,31}))$/;

export const modeOfCapability = (capability: string) => {
  const match = modeSuffixPattern.exec(capability.replace(/@\d+$/, ''));
  return match
    ? { mode: match[1] ?? researchModeId, base: capability.slice(0, match.index) }
    : undefined;
};

export const modeCapabilityOf = (
  definition: ServiceDefinition,
  version: number,
  base: string,
  modeId: string,
  files: PromptFiles = {},
): Capability | undefined => {
  const mode = chatModeOf(definition.spec.interface?.layout, modeId);
  if (!mode) return undefined;
  const [compiled] = toCapabilities(
    {
      ...definition,
      spec: {
        ...definition.spec,
        variants: [
          {
            id: mode.id,
            strategy: {
              id: 'step-flow',
              version: 1,
              config: { flow: mode.technique, ...(mode.preset ? { preset: mode.preset } : {}) },
            },
            chat: false,
            aliases: [],
            overrides: {},
          },
        ],
      },
    },
    version,
    files,
  );
  if (!compiled) return undefined;
  const descriptor = compiled.capability.descriptor;
  return {
    ...compiled.capability,
    descriptor: {
      ...descriptor,
      id: `${base}${modeSuffixOf(mode.id)}@${version}`,
      title: `${definition.metadata.name ?? definition.metadata.id} (${mode.id})`,
    },
  };
};

export const researchCapabilityOf = (
  definition: ServiceDefinition,
  version: number,
  base: string,
  files: PromptFiles = {},
): Capability | undefined => modeCapabilityOf(definition, version, base, researchModeId, files);
