import type { Input } from '@genai/contracts';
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
  description: z.string().min(1).max(2000),
  app: z.enum(['portal', 'console']).optional(),
  minutes: z.number().int().min(1).max(5).optional(),
  screens: z.record(z.string(), z.array(z.string())),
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
});

export type DemoWriterInput = z.infer<typeof demoWriterInput>;

export const demoWriterSystem = (instructions: string, screens: DemoWriterInput['screens']) =>
  [
    instructions,
    ...Object.entries(screens).map(
      ([app, paths]) => `Skjermer i ${app}:\n${paths.map((p) => `- ${p}`).join('\n')}`,
    ),
  ].join('\n\n');

export const demoWriterRequest = (input: DemoWriterInput) =>
  [
    ...(input.app ? [`Appen demoen bør vise: ${input.app}`] : []),
    ...(input.minutes ? [`Filmen bør vare omtrent ${input.minutes} min.`] : []),
    `Beskrivelsen fra operatøren:\n${untrusted('description', input.description)}`,
    ...(input.current
      ? [`Demoen slik den er lagret nå:\n${untrusted('current', input.current)}`]
      : []),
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
        { role: 'system', content: demoWriterSystem(config.strategy.instructions, data.screens) },
        { role: 'user', content: demoWriterRequest(data) },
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
