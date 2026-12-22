import { attachedTextLimit } from '@genai/strategy-agent-loop';
import {
  checkContent,
  convertedTypes,
  documentLimits,
  invalidInputProblem,
  markersOf,
  openable,
  type AnswerMarker,
  type RuntimeDocument,
  type SourceRecord,
} from '@genai/adapter-openai';
import { runtimeDocumentTypes } from './runtime-documents.js';
import { sharedRecipeFinder } from '@genai/composition';
import { failureReason } from './failures.js';
import { requestLocale, t } from './i18n/index.js';
import {
  figuresOf,
  planFrom,
  withPlainHeadings,
  type Event,
  type Figure,
  type ResearchPlan,
  type InputField,
  type Part,
  type Principal,
  type QuestionReading,
  type UiText,
  type UsagePrice,
  leftOutList,
  maxLeftOut,
  maxLeftOutId,
} from '@genai/contracts';
import { BlobError, pathIn } from '@genai/port-blob';
import { TABLE_MIME } from '@genai/strategy-step-flow';
import type { Residency } from '@genai/port-model';
import type { Context } from 'hono';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  blockStatusFor,
  readBlockPolicy,
  type BlockKind,
  type BlockPolicy,
  type PolicyRule,
} from './building-blocks.js';
import {
  originOf,
  type DraftInputPart,
  type DraftRunFailure,
  type DraftRunOutcome,
  type DraftRunSuccess,
} from './draft-runner.js';
import type { QuotaProblem } from './rate-limit.js';
import {
  mapRun,
  RunMapper,
  sourcesMime,
  type RunChange,
  type RunStats,
  type TimelineStep,
} from './run-steps.js';
import {
  candidatesIn,
  isCandidate,
  modelDisplayNames,
  modelsForTenant,
  withCandidateTrial,
} from './model-access.js';
import type { PlatformModuleFactory } from './platform-modules.js';
import { publicPrice } from './public-models.js';
import { datasetDataLocation, setupResidency } from './residency.js';
import { requireRight, rightLabels, type Right } from './rights.js';
import { strategyTitle } from './schemas.js';
import { strategyCatalogue, type StrategyEntry } from './strategy-catalogue.js';
import { ungrantedPresetModels } from './techniques.js';
import { environmentsOf, environmentViews, productionEnvironment } from './service-environments.js';

export type PlaygroundOutput = 'text' | 'fields';
export type PlaygroundSetupName = 'setup' | 'compareWith';
export type ModelStatus = 'allowed' | 'requires_approval' | 'not_allowed';

export interface PlaygroundField {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'list';
  description: string;
}

export interface PlaygroundSetup {
  service?: {
    id: string;
    version: number | 'draft';
    variant?: string;
    definition?: unknown;
    files?: Record<string, string>;
  };
  model?: string;
  datasets?: string[];
  skills?: string[];
  blocks?: (string | { id: string; config?: unknown })[];
  instructions?: string;
  fields?: PlaygroundField[];
  output: PlaygroundOutput;
}

export type PlaygroundFile =
  string | { name: string; mediaType?: string; data: string } | { name?: string; sample: true };

/** A file sent with a question in the builder's preview, as `genai_documents` takes one (#1170). */
export interface PlaygroundQuestionFile {
  name: string;
  mediaType: string;
  data: string;
}

export type PlaygroundInput =
  | { text: string; files?: PlaygroundQuestionFile[] }
  | { file: PlaygroundFile }
  | { fields: Record<string, unknown>; text?: string };

export interface PlaygroundTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface PlaygroundRunRequest {
  setup: PlaygroundSetup;
  compareWith?: PlaygroundSetup;
  input: PlaygroundInput;
  history?: PlaygroundTurn[];
  answerLanguage?: 'nb' | 'nn' | 'en';
  /** Documents of the reader's filter the person took out, left out of every search as `genai_left_out` is. */
  leftOut?: string[];
}

export interface PlaygroundSearchNote {
  document: string;
  reason: string;
}

export interface PlaygroundResult {
  text?: string;
  fields?: Record<string, unknown>;
  table?: unknown;
  csv?: string;
  noAnswer?: true;
  sources: (SourceRecord & { score?: number })[];
  citations?: { index: number; chunkId: string }[];
  /** The excerpt each `[N]` cites, as `/v1` gives them; left out when none names an excerpt. */
  markers?: AnswerMarker[];
  figures?: Figure[];
  plan?: ResearchPlan;
  clarification?: { question: string; options: string[] };
  byModel: { model: string; inputTokens: number; outputTokens: number; costNok: number }[];
  steps: TimelineStep[];
  stats: RunStats;
  searchNotes: PlaygroundSearchNote[];
  timeMs: number;
  tokensIn: number;
  tokensOut: number;
  costNok: number;
  dataLocation: Residency | null;
  runId: string;
}

export interface PlaygroundQuota {
  usedPercent: number;
  monthlyTokens: number;
}

export type PlaygroundRunResponse = PlaygroundResult & {
  compare?: PlaygroundResult;
  quota: PlaygroundQuota;
};

export interface PlaygroundPolicy {
  block: string;
  rule: string;
  ownedBy: string;
  link: string;
}

export interface PlaygroundRefusal {
  type: 'about:blank';
  title: string;
  status: 403;
  setup: PlaygroundSetupName;
  policy: PlaygroundPolicy;
}

export const playgroundUnavailableType = 'urn:genai:problem:playground-unavailable';
export const definitionOutdatedType = 'urn:genai:problem:definition-outdated';

export interface PlaygroundUnavailable {
  type: typeof playgroundUnavailableType;
  status: 502;
  title: string;
  setup: PlaygroundSetupName;
  code: string;
  step?: string;
  detail?: string;
  runId?: string;
}

export interface PlaygroundQuotaExhausted {
  type: QuotaProblem['type'];
  title: string;
  status: 429;
  detail: string;
  quota: PlaygroundQuota;
}

export interface PlaygroundVersionSetup {
  model: string;
  datasets: string[];
  skills: string[];
  blocks: string[];
  output: PlaygroundOutput;
}

export interface PlaygroundFlow {
  ref: string;
  id: string;
  version: number;
  title: UiText;
}

export interface PlaygroundStrategy {
  id: string;
  version: number;
  title: UiText;
  takesInstructions: boolean;
  flow?: PlaygroundFlow;
}

export interface PlaygroundVariant {
  id: string;
  title?: string;
  model?: string;
  strategy?: PlaygroundStrategy;
}

export interface PlaygroundServiceVersion {
  version: number;
  draft: boolean;
  inUse: boolean;
  environments?: string[];
  setup: PlaygroundVersionSetup;
  strategy?: PlaygroundStrategy;
  variants?: PlaygroundVariant[];
  inputFields?: InputField[];
}

export interface PlaygroundTestSet {
  id: string;
  name: string;
  cases: number;
  service?: string;
}

export interface PlaygroundOptions {
  services: {
    id: string;
    name: string;
    chat: boolean;
    exampleQuestions: string[];
    versions: PlaygroundServiceVersion[];
    latestVersion: number;
  }[];
  models: {
    id: string;
    name: string;
    dataLocation: Residency;
    status: ModelStatus;
    policy?: PlaygroundPolicy;
    candidate?: true;
    price: UsagePrice | null;
  }[];
  datasets: { id: string; name: string; dataLocation: Residency; status: ModelStatus }[];
  skills: { id: string; name: string; version: number; ref: string }[];
  blocks: { id: string; name: string; kind: 'guardrail'; status: ModelStatus }[];
  testSets: PlaygroundTestSet[];
  outputs: PlaygroundOutput[];
  quota: PlaygroundQuota;
}

