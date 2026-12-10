import { timingSafeEqual } from 'node:crypto';
import { hasher } from '@genai/crypto-policy/node';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  boardMarks,
  cardEffects,
  colorSchemes,
  definitionIdPattern,
  demoBriefMaxChars,
  demoDensities,
  demoMaxMinutes,
  demoPagePattern,
  demoVoiceOf,
  demoVoiceProviders,
  densityProblem,
  diagramText,
  filmStyleProblem,
  filmStyles,
  maxCostCapUsd,
  sceneProblem,
  secretPathIn,
  sectionMusics,
  stepEffects,
  stepSoundProblem,
  type DemoVoiceProvider,
  type Principal,
} from '@genai/contracts';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  appendVersion,
  platformScope,
  type ConfigEntry,
  type ConfigEntryStore,
} from './config-store.js';
import { isOperator } from './rights.js';

export const demoKind = 'demo';
export const recordingKind = 'demo-recording';
export const demoSeedActor = 'platform:seed';
export const recorderActor = 'recorder';

export const demoApps = ['portal', 'console', 'service-app'] as const;
export const platformDemoApps = ['portal', 'console'] as const;
export const demoAudiences = ['municipality', 'state-agency', 'internal'] as const;
export const recordingStatuses = ['queued', 'running', 'recorded', 'failed', 'cancelled'] as const;
export const settingsKind = 'demo-settings';
export const settingsId = 'default';

export const browserCommands = [
  'find',
  'click',
  'dblclick',
  'fill',
  'type',
  'press',
  'keyboard',
  'hover',
  'focus',
  'select',
  'check',
  'uncheck',
  'scroll',
  'scrollintoview',
  'wait',
  'open',
  'back',
  'forward',
  'reload',
  'pushstate',
] as const;

export const commandFlags = [
  '--name',
  '--exact',
  '--text',
  '--timeout',
  '--load',
  '--url',
] as const;

const flagsAllowed = (c: string[]) =>
  c.slice(1).every((p) => !p.startsWith('-') || (commandFlags as readonly string[]).includes(p));

export const demoIdPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
const languageTag = /^[a-z]{2,3}(?:-[A-Z]{2})?$/;

const isHttps = (value: string) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
  } catch {
    return false;
  }
};

const command = z
  .array(z.string().max(500))
  .min(1)
  .max(20)
  .refine((c) => (browserCommands as readonly string[]).includes(c[0] ?? ''), {
    message: `a command starts with one of ${browserCommands.join(', ')}`,
  })
  .refine(flagsAllowed, {
    message: `a command takes only the flags ${commandFlags.join(', ')}`,
  })
  .refine((c) => c[0] !== 'open' || isHttps(c[1] ?? ''), {
    message: 'open needs an https or localhost URL',
  });

const focus = z
  .array(z.string().trim().min(1).max(200))
  .min(2)
  .max(3)
  .refine(
    ([kind, , name]) =>
      kind === 'role' || (['text', 'label', 'css'].includes(kind ?? '') && name === undefined),
    {
      message:
        'focus is [role, <role>, <name>], [text, <text>], [label, <label>] or [css, <selector>]',
    },
  );

export const demoCard = z.strictObject({
  title: z.string().trim().min(1).max(80),
  subtitle: z.string().trim().min(1).max(120).optional(),
  presenter: z.string().trim().min(1).max(120).optional(),
});

const provider = z.enum(
  demoVoiceProviders.map((p) => p.id) as [DemoVoiceProvider, ...DemoVoiceProvider[]],
);

const spoken = z.partialRecord(provider, z.string().trim().min(1).max(1000));

const respellings = z.partialRecord(
  provider,
  z
    .record(z.string().trim().min(1).max(60), z.string().trim().min(1).max(120))
    .refine((words) => Object.keys(words).length <= 100, {
      message: 'a provider takes at most 100 respelled words',
    }),
);

export const musicBeds = ['pulse'] as const;

const sceneText = (max: number) => z.string().trim().min(1).max(max);

const itemOf = (length: number) =>
  z.union([
    sceneText(length),
    z.strictObject({ text: sceneText(length), cue: sceneText(40).optional() }),
  ]);

const sceneItem = itemOf(80);
const diagramItem = itemOf(diagramText);

