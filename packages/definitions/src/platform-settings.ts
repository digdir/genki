import { retentionClasses } from '@genai/kernel';
import { z } from 'zod';
import { catalogueSettings } from './settings-catalogue.js';
import type { Layer, SettingDefinition } from './settings.js';

export interface Consumer {
  package: string;
  field: string;
}

export interface PlatformSetting<T = unknown> extends SettingDefinition<T> {
  consumers: Consumer[];
}

const platformAndTenant: Layer[] = ['platform', 'tenant'];

/** Heavy knowledge work runs only inside this window, Europe/Oslo time (ADR 0042, "Heavy work"). */
export const defaultNightWindow = '01:00-06:00';
export const nightWindowPattern = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
/** Lets heavy work run at any hour, set by an operator to fill datasets before go-live. */
export const alwaysNightWindow = 'always';
/** Work above this many chunks is heavy and waits for the night window (ADR 0042, "Heavy work"). */
export const defaultHeavyThreshold = 100_000;
export const maxLanguageInstructionChars = 4000;
export const languageInstructionsSetting = (language: string) =>
  `answers.languageInstructions.${language}`;

const setting = <T>(
  key: string,
  schema: z.ZodType<T>,
  defaultValue: T,
  category: string,
  description: string,
): PlatformSetting<T> => ({
  key,
  schema,
  default: defaultValue,
  category,
  description,
  consumers: [],
  axis: 'service',
  sensitivity: 'normal',
  settableAt: platformAndTenant,
});

const limit = <T>(...args: Parameters<typeof setting<T>>): PlatformSetting<T> => ({
  ...setting(...args),
  operatorOnly: true,
});