export const defaultMonthlyTokens = 50_000_000;
export const quotaSettingKey = 'usage.monthlyTokens';

const manageRights: Right[] = ['manage-services', 'manage-datasets'];
const disabledTitle =
  'Prøveområdet er slått av for virksomheten. En administrator kan slå det på under Innstillinger.';
const quotaTitle =
  'Kvoten for måneden er brukt opp. Kjøringen er ikke startet, og ingenting er lagret. En administrator kan øke «Tokens per måned» under Innstillinger.';
const retrievalMime = 'application/vnd.genai.retrieval+json';
const maxUploadBytes = 10 * 1024 * 1024;
const uploadFolder = 'playground';

export const sampleFile = {
  name: 'Søknad_2025_007.txt',
  mediaType: 'text/plain; charset=utf-8',
  text: [
    'Søknad om tilskudd',
    '',
    'Søker: Eksempel IL',
    'Organisasjonsnummer: 912 345 678',
    'Omsøkt beløp: 120 000 kr',
    'Formål: Nytt øvingslokale',
    '',
    'Eksempel IL søker om tilskudd til å pusse opp et nytt øvingslokale for barne- og ungdomsgruppene.',
    'Lokalet skal brukes fire kvelder i uka og er åpent for andre lag i kommunen.',
    '',
  ].join('\n'),
};

const field = z.strictObject({
  name: z.string().min(1),
  type: z.enum(['string', 'number', 'boolean', 'date', 'list']),
  description: z.string().min(1),
});

const setupSchema = z.strictObject({
  service: z
    .strictObject({
      id: z.string().min(1),
      version: z.union([z.number().int().positive(), z.literal('draft')]),
      variant: z.string().min(1).optional(),
      definition: z.unknown().optional(),
      files: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  model: z.string().min(1).optional(),
  datasets: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "The datasets to search; with a service, they replace the version's datasets for this run only",
    ),
  skills: z.array(z.string().min(1)).optional(),
  blocks: z
    .array(
      z.union([
        z.string().min(1),
        z.strictObject({ id: z.string().min(1), config: z.unknown().optional() }),
      ]),
    )
    .optional(),
  instructions: z
    .string()
    .min(1)
    .optional()
    .describe(
      'With a service, replaces the instructions of the strategy the chosen variant runs, for this run only',
    ),
  fields: z.array(field).min(1).optional(),
  output: z.enum(['text', 'fields']),
});

const fileSchema = z.union([
  z.string().min(1),
  z.strictObject({
    name: z.string().min(1).max(200),
    mediaType: z.string().min(1).optional(),
    data: z
      .string()
      .min(1)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'must be base64'),
  }),
  z.strictObject({ name: z.string().min(1).optional(), sample: z.literal(true) }),
]);

const leftOutMessage = `leftOut is a list of at most ${maxLeftOut} document ids of 1 to ${maxLeftOutId} characters`;

export const runSchema = z.strictObject({
  setup: setupSchema,
  answerLanguage: z.enum(['nb', 'nn', 'en']).optional(),
  // Read whole, so any refusal is one error at leftOut with the catalogued message, as on the estimate.
  leftOut: z
    .unknown()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return undefined;
      const read = leftOutList(value);
      if (read.ok) return read.ids;
      ctx.addIssue({ code: 'custom', message: leftOutMessage });
      return z.NEVER;
    }),
  compareWith: setupSchema.optional(),
  history: z
    .array(
      z.strictObject({
        role: z.enum(['user', 'assistant']),
        text: z.string().max(20_000),
      }),
    )
    .max(20)
    .optional(),
  input: z.union([
    z.strictObject({
      text: z.string().trim().min(1),
      // The question's files, as the hosted assistant sends them with `genai_documents` (#1170).
      files: z
        .array(
          z.strictObject({
            name: z.string().min(1).max(200),
            mediaType: z.string().min(1),
            data: z
              .string()
              .min(1)
              .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'must be base64'),
          }),
        )
        .min(1)
        .max(5)
        .optional(),
    }),
    z.strictObject({ file: fileSchema }),
    z.strictObject({
      fields: z.record(z.string(), z.unknown()),
      text: z.string().trim().optional(),
    }),
  ]),
});

/** The run body as the API reference shows it, with `leftOut` as the ids that `leftOutList` takes. */
export const documentedRunSchema = runSchema.extend({
  leftOut: z
    .array(z.string().regex(/\S/))
    .optional()
    .describe(
      `Ids of documents the reader's filter keeps that the person took out, left out of every search: at most ${maxLeftOut} different ids, each 1 to ${maxLeftOutId} characters once trimmed.`,
    ),
});

const defaultFields: PlaygroundField[] = [
  { name: 'facts', type: 'list', description: 'Opplysninger hentet ut fra dokumentet' },
];

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

export const withAnswerLanguage = <D>(
  definition: D,
  language: 'nb' | 'nn' | 'en' | undefined,
): D => {
  if (!language) return definition;
  const d = record(definition);
  const spec = record(d.spec);
  return {
    ...d,
    spec: {
      ...spec,
      guardrails: { ...record(spec.guardrails), language: { mode: language, rewrite: false } },
    },
  } as D;
};

const problem = (
  c: Context,
  status: 400 | 401 | 404 | 409 | 413 | 415 | 422 | 504,
  title: string,
  errors: { path: string; message: string }[] = [],
) =>
  c.json({ type: 'about:blank', title, status, errors }, status, {
    'content-type': 'application/problem+json',
  });

const bareId = (ref: string) => (ref.includes('@') ? ref.slice(0, ref.lastIndexOf('@')) : ref);

const outputFieldsOf = (parts: Part[]) => {
  const json = parts.find((p) => p.mime === 'application/json' && p.body.kind === 'json');
  return json && json.body.kind === 'json' ? record(json.body.json) : undefined;
};

const tableOf = (parts: Part[]) => {
  const json = parts.find((p) => p.mime === TABLE_MIME && p.body.kind === 'json');
  if (json?.body.kind !== 'json') return undefined;
  const csv = parts.find((p) => p.mime === 'text/csv' && p.body.kind === 'text');
  return { table: json.body.json, ...(csv?.body.kind === 'text' ? { csv: csv.body.text } : {}) };
};

const skippedOf = (attribution: unknown): PlaygroundSearchNote[] => {
  const skipped = record(attribution).skipped;
  return (Array.isArray(skipped) ? skipped : []).flatMap((item) => {
    const { document, reason } = record(item);
    return typeof document === 'string' && typeof reason === 'string' ? [{ document, reason }] : [];
  });
};

const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && !!v) : [];

export const questionsIn = (value: unknown, locale: 'nb' | 'en') =>
  (Array.isArray(value) ? value : []).flatMap((q) => {
    const text = typeof q === 'string' ? q : record(q)[locale];
    return typeof text === 'string' && text ? [text] : [];
  });