const sceneShapes = z.discriminatedUnion('template', [
  z.strictObject({
    template: z.literal('title'),
    title: sceneText(80).optional(),
    logo: z.boolean().optional(),
    subtitle: sceneText(120).optional(),
    centre: sceneText(40).optional(),
    items: z.array(sceneItem).min(1).max(6).optional(),
    base: sceneText(120).optional(),
    reveal: z.boolean().optional(),
  }),
  z.strictObject({
    template: z.literal('screen'),
    title: sceneText(80),
    question: sceneText(80).optional(),
    series: z.strictObject({ n: z.number(), of: z.number() }).optional(),
  }),
  z.strictObject({
    template: z.literal('board'),
    title: sceneText(80),
    columns: z
      .array(
        z.strictObject({
          title: sceneText(60),
          mark: z.enum(boardMarks),
          items: z.array(sceneItem).min(1).max(8),
        }),
      )
      .min(1)
      .max(3),
  }),
  z.strictObject({
    template: z.literal('code'),
    eyebrow: sceneText(60).optional(),
    title: sceneText(60),
    text: sceneText(200).optional(),
    definition: z.string().regex(definitionIdPattern),
    lines: z.number().int().min(3).max(14).optional(),
  }),
  z.strictObject({
    template: z.literal('close'),
    question: sceneText(80).optional(),
    action: sceneText(40).optional(),
    address: sceneText(60),
  }),
  z.strictObject({
    template: z.literal('diagram'),
    title: sceneText(80).optional(),
    centre: sceneText(diagramText),
    parts: z.array(diagramItem).min(1).max(6),
    groups: z.array(diagramItem).min(1).max(6).optional(),
  }),
]);

const sceneFor = (reader: 'api' | 'recorder') =>
  sceneShapes.superRefine((scene, ctx) => {
    const problem = sceneProblem(scene, reader);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

export const demoScene = sceneFor('api');
export const filmScene = sceneFor('recorder');

const soundOf = <T extends readonly [string, ...string[]]>(values: T, field: string) =>
  z.enum(values, { error: (issue) => stepSoundProblem({ chapter: '', [field]: issue.input }) });

export const sceneIdPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const demoStep = z
  .strictObject({
    id: z.string().regex(sceneIdPattern, 'a scene id is a short lowercase slug').optional(),
    say: z.string().trim().min(1).max(1000),
    spoken: spoken.optional(),
    do: z.array(command).max(20).optional(),
    hold: z.number().min(0).max(10).optional(),
    chapter: z.string().trim().min(1).max(60).optional(),
    focus: focus.optional(),
    scene: filmScene.optional(),
    page: z.string().regex(demoPagePattern, 'page is a path on the demo app').optional(),
    still: z.literal(true, { error: 'still is true or left out' }).optional(),
    music: soundOf(sectionMusics, 'music').optional(),
    effect: soundOf(stepEffects, 'effect').optional(),
    cardEffect: soundOf(cardEffects, 'cardEffect').optional(),
  })
  .superRefine((step, ctx) => {
    const problem = stepSoundProblem(step);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  });

export const demoFields = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(1000).default(''),
  audience: z.array(z.enum(demoAudiences)).max(demoAudiences.length).default([]),
  language: z.string().regex(languageTag, 'language must be a tag like nb-NO'),
  voice: z
    .string()
    .regex(/^[A-Za-z0-9-]+$/, 'voice must be a voice name like nb-NO-PernilleNeural'),
  viewport: z
    .tuple([z.number().int().min(320).max(3840), z.number().int().min(320).max(3840)])
    .optional(),
  app: z.enum(demoApps),
  service: z.string().regex(definitionIdPattern, 'service is the id of a service').optional(),
  path: z
    .string()
    .regex(/^\/\S*$/, 'path starts with / and has no spaces')
    .max(500),
  signedIn: z.boolean().optional(),
  ready: z.string().trim().min(1).max(200).optional(),
  intro: demoCard.optional(),
  outro: demoCard.optional(),
  respell: respellings.optional(),
  music: z.enum(musicBeds).optional(),
  exampleData: z.boolean().optional(),
  scrub: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  colorScheme: z.enum(colorSchemes).optional(),
  style: z.enum(filmStyles, { error: (issue) => filmStyleProblem(issue.input) }).optional(),
  density: z.enum(demoDensities, { error: (issue) => densityProblem(issue.input) }).optional(),
  claims: z
    .array(
      z.strictObject({
        text: z.string().trim().min(1).max(300),
        source: z.string().trim().max(500).optional(),
      }),
    )
    .max(20)
    .optional(),
  steps: z.array(demoStep).min(1).max(50),
});

