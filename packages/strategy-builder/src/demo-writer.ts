import {
  demoBriefMaxChars,
  demoMaxMinutes,
  demoMaxSteps,
  demoStepsFor,
  type Input,
} from '@genai/contracts';
import type { InvocationContext, Strategy } from '@genai/kernel';
import { z } from 'zod';
import { untrusted } from './prompt.js';
import { platformModel, type PlatformServiceConfig } from './strategy.js';

export const demoWriterStrategyId = 'demo-writer';
export const demoWriterServiceId = 'demo-writer';
export const demoDraftMime = 'application/vnd.genai.demo-draft+json';

const currentStep = z.object({
  say: z.string(),
  chapter: z.string().optional(),
  page: z.string().optional(),
  scene: z.record(z.string(), z.unknown()).optional(),
  focus: z.array(z.string()).optional(),
});

const card = z.object({ title: z.string(), subtitle: z.string().optional() });

export const demoWriterInput = z.object({
  description: z.string().min(1).max(demoBriefMaxChars),
  app: z.enum(['portal', 'console', 'service-app']).optional(),
  minutes: z.number().int().min(1).max(demoMaxMinutes).optional(),
  screens: z.record(z.string(), z.array(z.string())),
  targets: z
    .record(
      z.string(),
      z.array(z.object({ target: z.string(), focus: z.array(z.string()).min(2).max(3) })),
    )
    .optional(),
  current: z
    .object({
      title: z.string(),
      app: z.string(),
      path: z.string(),
      intro: card.optional(),
      outro: card.optional(),
      music: z.string().optional(),
      steps: z.array(currentStep).max(50),
    })
    .optional(),
  repair: z
    .object({
      draft: z.unknown(),
      errors: z
        .array(z.object({ path: z.string(), message: z.string() }))
        .min(1)
        .max(50),
    })
    .optional(),
});

export type DemoWriterInput = z.infer<typeof demoWriterInput>;

export const demoWriterSystem = (
  instructions: string,
  screens: DemoWriterInput['screens'],
  targets: DemoWriterInput['targets'] = {},
) =>
  [
    instructions,
    ...Object.entries(screens).map(
      ([app, paths]) => `Skjermer i ${app}:\n${paths.map((p) => `- ${p}`).join('\n')}`,
    ),
    ...Object.entries(targets).map(
      ([app, list]) =>
        `Ringer i ${app}:\n${list.map((t) => `- ${t.target}: ${JSON.stringify(t.focus)}`).join('\n')}`,
    ),
  ].join('\n\n');

const sceneLine = /^\s*(?:\d{1,3}[.)]|scene\s+\d{1,3}\b)/gim;

export const briefScenesOf = (description: string) =>
  Math.min(demoMaxSteps, description.match(sceneLine)?.length ?? 0);

const lengthOf = (input: DemoWriterInput) => {
  if (input.minutes)
    return [
      `Filmen bør vare omtrent ${input.minutes} min, med rundt ${demoStepsFor(input.minutes)} steg.`,
    ];
  if (input.current) return [];
  const scenes = briefScenesOf(input.description);
  return [
    scenes > 1
      ? `Ingen lengde er valgt. Beskrivelsen har ${scenes} scener: skriv ett steg per scene.`
      : `Ingen lengde er valgt. Skriv så mange steg som beskrivelsen trenger, høyst ${demoMaxSteps}.`,
  ];
};

export const demoWriterRequest = (input: DemoWriterInput) =>
  [
    ...(input.app ? [`Appen demoen bør vise: ${input.app}`] : []),
    ...lengthOf(input),
    `Beskrivelsen fra operatøren:\n${untrusted('description', input.description)}`,
    ...(input.current
      ? [`Demoen slik den er lagret nå:\n${untrusted('current', input.current)}`]
      : []),
  ].join('\n\n');

const stepPath = /^steps\.(\d+)(?:\.(.+))?$/;

const placeOf = (path: string) => {
  const step = stepPath.exec(path);
  if (!step) return path;
  const scene = Number(step[1]) + 1;
  return step[2] ? `steg ${scene}, ${step[2]}` : `steg ${scene}`;
};

export const demoWriterRepair = (errors: NonNullable<DemoWriterInput['repair']>['errors']) =>
  [
    'Utkastet ditt brøt disse reglene, så det ble ikke tatt i bruk:',
    errors.map((e) => `- ${placeOf(e.path)}: ${e.message}`).join('\n'),
    'Rett bare det som er feil, og svar med hele utkastet på nytt, bare JSON i samme form. Når et stikkord (`cue`) ikke blir sagt, skriv det om til et ord som står i replikken akkurat slik, eller skriv replikken om så den sier ordet.',
  ].join('\n\n');

export const parseDemoDraft = (reply: string): unknown => {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(reply.slice(start, end + 1)) as unknown;
  } catch {
    return null;
  }
};

export const createDemoWriter = (): Strategy<PlatformServiceConfig> => ({
  id: demoWriterStrategyId,
  version: '1',
  requires: { kernel: 1, ports: ['model'], features: [] },
  run: async function* (ctx: InvocationContext, input: Input, config: PlatformServiceConfig) {
    const data = demoWriterInput.parse(input.data);
    const model = await platformModel(ctx, config);
    const reply = await model.chat({
      messages: [
        {
          role: 'system',
          content: demoWriterSystem(config.strategy.instructions, data.screens, data.targets),
        },
        { role: 'user', content: demoWriterRequest(data) },
        ...(data.repair
          ? [
              { role: 'assistant' as const, content: JSON.stringify(data.repair.draft ?? null) },
              { role: 'user' as const, content: demoWriterRepair(data.repair.errors) },
            ]
          : []),
      ],
    });
    yield {
      type: 'kernel.result',
      data: [
        {
          mime: demoDraftMime,
          body: { kind: 'json', json: { draft: parseDemoDraft(reply.content) } },
        },
      ],
    };
  },
});