const variantsIn = (definition: unknown, locale: 'nb' | 'en'): PlaygroundVariant[] => {
  const spec = record(record(definition).spec);
  const list = (Array.isArray(spec.variants) ? spec.variants : []).flatMap((v) => {
    const entry = typeof v === 'string' ? { id: v } : record(v);
    const id = text(entry.id);
    if (!id) return [];
    const title = text(record(entry.title)[locale]);
    const model = text(entry.model);
    return [{ id, ...(title ? { title } : {}), ...(model ? { model } : {}) }];
  });
  return list.length > 1 ? list : [];
};

const toolIds = (value: unknown) =>
  (Array.isArray(value) ? value : []).flatMap((t) => {
    const id = typeof t === 'string' ? t : text(record(t).use);
    return id ? [id] : [];
  });

const datasetIds = (spec: Record<string, unknown>) =>
  (Array.isArray(record(spec.knowledge).datasets)
    ? (record(spec.knowledge).datasets as unknown[])
    : []
  ).flatMap((d) => {
    const id = text(record(d).dataset);
    return id ? [id] : [];
  });

const versionSetup = (definition: unknown): PlaygroundVersionSetup => {
  const spec = record(record(definition).spec);
  return {
    model: text(record(spec.model).primary) ?? '',
    datasets: datasetIds(spec),
    skills: strings(spec.skills),
    blocks: [...toolIds(spec.tools), ...Object.keys(record(spec.guardrails))],
    output: record(spec.output).kind === 'fields' ? 'fields' : 'text',
  };
};

const strategyRefOf = (value: unknown) => {
  const ref = record(value);
  const id = text(ref.id);
  const version = Number(ref.version);
  return id && Number.isInteger(version) ? { id, version, config: record(ref.config) } : undefined;
};

const takesInstructionsIn =
  (catalogue: StrategyEntry[]) => (strategy: { id: string; version: number }) =>
    catalogue.some(
      (s) =>
        s.id === strategy.id && s.version === strategy.version && s.takes.instructions !== 'no',
    );

const chosenVariant = (spec: Record<string, unknown>, variant: string | undefined) => {
  const list = Array.isArray(spec.variants) && spec.variants.length ? spec.variants : ['default'];
  const index =
    variant === undefined
      ? 0
      : list.findIndex((v) => (typeof v === 'string' ? v : record(v).id) === variant);
  return { list, index };
};

const ownerName = (owner: string) => (owner.toLowerCase() === 'digdir' ? 'Digdir' : owner);

const policyFrom = (
  block: string,
  rule: PolicyRule | undefined,
  fallback: string,
  link: string,
) => ({
  block,
  rule: rule?.text ?? fallback,
  ownedBy: ownerName(rule?.ownedBy ?? 'digdir'),
  link: rule?.match.residency ? '#/settings' : link,
});

export const verdict = (
  policy: BlockPolicy,
  kind: BlockKind,
  id: string,
  dataLocation: Residency | null,
): { status: ModelStatus; policy?: PlaygroundPolicy } => {
  const found = blockStatusFor(policy, { kind, id, dataLocation });
  if (found.status === 'not_allowed')
    return {
      status: 'not_allowed',
      policy: policyFrom(
        id,
        found.blocked,
        t('services.notAllowedHere', { id }),
        '#/building-blocks',
      ),
    };
  if (found.status === 'requires_approval' || found.status === 'pending_approval')
    return {
      status: 'requires_approval',
      policy: policyFrom(
        id,
        found.approval,
        t('services.needsApproval', { id }),
        '#/building-blocks',
      ),
    };
  return { status: 'allowed' };
};

const safeSegment = (name: string) => {
  const cleaned = name
    .slice(name.lastIndexOf('/') + 1)
    .replace(/[^A-Za-z0-9æøåÆØÅ._-]+/g, '_')
    .replace(/^[^A-Za-z0-9æøåÆØÅ]+/, '')
    .slice(0, 120);
  return cleaned || 'fil';
};

const textual = (mediaType: string) =>
  mediaType.startsWith('text/') || mediaType.split(';')[0] === 'application/json';

const citationsOf = (parts: Part[]) =>
  parts.flatMap((p) => {
    const citations = p.meta?.citations;
    return Array.isArray(citations)
      ? citations.flatMap((c) => {
          const { index, chunkId } = record(c);
          return typeof index === 'number' && typeof chunkId === 'string'
            ? [{ index, chunkId }]
            : [];
        })
      : [];
  });

const clarificationOf = (parts: Part[]) => {
  const json = parts.find((p) => p.mime === sourcesMime && p.body.kind === 'json');
  const found = record(
    json?.body.kind === 'json' ? record(json.body.json).clarification : undefined,
  );
  const question = text(found.question);
  return question ? { question, options: strings(found.options) } : undefined;
};

const attributionsOf = (parts: Part[]) =>
  parts.flatMap((p) =>
    p.mime === retrievalMime && p.body.kind === 'json' ? [record(p.body.json).attribution] : [],
  );