export const nativeSettings: PlatformSetting[] = [
  setting(
    'knowledge.switchRetentionDays',
    z.number().int().min(1).max(365),
    14,
    'knowledge',
    'Days the previous search engine copy is kept after a dataset switches engine.',
  ),
  {
    ...setting(
      'knowledge.nightWindow',
      z.union([
        z.literal(alwaysNightWindow),
        z
          .string()
          .regex(nightWindowPattern, 'written as 01:00-06:00, or always')
          .refine((window) => window.slice(0, 5) !== window.slice(6), 'starts when it ends'),
      ]),
      defaultNightWindow,
      'knowledge',
      'Hours (Europe/Oslo) in which heavy knowledge work runs: index builds, large fills and VACUUM. `always` lets it run at any hour, as before a go-live.',
    ),
    settableAt: ['platform'],
  },
  {
    ...setting(
      'knowledge.heavyThreshold',
      z.number().int().min(1).max(1_000_000_000),
      defaultHeavyThreshold,
      'knowledge',
      'Chunks above which an index build, a fill or a VACUUM is heavy work and waits for the night window.',
    ),
    settableAt: ['platform'],
  },
  setting(
    'assistant.enabled',
    z.boolean(),
    true,
    'assistant',
    'Offer the builder assistant in the service builder.',
  ),
  limit(
    'assistant.dailyTokens',
    z.number().int().min(0).max(10_000_000),
    200_000,
    'assistant',
    'Tokens the builder assistant may use per tenant each day; resets at midnight Oslo time.',
  ),
  setting(
    'assistant.model',
    z.string(),
    '',
    'assistant',
    'Catalog model the builder assistant uses; empty picks the first enabled model with tools within the allowed residency.',
  ),
  setting(
    'services.defaultModel',
    z.string(),
    '',
    'models',
    'Catalog model new services start with; empty picks the cheapest priced model the tenant may use.',
  ),
  setting(
    'models.recommended',
    z.array(z.string().min(1).max(200)).max(20),
    [],
    'models',
    'Catalog models marked as recommended where people pick a model; empty recommends the model new services start with.',
  ),
  {
    ...setting(
      'answers.writtenStandard',
      z.enum(['user', 'bokmal', 'nynorsk']),
      'user',
      'answers',
      'Written standard for answers: user matches the question (nynorsk or bokmål), or always bokmal or nynorsk. A person who reads English gets English unless the service or call sets this. A service guardrail language wins.',
    ),
    settableAt: ['platform', 'tenant', 'service', 'call'],
  },
  setting(
    'tracing.sampleRate',
    z.union([z.literal(1), z.literal(0.25), z.literal(0.1)]),
    1,
    'tracing',
    'The share of runs whose traces are sent to the tracing tool: 1, 0.25 or 0.1. Failed runs are always traced.',
  ),
  {
    ...setting(
      'answers.showSources',
      z.boolean(),
      true,
      'answers',
      'Whether answers come with the sources they are based on. Off leaves the sources and the source markers out of the answer the caller gets, streamed or not; the retrieval record of the run keeps them.',
    ),
    settableAt: ['platform', 'tenant', 'service'],
  },
  ...(
    [
      [
        'nb',
        'Svar på bokmål. Skriv klarspråk: korte setninger, aktive verb, forklar fagord første gang de brukes, og ikke bruk engelske ord når det finnes gode norske.',
        'House style for answers in bokmål, added after the service instructions.',
      ],
      [
        'nn',
        'Svar på nynorsk.',
        'House style for answers in nynorsk, added after the service instructions.',
      ],
      [
        'en',
        'Answer in English. Keep the Norwegian names of agencies, laws and services, and explain each briefly the first time it appears.',
        'House style for answers in English, added after the service instructions.',
      ],
    ] as const
  ).map(([language, text, description]): PlatformSetting => ({
    ...setting(
      `answers.languageInstructions.${language}`,
      z.string().max(maxLanguageInstructionChars),
      text,
      'answers',
      description,
    ),
    settableAt: ['platform', 'tenant', 'service'],
  })),
  setting(
    'skills.defaultPassThreshold',
    z.number().min(0).max(1),
    0.9,
    'skills',
    'Share of test cases a skill must pass to publish when its test set sets no threshold.',
  ),
  setting(
    'skills.testModel',
    z.string(),
    '',
    'skills',
    'Catalog model that runs skill test sets; empty picks the cheapest model the tenant may use.',
  ),
  setting(
    'skills.judgeModel',
    z.string(),
    '',
    'skills',
    'Catalog model that judges skill test answers; empty picks the cheapest model the tenant may use from another family.',
  ),
  setting(
    'playground.enabled',
    z.boolean(),
    true,
    'playground',
    'Offer the playground for trying services, skills and building blocks.',
  ),
  limit(
    'usage.monthlyTokens',
    z.number().int().min(1),
    50_000_000,
    'usage',
    'Tokens a tenant may use per calendar month; the playground refuses runs once it is used up.',
  ),
  limit(
    'batch.approvalLimitNok',
    z.number().min(0).max(1_000_000),
    150,
    'usage',
    'Kroner a batch run may be estimated to cost before someone who manages services must approve it with a reason; 0 turns approval off.',
  ),
  {
    ...setting(
      'retention.class',
      z.enum(retentionClasses),
      'standard',
      'retention',
      'How long prompts, answers and documents are kept after a task ends: transient 7 days, standard 90, case 365. High-risk services keep them at least 183 days, limited-risk at least 30.',
    ),
    settableAt: ['platform', 'tenant', 'service'],
  },
  setting(
    'retention.auditDays',
    z.number().int().min(183).max(3650),
    730,
    'retention',
    'Days the audit envelope of a task (ids, type, actor, usage, versions, times) is kept after it ends; never shorter than the content.',
  ),
  // ADR 0077: 365 days is a proposal, not yet confirmed by the personvernombud; operators only until
  // the upload policy (#36).
  limit(
    'uploads.keptIdleDays',
    z.number().int().min(1).max(3650),
    365,
    'retention',
    'Days a kept document («Dine dokumenter») lasts after it was last read into a turn or opened; the nightly retention job then deletes it.',
  ),
  limit(
    'usage.tenantCallsPerMinute',
    z.number().int().min(1),
    600,
    'usage',
    'Calls per minute a tenant may make across all its keys and people.',
  ),
];

export const platformSettings: PlatformSetting[] = [...catalogueSettings, ...nativeSettings];

export const platformSettingByKey = new Map(platformSettings.map((s) => [s.key, s]));