export const demoSpec = demoFields.superRefine((spec, ctx) => {
  if (spec.app === 'service-app' && spec.service === undefined)
    ctx.addIssue({
      code: 'custom',
      path: ['service'],
      message: "a demo of a service's app names the service",
    });
  if (spec.app !== 'service-app' && spec.service !== undefined)
    ctx.addIssue({
      code: 'custom',
      path: ['service'],
      message: "only a demo of a service's app names a service",
    });
  if (spec.app === 'service-app' && spec.exampleData)
    ctx.addIssue({
      code: 'custom',
      path: ['exampleData'],
      message:
        "a service's app has no example data mode; it is recorded against the service itself",
    });
  const ids = spec.steps.flatMap((s) => (s.id ? [s.id] : []));
  if (new Set(ids).size !== ids.length)
    ctx.addIssue({ code: 'custom', path: ['steps'], message: 'each scene id is used once' });
  const path = secretPathIn(spec);
  if (path)
    ctx.addIssue({
      code: 'custom',
      path: path.split('.'),
      message: 'this looks like a key or token; keys belong in Key Vault, never in a demo',
    });
});

export type DemoSpec = z.infer<typeof demoSpec>;
export type DemoApp = (typeof demoApps)[number];

export const recordingFailure = z.strictObject({
  step: z.number().int().min(0),
  command: z.string().max(1000).optional(),
  message: z.string().max(2000),
});

export const recordingStart = z.strictObject({
  genkiVersion: z.string().trim().min(1).max(100),
  narrated: z.boolean(),
  recording: z.uuid().optional(),
});

export const recordingRequest = z
  .strictObject({
    upTo: z.number().int().min(1).max(50).optional(),
    editOf: z.uuid().optional(),
    instruction: z.string().trim().min(1).max(2000).optional(),
    costCapUsd: z.number().positive().max(maxCostCapUsd).optional(),
    retakeOf: z.uuid().optional(),
    retakeSteps: z
      .array(z.number().int().min(1).max(50))
      .min(1)
      .max(50)
      .refine((steps) => new Set(steps).size === steps.length, {
        message: 'each step is retaken once',
      })
      .optional(),
  })
  .refine((r) => (r.retakeOf === undefined) === (r.retakeSteps === undefined), {
    message: 'retakeOf and retakeSteps go together',
    path: ['retakeSteps'],
  })
  .refine((r) => r.retakeOf === undefined || (r.upTo === undefined && r.editOf === undefined), {
    message: 'a retake replaces steps of a whole film, without upTo or editOf',
    path: ['retakeOf'],
  })
  .refine((r) => (r.editOf === undefined) === (r.instruction === undefined), {
    message: 'editOf and instruction go together',
    path: ['instruction'],
  })
  .refine((r) => r.editOf === undefined || r.upTo === undefined, {
    message: 'an edit is of the whole film, without upTo',
    path: ['upTo'],
  })
  .refine((r) => r.editOf === undefined || r.costCapUsd !== undefined, {
    message: 'an edit calls the AI director and needs costCapUsd, the approved cost',
    path: ['costCapUsd'],
  })
  .refine((r) => r.upTo === undefined || r.costCapUsd === undefined, {
    message: 'a trial is silent and takes no costCapUsd',
    path: ['costCapUsd'],
  });

export const demoSettings = z.strictObject({
  voice: z
    .string()
    .regex(/^[A-Za-z0-9-]+$/, 'voice must be a voice name like nb-NO-PernilleNeural'),
  viewport: z.tuple([z.number().int().min(320).max(3840), z.number().int().min(320).max(3840)]),
  tenant: z
    .string()
    .regex(/^\d{9}$/, 'the test organisation is an org number of 9 digits')
    .nullable(),
  login: z.string().trim().min(1).max(200),
  retentionDays: z.number().int().min(7).max(365),
  writerDailyTokens: z.number().int().min(0).max(2_000_000),
});

export type DemoSettings = z.infer<typeof demoSettings>;

export const defaultDemoSettings: DemoSettings = {
  voice: 'nb-NO-PernilleNeural',
  viewport: [1920, 1080],
  tenant: null,
  login: 'recorder',
  retentionDays: 90,
  writerDailyTokens: 100_000,
};

const words = z.array(z.string().max(80)).max(20);

export const lineScore = z.strictObject({
  step: z.number().int().min(1).max(50),
  takes: z.number().int().min(1).max(4),
  score: z.number().int().min(0).max(1000),
  missing: words,
  extra: words,
  keyTermsMissing: words,
  wordsPerSecond: z.number().min(0).max(20).optional(),
});

