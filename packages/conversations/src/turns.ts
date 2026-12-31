import type { UserContext } from '@genai/kernel';
import { activeBranch } from './branches.js';
import { userKey, type ConversationCaller } from './routes.js';
import {
  environmentOf,
  memoryLineHeader,
  remembersOnePerson,
  runsOwnService,
  type MemoryOwner,
} from './memory.js';
import type { UserProjectStore } from './projects.js';
import {
  defaultTopic,
  type ConversationStore,
  type Message,
  type MessageSource,
  type NewMessage,
  type Owner,
} from './store.js';

export interface PriorSource {
  title: string;
  document_id?: string;
  chunk_ids: string[];
  own?: 'conversation' | 'kept';
}

export interface PriorTurn {
  role: 'user' | 'assistant';
  text: string;
  sources?: PriorSource[];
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
      context?: UserContext;
    }
  | { ok: false; code: string; message: string };

/** A turn's answer was stored: what the memory writer may learn from, the user's own words only. */
export interface StoredTurn {
  owner: MemoryOwner;
  principal: ConversationCaller['principal'];
  thread: string;
  task: string;
  question: string;
  project?: string;
  environment?: string;
}

export interface TurnMemory {
  /** «Om deg» and what was learnt, for the caller in the service; nothing when memory is off. */
  read(
    owner: MemoryOwner,
    project?: string,
    environment?: string,
  ): Promise<Pick<UserContext, 'about' | 'memories'> | undefined>;
  /** Called after an answer is stored; runs outside the answer's latency. */
  learn(turn: StoredTurn): Promise<void>;
  /** The environment the turn runs in, chosen as for its run; not ok means no memory. */
  environment?(
    caller: ConversationCaller,
    request: Request,
    service: string,
  ): Promise<{ ok: boolean; name?: string }>;
}