export const playgroundModule: PlatformModuleFactory = () => ({
  id: 'playground',
  mount: (app, deps) => {
    const enabled = (tenant: string) =>
      deps.settings.effective(tenant)['playground.enabled']?.value !== false;

    const guard = async (
      c: Context,
    ): Promise<{ principal: Principal; tenant: string; operator: boolean } | Response> => {
      const principal = await deps.authenticate(c.req.raw);
      if (!principal) return problem(c, 401, 'Unauthorized');
      const tenant = c.req.param('tenant') ?? '';
      const scoped = deps.access(principal, tenant, c.req.raw);
      if (!scoped) return problem(c, 404, 'Not found');
      if (!manageRights.some((right) => requireRight(scoped, tenant, right).ok))
        return c.json(
          {
            type: 'about:blank',
            title: `Du trenger rettigheten «${rightLabels['manage-services']}» eller «${rightLabels['manage-datasets']}»`,
            status: 403,
            errors: manageRights.map((right) => ({ path: 'right', message: right })),
          },
          403,
          { 'content-type': 'application/problem+json' },
        );
      if (!enabled(tenant)) return problem(c, 409, disabledTitle);
      return { principal: scoped, tenant, operator: principal.kind === 'operator' };
    };

    const sharedFlow = sharedRecipeFinder(
      deps.configEntries,
      () => deps.definitions,
      deps.platformTenant,
      'shared-once',
    );

    const flowTitle = async (tenant: string, id: string, version: number): Promise<UiText> => {
      const own = record((await deps.definitions.get('StepFlow', tenant, id, version))?.definition);
      const flow = Object.keys(own).length ? own : record(await sharedFlow(tenant, id, version));
      const recipe = record(record(flow.spec).recipe).title;
      const nb = text(record(recipe).nb);
      const en = text(record(recipe).en);
      if (nb && en) return { nb, en };
      const name = text(record(flow.metadata).name) ?? id;
      return { nb: name, en: name };
    };

    const describeStrategy = async (
      tenant: string,
      value: unknown,
      takes: (strategy: { id: string; version: number }) => boolean,
    ): Promise<PlaygroundStrategy | undefined> => {
      const ref = strategyRefOf(value);
      if (!ref) return undefined;
      const flowRef = ref.id === 'step-flow' ? text(ref.config.flow) : undefined;
      const at = flowRef?.lastIndexOf('@') ?? -1;
      const flowId = flowRef && at > 0 ? flowRef.slice(0, at) : undefined;
      const flowVersion = flowRef ? Number(flowRef.slice(at + 1)) : NaN;
      const flow =
        flowRef && flowId && Number.isInteger(flowVersion)
          ? {
              ref: flowRef,
              id: flowId,
              version: flowVersion,
              title: await flowTitle(tenant, flowId, flowVersion),
            }
          : undefined;
      return {
        id: ref.id,
        version: ref.version,
        title: strategyTitle(ref.id) ?? { nb: ref.id, en: ref.id },
        takesInstructions: takes(ref),
        ...(flow ? { flow } : {}),
      };
    };

    const datasetRefused = (tenant: string, ids: string[], known: Set<string>) => {
      const index = ids.findIndex((id) => {
        if (known.has(id)) return false;
        const dataset = deps.knowledge.datasets().get(id);
        return !dataset || (dataset.tenants !== undefined && !dataset.tenants.includes(tenant));
      });
      return index < 0
        ? undefined
        : {
            ok: false as const,
            path: `datasets[${index}]`,
            message: t('problems.playgroundDatasetNotAvailable', { dataset: ids[index] ?? '' }),
          };
    };

    const withOverrides = (
      tenant: string,
      definition: Record<string, unknown>,
      setup: PlaygroundSetup,
    ):
      | { ok: true; definition: Record<string, unknown> }
      | { ok: false; path: string; message: string } => {
      let spec = record(definition.spec);
      if (setup.datasets) {
        const declared = (
          Array.isArray(record(spec.knowledge).datasets)
            ? (record(spec.knowledge).datasets as unknown[])
            : []
        ).map(record);
        const refused = datasetRefused(tenant, setup.datasets, new Set(datasetIds(spec)));
        if (refused) return refused;
        spec = {
          ...spec,
          knowledge: {
            ...record(spec.knowledge),
            datasets: setup.datasets.map(
              (dataset) => declared.find((d) => d.dataset === dataset) ?? { dataset },
            ),
          },
        };
      }
      if (setup.instructions !== undefined) {
        const { list, index } = chosenVariant(spec, setup.service?.variant);
        const variant = index < 0 ? undefined : list[index];
        const own = variant && typeof variant !== 'string' ? record(variant) : undefined;
        const ownStrategy = own && strategyRefOf(own.strategy);
        const strategy = ownStrategy ?? strategyRefOf(spec.strategy);
        if (
          !strategy ||
          !takesInstructionsIn(strategyCatalogue(deps.plugins.strategies))(strategy)
        ) {
          const id = strategy?.id ?? '';
          const title = strategyTitle(id)?.[requestLocale()] ?? id;
          return {
            ok: false,
            path: 'instructions',
            message: t('problems.playgroundInstructionsNotSingle', { strategy: title }),
          };
        }
        const replaced = (value: unknown) => {
          const ref = record(value);
          return { ...ref, config: { ...record(ref.config), instructions: setup.instructions } };
        };
        if (own) {
          const overrides = record(own.overrides);
          const changed = {
            ...own,
            ...(ownStrategy ? { strategy: replaced(own.strategy) } : {}),
            ...('instructions' in overrides
              ? { overrides: { ...overrides, instructions: setup.instructions } }
              : {}),
          };
          spec = { ...spec, variants: list.map((v, i) => (i === index ? changed : v)) };
        }
        if (!ownStrategy) spec = { ...spec, strategy: replaced(spec.strategy) };
      }
      return { ok: true, definition: { ...definition, spec } };
    };

    const modelResidency = (id: string) => deps.models.models().get(id)?.residency;
    const datasetResidency = (id: string) => deps.knowledge.datasets().get(id)?.residency;
    const residencyFor = (model: string, datasets: string[]) =>
      setupResidency(
        modelResidency(model),
        datasets.map((d) => datasetDataLocation(deps.plugins, d)),
      );

    const refusalOf = (policy: BlockPolicy, definition: unknown) => {
      const spec = record(record(definition).spec);
      const model = record(spec.model);
      const variantModels = (Array.isArray(spec.variants) ? spec.variants : []).map(
        (v) => record(v).model,
      );
      const models = [
        model.primary,
        model.fallback,
        ...Object.values(record(model.roles)),
        ...variantModels,
      ].filter((m): m is string => typeof m === 'string');
      const checks = [
        ...models.map((m) => verdict(policy, 'model', m, modelResidency(m) ?? null)),
        // By id, so an alias names no way around a rule about the dataset (issue 1439).
        ...datasetIds(spec)
          .map((d) => deps.knowledge.resolve(d) ?? d)
          .map((d) => verdict(policy, 'dataset', d, datasetResidency(d) ?? null)),
        ...strings(spec.skills).map((s) => verdict(policy, 'skill', bareId(s), null)),
        ...toolIds(spec.tools).map((t) => verdict(policy, 'tool', bareId(t), null)),
        ...Object.keys(record(spec.guardrails)).map((g) => verdict(policy, 'guardrail', g, null)),
      ];
      return checks.find((v) => v.status !== 'allowed')?.policy;
    };

    const skillRef = async (tenant: string, skill: string) => {
      if (skill.includes('@')) return skill;
      const found = await deps.definitions.get('Skill', tenant, skill);
      return found ? `${skill}@${found.version}` : skill;
    };

    const guardrailConfig = (id: string, config: unknown) => {
      if (config !== undefined) return config;
      const schema = deps.plugins.guardrails.get(id);
      if (!schema || schema.safeParse({}).success) return {};
      return schema.safeParse(true).success ? true : {};
    };

    const withModel = (
      definition: Record<string, unknown>,
      model: string | undefined,
      datasets: string[] | undefined,
    ) => {
      if (!model) return definition;
      const spec = record(definition.spec);
      const declared = { ...record(spec.model) };
      delete declared.fallback;
      const roles = Object.entries(record(declared.roles)).map(([role, id]) => [
        role,
        id === declared.primary ? model : id,
      ]);
      return {
        ...definition,
        spec: {
          ...spec,
          model: {
            ...declared,
            primary: model,
            residency: declared.residency ?? residencyFor(model, datasets ?? datasetIds(spec)),
            ...(roles.length ? { roles: Object.fromEntries(roles) } : {}),
          },
        },
      };
    };

    const built = async (
      tenant: string,
      setup: PlaygroundSetup,
    ): Promise<
      | { ok: true; definition: Record<string, unknown>; files: Record<string, string> }
      | { ok: false; path: string; message: string }
    > => {
      if (setup.service) {
        const { id, version } = setup.service;
        if (version === 'draft') {
          const raw = setup.service.definition;
          if (raw === undefined)
            return { ok: false, path: 'service.definition', message: 'send the draft definition' };
          let parsed: unknown = raw;
          if (typeof raw === 'string')
            try {
              parsed = parseYaml(raw);
            } catch (error) {
              return { ok: false, path: 'service.definition', message: (error as Error).message };
            }
          const changed = withOverrides(
            tenant,
            withModel(record(parsed), setup.model, setup.datasets),
            setup,
          );
          if (!changed.ok) return changed;
          return { ok: true, definition: changed.definition, files: setup.service.files ?? {} };
        }
        const found = await deps.definitions.get('Service', tenant, id, version);
        if (!found)
          return { ok: false, path: 'service', message: `no version ${version} of ${id}` };
        const changed = withOverrides(
          tenant,
          withModel(structuredClone(record(found.definition)), setup.model, setup.datasets),
          setup,
        );
        if (!changed.ok) return changed;
        return { ok: true, definition: changed.definition, files: found.files };
      }
      if (!setup.model) return { ok: false, path: 'model', message: 'choose a model or a service' };
      const datasets = setup.datasets ?? [];
      const refused = datasetRefused(tenant, datasets, new Set());
      if (refused) return refused;
      const instructions =
        setup.instructions ??
        (setup.output === 'fields'
          ? t('services.extractInstructions')
          : t('services.answerInstructions'));
      const tools: string[] = [];
      const guardrails: Record<string, unknown> = {};
      for (const block of setup.blocks ?? []) {
        const id = typeof block === 'string' ? block : block.id;
        if (/@\d/.test(id)) tools.push(id);
        else
          guardrails[id] = guardrailConfig(
            id,
            typeof block === 'string' ? undefined : block.config,
          );
      }
      return {
        ok: true,
        files: {},
        definition: {
          apiVersion: 'genai/v1',
          kind: 'Service',
          metadata: { tenant, id: 'playground', name: 'Prøveområdet' },
          spec: {
            purpose: 'Prøve et oppsett i prøveområdet',
            riskClass: 'minimal',
            input: { accepts: ['text/plain', 'application/pdf'] },
            output:
              setup.output === 'fields'
                ? { kind: 'fields', fields: setup.fields ?? defaultFields }
                : { kind: 'answer', withSources: datasets.length > 0 },
            strategy:
              datasets.length > 0
                ? { id: 'rag-single-shot', version: 1, config: { instructions } }
                : { id: 'single-call', version: 1, config: { instructions } },
            knowledge: { datasets: datasets.map((dataset) => ({ dataset })) },
            tools,
            skills: await Promise.all((setup.skills ?? []).map((k) => skillRef(tenant, k))),
            guardrails,
            model: { primary: setup.model, residency: residencyFor(setup.model, datasets) },
          },
        },
      };
    };

    const searchNotesOf = (run: DraftRunSuccess, events: Event[]) => {
      const seen = new Map<string, PlaygroundSearchNote>();
      const attributions = [
        ...attributionsOf(run.parts),
        ...events.flatMap((e) => (e.type === 'kernel.notice' ? [e.data] : [])),
      ];
      for (const note of attributions.flatMap(skippedOf))
        if (!seen.has(note.document)) seen.set(note.document, note);
      return [...seen.values()];
    };

    const resultOf = async (
      run: DraftRunSuccess,
      output: PlaygroundOutput,
      details: boolean,
      live?: RunMapper,
    ): Promise<PlaygroundResult> => {
      const events: Event[] = [];
      for await (const event of deps.events(run.task)) events.push(event);
      const mapper = live ?? mapRun(events, { details });
      const fields = output === 'fields' ? outputFieldsOf(run.parts) : undefined;
      const table = tableOf(run.parts);
      const citations = citationsOf(run.parts);
      const markers = markersOf(run.parts);
      const clarification = clarificationOf(run.parts);
      const figures = figuresOf(run.parts);
      const plan = planFrom(run.parts);
      return {
        ...(fields ? { fields } : table ? table : { text: run.answer }),
        ...(run.noAnswer && !clarification ? { noAnswer: true as const } : {}),
        sources: run.sources.map(withPlainHeadings).map(({ url, ...source }) => {
          const score = mapper.hits.get(source.chunkId)?.score;
          // Only an address a browser opens as a page, as /v1 gives it.
          const link = openable(url);
          return {
            ...source,
            ...(link === undefined ? {} : { url: link }),
            ...(score === undefined ? {} : { score }),
          };
        }),
        ...(citations.length ? { citations } : {}),
        ...(markers.length ? { markers } : {}),
        ...(figures.length ? { figures } : {}),
        ...(plan ? { plan } : {}),
        ...(clarification ? { clarification } : {}),
        byModel: run.usage.byModel.map((m) => ({
          model: m.model,
          inputTokens: m.inputTokens,
          outputTokens: m.outputTokens,
          costNok: m.costMicroNok / 1_000_000,
        })),
        steps: mapper.steps,
        stats: mapper.stats(),
        searchNotes: searchNotesOf(run, events),
        timeMs: run.timing.durationMs,
        tokensIn: run.usage.inputTokens,
        tokensOut: run.usage.outputTokens,
        costNok: run.costNok,
        dataLocation: run.dataLocation,
        runId: run.task,
      };
    };

    const quotaOf = async (
      tenant: string,
      fresh = false,
    ): Promise<PlaygroundQuota & { exhausted: boolean }> => {
      if (deps.quota) {
        const used = await deps.quota(tenant, { fresh });
        return {
          usedPercent: Math.round((used.usedTokens / used.monthlyTokens) * 1000) / 10,
          monthlyTokens: used.monthlyTokens,
          exhausted: used.exhausted,
        };
      }
      const now = new Date();
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
      let used = 0;
      for (const tracked of await deps.tasks.all(tenant)) {
        if (tracked.status === 'failed' || tracked.status === 'cancelled') continue;
        const task = await deps.task(tracked.task);
        if (!task || task.createdAt < month) continue;
        if (originOf(task.service.capability.id) === 'assistant') continue;
        used += (task.usage.inputTokens ?? 0) + (task.usage.outputTokens ?? 0);
      }
      const setting = deps.settings.effective(tenant)[quotaSettingKey]?.value;
      const limit = typeof setting === 'number' && setting > 0 ? setting : defaultMonthlyTokens;
      return {
        usedPercent: Math.round((used / limit) * 1000) / 10,
        monthlyTokens: limit,
        exhausted: used >= limit,
      };
    };

    const quotaView = ({ usedPercent, monthlyTokens }: PlaygroundQuota): PlaygroundQuota => ({
      usedPercent,
      monthlyTokens,
    });

    const stored = async (
      tenant: string,
      file: Exclude<PlaygroundFile, string>,
    ): Promise<{ path: string; mediaType: string; body: Uint8Array }> => {
      const upload =
        'sample' in file
          ? {
              name: sampleFile.name,
              mediaType: sampleFile.mediaType,
              body: new TextEncoder().encode(sampleFile.text),
            }
          : {
              name: file.name,
              mediaType: file.mediaType ?? 'application/octet-stream',
              body: new Uint8Array(Buffer.from(file.data, 'base64')),
            };
      if (upload.body.byteLength > maxUploadBytes)
        throw new BlobError('too_large', `files are limited to ${maxUploadBytes} bytes`);
      const path = `${uploadFolder}/${crypto.randomUUID()}/${safeSegment(upload.name)}`;
      await deps.blobs.put({ tenant, path }, upload.body, upload.mediaType);
      return { path, mediaType: upload.mediaType, body: upload.body };
    };

    // A file is the run's input: text as it is, PDF and Word read to text by the same intake as a
    // question's files, checked by content first (ADR 0077).
    const fileParts = async (
      principal: Principal,
      tenant: string,
      file: PlaygroundFile,
    ): Promise<
      | { parts: DraftInputPart[]; uploaded?: string }
      | { path: string; message: string; status?: 400 | 413 | 415 | 422 | 504 }
    > => {
      // Only a file the playground stored itself: never another place in the organisation's blobs,
      // such as a person's kept documents under `users/` (ADR 0077).
      const ours = pathIn(file, uploadFolder);
      const found = ours ? await deps.blobs.get({ tenant, path: file }) : undefined;
      if (typeof file === 'string' && !found)
        return { path: 'input.file', message: `no file ${file}` };
      const saved = found
        ? { path: found.info.path, mediaType: found.info.contentType, body: found.body }
        : await stored(tenant, file as Exclude<PlaygroundFile, string>);
      const uploaded = found ? {} : { uploaded: saved.path };
      const name = saved.path.slice(saved.path.lastIndexOf('/') + 1);
      const type = saved.mediaType.split(';')[0]?.trim().toLowerCase() ?? '';
      // A file it refuses is not kept; the one it reads stays as the run's input until the run ends.
      const refuse = async (refused: { message: string; status: 400 | 413 | 415 | 422 | 504 }) => {
        if (!found) await deps.blobs.delete({ tenant, path: saved.path });
        return { path: 'input.file', message: refused.message, status: refused.status };
      };
      const wrong = checkContent(name, type, saved.body);
      if (wrong) return refuse(wrong);
      if (convertedTypes.includes(type)) {
        const intake = await deps.uploads.store(
          principal,
          [{ name, mediaType: type, body: saved.body }],
          'playground',
        );
        const read = await intake.parts;
        // The run's input is the text, so the intake's copy and its reading go at once.
        await intake.discard();
        if (!('parts' in read)) return refuse(read);
        const text = read.parts.flatMap((p) => (p.body.kind === 'text' ? [p.body.text] : []));
        return { ...uploaded, parts: [{ kind: 'text', text: text.join('\n\n') }] };
      }
      if (!textual(saved.mediaType))
        return { ...uploaded, parts: [{ kind: 'file', blob: saved.path }] };
      // The intake's limit on text, as for a question's files (ADR 0077).
      const text = new TextDecoder().decode(saved.body);
      if (text.length > attachedTextLimit)
        return refuse({
          message: `${name} holds ${text.length} characters of text; a run can take at most ${attachedTextLimit}.`,
          status: 422,
        });
      return { ...uploaded, parts: [{ kind: 'text', text }] };
    };

    // The question's files in the builder's preview: checked and read as a real question's are, and
    // given to the run whole. The preview keeps no conversation, so a file too long to read whole is
    // refused with `document_too_long` as a question without one is (#1170).
    const questionFiles = async (
      principal: Principal,
      definitions: Prepared['definitions'],
      files: PlaygroundQuestionFile[],
    ): Promise<
      | { parts: DraftInputPart[]; read?: QuestionReading['files'] }
      | { status: 400 | 413 | 415 | 422 | 504; error: { path: string; message: string } }
    > => {
      const refused = (status: 400 | 413 | 415 | 422 | 504, message: string, at = 0) => ({
        status,
        error: { path: `input.files.${at}`, message },
      });
      const accepted = definitions.map((d) => runtimeDocumentTypes(d.definition.spec));
      const documents: RuntimeDocument[] = [];
      for (const [at, file] of files.entries()) {
        const type = file.mediaType.split(';')[0]?.trim().toLowerCase() ?? '';
        if (!accepted.every((types) => types.includes(type)))
          return refused(415, `${file.name}: the service takes no ${type} files`, at);
        const body = new Uint8Array(Buffer.from(file.data, 'base64'));
        if (body.byteLength > documentLimits.maxBytes)
          return refused(413, `${file.name} is larger than ${documentLimits.maxBytes} bytes`, at);
        const wrong = checkContent(file.name, type, body);
        if (wrong) return refused(wrong.status, wrong.message, at);
        documents.push({ name: file.name, mediaType: type, body });
      }
      const intake = await deps.uploads.store(principal, documents, 'playground');
      const read = await intake.parts;
      // The run's input is the text, so the intake's copies and their readings go at once.
      await intake.discard();
      if (!('parts' in read)) return refused(read.status, read.message);
      return {
        parts: read.parts.map((part) => ({ kind: 'read', part })),
        ...(read.read?.length ? { read: read.read } : {}),
      };
    };

    app.get('/tenants/:tenant/playground/options', async (c) => {
      const g = await guard(c);
      if (g instanceof Response) return g;
      const [policy, listed, sets, quota] = await Promise.all([
        readBlockPolicy(deps.configEntries, g.tenant),
        deps.definitions.list(g.tenant),
        deps.evalStores.testSets.list(g.tenant),
        quotaOf(g.tenant),
      ]);
      const takes = takesInstructionsIn(strategyCatalogue(deps.plugins.strategies));
      const unordered = await Promise.all(
        listed
          .filter((d) => d.kind === 'Service')
          .map(async ({ id }) => {
            const versions = await deps.definitions.versions('Service', g.tenant, id);
            const latest = versions.at(-1);
            const latestSpec = record(record(latest?.definition).spec);
            const pointers = environmentViews(
              await environmentsOf(deps.configEntries, g.tenant, id),
              latest?.version,
            );
            return {
              id,
              name: text(record(latest?.definition.metadata).name) ?? id,
              chat: record(latestSpec.exposure).chat === true,
              exampleQuestions: questionsIn(latestSpec.exampleQuestions, requestLocale()),
              versions: (
                await Promise.all(
                  versions.map(async (v) => {
                    const fields = await deps.drafts.inputFields(
                      g.principal,
                      g.tenant,
                      v.definition,
                    );
                    const spec = record(record(v.definition).spec);
                    const rawVariants = Array.isArray(spec.variants) ? spec.variants : [];
                    const variants = await Promise.all(
                      variantsIn(v.definition, requestLocale()).map(async (variant) => {
                        const raw = rawVariants
                          .map(record)
                          .find((r) => r.id === variant.id)?.strategy;
                        const strategy = raw
                          ? await describeStrategy(g.tenant, raw, takes)
                          : undefined;
                        return strategy ? { ...variant, strategy } : variant;
                      }),
                    );
                    const strategy = await describeStrategy(g.tenant, spec.strategy, takes);
                    const environments = pointers
                      .filter((p) => p.version === v.version)
                      .map((p) => p.name);
                    return {
                      version: v.version,
                      draft: false,
                      inUse: environments.includes(productionEnvironment),
                      ...(environments.length ? { environments } : {}),
                      setup: versionSetup(v.definition),
                      ...(strategy ? { strategy } : {}),
                      ...(variants.length ? { variants } : {}),
                      ...(fields.length ? { inputFields: fields } : {}),
                    };
                  }),
                )
              ).reverse(),
              latestVersion: latest?.version ?? 0,
            };
          }),
      );
      const services = unordered.sort(
        (a, b) => Number(b.chat) - Number(a.chat) || a.name.localeCompare(b.name, 'nb'),
      );
      const testSets = sets.map((set) => ({
        id: set.metadata.id,
        name: set.metadata.name,
        cases: set.spec.cases.length,
        ...(set.spec.service ? { service: set.spec.service } : {}),
      }));
      const skills = (
        await Promise.all(
          listed
            .filter((d) => d.kind === 'Skill')
            .map(async ({ id }) => {
              const found = await deps.definitions.get('Skill', g.tenant, id);
              return found
                ? [
                    {
                      id,
                      name: text(record(found.definition.metadata).name) ?? id,
                      version: found.version,
                      ref: `${id}@${found.version}`,
                    },
                  ]
                : [];
            }),
        )
      ).flat();
      const tenantModels = modelsForTenant(deps, g.tenant, g.operator);
      const modelNames = modelDisplayNames(tenantModels);
      const options: PlaygroundOptions = {
        services,
        models: tenantModels.map((m) => {
          const v = verdict(policy, 'model', m.id, m.residency);
          return {
            id: m.id,
            name: modelNames.get(m.id) ?? m.id,
            dataLocation: m.residency,
            status: v.status,
            ...(v.policy ? { policy: v.policy } : {}),
            ...(isCandidate(deps.catalog, m.id) ? { candidate: true } : {}),
            price: publicPrice(deps.prices, m.id),
          };
        }),
        datasets: [...deps.knowledge.datasets()]
          .filter(([, d]) => !d.tenants || d.tenants.includes(g.tenant))
          .map(([id, d]) => {
            const dataLocation = datasetDataLocation(deps.plugins, id) ?? d.residency;
            return {
              id,
              name: d.name ?? id,
              dataLocation,
              status: verdict(policy, 'dataset', id, dataLocation).status,
            };
          }),
        skills,
        blocks: [...deps.plugins.guardrails.keys()].map((id) => ({
          id,
          name: id,
          kind: 'guardrail' as const,
          status: verdict(policy, 'guardrail', id, null).status,
        })),
        testSets,
        outputs: ['text', 'fields'],
        quota: quotaView(quota),
      };
      return c.json(options);
    });

    type Guarded = { principal: Principal; tenant: string; operator: boolean };
    interface Prepared {
      request: PlaygroundRunRequest;
      definitions: {
        name: PlaygroundSetupName;
        setup: PlaygroundSetup;
        definition: Record<string, unknown>;
        files: Record<string, string>;
      }[];
      parts: DraftInputPart[];
      uploaded?: string;
      /** The question's files the worker read while it waited: the run's reading step (#1316). */
      reading?: QuestionReading;
    }

    const prepare = async (c: Context, g: Guarded): Promise<Prepared | Response> => {
      // The question's own time: a reading step counts from it, not from the run (#1316).
      const askedAt = Date.now();
      const parsed = runSchema.safeParse(await c.req.json().catch(() => undefined));
      if (!parsed.success)
        return c.json(
          {
            type: 'about:blank',
            title: 'Invalid request',
            status: 400,
            errors: parsed.error.issues.map((i) => ({
              path: i.path.join('.'),
              message: i.message,
            })),
          },
          400,
          { 'content-type': 'application/problem+json' },
        );
      const request = parsed.data as PlaygroundRunRequest;
      const named: [PlaygroundSetupName, PlaygroundSetup][] = [
        ['setup', request.setup],
        ...(request.compareWith
          ? [['compareWith', request.compareWith] as [PlaygroundSetupName, PlaygroundSetup]]
          : []),
      ];
      const policy = await readBlockPolicy(deps.configEntries, g.tenant);
      const definitions: Prepared['definitions'] = [];
      for (const [name, setup] of named) {
        const definition = await built(g.tenant, setup);
        if (!definition.ok)
          return c.json(
            {
              type: 'about:blank',
              title: 'Invalid setup',
              status: 422,
              errors: [{ path: `${name}.${definition.path}`, message: definition.message }],
            },
            422,
            { 'content-type': 'application/problem+json' },
          );
        const refused = refusalOf(policy, definition.definition);
        if (refused) {
          const refusal: PlaygroundRefusal = {
            type: 'about:blank',
            title: `${refused.block} kan ikke brukes i prøveområdet`,
            status: 403,
            setup: name,
            policy: refused,
          };
          return c.json(refusal, 403, { 'content-type': 'application/problem+json' });
        }
        const ungranted = await ungrantedPresetModels(deps, definition.definition);
        if (ungranted.length)
          return c.json(
            {
              type: 'about:blank',
              title: 'Invalid setup',
              status: 422,
              errors: ungranted.map((e) => ({ path: `${name}.${e.path}`, message: e.message })),
            },
            422,
            { 'content-type': 'application/problem+json' },
          );
        definitions.push({
          name,
          setup,
          definition: definition.definition,
          files: definition.files,
        });
      }
      if ('fields' in request.input)
        return {
          request,
          definitions,
          parts: request.input.text ? [{ kind: 'text', text: request.input.text }] : [],
        };
      if ('text' in request.input) {
        const question: DraftInputPart = { kind: 'text', text: request.input.text };
        if (!request.input.files) return { request, definitions, parts: [question] };
        const read = await questionFiles(g.principal, definitions, request.input.files);
        if (!('parts' in read)) return problem(c, read.status, 'Invalid input', [read.error]);
        return {
          request,
          definitions,
          parts: [question, ...read.parts],
          ...(read.read
            ? { reading: { waitedMs: Math.max(0, Date.now() - askedAt), files: read.read } }
            : {}),
        };
      }
      try {
        const found = await fileParts(g.principal, g.tenant, request.input.file);
        if (!('parts' in found))
          return problem(c, found.status ?? 422, 'Invalid input', [
            { path: found.path, message: found.message },
          ]);
        return {
          request,
          definitions,
          parts: found.parts,
          ...(found.uploaded ? { uploaded: found.uploaded } : {}),
        };
      } catch (error) {
        if (!(error instanceof BlobError)) throw error;
        return error.code === 'too_large'
          ? problem(c, 413, 'Filen er for stor til å prøves her.', [
              { path: 'input.file', message: error.message },
            ])
          : problem(c, 422, 'Filen kan ikke brukes.', [
              { path: 'input.file', message: error.message },
            ]);
      }
    };

    const runOne = (
      g: Guarded,
      prepared: Prepared,
      d: Prepared['definitions'][number],
      onEvent?: (event: Event) => void,
    ) =>
      deps.drafts.run({
        principal:
          g.operator && candidatesIn(deps.catalog, d.definition).length > 0
            ? withCandidateTrial(g.principal)
            : g.principal,
        tenant: g.tenant,
        definition: withAnswerLanguage(d.definition, prepared.request.answerLanguage),
        files: d.files,
        parts: prepared.parts,
        origin: 'playground',
        ...(d.setup.service?.variant ? { variant: d.setup.service.variant } : {}),
        input: 'fields' in prepared.request.input ? prepared.request.input.fields : {},
        ...(prepared.request.history ? { history: prepared.request.history } : {}),
        ...(prepared.request.leftOut?.length
          ? { data: { leftOut: { documents: prepared.request.leftOut } } }
          : {}),
        ...(onEvent ? { onEvent } : {}),
        ...(prepared.reading ? { reading: prepared.reading } : {}),
      });

    const modelPath = /^spec\.(model($|\.)|variants\[\d+\]\.(model|strategy)$)/;
    const datasetPath = /^spec\.(knowledge($|\.)|variants\[\d+\]\.filters($|\.))/;

    const outdatedOf = async (
      g: Guarded,
      outcome: DraftRunFailure,
      name: PlaygroundSetupName,
      setup: PlaygroundSetup | undefined,
    ) => {
      const chosen = setup?.service;
      if (outcome.status !== 422 || !chosen || chosen.version === 'draft') return undefined;
      if (outcome.errors.some((e) => e.path === 'variant' || e.path.startsWith('parts')))
        return undefined;
      if (setup?.model && outcome.errors.some((e) => modelPath.test(e.path))) return undefined;
      if (setup?.datasets && outcome.errors.some((e) => datasetPath.test(e.path))) return undefined;
      if (setup?.instructions && outcome.errors.some((e) => e.path.includes('instructions')))
        return undefined;
      const version = chosen.version;
      const latest =
        (await deps.definitions.versions('Service', g.tenant, chosen.id)).at(-1)?.version ??
        version;
      const first = outcome.errors[0];
      const params = {
        service: chosen.id,
        version,
        latest,
        problem: first ? (first.path ? `${first.path}: ${first.message}` : first.message) : '',
      };
      return {
        type: definitionOutdatedType,
        title:
          latest > version
            ? t('problems.definitionOutdated', params)
            : t('problems.definitionOutdatedNewest', params),
        status: 422 as const,
        setup: name,
        service: chosen.id,
        version,
        latestVersion: latest,
        errors: outcome.errors.map((e) => ({ ...e, path: `${name}.${e.path}` })),
      };
    };

    const failureOf = async (
      g: Guarded,
      outcome: DraftRunFailure,
      name: PlaygroundSetupName,
      setup?: PlaygroundSetup,
    ): Promise<{
      status: DraftRunFailure['status'];
      body: unknown;
      headers: Record<string, string>;
    }> => {
      const headers: Record<string, string> = { 'content-type': 'application/problem+json' };
      const outdated = await outdatedOf(g, outcome, name, setup);
      if (outdated) return { status: 422, body: outdated, headers };
      if (outcome.status === 400)
        return { status: 400, body: invalidInputProblem(outcome.errors), headers };
      if (outcome.quota) {
        const exhausted: PlaygroundQuotaExhausted = {
          type: outcome.quota.type,
          title: quotaTitle,
          status: 429,
          detail: outcome.quota.detail,
          quota: quotaView(await quotaOf(g.tenant, true)),
        };
        return {
          status: 429,
          body: exhausted,
          headers: { ...headers, 'retry-after': String(outcome.quota.retryAfterSeconds) },
        };
      }
      if (outcome.status === 502) {
        const code = outcome.code ?? 'model_error';
        const detailed = requireRight(g.principal, g.tenant, 'manage-services').ok;
        const unavailable: PlaygroundUnavailable = {
          type: playgroundUnavailableType,
          status: 502,
          title:
            code === 'model_error'
              ? t('services.modelUnavailable')
              : `${failureReason({ code, ...(outcome.step ? { step: outcome.step } : {}) })} ${t('services.notCounted')}`,
          setup: name,
          code,
          ...(outcome.step ? { step: outcome.step } : {}),
          ...(detailed && outcome.errors[0]?.message ? { detail: outcome.errors[0].message } : {}),
          ...(outcome.task ? { runId: outcome.task } : {}),
        };
        return { status: 502, body: unavailable, headers };
      }
      return {
        status: outcome.status,
        body: {
          type: 'about:blank',
          title: outcome.status === 403 ? 'Forbidden' : 'Invalid setup',
          status: outcome.status,
          errors: outcome.errors.map((e) => ({ ...e, path: `${name}.${e.path}` })),
        },
        headers,
      };
    };

    const mayDetail = (g: Guarded) => requireRight(g.principal, g.tenant, 'manage-services').ok;

    app.post('/tenants/:tenant/playground/runs', async (c) => {
      const g = await guard(c);
      if (g instanceof Response) return g;
      const prepared = await prepare(c, g);
      if (prepared instanceof Response) return prepared;
      const { definitions, uploaded } = prepared;
      const outcomes: DraftRunOutcome[] = await Promise.all(
        definitions.map((d) => runOne(g, prepared, d)),
      );
      if (uploaded && outcomes.some((o) => !o.ok))
        await deps.blobs.delete({ tenant: g.tenant, path: uploaded });
      for (const [i, outcome] of outcomes.entries()) {
        if (outcome.ok) continue;
        const failed = await failureOf(
          g,
          outcome,
          definitions[i]?.name ?? 'setup',
          definitions[i]?.setup,
        );
        return c.json(failed.body, failed.status, failed.headers);
      }
      const results = await Promise.all(
        outcomes.map((o, i) =>
          resultOf(o as DraftRunSuccess, definitions[i]?.setup.output ?? 'text', mayDetail(g)),
        ),
      );
      const [first, compare] = results as [PlaygroundResult, PlaygroundResult | undefined];
      const response: PlaygroundRunResponse = {
        ...first,
        ...(compare ? { compare } : {}),
        quota: quotaView(await quotaOf(g.tenant, true)),
      };
      return c.json(response);
    });

    app.post('/tenants/:tenant/playground/runs/stream', async (c) => {
      const g = await guard(c);
      if (g instanceof Response) return g;
      const prepared = await prepare(c, g);
      if (prepared instanceof Response) return prepared;
      const details = mayDetail(g);
      const encoder = new TextEncoder();
      let open = true;
      let begun = false;
      let started: () => void = () => undefined;
      const startedOrSettled = new Promise<void>((resolve) => (started = resolve));
      let refusal: Awaited<ReturnType<typeof failureOf>> | undefined;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          const send = (event: string, data: unknown) => {
            if (!open) return;
            try {
              controller.enqueue(
                encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
              );
            } catch {
              open = false;
            }
          };
          const forward = (setup: PlaygroundSetupName, mapper: RunMapper, changes: RunChange[]) => {
            for (const change of changes) {
              if (change.kind === 'step') send('step', { setup, step: change.step });
              else if (change.kind === 'remove') send('remove', { setup, id: change.id });
              else if (change.kind === 'delta')
                send('delta', { setup, text: change.text, channel: change.channel });
              else if (change.kind === 'retract') send('retract', { setup, reason: change.reason });
              else send('status', { setup, status: change.status });
            }
            if (changes.some((ch) => ch.kind !== 'delta'))
              send('stats', { setup, stats: mapper.stats() });
          };
          const work = async () => {
            const outcomes = await Promise.all(
              prepared.definitions.map(async (d) => {
                const mapper = new RunMapper({ details });
                let running = false;
                const outcome = await runOne(g, prepared, d, (event) => {
                  if (!running) {
                    running = true;
                    begun = true;
                    started();
                    send('started', { setup: d.name, runId: event.task, startedAt: event.ts });
                  }
                  forward(d.name, mapper, mapper.push(event));
                });
                if (outcome.ok)
                  send('result', {
                    setup: d.name,
                    result: await resultOf(outcome, d.setup.output, details, mapper),
                  });
                else {
                  const failed = await failureOf(g, outcome, d.name, d.setup);
                  if (failed.status === 429) refusal ??= failed;
                  send('failed', { setup: d.name, problem: failed.body });
                }
                return outcome;
              }),
            );
            started();
            if (prepared.uploaded && outcomes.some((o) => !o.ok))
              await deps.blobs.delete({ tenant: g.tenant, path: prepared.uploaded });
            send('done', { quota: quotaView(await quotaOf(g.tenant, true)) });
          };
          work()
            .catch((error: unknown) =>
              send('failed', {
                setup: 'setup',
                problem: {
                  type: playgroundUnavailableType,
                  status: 502,
                  title: t('services.modelUnavailable'),
                  setup: 'setup',
                  code: 'strategy_error',
                  ...(details && error instanceof Error ? { detail: error.message } : {}),
                },
              }),
            )
            .finally(() => {
              started();
              if (!open) return;
              open = false;
              controller.close();
            });
        },
        cancel: () => {
          open = false;
        },
      });
      await startedOrSettled;
      if (refusal && !begun) {
        open = false;
        return c.json(refusal.body, 429, refusal.headers);
      }
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          'x-accel-buffering': 'no',
        },
      });
    });
  },
});
