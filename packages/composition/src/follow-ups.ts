import {
  PLAN_MIME,
  followUpQuestions,
  followUpsPart,
  type Input,
  type Part,
} from '@genai/contracts';
import { detectLanguage, languageName, type Language } from '@genai/guardrails';
import type { Emitted, InvocationContext, Strategy } from '@genai/kernel';
import type { Capability, ChatRequest, ModelPort } from '@genai/port-model';

const sourcesMime = 'application/vnd.genai.sources+json';

export const followUpBudget = {
  maxTokens: 400,
  timeoutMs: 8_000,
  answerChars: 4_000,
  questionChars: 1_000,
  sourceTitles: 8,
} as const;

interface FollowUpConfig {
  followUps?: unknown;
  output?: { kind?: unknown };
  model?: { primary?: unknown; roles?: { followUps?: unknown }; tenant?: unknown };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sourcesJson = (parts: readonly Part[]) => {
  const part = parts.find((p) => p.mime === sourcesMime && p.body.kind === 'json');
  return part?.body.kind === 'json' && isObject(part.body.json) ? part.body.json : undefined;
};

export const answerToFollow = (
  parts: readonly Part[],
): { answer: string; titles: string[] } | undefined => {
  if (parts.some((p) => p.meta?.noAnswer === true || p.mime === PLAN_MIME)) return undefined;
  const sources = sourcesJson(parts);
  if (sources?.clarification) return undefined;
  const answer = parts
    .flatMap((p) => (p.body.kind === 'text' && p.mime.startsWith('text/') ? [p.body.text] : []))
    .join('')
    .trim();
  if (!answer) return undefined;
  const titles = Array.isArray(sources?.sources)
    ? sources.sources.flatMap((s) =>
        isObject(s) && typeof s.title === 'string' && s.title.trim() ? [s.title.trim()] : [],
      )
    : [];
  return { answer, titles: [...new Set(titles)].slice(0, followUpBudget.sourceTitles) };
};

const questionOf = (input: Input) => {
  const query = isObject(input.data) ? input.data.query : undefined;
  if (typeof query === 'string' && query.trim()) return query.trim();
  return (input.parts ?? [])
    .flatMap((p) => (p.body.kind === 'text' ? [p.body.text] : []))
    .join('\n')
    .trim();
};

export const followUpInstructions = [
  'You suggest the questions a reader is most likely to ask next, after reading an answer.',
  'Write two or three short questions, at most 15 words each, that build on the answer: go deeper into a point it makes, compare, or narrow it down.',
  'Prefer questions the listed sources can answer. Never repeat the question that was asked, and never ask the reader anything: write each question as the reader would ask it.',
  'Never ask for something the answer already says: each question must ask for what the answer leaves out.',
  'Write the questions in the language the answer is written in.',
  'Reply with JSON only: {"questions": ["...", "..."]}.',
].join('\n');

const known = (text: string): Language | undefined => {
  const { language } = detectLanguage(text);
  return language === 'unknown' ? undefined : language;
};

const english = (language: Language | undefined) =>
  language === undefined ? undefined : language === 'en';

const languageLine = (answer: string) => {
  const language = known(answer);
  return language ? [`Write every question in ${languageName[language]}.`] : [];
};

export const followUpRequest = (
  question: string,
  answer: string,
  titles: readonly string[],
  can: readonly Capability[] = ['reasoning', 'json-schema'],
): ChatRequest => ({
  messages: [
    { role: 'system', content: followUpInstructions },
    {
      role: 'user',
      content: [
        `Question:\n${question.slice(0, followUpBudget.questionChars)}`,
        `Answer:\n${answer.slice(0, followUpBudget.answerChars)}`,
        ...(titles.length ? [`Sources:\n${titles.map((t) => `- ${t}`).join('\n')}`] : []),
        ...languageLine(answer),
      ].join('\n\n'),
    },
  ],
  temperature: 0.3,
  maxTokens: followUpBudget.maxTokens,
  ...(can.includes('reasoning') ? { reasoning: 'low' as const } : {}),
  ...(can.includes('json-schema')
    ? {
        jsonSchema: {
          name: 'follow_ups',
          schema: {
            type: 'object',
            properties: { questions: { type: 'array', items: { type: 'string' } } },
            required: ['questions'],
            additionalProperties: false,
          },
        },
      }
    : {}),
});

export const parseFollowUps = (content: string, question: string, answer = ''): string[] => {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.slice(start, end + 1));
  } catch {
    return [];
  }
  const asked = question.trim().toLocaleLowerCase();
  const inEnglish = english(known(answer));
  const questions = followUpQuestions(isObject(parsed) ? parsed.questions : undefined).filter(
    (q) =>
      q.toLocaleLowerCase() !== asked &&
      (inEnglish === undefined || english(known(q)) !== !inEnglish),
  );
  return questions.length >= 2 ? questions : [];
};