const lufs = z.number().min(-120).max(10);

export const soundReport = z.strictObject({
  voice: lufs.optional(),
  music: lufs.optional(),
  mix: lufs,
  peak: lufs,
});

export const recordingFinish = z.strictObject({
  status: z.enum(['recorded', 'failed']),
  seconds: z.number().min(0).max(3600).optional(),
  failure: recordingFailure.optional(),
  costUsd: z.number().min(0).max(1000).optional(),
  lines: z.array(lineScore).max(50).optional(),
  sound: soundReport.optional(),
});

export interface RecordingFile {
  name: string;
  size: number;
  contentType: string;
}

export interface RecordingSpec {
  demo: string;
  demoVersion: number;
  genkiVersion: string;
  status: (typeof recordingStatuses)[number];
  steps: number;
  narrated: boolean;
  voice?: string;
  startedAt: string;
  finishedAt?: string;
  seconds?: number;
  files: RecordingFile[];
  failure?: z.infer<typeof recordingFailure>;
  requestedBy?: string;
  upTo?: number;
  cancelledBy?: string;
  editOf?: string;
  instruction?: string;
  costCapUsd?: number;
  requesterAdmitted?: boolean;
  costUsd?: number;
  lines?: z.infer<typeof lineScore>[];
  sound?: z.infer<typeof soundReport>;
  retakeOf?: string;
  retakeSteps?: number[];
}

export const recordingFileTypes: Record<string, { contentType: string; maxBytes: number }> = {
  'demo.mp4': { contentType: 'video/mp4', maxBytes: 100 * 1024 * 1024 },
  'demo.srt': { contentType: 'application/x-subrip', maxBytes: 256 * 1024 },
  'poster.jpg': { contentType: 'image/jpeg', maxBytes: 2 * 1024 * 1024 },
  'contact.jpg': { contentType: 'image/jpeg', maxBytes: 2 * 1024 * 1024 },
  'sample.mp3': { contentType: 'audio/mpeg', maxBytes: 1024 * 1024 },
  'capture.mp4': { contentType: 'video/mp4', maxBytes: 100 * 1024 * 1024 },
  'events.json': { contentType: 'application/json', maxBytes: 2 * 1024 * 1024 },
  'edl.json': { contentType: 'application/json', maxBytes: 2 * 1024 * 1024 },
};

export const editSources = ['capture.mp4', 'events.json', 'edl.json'] as const;

const screenshotFile = /^(failed-)?step-(\d{1,2})\.png$/;
const roundFile = /^(edl-round-[0-3]|review-round-[1-3]|voice-[0-9a-f]{16}\.words)\.json$/;
const voiceClip = /^voice-[0-9a-f]{16}\.mp3$/;

export const recordingFileType = (name: string) =>
  recordingFileTypes[name] ??
  (screenshotFile.test(name)
    ? { contentType: 'image/png', maxBytes: 5 * 1024 * 1024 }
    : roundFile.test(name)
      ? { contentType: 'application/json', maxBytes: 2 * 1024 * 1024 }
      : voiceClip.test(name)
        ? { contentType: 'audio/mpeg', maxBytes: 2 * 1024 * 1024 }
        : undefined);

export const voiceSampleKind = 'demo-voice-sample';
export const voiceSampleStatuses = ['queued', 'ready', 'failed'] as const;
export const voiceSampleMaxBytes = 1024 * 1024;

export interface VoiceSampleSpec {
  voice: string;
  status: (typeof voiceSampleStatuses)[number];
  requestedBy?: string;
  requestedAt?: string;
  costCapUsd?: number;
  costUsd?: number;
  size?: number;
  finishedAt?: string;
  failure?: string;
}

export const voiceSampleRequest = z.strictObject({
  costCapUsd: z.number().positive().max(maxCostCapUsd).optional(),
});

export const voiceSampleFailure = z.strictObject({ message: z.string().trim().min(1).max(2000) });

export const voiceSampleCost = z.coerce.number().min(0).max(1000);

export const voiceSampleBlobPath = (voice: string) => `demos/voices/${voice}/sample.mp3`;

export const latestVoiceSample = async (store: ConfigEntryStore, voice: string) =>
  (await store.history(voiceSampleKind, platformScope, voice)).at(-1) as
    ConfigEntry<VoiceSampleSpec> | undefined;

