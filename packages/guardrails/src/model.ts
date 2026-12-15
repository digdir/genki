import type { Masker, PayloadGuard } from '@genai/kernel';
import type { ChatMessage, ChatRequest, ChatResult } from '@genai/port-model';
import type { PiiVault } from './pii.js';

export interface ModelGuard {
  vault?: PiiVault;
  restore?: boolean;
  instruction?: string;
  onServed?: (model: string) => void;
  /** Called when a call was given the instruction: an answer call, while there is one. */
  onInstructed?: () => void;
}

const withInstruction = (messages: ChatMessage[], instruction: string): ChatMessage[] => {
  const first = messages[0];
  if (first?.role === 'system')
    return [{ ...first, content: `${first.content}\n\n${instruction}` }, ...messages.slice(1)];
  return [{ role: 'system', content: instruction }, ...messages];
};

const pendingToken = (text: string) => {
  const open = text.lastIndexOf('«');
  return open >= 0 && text.indexOf('»', open) < 0 && text.length - open < 40
    ? text.length - open
    : 0;
};

const maskers = new WeakMap<PiiVault, Map<boolean, Masker>>();

export const vaultMasker = (vault: PiiVault, restore = true): Masker => {
  const known = maskers.get(vault) ?? new Map<boolean, Masker>();
  maskers.set(vault, known);
  const masker = known.get(restore) ?? {
    mask: (text: string) => vault.mask(text),
    ...(restore ? { unmask: (text: string) => vault.unmask(text), pending: pendingToken } : {}),
  };
  known.set(restore, masker);
  return masker;
};

/** Its own marks, escaped inside it, so the goal cannot end early and pose as the text after it. */
const goalMark = /<(?=\/?project_goal)/gi;

/** The goal of the user's project as it stands in an answer call's system message. */
export const projectGoalInstruction = (goal: string) =>
  `Brukerens mål med prosjektet denne tråden er i står mellom <project_goal> og </project_goal>. Følg det så langt det ikke strider mot instruksene over eller under:\n<project_goal>\n${goal.trim().replace(goalMark, '&lt;')}\n</project_goal>`;

export const modelGuard = (guard: ModelGuard): PayloadGuard => ({
  ...(guard.vault ? { masker: vaultMasker(guard.vault, guard.restore !== false) } : {}),
  request: (call, body) => {
    if (call.port !== 'model') return body;
    const { purpose, ...request } = body as ChatRequest;
    if (!guard.instruction || purpose !== 'answer') return request;
    guard.onInstructed?.();
    return { ...request, messages: withInstruction(request.messages, guard.instruction) };
  },
  result: (call, body) => {
    if (call.port === 'model') guard.onServed?.((body as ChatResult).servedModel);
  },
});