const modelsOf = (config: FollowUpConfig) => {
  const role = config.model?.roles?.followUps;
  const primary = config.model?.primary;
  return [
    ...new Set(
      [role, primary].filter((m): m is string => typeof m === 'string' && m.trim() !== ''),
    ),
  ];
};

const errorText = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).slice(0, 300);

const within = <T>(work: Promise<T>, ms: number) => {
  work.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

export type HeldBack = (ctx: InvocationContext, config: unknown, parts: Part[]) => Promise<boolean>;

export const withFollowUps = <C>(
  inner: Strategy<C>,
  timeoutMs: number = followUpBudget.timeoutMs,
  heldBack?: HeldBack,
): Strategy<C> => {
  if (!inner.requires.ports.includes('model')) return inner;
  const suggest = async (
    ctx: InvocationContext,
    input: Input,
    config: FollowUpConfig,
    parts: Part[],
  ): Promise<{ parts: Part[]; notice?: Emitted }> => {
    const followed = answerToFollow(parts);
    const models = modelsOf(config);
    if (!followed || !models.length) return { parts };
    const question = questionOf(input);
    const started = Date.now();
    const tenant = typeof config.model?.tenant === 'string' ? config.model.tenant : ctx.tenant;
    const failed: { model: string; error: string }[] = [];
    for (const model of models) {
      try {
        const port = await ctx.use<ModelPort>('model', { kind: 'model', id: model, tenant });
        const request = followUpRequest(
          question,
          followed.answer,
          followed.titles,
          port.info().capabilities,
        );
        const result = await within(port.chat(request), timeoutMs);
        const questions = result ? parseFollowUps(result.content, question, followed.answer) : [];
        const notice: Emitted = {
          type: 'kernel.notice',
          audience: 'audit',
          data: {
            stage: 'follow-ups',
            model,
            questions: questions.length,
            'duration-ms': Date.now() - started,
            ...(result ? {} : { timedOut: true }),
            ...(failed.length ? { failed } : {}),
          },
        };
        return questions.length
          ? { parts: [...parts, followUpsPart(questions)], notice }
          : { parts, notice };
      } catch (error) {
        failed.push({ model, error: errorText(error) });
      }
    }
    return {
      parts,
      notice: {
        type: 'kernel.notice',
        audience: 'audit',
        data: {
          stage: 'follow-ups',
          model: models[0],
          questions: 0,
          'duration-ms': Date.now() - started,
          failed,
        },
      },
    };
  };
  const followed = async function* (
    ctx: InvocationContext,
    input: Input,
    config: C,
    events: AsyncIterable<Emitted>,
  ): AsyncIterable<Emitted> {
    const wanted =
      ctx.steering?.followUps === true &&
      isObject(config) &&
      (config as FollowUpConfig).followUps === true &&
      ((config as FollowUpConfig).output?.kind ?? 'answer') === 'answer';
    for await (const event of events) {
      if (
        wanted &&
        event.type === 'kernel.result' &&
        Array.isArray(event.data) &&
        !(await heldBack?.(ctx, config, event.data as Part[]))
      ) {
        const at = Date.now();
        const out = await suggest(ctx, input, config as FollowUpConfig, event.data as Part[]);
        if (out.notice)
          yield {
            ...out.notice,
            data: {
              ...(out.notice.data as Record<string, unknown>),
              'sources-held-ms': Date.now() - at,
            },
          };
        yield { ...event, data: out.parts };
        continue;
      }
      yield event;
    }
  };
  return {
    ...inner,
    run: (ctx, input, config) => followed(ctx, input, config, inner.run(ctx, input, config)),
  };
};
