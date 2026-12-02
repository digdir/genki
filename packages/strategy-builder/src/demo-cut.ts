import type { Input } from '@genai/contracts';
import {
  chatImageMediaTypes,
  maxChatImages,
  type InvocationContext,
  type Strategy,
} from '@genai/kernel';
import type { ChatMessage, ModelPort } from '@genai/port-model';
import { z } from 'zod';

export const demoCutStrategyId = 'demo-cut';
export const demoCutServiceId = 'demo-director-cut';
export const demoCutMime = 'application/vnd.genai.demo-cut+json';

export const demoCutTasks = ['direct', 'review', 'revise'] as const;
export type DemoCutTask = (typeof demoCutTasks)[number];

export const demoCutMaxAnswerTokens = 16_000;

export const demoCutConfig = z.strictObject({
  instructions: z.string().min(1),
  review: z.string().min(1),
});

export const demoCutPart = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string().max(400_000) }),
  z.strictObject({
    type: z.literal('image'),
    mediaType: z.enum(chatImageMediaTypes),
    data: z.string().min(1),
  }),
]);

export type DemoCutPart = z.infer<typeof demoCutPart>;

export const demoCutInput = z.object({
  task: z.enum(demoCutTasks),
  parts: z
    .array(demoCutPart)
    .min(1)
    .max(400)
    .refine((parts) => parts.filter((p) => p.type === 'image').length <= maxChatImages, {
      message: `at most ${maxChatImages} images`,
    }),
});

export type DemoCutInput = z.infer<typeof demoCutInput>;

interface DemoCutConfig {
  strategy: z.infer<typeof demoCutConfig>;
  model: { primary: string; tenant?: string };
  unmaskedMedia?: string[];
}

/** Each image goes in its own user message, after the text that labels it. */
export const demoCutMessages = (system: string, parts: readonly DemoCutPart[]): ChatMessage[] => {
  const messages: ChatMessage[] = [{ role: 'system', content: system }];
  let texts: string[] = [];
  for (const part of parts) {
    if (part.type === 'text') {
      texts.push(part.text);
      continue;
    }
    messages.push({
      role: 'user',
      content: texts.join('\n\n'),
      images: [{ image: { mediaType: part.mediaType, data: part.data }, detail: 'high' }],
    });
    texts = [];
  }
  if (texts.length) messages.push({ role: 'user', content: texts.join('\n\n') });
  return messages;
};

export const demoCutSystem = (config: DemoCutConfig['strategy'], task: DemoCutTask) =>
  task === 'review' ? config.review : config.instructions;

export const createDemoCut = (): Strategy<DemoCutConfig> => ({
  id: demoCutStrategyId,
  version: '1',
  requires: { kernel: 1, ports: ['model'], features: [] },
  run: async function* (ctx: InvocationContext, input: Input, config: DemoCutConfig) {
    const data = demoCutInput.parse(input.data);
    const model = await ctx.use<ModelPort>(
      'model',
      { kind: 'model', id: config.model.primary, tenant: config.model.tenant ?? ctx.tenant },
      config.unmaskedMedia?.length ? { unmaskedMedia: config.unmaskedMedia } : undefined,
    );
    const reasons = model.info().capabilities.includes('reasoning');
    const reply = await model.chat({
      messages: demoCutMessages(demoCutSystem(config.strategy, data.task), data.parts),
      maxTokens: demoCutMaxAnswerTokens,
      ...(reasons ? { reasoning: data.task === 'review' ? 'low' : 'medium' } : {}),
    });
    yield {
      type: 'kernel.result',
      data: [
        {
          mime: demoCutMime,
          body: { kind: 'json', json: { text: reply.content, finishReason: reply.finishReason } },
        },
      ],
    };
  },
});