export const demoDraftRequest = z
  .strictObject({
    description: z
      .string()
      .trim()
      .min(1)
      .max(demoBriefMaxChars)
      .refine(
        (text) => !secretPathIn(text),
        'this looks like a key or token; keys belong in Key Vault, never in a demo',
      ),
    app: z.enum(demoApps).optional(),
    service: z.string().regex(definitionIdPattern, 'service is the id of a service').optional(),
    demo: z.string().regex(demoIdPattern, 'a demo id is a lowercase slug').optional(),
    minutes: z.number().int().min(1).max(demoMaxMinutes).optional(),
  })
  .refine((r) => (r.app === 'service-app') === (r.service !== undefined), {
    message: "a draft of a service's app names the service, and only it does",
    path: ['service'],
  });

const listMark = /^\s*(?:[-*\u2022]|\d{1,3}[.)])\s+/;

export const draftLinesOf = (description: string) =>
  description
    .split(/\r?\n/)
    .map((line) => line.replace(listMark, ''))
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 50)
    .map((line) => line.slice(0, 1000));

const titleOf = (line: string) => {
  let end = line.length;
  while (end > 0 && '.!?:'.includes(line[end - 1] ?? '')) end--;
  const plain = line.slice(0, end) || line;
  if (plain.length <= 80) return plain;
  const cut = plain.slice(0, 80);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).trim();
};

const consoleWords = /\b(?:konsoll(?:en|et|er|ene)?|console|operat(?:ø|o)r(?:en|er|ene)?)\b/i;

export const draftDemo = (
  request: z.infer<typeof demoDraftRequest>,
  settings: Pick<DemoSettings, 'voice' | 'viewport'>,
): DemoSpec => {
  const lines = draftLinesOf(request.description);
  const app = request.app ?? (consoleWords.test(request.description) ? 'console' : 'portal');
  return {
    ...(app === 'service-app' && request.service ? { service: request.service } : {}),
    title: titleOf(lines[0] ?? request.description),
    description: request.description.slice(0, 1000),
    audience: [],
    language: demoVoiceOf(settings.voice)?.language ?? 'nb-NO',
    voice: settings.voice,
    viewport: settings.viewport,
    app,
    path: app === 'portal' ? '/#/' : '/',
    steps: lines.map((say) => ({ say })),
  };
};

export const isEditSource = (spec: Pick<RecordingSpec, 'status' | 'files' | 'upTo'>) =>
  spec.status === 'recorded' &&
  spec.upTo === undefined &&
  editSources.every((name) => spec.files.some((f) => f.name === name));

export const stepsDone = (spec: Pick<RecordingSpec, 'files'>) =>
  Math.max(
    0,
    ...spec.files.flatMap((f) => {
      const found = /^step-(\d{1,2})\.png$/.exec(f.name);
      return found ? [Number(found[1])] : [];
    }),
  );

export const isOpen = (spec: Pick<RecordingSpec, 'status'>) =>
  spec.status === 'queued' || spec.status === 'running';

export const recordingBlobPath = (recording: string, name: string) =>
  `demos/recordings/${recording}/${name}`;

export interface DemoProblem {
  path: string;
  message: string;
}

export const problemsOf = (error: z.ZodError): DemoProblem[] =>
  error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message }));

const appOfHost = (host: string): DemoApp | undefined =>
  platformDemoApps.find((app) => host.split('.')[0] === app);

const fromStart = (raw: Record<string, unknown>) => {
  const { start, ...rest } = raw;
  if (start === undefined || 'app' in raw || 'path' in raw) return raw;
  if (typeof start !== 'string' || !isHttps(start)) return { ...rest, start };
  const url = new URL(start);
  const app = appOfHost(url.hostname);
  return app ? { ...rest, app, path: `${url.pathname}${url.search}${url.hash}` } : raw;
};

const withStringCommands = (raw: Record<string, unknown>) =>
  Array.isArray(raw.steps)
    ? {
        ...raw,
        steps: raw.steps.map((step: unknown) => {
          const s = step as Record<string, unknown> | null;
          return s && Array.isArray(s.do)
            ? {
                ...s,
                do: s.do.map((c: unknown) =>
                  Array.isArray(c)
                    ? c.map((p: unknown) => (typeof p === 'number' ? String(p) : p))
                    : c,
                ),
              }
            : s;
        }),
      }
    : raw;

export const readDemo = (
  text: string,
): { ok: true; spec: DemoSpec } | { ok: false; errors: DemoProblem[] } => {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    return { ok: false, errors: [{ path: '', message: (error as Error).message }] };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { ok: false, errors: [{ path: '', message: 'a demo is a YAML mapping' }] };
  const parsed = demoSpec.safeParse(withStringCommands(fromStart(raw as Record<string, unknown>)));
  return parsed.success
    ? { ok: true, spec: parsed.data }
    : { ok: false, errors: problemsOf(parsed.error) };
};

