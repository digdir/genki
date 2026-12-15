import type { ChatRequest, ChatResult } from '@genai/port-model';

export const outputRoles = ['agent', 'writer', 'judge', 'verifier'] as const;
export type OutputRole = (typeof outputRoles)[number];

export const outputCapDefaults: Record<OutputRole, number> = {
  agent: 4000,
  writer: 4000,
  judge: 8000,
  verifier: 12000,
};

export const efforts = ['low', 'medium', 'high'] as const;
export type Effort = (typeof efforts)[number];

export const thinkingReserve: Record<Effort, number> = { low: 2000, medium: 6000, high: 12000 };

export const continueNudge =
  'Your reply stopped at the length limit. Continue exactly where it stopped, without repeating anything.';

export const compactNudge =
  'Your last reply stopped at the length limit and could not be read. Reply again in the most compact form the format allows: nothing outside it, the shortest reasons.';

export class CutReplyError extends Error {
  constructor() {
    super('the reply stopped at the length limit twice');
    this.name = 'CutReplyError';
  }
}

type Chat = (request: ChatRequest, onDelta?: (text: string) => void) => Promise<ChatResult>;

const cutText = (result: ChatResult) =>
  result.finishReason === 'length' && result.toolCalls.length === 0 && result.content.trim() !== '';

export const continuedOnce = async (
  chat: Chat,
  request: ChatRequest,
  onDelta?: (text: string) => void,
): Promise<ChatResult> => {
  const first = await chat(request, onDelta);
  if (!cutText(first)) return first;
  const rest = await chat(
    {
      ...request,
      messages: [
        ...request.messages,
        {
          role: 'assistant',
          content: first.content,
          ...(first.continuation === undefined ? {} : { continuation: first.continuation }),
        },
        { role: 'user', content: continueNudge },
      ],
    },
    onDelta,
  );
  if (
    rest.toolCalls.length > 0 ||
    !(rest.finishReason === 'stop' || rest.finishReason === 'length')
  )
    return first;
  return { ...rest, content: first.content + rest.content };
};

export const plainWrite = (
  chat: Chat,
  request: ChatRequest,
  onDelta?: (text: string) => void,
): Promise<ChatResult> => chat(request, onDelta);

export const judged = async (chat: Chat, request: ChatRequest, cap: number) => {
  const first = await chat({ ...request, maxTokens: cap });
  if (first.finishReason !== 'length') return first;
  const again = await chat({
    ...request,
    maxTokens: cap * 2,
    messages: [...request.messages, { role: 'system', content: compactNudge }],
  });
  if (again.finishReason === 'length') throw new CutReplyError();
  return again;
};
