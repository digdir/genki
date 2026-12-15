import type { Part } from './index.js';

export const FOLLOW_UPS_MIME = 'application/vnd.genai.follow-ups+json';

export const followUpLimits = { questions: 3, length: 160 } as const;

const tidy = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined;
  const text = raw.replace(/\s+/g, ' ').trim();
  return text && text.length <= followUpLimits.length ? text : undefined;
};

export const followUpQuestions = (raw: unknown): string[] =>
  Array.isArray(raw)
    ? [...new Set(raw.flatMap((q) => tidy(q) ?? []))].slice(0, followUpLimits.questions)
    : [];

export const followUpsPart = (questions: readonly string[]): Part => ({
  mime: FOLLOW_UPS_MIME,
  body: { kind: 'json', json: { questions: followUpQuestions(questions) } },
});

export const followUpsOf = (parts: readonly Part[]): string[] => {
  const part = parts.find((p) => p.mime === FOLLOW_UPS_MIME && p.body.kind === 'json');
  const json = part?.body.kind === 'json' ? part.body.json : undefined;
  return typeof json === 'object' && json !== null
    ? followUpQuestions((json as { questions?: unknown }).questions)
    : [];
};
