import { activeBranch } from './branches.js';
import { userKey, type ConversationCaller } from './routes.js';
import type { UserProjectStore } from './projects.js';
import {
  defaultTopic,
  type ConversationStore,
  type MessageSource,
  type NewMessage,
  type Owner,
} from './store.js';

export interface PriorTurn {
  role: 'user' | 'assistant';
  text: string;
}

export type OpenedTurns =
  | {
      ok: true;
      id: string;
      history: PriorTurn[];
      /** The goal of the thread's project, read here from the caller's own project. */
      instructions?: string;
      /** The id of the thread's project, set only once the caller's own project was found. */
      project?: string;
    }
  | { ok: false; code: string; message: string };

export interface ConversationTurns {
  open(request: Request, input: { conversationId?: string; agentId: string }): Promise<OpenedTurns>;
  append(request: Request, conversationId: string, message: NewMessage): Promise<void>;
  discard(request: Request, conversationId: string): Promise<void>;
  owns(request: Request, conversationId: string): Promise<boolean>;
  cited(
    request: Request,
    conversationId: string,
    task: string,
    agentId: string,
  ): Promise<{ text: string; sources: MessageSource[] } | undefined>;
}

const turnOwner = (
  caller: ConversationCaller,
  request: Request,
): { owner: Owner; userId: string } | undefined => {
  const tenant = caller.principal.tenant;
  if (!tenant) return undefined;
  const user = userKey(caller.principal);
  const external = caller.externalUsers ? request.headers.get('x-user-id')?.trim() : undefined;
  return external
    ? { owner: { tenant, user: `${user}#${external}` }, userId: external }
    : { owner: { tenant, user }, userId: caller.principal.subject };
};

const maxTitle = 60;

export const titleOf = (text: string) => {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  return line.length > maxTitle ? `${line.slice(0, maxTitle - 1).trimEnd()}…` : line;
};

export const conversationTurns = (
  store: ConversationStore,
  callerOf: (request: Request) => Promise<ConversationCaller | undefined>,
  newId: () => string,
  projects?: UserProjectStore,
): ConversationTurns => {
  const ownerFor = async (request: Request) => {
    const caller = await callerOf(request);
    return caller && turnOwner(caller, request);
  };
  /** The caller's own project of the thread: never one from the request or another owner's. */
  const projectOf = async (owner: Owner, conversationId: string) => {
    if (!projects) return undefined;
    const project = (await store.get(owner, conversationId))?.project;
    return project ? projects.get(owner, project) : undefined;
  };
  return {
    open: async (request, { conversationId, agentId }) => {
      const found = await ownerFor(request);
      if (!found) return { ok: true, id: conversationId ?? newId(), history: [] };
      if (!conversationId) {
        const created = await store.create(found.owner, { agentId, userId: found.userId });
        return { ok: true, id: created.id, history: [] };
      }
      const messages = await store.messages(found.owner, conversationId);
      if (!messages)
        return {
          ok: false,
          code: 'conversation_not_found',
          message: `Conversation not found: ${conversationId}`,
        };
      const project = await projectOf(found.owner, conversationId);
      return {
        ok: true,
        id: conversationId,
        ...(project?.goal ? { instructions: project.goal } : {}),
        ...(project ? { project: project.id } : {}),
        history: activeBranch(messages).flatMap((m): PriorTurn[] =>
          (m.role === 'user' || m.role === 'assistant') && m.text.trim() !== '' && !m.stopped
            ? [{ role: m.role, text: m.text }]
            : [],
        ),
      };
    },
    append: async (request, conversationId, message) => {
      const found = await ownerFor(request);
      if (!found) return;
      await store.append(found.owner, conversationId, message);
      const title = message.role === 'user' ? titleOf(message.text) : '';
      if (title === '') return;
      const conversation = await store.get(found.owner, conversationId).catch(() => undefined);
      if (conversation?.topic === defaultTopic)
        await store.update(found.owner, conversationId, { topic: title }).catch(() => undefined);
    },
    discard: async (request, conversationId) => {
      const found = await ownerFor(request);
      if (found) await store.delete(found.owner, conversationId);
    },
    owns: async (request, conversationId) => {
      const found = await ownerFor(request);
      return found ? (await store.get(found.owner, conversationId)) !== undefined : false;
    },
    cited: async (request, conversationId, task, agentId) => {
      const found = await ownerFor(request);
      if (!found) return undefined;
      const conversation = await store.get(found.owner, conversationId).catch(() => undefined);
      if (conversation?.agentId !== agentId) return undefined;
      const answer = (await store.messages(found.owner, conversationId))?.find(
        (m) => m.role === 'assistant' && m.task === task && !m.stopped,
      );
      return answer ? { text: answer.text, sources: answer.sources ?? [] } : undefined;
    },
  };
};