export interface DemoSeed {
  id: string;
  spec: DemoSpec;
}

export const readDemoSeeds = (
  dir: string,
): { seeds: DemoSeed[]; unreadable: { file: string; errors: DemoProblem[] }[] } => {
  const seeds: DemoSeed[] = [];
  const unreadable: { file: string; errors: DemoProblem[] }[] = [];
  if (!existsSync(dir)) return { seeds, unreadable };
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()) {
    const id = basename(file, '.yaml');
    if (!demoIdPattern.test(id)) {
      unreadable.push({ file, errors: [{ path: 'id', message: 'not a lowercase slug' }] });
      continue;
    }
    const read = readDemo(readFileSync(join(dir, file), 'utf8'));
    if (read.ok) seeds.push({ id, spec: read.spec });
    else unreadable.push({ file, errors: read.errors });
  }
  return { seeds, unreadable };
};

export type DemoSeedOutcome = { id: string; state: 'created' | 'updated' | 'present' | 'kept' };

export const seedDemos = async (
  store: ConfigEntryStore,
  seeds: DemoSeed[],
  reason = 'demos/*.yaml in the repository',
): Promise<DemoSeedOutcome[]> => {
  const outcomes: DemoSeedOutcome[] = [];
  for (const seed of seeds) {
    const current = (await store.history(demoKind, platformScope, seed.id)).at(-1);
    if (current && !current.deleted && isDeepStrictEqual(current.spec, seed.spec)) {
      outcomes.push({ id: seed.id, state: 'present' });
      continue;
    }
    if (current && current.by !== demoSeedActor) {
      outcomes.push({ id: seed.id, state: 'kept' });
      continue;
    }
    await appendVersion(store, {
      kind: demoKind,
      scope: platformScope,
      id: seed.id,
      spec: seed.spec,
      deleted: false,
      by: demoSeedActor,
      reason,
      ...(current ? { ifVersion: current.version } : {}),
    });
    outcomes.push({ id: seed.id, state: current ? 'updated' : 'created' });
  }
  return outcomes;
};

export const mayViewDemos = (principal: Principal) => isOperator(principal);

export const mayEditDemos = (principal: Principal) => isOperator(principal);

export const recorderKeyDigest = (key: string) => hasher('secretDigest').update(key).digest('hex');

export const isRecorderKey = (presented: string | undefined, digest: string | undefined) => {
  if (!presented || !digest || !/^[0-9a-f]{64}$/.test(digest)) return false;
  return timingSafeEqual(
    Buffer.from(recorderKeyDigest(presented), 'hex'),
    Buffer.from(digest, 'hex'),
  );
};

export const recorderPrincipal = (tenant: string): Principal => ({
  kind: 'workload',
  issuer: 'platform',
  subject: recorderActor,
  tenant,
});

export const latestDemos = async (store: ConfigEntryStore) =>
  (await store.latest({ kind: demoKind, scope: platformScope })).filter(
    (e) => !e.deleted,
  ) as ConfigEntry<DemoSpec>[];

export const latestDemo = async (store: ConfigEntryStore, id: string) => {
  const found = (await store.history(demoKind, platformScope, id)).at(-1) as
    ConfigEntry<DemoSpec> | undefined;
  return found && !found.deleted ? found : undefined;
};

export const latestRecordings = async (store: ConfigEntryStore) =>
  (
    (await store.latest({
      kind: recordingKind,
      scope: platformScope,
    })) as ConfigEntry<RecordingSpec>[]
  ).filter((e) => !e.deleted);

export const latestSettings = async (store: ConfigEntryStore) => {
  const found = (await store.history(settingsKind, platformScope, settingsId)).at(-1) as
    ConfigEntry<DemoSettings> | undefined;
  return found && !found.deleted ? found : undefined;
};

export const settingsOf = async (store: ConfigEntryStore): Promise<DemoSettings> => ({
  ...defaultDemoSettings,
  ...(await latestSettings(store))?.spec,
});

export const latestRecording = async (store: ConfigEntryStore, id: string) => {
  const found = (await store.history(recordingKind, platformScope, id)).at(-1) as
    ConfigEntry<RecordingSpec> | undefined;
  return found && !found.deleted ? found : undefined;
};