export interface ConversationTurns {
  open(
    request: Request,
    input: { conversationId?: string; agentId: string; capability?: string },
  ): Promise<OpenedTurns>;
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

// A whole question fits; the title row cuts it to its room, this only stops a pasted page.
const maxTitle = 120;

export const titleOf = (text: string) => {
  const line = text.trim().split('\n')[0]?.trim() ?? '';
  return line.length > maxTitle ? `${line.slice(0, maxTitle - 1).trimEnd()}…` : line;
};

const unanswered = (m: Message) => m.stopped === true || m.failure !== undefined;

const marked = (item: { markers?: string[] }) => (item.markers?.length ?? 0) > 0;

const citedSources = (sources: MessageSource[]): PriorSource[] => {
  const anyMarked = sources.some((s) => marked(s) || s.excerpts.some(marked));
  return sources.flatMap((s): PriorSource[] => {
    const excerpts = anyMarked ? s.excerpts.filter(marked) : s.excerpts;
    if (anyMarked && !marked(s) && excerpts.length === 0) return [];
    return [
      {
        title: s.title,
        ...(s.document_id ? { document_id: s.document_id } : {}),
        chunk_ids: [...new Set(excerpts.map((e) => e.chunk_id))],
        ...(s.own ? { own: s.own } : {}),
      },
    ];
  });
};

const answeredTurns = (branch: Message[]): PriorTurn[] => {
  const dropped = new Set(branch.filter(unanswered).flatMap((m) => (m.task ? [m.task] : [])));
  return branch.flatMap((m, at): PriorTurn[] => {
    if (m.role !== 'user' && m.role !== 'assistant') return [];
    if (m.text.trim() === '' || unanswered(m)) return [];
    if (m.role === 'user') {
      const next = branch[at + 1];
      if (m.task ? dropped.has(m.task) : next && next.role !== 'user' && unanswered(next))
        return [];
    }
    const sources = m.role === 'assistant' && m.sources?.length ? citedSources(m.sources) : [];
    return [{ role: m.role, text: m.text, ...(sources.length ? { sources } : {}) }];
  });
};

export const conversationTurns = (
  store: ConversationStore,
  callerOf: (request: Request) => Promise<ConversationCaller | undefined>,
  newId: () => string,
  projects?: UserProjectStore,
  memory?: TurnMemory,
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
  const servedBy = new WeakMap<Request, { service: string; environment?: string }>();
  const learnFrom = async (
    caller: ConversationCaller,
    owner: Owner,
    thread: string,
    task: string,
    served: { service: string; environment?: string },
  ) => {
    const conversation = await store.get(owner, thread);
    if (conversation?.agentId !== served.service) return;
    const messages = await store.messages(owner, thread);
    const question = messages?.find((m) => m.role === 'user' && m.task === task)?.text.trim();
    if (!question) return;
    await memory?.learn({
      owner: { ...owner, service: conversation.agentId },
      principal: caller.principal,
      thread,
      task,
      question,
      ...(conversation.project ? { project: conversation.project } : {}),
      ...(served.environment ? { environment: served.environment } : {}),
    });
  };
  /** Read for the caller only, never from the request; a failed read leaves memory out. */
  const placeOf = async (request: Request, service: string, capability?: string) => {
    const caller = memory && (await callerOf(request));
    if (!memory || !caller || !remembersOnePerson(caller, request)) return undefined;
    if (!runsOwnService(caller.principal, capability)) return undefined;
    const place: { ok: boolean; name?: string | undefined } = memory.environment
      ? await memory.environment(caller, request, service).catch(() => ({ ok: false }))
      : { ok: true, name: environmentOf(request) };
    return place.ok ? { service, ...(place.name ? { environment: place.name } : {}) } : undefined;
  };
  const contextOf = async (
    place: { service: string; environment?: string } | undefined,
    owner: Owner,
    service: string,
    project?: { id: string; goal: string },
  ): Promise<UserContext | undefined> => {
    const remembered =
      memory && place
        ? await memory
            .read({ ...owner, service }, project?.id, place.environment)
            .catch(() => undefined)
        : undefined;
    const context: UserContext = {
      ...(project?.goal ? { goal: project.goal } : {}),
      ...remembered,
    };
    return Object.keys(context).length > 0 ? context : undefined;
  };
  return {
    open: async (request, { conversationId, agentId, capability }) => {
      const found = await ownerFor(request);
      if (!found) return { ok: true, id: conversationId ?? newId(), history: [] };
      const place = await placeOf(request, agentId, capability);
      if (place) servedBy.set(request, place);
      if (!conversationId) {
        const created = await store.create(found.owner, { agentId, userId: found.userId });
        const context = await contextOf(place, found.owner, agentId);
        return { ok: true, id: created.id, history: [], ...(context ? { context } : {}) };
      }
      const messages = await store.messages(found.owner, conversationId);
      if (!messages)
        return {
          ok: false,
          code: 'conversation_not_found',
          message: `Conversation not found: ${conversationId}`,
        };
      const project = await projectOf(found.owner, conversationId);
      const thread = await store.get(found.owner, conversationId);
      const context =
        thread?.agentId === agentId
          ? await contextOf(place, found.owner, agentId, project)
          : project?.goal
            ? { goal: project.goal }
            : undefined;
      return {
        ok: true,
        id: conversationId,
        ...(context ? { context } : {}),
        ...(project?.goal ? { instructions: project.goal } : {}),
        ...(project ? { project: project.id } : {}),
        history: thread?.agentId === agentId ? answeredTurns(activeBranch(messages)) : [],
      };
    },
    append: async (request, conversationId, message) => {
      const caller = await callerOf(request);
      const found = caller && turnOwner(caller, request);
      if (!found) return;
      await store.append(found.owner, conversationId, message);
      const served = servedBy.get(request);
      if (
        memory &&
        served &&
        message.role === 'assistant' &&
        message.task &&
        !message.stopped &&
        !message.failure &&
        request.headers.get(memoryLineHeader) === 'learn' &&
        remembersOnePerson(caller, request)
      )
        void learnFrom(caller, found.owner, conversationId, message.task, served).catch(
          () => undefined,
        );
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
        (m) => m.role === 'assistant' && m.task === task && !m.stopped && !m.failure,
      );
      return answer ? { text: answer.text, sources: answer.sources ?? [] } : undefined;
    },
  };
};
